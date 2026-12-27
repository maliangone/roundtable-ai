import { createProject, updateTurn } from "../db.ts";
import { listProjectFiles, readProjectFile, priorNotes } from "../debate/files.ts";
import { SeatSessions, SessionLost } from "../providers/adapters/cli-sessions.ts";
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

test("scored standard replies stream and persist past 800 characters without stance metadata", async () => {
  const calls: ModelRunInput[] = [];
  const body = "文".repeat(1000) + "完整结尾";
  const m = manager(async input => {
    calls.push(input);
    const debate = input.systemPrompt.includes("Cross-Examination");
    const parts = [body.slice(0, 700), body.slice(700)];
    if (debate) parts.push("\n``", "`StA", 'nCe\n{"status":"agree","disagreements":[]}\n```');
    for (const text of parts) input.onEvent({ type: "delta", text });
    return answer(parts.join(""));
  });
  const { id } = m.createAndStartDebate({ ...config, studio: { scoring: true } });
  const streamed = new Map<string, string>();
  const off = m.subscribe(id, ev => {
    if (ev.type === "turn_delta") {
      const key = String(ev.turnId);
      streamed.set(key, (streamed.get(key) ?? "") + ev.delta);
    }
  });
  await m.waitForCompletion(id);
  off();
  expect(calls[0].systemPrompt).not.toContain("800");
  expect(calls[0].userPrompt).toContain("2/2");
  expect(calls[2].userPrompt).toContain(body);
  const turns = listTurnsByDebate(id);
  expect(turns[0].content).toBe(body);
  expect(streamed.get(turns[2].id)?.trim()).toBe(body);
  expect(turns[2].content).toBe(body);
  expect(turns[2].stance?.status).toBe("agree");
});

test("resumed standard CLI seats receive parallel peers and new guidance, cold calls keep context", async () => {
  const pool = new SeatSessions();
  const requests: ModelRunInput[] = [];
  const m = manager(input => pool.run(input, async (request, session) => {
    if (session) session.threadId = request.model;
    if (request.seat) requests.push(request);
    return answer(request.model + "-speech-" + requests.length);
  }));
  try {
    const { id } = m.createAndStartDebate({ ...config, context: "stable-background",
      participants: ["one", "two"].map(model => ({ providerId: "worker", model })),
      studio: { scoring: true },
    });
    await m.waitForCompletion(id);
    expect(requests[0].userPrompt).toContain("stable-background");
    for (const req of requests.slice(2, 4)) {
      expect(req.userPrompt).not.toContain("stable-background");
      expect(req.userPrompt).not.toContain(req.model + "-speech");
      expect(req.userPrompt).toContain((req.model === "one" ? "two" : "one") + "-speech");
      expect(req.userPrompt).toContain("1/2");
    }
    m.interjectAndContinue(id, "new-guidance");
    await m.waitForCompletion(id);
    expect(requests[4].userPrompt).toContain("Human moderator: new-guidance");
    expect(requests[4].userPrompt).not.toContain("stable-background");
    pool.clear();
    m.interjectAndContinue(id, "another-guidance");
    await m.waitForCompletion(id);
    expect(requests[6].userPrompt).toContain("stable-background");
    expect(requests[6].userPrompt).toContain("new-guidance");
    expect(requests[6].userPrompt).toContain("another-guidance");
  } finally { pool.clear(); }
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

function chairReply(input: ModelRunInput) {
  const data: { speakers: { seat: string }[]; pending: { speech: number; seat: string; text: string }[] } = JSON.parse(input.userPrompt);
  return answer(JSON.stringify({
    points: data.speakers.map(({ seat }) => ({ seat, point: "opinion" })),
    ratings: data.pending.map(({ speech, seat, text }) => ({
      speech, seat, marks: [3, 4, 5, 4, 5], why: "rated " + text,
    })),
  }));
}

test("retry cannot shift old grades or inherit a previous version's grade", async () => {
  const { chairGrades } = await import("../../shared/credits.ts");
  let n = 0;
  const m = manager(async input => {
    if (input.systemPrompt.startsWith("Chair")) return chairReply(input);
    if (++n === 1) throw new Error("transient");
    return answer("speech " + n);
  });
  const { id } = m.createAndStartDebate({ ...config, studio: { quick: true, host: true, scoring: true } });
  await m.waitForCompletion(id);
  const turns = listTurnsByDebate(id);
  const grades = () => chairGrades(listTurnsByDebate(id), listCalls(id, true) as import("../../shared/credits.ts").ChairCall[]);
  expect(grades().size).toBe(5);
  m.retryTurn(id, turns[0].id);
  await m.waitForCompletion(id);
  expect(grades().size).toBe(6);
  expect(grades().get(turns[0].id)?.why).toBe("rated speech 7");
  expect(grades().get(turns[1].id)?.why).toBe("rated speech 2");
  m.retryTurn(id, turns[1].id);
  await m.waitForCompletion(id);
  expect(grades().get(turns[1].id)?.why).toBe("rated speech 8");
  expect(grades().get(turns[2].id)?.why).toBe("rated speech 3");
});

test("many short batches grade every pending speech with bounded chair pages", async () => {
  const { chairGrades } = await import("../../shared/credits.ts");
  const pages: number[] = [];
  const m = manager(async input => {
    if (input.systemPrompt.startsWith("Chair")) {
      pages.push(JSON.parse(input.userPrompt).pending.length);
      return chairReply(input);
    }
    return answer("stop here\nNEXT:STOP");
  });
  const { id } = m.createAndStartDebate({ ...config, studio: { quick: true, host: true, scoring: true } });
  await m.waitForCompletion(id);
  for (let i = 0; i < 6; i++) { m.resumeChat(id); await m.waitForCompletion(id); }
  m.forceSynthesize(id);
  await m.waitForCompletion(id);
  expect(pages).toEqual([12, 2]);
  expect(chairGrades(listTurnsByDebate(id), listCalls(id) as import("../../shared/credits.ts").ChairCall[]).size).toBe(14);
});

test("a subscribed cancelled chat does not lend the next retry its helper cache", async () => {
  let jobs = 0, retry = false;
  let ready!: () => void;
  const gate = new Promise<void>(r => { ready = r; });
  const m = manager(async input => {
    if (input.provider.id === "worker") return answer("result " + ++jobs);
    if (!input.userPrompt.includes("helper has already run")) return answer("HELPER:compute test\nTITLE: public");
    if (retry) return answer("recovered");
    ready();
    await new Promise<void>(r => input.signal.addEventListener("abort", () => r(), { once: true }));
    throw new Error("cancelled");
  });
  const { id } = m.createAndStartDebate({ ...config, studio: { quick: true, workerId: "worker" } });
  const close = m.subscribe(id, () => {});
  await gate;
  m.cancelDebate(id);
  retry = true;
  m.retryTurn(id, listTurnsByDebate(id)[0].id);
  await m.waitForCompletion(id);
  expect(jobs).toBe(2);
  close();
});

test("anonymous view hides identifying synthesis errors and enables anonymous model prompts", async () => {
  const messages: string[] = [];
  const m = manager(async input => {
    if (input.systemPrompt.includes("Chief Synthesizer")) throw new Error("secret-model-404");
    return answer("text");
  });
  const d = m.createAndStartDebate({ ...config, anonymousMode: false, studio: { maskIdentities: true } });
  const close = m.subscribe(d.id, event => { if (event.type === "debate_error") messages.push(String(event.message)); });
  await m.waitForCompletion(d.id);
  expect(getDebateById(d.id)?.anonymousMode).toBe(true);
  expect(messages).toHaveLength(1);
  expect(messages[0]).not.toContain("secret-model-404");
  close();
});

test("bundled identity fallbacks are distinct and anonymous view overrides known brands", async () => {
  const { iconFor } = await import("../../shared/brands.ts");
  expect(iconFor({ model: "gpt-4" }, true)).toBe("anonymous");
  expect(iconFor({ name: "Anonymous", model: "claude" })).toBe("anonymous");
  expect(iconFor({ kind: "api", baseUrl: "http://[::1]:1234" })).toBe("local");
  expect(iconFor({ presetId: "custom", baseUrl: "https://localhost.example.test" })).toBe("custom");
  expect(iconFor({ model: "../unknown.svg" })).toBe("unknown");
  expect(iconFor({ model: "qwen3", presetId: "custom" })).toBe("qwen");
  for (const id of ["anonymous", "unknown", "local", "custom"]) {
    expect(await Bun.file(`public/identities/${id}.svg`).text()).toContain("<svg");
  }
});

test("a partial chair response does not forfeit a remaining page or exceed the original cap", async () => {
  let pages = 0;
  const m = manager(async input => {
    if (!input.systemPrompt.startsWith("Chair")) return answer("stop here\nNEXT:STOP");
    pages++;
    const data = JSON.parse(input.userPrompt);
    data.pending = data.pending.slice(0, 6);
    return chairReply({ ...input, userPrompt: JSON.stringify(data) });
  });
  const { id } = m.createAndStartDebate({ ...config, studio: { quick: true, host: true, scoring: true } });
  await m.waitForCompletion(id);
  for (let i = 0; i < 12; i++) { m.resumeChat(id); await m.waitForCompletion(id); }
  m.forceSynthesize(id);
  await m.waitForCompletion(id);
  expect(pages).toBe(3);
});

test("retry preserves later chair snapshots but stale questions never guide new turns", async () => {
  const { agenda } = await import("../debate/studio.ts");
  let n = 0;
  const m = manager(async input => {
    if (!input.systemPrompt.startsWith("Chair")) return answer("statement");
    return answer(JSON.stringify({ question: "question " + ++n,
      points: [{ seat: "A", point: "first" }, { seat: "B", point: "second" }] }));
  });
  const { id } = m.createAndStartDebate({ ...config, maxRounds: 3, studio: { host: true } });
  await m.waitForCompletion(id);
  m.retryTurn(id, listTurnsByDebate(id)[0].id);
  await m.waitForCompletion(id);
  const reports = listCalls(id, true) as import("../../shared/credits.ts").ChairCall[];
  const snapshot = JSON.parse(reports.find(r => r.roundNumber === 3)!.result!);
  expect(snapshot.stale).toBe(true);
  expect(snapshot.points).toHaveLength(2);
  expect(agenda(id, 3, "new")).toBe("");
});

test("calls API validates debate existence/callId and enforces maskIdentities", async () => {
  const { createApp } = await import("../app.ts");
  const { getDb } = await import("../db.ts");
  const app = createApp({ skipStartupDiscovery: true, serveStatic: false });

  expect((await app.request("/api/debates/nonexistent/calls")).status).toBe(404);
  expect((await app.request("/api/debates/nonexistent/calls/1")).status).toBe(404);

  const m = manager(async () => answer("reply"));
  const { id } = m.createAndStartDebate({ ...config, studio: { maskIdentities: true, audit: true } });
  await m.waitForCompletion(id);

  // Also test invalid callId on non-masked debate
  const openDebate = m.createAndStartDebate({ ...config, studio: { audit: true } });
  await m.waitForCompletion(openDebate.id);
  expect((await app.request(`/api/debates/${openDebate.id}/calls/abc`)).status).toBe(400);

  // Ensure a call row exists for the masked debate
  getDb()
    .query("INSERT INTO studio_calls (debate_id, round_number, turn_id, kind, model, prompts, result, usage, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(id, 1, null, "seat", "secret-model", JSON.stringify({ systemPrompt: "sys", userPrompt: "usr" }), null, null, Date.now());

  const maskedListRes = await app.request(`/api/debates/${id}/calls`);
  expect(maskedListRes.status).toBe(200);
  const maskedRows = (await maskedListRes.json()) as Array<{ id: number; model: string }>;
  expect(maskedRows.length).toBeGreaterThan(0);
  expect(maskedRows.every((r) => r.model === "")).toBe(true);

  const maskedDetailRes = await app.request(`/api/debates/${id}/calls/${maskedRows[0].id}`);
  expect(maskedDetailRes.status).toBe(403);
});

test("seat continuation includes only intervening speech and retries use an earlier public snapshot", async () => {
  const calls: ModelRunInput[] = [];
  const m = manager(async input => {
    calls.push(input);
    return answer("speech-" + calls.length);
  });
  const { id } = m.createAndStartDebate({ ...config, studio: { quick: true } });
  await m.waitForCompletion(id);
  const turns = listTurnsByDebate(id);
  const next = calls[2];
  expect(next.seat?.previous).toBe(turns[0].id);
  expect(next.seat?.continuation).toContain("speech-2");
  expect(next.seat?.continuation).not.toContain("speech-1");
  expect(next.userPrompt.indexOf("Your seat")).toBeLessThan(next.userPrompt.indexOf(config.topic));
  expect(next.userPrompt).toContain("speech-1");
  m.retryTurn(id, turns[1].id);
  await m.waitForCompletion(id);
  const retry = calls.at(-1)!;
  expect(retry.seat).toBeUndefined();
  expect(retry.userPrompt).toContain("speech-1");
  expect(retry.userPrompt).not.toContain("speech-3");
});

test("audit records the actual warm prompt and restores the snapshot on fallback", async () => {
  const pool = new SeatSessions();
  const sent: string[] = [];
  const m = manager(input => pool.run(input, async (request, session) => {
    if (session?.threadId && sent.length === 3) throw new SessionLost("lost");
    if (session) session.threadId = "saved";
    sent.push(request.userPrompt);
    return answer("speech-" + sent.length);
  }));
  try {
    const { id } = m.createAndStartDebate({ ...config, studio: { quick: true, audit: true } });
    await m.waitForCompletion(id);
    const rows = listCalls(id) as { kind: string; prompts: string }[];
    expect(sent[2]).not.toContain(config.topic);
    expect(sent[3]).toContain(config.topic);
    expect(rows.filter(r => r.kind === "seat").map(r => JSON.parse(r.prompts).userPrompt)).toEqual(sent);
  } finally { pool.clear(); }
});

test("quick groups can opt into seat effort while existing chats keep auto-low", async () => {
  for (const useSeatEffort of [false, true]) {
    const m = manager(async () => answer("ok"));
    const debate = m.createAndStartDebate({
      ...config,
      participants: participants.map(p => ({ ...p, reasoningEffort: "high" as const })),
      studio: { quick: true, useSeatEffort },
    });
    await m.waitForCompletion(debate.id);
    expect(debate.participants[0].reasoningEffort).toBe(useSeatEffort ? "high" : "low");
  }
});

test("ten parallel CLI seats resume with bounded peer text and keep full originals", async () => {
  const pool = new SeatSessions();
  const requests: ModelRunInput[] = [];
  const body = "文".repeat(5000);
  const m = manager(input => pool.run(input, async (request, session) => {
    if (session) session.threadId = request.model;
    if (request.seat) requests.push(request);
    return answer(request.model + body);
  }));
  try {
    const { id } = m.createAndStartDebate({ ...config,
      participants: Array.from({ length: 10 }, (_, i) => ({ providerId: "worker", model: "speaker-" + i })),
      studio: { scoring: true },
    });
    await m.waitForCompletion(id);
    expect(requests).toHaveLength(20);
    for (const req of requests.slice(10)) {
      expect(req.userPrompt).toContain("Previous Round Peer Arguments (Round 1)");
      expect(req.userPrompt.split("[… compacted …]")).toHaveLength(10);
      expect(req.userPrompt).not.toContain(req.model + "文");
      expect(req.userPrompt.match(/文/g)!.length).toBeLessThanOrEqual(16000);
    }
    expect(listTurnsByDebate(id)[0].content).toContain(body);
  } finally { pool.clear(); }
});

test("API and CLI seats can write separate Markdown notes without a helper or extra filesystem access", async () => {
  createProject({ id: "p", name: "Research" });
  const m = manager(async input => {
    if (input.userPrompt.includes("No further tool requests.")) {
      expect(input.userPrompt).toContain("Source notes");
      return answer("Published answer");
    }
    if (!input.seat) return answer("Summary");
    expect(input.systemPrompt).toContain("HELPER:markdown");
    const text = "HELPER:markdown Research\n## Source notes\nSupporting evidence";
    input.onEvent({ type: "delta", text });
    return { ...answer(text), citations: [{ url: "https://example.org", title: "Reference" }] };
  });
  const { id } = m.createAndStartDebate({ ...config, projectId: "p", participants: [
    { providerId: "a", model: "api-model" }, { providerId: "worker", model: "cli-model" },
  ] });
  await m.waitForCompletion(id);
  const files = listProjectFiles("p");
  const notes = files.filter(f => f.note);
  expect(notes).toHaveLength(4);
  expect(new Set(notes.map(f => f.folder)).size).toBe(2);
  for (const file of notes) {
    const note = readProjectFile("p", file.id, true)!;
    expect(note).toContain("Source notes");
    expect(note).toContain("https://example.org");
    expect(note).not.toContain("credential-sentinel");
    expect(readProjectFile("other", file.id, true)).toBeNull();
    const reply = readProjectFile("p", file.id, false)!;
    expect(reply).toContain("Published answer");
    expect(reply).not.toContain("Source notes");
  }
  expect(priorNotes("p", id, "a", "api-model")).toHaveLength(0);
  expect(priorNotes("p", "later", "a", "api-model")).toHaveLength(2);
  expect(priorNotes("p", "later", "worker", "api-model")).toHaveLength(0);
  expect(priorNotes("p", "later", "a", "other")).toHaveLength(0);
  expect(priorNotes("other", "later", "a", "api-model")).toHaveLength(0);
  const { createApp } = await import("../app.ts");
  const app = createApp({ skipStartupDiscovery: true, serveStatic: false });
  const path = "/api/projects/p/files";
  const response = await app.request(path);
  expect(await response.json()).toEqual({ files });
  const url = path + "/" + notes[0].id + "?note=1";
  expect(await (await app.request(url)).text()).toContain("Source notes");
  expect((await app.request(url.replace("/p/", "/other/"))).status).toBe(404);
  let retrieved = 0;
  const reader = manager(async input => {
    if (input.model === "api-model" && input.seat) {
      if (input.userPrompt.includes("The helper has already run")) {
        if (input.userPrompt.includes("Source notes")) retrieved++;
      } else if (input.userPrompt.includes("N1")) return answer("HELPER:history N1");
    }
    return answer("ok");
  });
  const later = reader.createAndStartDebate({ ...config, projectId: "p", participants: [
    { providerId: "a", model: "api-model" }, participants[1],
  ] });
  await reader.waitForCompletion(later.id);
  expect(retrieved).toBe(2);
  deleteDebate(later.id);
  updateTurn(notes[0].id, { status: "streaming" });
  updateTurn(notes[0].id, { status: "done", content: "Retry" });
  expect(readProjectFile("p", notes[0].id, true)).toBeNull();
  deleteDebate(id);
  expect(listProjectFiles("p")).toHaveLength(0);
});

test("project files respect memory opt-out, masked seats and public content boundaries", async () => {
  createProject({ id: "p", name: "Research" });
  for (const useProjectMemory of [false, true]) {
    const offered: boolean[] = [];
    const m = manager(async input => {
      if (input.seat) offered.push(input.systemPrompt.includes("HELPER:markdown"));
      return answer("Public\n```stance\n{\"status\":\"agree\",\"summary\":\"internal-only\"}\n```");
    });
    const { id } = m.createAndStartDebate({ ...config, useProjectMemory, projectId: "p",
      participants: participants.map(p => ({ ...p, model: "secret-model" })), studio: { maskIdentities: true } });
    await m.waitForCompletion(id);
    expect(offered.length).toBeGreaterThan(0);
    expect(offered.every(v => v === useProjectMemory)).toBe(true);
    const files = listProjectFiles("p");
    expect(files.length > 0).toBe(useProjectMemory);
    expect(JSON.stringify(files)).not.toContain("secret-model");
    for (const file of files.filter(f => f.title.includes("R2"))) {
      const md = readProjectFile("p", file.id, false)!;
      expect(md).not.toContain("internal-only");
      expect(md).not.toContain("secret-model");
    }
  }
});
