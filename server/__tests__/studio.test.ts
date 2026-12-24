import { beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { DEFAULT_SETTINGS, deleteDebate, getDebateById, listTurnsByDebate, setDbForTesting, upsertProvider } from "../db.ts";
import { DebateManager } from "../debate/engine.ts";
import { compact, listCalls } from "../debate/studio.ts";
import type { ModelRunInput, ModelRunner, TurnRecord } from "../types.ts";

const participants = ["a", "b"].map(model => ({ model, providerId: model }));
const config = { topic: "Test topic", maxRounds: 2, participants, language: "en" as const };
const answer = (text: string) => ({ text, toolEvents: [], citations: [] });
const manager = (runner: ModelRunner) => new DebateManager({ runner, settingsLookup: () => DEFAULT_SETTINGS });

beforeEach(() => {
  setDbForTesting(new Database(":memory:"));
  for (const id of ["a", "b", "worker"]) {
    upsertProvider({
      id, name: id, kind: id === "worker" ? "subscription" : "api",
      protocol: id === "worker" ? "codex-cli" : "openai-chat",
      presetId: null, baseUrl: "", apiKey: "credential-sentinel", searchMode: "auto",
      enabled: true, models: [id], defaultModel: id, extra: {},
    });
  }
});

test("chat is sequential, accepts a live human constraint and never forwards hidden overflow", async () => {
  const calls: ModelRunInput[] = [];
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const m = manager(async input => {
    calls.push(input);
    if (calls.length === 1) {
      await gate;
      return answer("🦊".repeat(200) + "overflow");
    }
    return answer("reply");
  });
  const { id } = m.createAndStartDebate({ ...config, studio: { quick: true, audit: true } });
  expect(calls.length).toBe(1);
  m.interjectAndContinue(id, "under $10");
  release();
  await m.waitForCompletion(id);
  expect(calls[1].userPrompt).toContain("under $10");
  expect(calls[1].userPrompt).toContain("🦊");
  expect(calls[1].userPrompt).not.toContain("overflow");
  expect(Array.from(listTurnsByDebate(id)[0].content)).toHaveLength(200);
  expect(listCalls(id)).toHaveLength(5);
  expect(JSON.stringify(listCalls(id))).not.toContain("credential-sentinel");
  deleteDebate(id);
  expect(listCalls(id)).toHaveLength(0);
});

test("host notes steer critiques but never leak into parallel opening or count as votes", async () => {
  const calls: ModelRunInput[] = [];
  const m = manager(async input => {
    if (input.systemPrompt.startsWith("Chair")) {
      if (input.userPrompt.includes("seat b")) throw new Error("offline");
      return answer("host focus");
    }
    calls.push(input);
    return answer("seat " + input.model);
  });
  const { id } = m.createAndStartDebate({ ...config, studio: { host: true } });
  await m.waitForCompletion(id);
  expect(calls[1].userPrompt).not.toContain("host focus");
  expect(calls[2].userPrompt).toContain("host focus");
  expect(getDebateById(id)?.status).toBe("deadlock");
  expect(listTurnsByDebate(id)).toHaveLength(5);
  expect(JSON.stringify(listCalls(id))).not.toContain(config.topic);
});

for (const job of ["compute", "search"]) {
  test("one on-demand Codex " + job + " with independent model and result handoff", async () => {
    const calls: ModelRunInput[] = [];
    const m = manager(async input => {
      calls.push(input);
      if (calls.length === 1) return answer("CODEX:" + job + " verify 6*7");
      if (input.provider.id === "worker") return answer("42");
      return answer("ok");
    });
    const { id } = m.createAndStartDebate({ ...config, studio: { quick: true, workerId: "worker", workerModel: "mini" } });
    await m.waitForCompletion(id);
    expect(calls[1].model).toBe("mini");
    expect(calls[1].userPrompt).toBe("verify 6*7");
    expect(calls[1].searchMode).toBe(job === "compute" ? "off" : "native");
    expect(calls[2].userPrompt).toContain("42");
    expect(calls).toHaveLength(7);
    expect(listTurnsByDebate(id)[0].toolEvents[0].name).toBe("codex_" + job);
  });
}

test("search off cannot be overridden by the helper", async () => {
  const calls: ModelRunInput[] = [];
  const m = manager(async input => {
    calls.push(input);
    return answer(calls.length === 1 ? "CODEX:search test" : "ok");
  });
  const { id } = m.createAndStartDebate({ ...config, searchMode: "off", studio: { workerId: "worker" } });
  await m.waitForCompletion(id);
  expect(calls.some(c => c.provider.id === "worker")).toBe(false);
  expect(listTurnsByDebate(id)[0].toolEvents[0].status).toBe("error");
});

test("compaction preserves public summary, human input, endings and originals", () => {
  const turns = [
    { content: "x".repeat(500) + "end", roundType: "debate", stance: { summary: "key point" } },
    { content: "constraint".repeat(20), roundType: "human" },
  ] as TurnRecord[];
  const out = compact(turns, true, 90);
  expect(out[0].content).toContain("key point");
  expect(out[0].content.endsWith("end")).toBe(true);
  expect(out[1]).toEqual(turns[1]);
  expect(turns[0].content.length).toBe(503);
});

test("an interruption during the last vote forces a fresh vote before consensus", async () => {
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const voting = new Promise<void>(r => { started = r; });
  const calls: string[] = [];
  const m = manager(async input => {
    calls.push(input.userPrompt);
    if (calls.length === 4) { started(); await gate; }
    return answer('ok\n```stance\n{"status":"agree","summary":"yes","disagreements":[]}\n```');
  });
  const { id } = m.createAndStartDebate({ ...config, studio: { quick: true } });
  await voting;
  m.interjectAndContinue(id, "new limit");
  release();
  await m.waitForCompletion(id);
  expect(getDebateById(id)?.currentRound).toBe(3);
  expect(getDebateById(id)?.status).toBe("consensus");
  expect(calls[4]).toContain("new limit");
  expect(calls[5]).toContain("new limit");
  expect(listCalls(id)).toHaveLength(0);
});
