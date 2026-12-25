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
  expect(listCalls(id)).toHaveLength(6);
  expect(JSON.stringify(listCalls(id))).not.toContain("credential-sentinel");
  deleteDebate(id);
  expect(listCalls(id)).toHaveLength(0);
});

test("host notes steer critiques but never leak into parallel opening or count as votes", async () => {
  const calls: ModelRunInput[] = [];
  const m = manager(async input => {
    if (input.systemPrompt.startsWith("Chair")) {
      if (calls.length > 2) throw new Error("offline");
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
      if (calls.length === 1) return answer("HELPER:" + job + " verify 6*7");
      if (input.provider.id === "worker") return answer("42");
      return answer("ok");
    });
    const { id } = m.createAndStartDebate({ ...config, studio: { quick: true, workerId: "worker", workerModel: "mini" } });
    await m.waitForCompletion(id);
    expect(calls[1].model).toBe("mini");
    expect(calls[1].userPrompt).toBe("verify 6*7");
    expect(calls[1].searchMode).toBe(job === "compute" ? "off" : "native");
    expect(calls[2].userPrompt).toContain("42");
    expect(calls).toHaveLength(8);
    expect(listTurnsByDebate(id)[0].toolEvents[0].name).toBe("codex_" + job);
  });
}

test("search off cannot be overridden by the helper", async () => {
  const calls: ModelRunInput[] = [];
  const m = manager(async input => {
    calls.push(input);
    return answer(calls.length === 1 ? "HELPER:search test" : "ok");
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

test("interjections never add automatic turns and cannot imply consensus", async () => {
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
  expect(getDebateById(id)?.currentRound).toBe(1);
  expect(getDebateById(id)?.status).toBe("waiting_user");
  expect(calls).toHaveLength(6);
  expect(calls[4]).toContain("new limit");
  expect(calls[5]).toContain("new limit");
  expect(listCalls(id)).toHaveLength(0);
});

test("all seats receive the helper contract. Auto retries in order with provider-specific profiles", async () => {
  const { getProviderById, saveSettings } = await import("../db.ts");
  const base = getProviderById("worker")!;
  upsertProvider({ ...getProviderById("a")!, presetId: "deepseek" });
  upsertProvider({ ...base, id: "disabled", enabled: false });
  upsertProvider({ ...base, id: "claude", protocol: "claude-cli" });
  upsertProvider({ ...base, id: "agy", protocol: "antigravity-cli" });
  saveSettings({ ...DEFAULT_SETTINGS, helpers: { selection: "auto", profiles: [
    { providerId: "worker", model: "cheap", effort: "low" },
    { providerId: "claude", model: "haiku", effort: "medium" },
    { providerId: "agy", model: "flash", effort: "high" },
  ] } });
  const calls: ModelRunInput[] = [];
  const m = new DebateManager({ runner: async input => {
    calls.push(input);
    if (calls.length === 1) {
      for (const text of ["HEL", "PER:search ", "test query"]) input.onEvent({ type: "delta", text });
      return answer("HELPER:search test query");
    }
    if (input.provider.id === "worker" || input.provider.id === "claude") throw new Error("offline");
    if (input.provider.id === "agy") return answer("evidence");
    return answer("plain");
  } });
  const { id } = m.createAndStartDebate({ ...config });
  await m.waitForCompletion(id);
  expect(calls.filter(c => c.provider.kind === "subscription").map(c => [c.provider.id, c.model, c.reasoningEffort])).toEqual([
    ["worker", "cheap", "low"], ["claude", "haiku", "medium"], ["agy", "flash", "high"],
  ]);
  expect(calls[0].provider.presetId).toBe("deepseek");
  expect(calls[0].systemPrompt).toContain("HELPER:search");
  expect(calls[5].userPrompt).toContain("evidence");
  expect(calls[1].systemPrompt).toContain("HELPER:review");
  expect(calls[1].systemPrompt).toContain("HELPER:compute");
  expect(calls[2].systemPrompt).not.toContain("HELPER:");
  expect(calls.at(-1)?.systemPrompt).not.toContain("HELPER:search");
  expect(listTurnsByDebate(id)[0].toolEvents.map(t => t.status)).toEqual(["error", "error", "done"]);
});

test("pinning Claude never falls back to Codex, even on failure", async () => {
  const { getProviderById } = await import("../db.ts");
  upsertProvider({ ...getProviderById("worker")!, id: "claude", protocol: "claude-cli" });
  const calls: ModelRunInput[] = [];
  const m = manager(async input => {
    calls.push(input);
    if (calls.length === 1) return answer("HELPER:review Check this plan");
    if (input.provider.id === "claude") throw new Error("offline");
    return answer("ok");
  });
  const { id } = m.createAndStartDebate({ ...config, studio: { workerId: "claude" } });
  await m.waitForCompletion(id);
  expect(calls.filter(c => c.provider.kind === "subscription").map(c => c.provider.id)).toEqual(["claude"]);
  expect(listTurnsByDebate(id)[0].content).toBe("ok");
});

test("chair checks in after five speeches and forwards only public guidance", async () => {
  const { readMap } = await import("../../shared/map.ts");
  const calls: ModelRunInput[] = [];
  const m = manager(async input => {
    calls.push(input);
    if (input.systemPrompt.startsWith("Chair")) {
      const { speakers } = JSON.parse(input.userPrompt);
      return answer(JSON.stringify({ headline: "map-only", question: "Cost limit?", points:
        speakers.map(({ seat }: { seat: string }) => ({ seat, theme: "Budget", point: "OK", target: "A", relation: "support" })) }));
    }
    return answer("a public point");
  });
  const { id } = m.createAndStartDebate({ ...config, studio: { quick: true, host: true } });
  await m.waitForCompletion(id);
  expect(calls[6].userPrompt).toContain("Cost limit?");
  expect(calls[6].userPrompt).not.toContain("map-only");
  expect(JSON.parse(calls[5].userPrompt).speakers).toHaveLength(2);
  expect(calls).toHaveLength(7);
  const last = listCalls(id).at(-1) as { result: string };
  const map = readMap(last.result, ["A", "B"]);
  expect(map?.points.map(p => p.relation)).toEqual(["idea", "support"]);
  expect(readMap(last.result, ["A", "B", "C"])).toBeNull();
  expect(readMap("invalid", ["A"])).toBeNull();
});

test("reviews exclude self/duplicates, stay private, and use exactly one chair call per round", async () => {
  const { credit, ratings } = await import("../../shared/credits.ts");
  const calls: ModelRunInput[] = [];
  const rating = { seat: "B", marks: [5, 5, 4, 4, 2], why: "private-grade" };
  const invalid = { ...rating, marks: [9, 1, 1, 1, 1] };
  expect(ratings([invalid, { ...rating, why: " " }])).toEqual([]);
  const m = manager(async input => {
    calls.push(input);
    if (input.systemPrompt.startsWith("Chair")) {
      return answer(JSON.stringify({ ratings: [rating, invalid], points: [
        { seat: "A", point: "One" }, { seat: "B", point: "Two" },
      ] }));
    }
    if (input.systemPrompt.includes("Cross-Examination")) {
      return answer('reply\n```stance\n' + JSON.stringify({ status: "disagree", disagreements: ["cost"],
        reviews: [rating, rating, { ...rating, seat: "A" }, { ...rating, seat: "C" }] }) + '\n```');
    }
    return answer("opening");
  });
  const { id } = m.createAndStartDebate({ ...config, maxRounds: 3, studio: { host: true, scoring: true } });
  await m.waitForCompletion(id);
  expect(calls).toHaveLength(10);
  expect(calls.filter(c => c.systemPrompt.startsWith("Chair"))).toHaveLength(3);
  expect(calls.some(c => c.userPrompt.includes("private-grade"))).toBe(false);
  const critiques = calls.filter(c => c.model === "a" && c.systemPrompt.includes("Cross-Examination"));
  expect(critiques[0].systemPrompt).toBe(critiques[1].systemPrompt);
  expect(critiques[0].systemPrompt).toContain("reviews");
  const turn = listTurnsByDebate(id).find(t => t.roundNumber === 2 && t.model === "a");
  expect(turn?.stance?.reviews).toEqual([rating]);
  const host = { ...rating, by: "host", marks: [5, 5, 5, 5, 5] };
  expect(credit([{ ...rating, by: "A" }, host])).toEqual({ peer: 80, chair: 100, total: 86 });
  expect(credit([host]).total).toBe(100);
  expect(credit([]).total).toBeNull();
  expect(credit([{ ...rating, by: "A" }, { ...host, by: "C" }, { ...host, by: "D", marks: [0,0,0,0,0] }]).peer).toBe(80);
});

test("identical concurrent jobs execute once per round and follow-up keeps the same prefix", async () => {
  let jobs = 0;
  const calls: ModelRunInput[] = [];
  const m = manager(async input => {
    if (input.provider.id === "worker") {
      jobs++;
      await Bun.sleep(3);
      return answer("42");
    }
    if (input.systemPrompt.includes("Chief Synthesizer")) return answer("summary");
    calls.push(input);
    return answer(input.userPrompt.includes("helper has already run") ? "ok" : "HELPER:compute 6*7");
  });
  const { id } = m.createAndStartDebate({ ...config, studio: { workerId: "worker" } });
  await m.waitForCompletion(id);
  expect(jobs).toBe(2);
  expect(calls).toHaveLength(8);
  const a = calls.filter(c => c.model === "a");
  expect(a[1].systemPrompt).toBe(a[0].systemPrompt);
  expect(a[1].userPrompt.startsWith(a[0].userPrompt)).toBe(true);
});

test("short speeches release unused budget to longer ones", () => {
  const source = ["short", "a".repeat(2000)].map(content => ({ content, roundType: "opening" } as TurnRecord));
  const compacted = compact(source, true, 1000);
  expect(compacted[0].content).toBe("short");
  expect(compacted[1].content.length).toBe(995);
});

test("six long speakers share a bounded critique prefix and batch the chair", async () => {
  const calls: ModelRunInput[] = [];
  const m = manager(async input => {
    calls.push(input);
    if (input.systemPrompt.startsWith("Chair")) return answer("Question?");
    if (input.systemPrompt.includes("Chief Synthesizer")) return answer("summary");
    return answer("文".repeat(5000) + '\n```stance\n{"status":"disagree","summary":"point","agreements":[],"disagreements":["cost"]}\n```');
  });
  const { id } = m.createAndStartDebate({
    ...config, maxRounds: 3, studio: { host: true, scoring: false },
    participants: Array.from({ length: 6 }, (_, i) => ({ ...participants[i % 2], roleHint: "lens " + i })),
  });
  await m.waitForCompletion(id);
  const reviews = calls.filter(c => c.systemPrompt.includes("Cross-Examination"));
  expect(calls).toHaveLength(22);
  expect(reviews).toHaveLength(12);
  expect(new Set(reviews.map(c => c.systemPrompt)).size).toBe(1);
  for (const batch of [reviews.slice(0, 6), reviews.slice(6)]) {
    const prefixes = batch.map(c => c.userPrompt.split("Your seat is")[0]);
    expect(new Set(prefixes).size).toBe(1);
    expect(prefixes[0].length).toBeGreaterThan(15000);
    expect(prefixes[0].length).toBeLessThan(18000);
  }
});

test("chat honors routing, pauses early, and resumes without inventing a user message", async () => {
  const calls: ModelRunInput[] = [];
  const m = manager(async input => {
    calls.push(input);
    return answer(calls.length === 1 ? "proposal\nNEXT:C" : "enough\nNEXT:STOP");
  });
  const { id } = m.createAndStartDebate({ ...config, participants: [...participants, participants[0]], studio: { quick: true } });
  await m.waitForCompletion(id);
  expect(listTurnsByDebate(id).map(t => t.anonymousLabel?.slice(-1))).toEqual(["A", "C"]);
  expect(calls[1].userPrompt).not.toContain("NEXT:");
  expect(getDebateById(id)?.status).toBe("waiting_user");
  m.resumeChat(id);
  expect(() => m.resumeChat(id)).toThrow();
  await m.waitForCompletion(id);
  expect(listTurnsByDebate(id).map(t => t.content)).toEqual(["proposal", "enough", "enough"]);
  m.interjectAndContinue(id, "@C please");
  await m.waitForCompletion(id);
  expect(listTurnsByDebate(id).at(-1)?.anonymousLabel?.slice(-1)).toBe("C");
  m.forceSynthesize(id);
  await m.waitForCompletion(id);
  expect(listTurnsByDebate(id).at(-1)?.roundType).toBe("synthesis");
  expect(getDebateById(id)?.status).not.toBe("consensus");
});

test("registry shares titles only, reads by id, and caps helper attempts including fallback", async () => {
  const calls: ModelRunInput[] = [];
  let workers = 0;
  const m = manager(async input => {
    if (input.provider.id === "worker") {
      workers++;
      return answer("private-result");
    }
    calls.push(input);
    if (calls.length === 1) return answer("HELPER:compute private-task\nTITLE: GDP 2025");
    if (calls.length === 3) return answer("HELPER:reuse T1");
    if (calls.length === 5) return answer("HELPER:review unrelated");
    return answer("public");
  });
  const { id } = m.createAndStartDebate({ ...config, studio: { quick: true, workerId: "worker" } });
  await m.waitForCompletion(id);
  expect(workers).toBe(2);
  expect(calls[2].userPrompt).toContain("GDP 2025");
  expect(calls[2].userPrompt).not.toContain("private-");
  expect(calls[3].userPrompt).toContain("private-result");
  expect(calls[6].systemPrompt).not.toContain("HELPER:compute");
  expect(calls[6].userPrompt).not.toContain("unrelated");
  expect(listTurnsByDebate(id)[1].toolEvents[0].name).toBe("memory_reuse");
  m.resumeChat(id);
  await m.waitForCompletion(id);
  expect(calls.at(-1)?.userPrompt).not.toContain("GDP 2025");
});

test("chat archive offers public history by id with helpers disabled and a six-message window", async () => {
  const calls: ModelRunInput[] = [];
  const m = manager(async input => {
    calls.push(input);
    if (calls.length === 1) return answer("x".repeat(80) + "old detail" + "x".repeat(150) + "raw-secret");
    if (calls.length === 8) return answer("HELPER:history H1");
    return answer("point " + calls.length);
  });
  const { id } = m.createAndStartDebate({ ...config, studio: { quick: true } });
  await m.waitForCompletion(id);
  m.resumeChat(id);
  await m.waitForCompletion(id);
  expect(calls[7].userPrompt).toContain("Archive H1");
  expect(calls[7].userPrompt).not.toContain("old detail");
  expect(calls[8].userPrompt).toContain("old detail");
  expect(calls[8].userPrompt).not.toContain("raw-secret");
  expect(calls[9].userPrompt).not.toContain("old detail");
});

test("six speakers and repeated interruptions still make at most six turns and one chair request", async () => {
  let calls = 0;
  let id = "";
  const m = manager(async input => {
    await Bun.sleep(1);
    calls++;
    if (calls <= 3) m.interjectAndContinue(id, "@B follow up");
    if (input.systemPrompt.startsWith("Chair")) return answer("Check cost");
    return answer("文".repeat(200) + "\nNEXT:A");
  });
  id = m.createAndStartDebate({ ...config, participants: [...participants, ...participants, ...participants],
    maxRounds: 3, studio: { quick: true, host: true, scoring: true } }).id;
  await m.waitForCompletion(id);
  expect(calls).toBe(7);
  expect(listTurnsByDebate(id).filter(t => t.roundType === "human")).toHaveLength(3);
  const turns = listTurnsByDebate(id).filter(t => t.participantId);
  expect(turns.filter(t => t.anonymousLabel?.endsWith("B"))).toHaveLength(1);
  expect(new Set(turns.map(t => t.participantId)).size).toBe(6);
  expect(getDebateById(id)?.status).toBe("waiting_user");
});

test("anonymous chair grades each speech once, finalizes pending grades, and awards by average", async () => {
  const { leaders, scoreTable } = await import("../../shared/credits.ts");
  const panels: number[][] = [];
  const calls: ModelRunInput[] = [];
  const m = manager(async input => {
    if (input.systemPrompt.startsWith("Chair")) {
      const { pending, speakers } = JSON.parse(input.userPrompt);
      panels.push(pending.map((p: any) => p.speech));
      expect(input.userPrompt).not.toContain("Proposal ");
      return answer(JSON.stringify({
        next: "B", common: "common", open: "cost", question: "what changed?",
        points: speakers.map(({ seat }: any) => ({ seat, point: "idea" })),
        ratings: pending.map(({ seat, speech }: any) => ({ seat, speech, why: "specific reason",
          marks: [4, 4, 4, 4, seat === "A" ? 5 : 2] })),
      }));
    }
    if (input.systemPrompt.includes("Chief Synthesizer")) return answer("summary");
    calls.push(input);
    return answer("ok\nNEXT:B");
  });
  const { id } = m.createAndStartDebate({ ...config, studio: { quick: true, host: true, scoring: true } });
  await m.waitForCompletion(id);
  expect(calls[0].systemPrompt).toContain("Best debater");
  expect(calls[0].userPrompt).toContain("3/3");
  expect(calls[5].userPrompt).toContain("what changed?");
  expect(calls[5].userPrompt).not.toContain("specific reason");
  const table = () => scoreTable(getDebateById(id)!, listTurnsByDebate(id), listCalls(id, true) as any);
  expect(leaders(table())).toHaveLength(0);
  m.forceSynthesize(id);
  await m.waitForCompletion(id);
  expect(panels).toEqual([[1, 2, 3, 4, 5], [6]]);
  expect(table().map(row => row.count)).toEqual([3, 3]);
  expect(leaders(table()).map(row => row.seat)).toEqual(["A"]);
  expect(leaders(table().map(row => ({ ...row, average: 80 })))).toHaveLength(2);
});

test("scored standard mode clips the public body without discarding stance", async () => {
  const calls: ModelRunInput[] = [];
  const m = manager(async input => {
    calls.push(input);
    return answer("文".repeat(1000) + '\n```stance\n{"status":"agree","disagreements":[]}\n```');
  });
  const { id } = m.createAndStartDebate({ ...config, studio: { scoring: true } });
  await m.waitForCompletion(id);
  expect(calls[0].systemPrompt).toContain("800");
  expect(calls[0].userPrompt).toContain("2/2");
  expect(calls[2].userPrompt).not.toContain("文".repeat(801));
  expect(listTurnsByDebate(id)[2].stance?.status).toBe("agree");
});

test("failed automatic helper attempts consume the same two-call chat budget", async () => {
  const { getProviderById } = await import("../db.ts");
  for (const [id, protocol] of [["claude", "claude-cli"], ["agy", "antigravity-cli"]] as const) {
    upsertProvider({ ...getProviderById("worker")!, id, protocol });
  }
  const jobs: string[] = [];
  const m = manager(async input => {
    if (input.provider.kind === "subscription") {
      jobs.push(input.provider.id);
      throw new Error("offline");
    }
    return answer(input.systemPrompt.includes("HELPER:compute") && !input.userPrompt.includes("helper has already run")
      ? "HELPER:compute one" : "ok");
  });
  const { id } = m.createAndStartDebate({ ...config, studio: { quick: true, workerId: "auto" } });
  await m.waitForCompletion(id);
  expect(jobs).toEqual(["worker", "claude"]);
});

test("brand lookup prioritizes model over gateway and does not treat a protocol as a logo", async () => {
  const { brandFor } = await import("../../shared/brands.ts");
  expect(brandFor("deepseek/deepseek-chat", "openrouter")).toBe("deepseek");
  expect(brandFor("unknown", "custom", "openai-chat")).toBeUndefined();
  expect(brandFor("mini", null, "antigravity-cli")).toBe("antigravity");
  expect(brandFor("gpt-5-codex")).toBe("codex");
});
