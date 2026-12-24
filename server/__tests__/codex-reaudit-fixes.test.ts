import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createApp } from "../app.ts";
import {
  DEFAULT_SETTINGS,
  createProject,
  createProjectDecision,
  getDebateById,
  getProviderById,
  listProjectDecisions,
  listTurnsByDebate,
  setDbForTesting,
  updateProjectDecision,
  upsertProvider,
} from "../db.ts";
import { evaluateConsensus, parseStance } from "../debate/consensus.ts";
import { DebateManager } from "../debate/engine.ts";
import { applyDebateToProjectMemory, parseMemoryUpdates } from "../project/memory.ts";
import { runAnthropic } from "../providers/adapters/anthropic.ts";
import { runGemini } from "../providers/adapters/gemini.ts";
import { runOpenAIChat } from "../providers/adapters/openai-chat.ts";
import { runOpenAIResponses } from "../providers/adapters/openai-responses.ts";
import { decodeHtmlEntities } from "../search/fetch.ts";
import type { ModelRunner, ProviderRecord } from "../types.ts";

let mockServer: ReturnType<typeof Bun.serve> | null = null;
afterEach(() => {
  mockServer?.stop(true);
  mockServer = null;
});

function makeProvider(protocol: ProviderRecord["protocol"], port: number): ProviderRecord {
  return {
    id: `mock-${protocol}`,
    name: `Mock ${protocol}`,
    kind: "api",
    protocol,
    presetId: "custom",
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: "test-key",
    searchMode: "off",
    enabled: true,
    models: ["m"],
    defaultModel: "m",
    extra: {},
    createdAt: 0,
    updatedAt: 0,
  };
}

describe("Codex second re-audit High & Medium fixes", () => {
  beforeEach(() => {
    setDbForTesting(new Database(":memory:"));
    for (const id of ["p1", "p2"]) {
      upsertProvider({
        id,
        name: `Model ${id.toUpperCase()}`,
        kind: "api",
        protocol: "openai-chat",
        presetId: "custom",
        baseUrl: "https://api.example.com/v1",
        apiKey: "secret-abc-123",
        searchMode: "auto",
        enabled: true,
        models: [`${id}-model`],
        defaultModel: `${id}-model`,
        extra: {},
      });
    }
  });

  test("High #1: cancelled execution rejecting late does NOT overwrite a retried done turn", async () => {
    let releaseLateReject!: () => void;
    const lateGate = new Promise<void>((r) => {
      releaseLateReject = r;
    });
    let attempt = 0;

    const mockRunner: ModelRunner = async (input) => {
      if (input.provider.id === "p1" && input.systemPrompt.includes("独立盲答")) {
        attempt++;
        if (attempt === 1) {
          await lateGate;
          throw new Error("late rejection from superseded run");
        }
        return { text: "Recovered answer", toolEvents: [], citations: [] };
      }
      if (input.systemPrompt.includes("独立盲答")) {
        return { text: "p2 ok", toolEvents: [], citations: [] };
      }
      if (input.systemPrompt.includes("首席综合官")) {
        return { text: "Summary", toolEvents: [], citations: [] };
      }
      return {
        text: `ok\n\`\`\`stance\n{"status":"agree","agreements":[],"disagreements":[],"summary":"ok"}\n\`\`\``,
        toolEvents: [],
        citations: [],
      };
    };

    const manager = new DebateManager({ runner: mockRunner, settingsLookup: () => DEFAULT_SETTINGS });
    const d = manager.createAndStartDebate({
      topic: "Late reject guard",
      maxRounds: 2,
      participants: [
        { providerId: "p1", model: "p1-model" },
        { providerId: "p2", model: "p2-model" },
      ],
    });
    await Bun.sleep(15);
    const p1Turn = listTurnsByDebate(d.id).find((t) => t.providerId === "p1")!;

    manager.cancelDebate(d.id);
    manager.retryTurn(d.id, p1Turn.id);
    await manager.waitForCompletion(d.id);

    // Trigger late failure from cancelled run #1
    releaseLateReject();
    await Bun.sleep(20);

    const finalTurn = listTurnsByDebate(d.id).find((t) => t.id === p1Turn.id)!;
    expect(finalTurn.status).toBe("done");
    expect(finalTurn.content).toBe("Recovered answer");
  });

  test("High #2: forceSynthesize immediately finalizes superseded streaming turns", async () => {
    let releaseSlow!: () => void;
    const slow = new Promise<void>((r) => {
      releaseSlow = r;
    });

    const mockRunner: ModelRunner = async (input) => {
      if (!input.systemPrompt.includes("首席综合官")) {
        await slow;
        return { text: "too late", toolEvents: [], citations: [] };
      }
      return { text: "Forced summary", toolEvents: [], citations: [] };
    };

    const manager = new DebateManager({ runner: mockRunner, settingsLookup: () => DEFAULT_SETTINGS });
    const d = manager.createAndStartDebate({
      topic: "Stranded streaming check",
      maxRounds: 2,
      participants: [
        { providerId: "p1", model: "p1-model" },
        { providerId: "p2", model: "p2-model" },
      ],
    });
    await Bun.sleep(15);
    manager.forceSynthesize(d.id);
    await manager.waitForCompletion(d.id);
    releaseSlow();
    await Bun.sleep(15);

    const turns = listTurnsByDebate(d.id);
    expect(turns.some((t) => t.status === "streaming")).toBe(false);
    expect(turns.find((t) => t.roundType === "synthesis")?.status).toBe("done");
  });

  test("High #3: all 4 HTTP adapters reject truncated streams missing terminal events", async () => {
    // 1. OpenAI Chat missing finish_reason and [DONE]
    mockServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "partial" } }] })}\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        }),
    });
    await expect(
      runOpenAIChat({
        provider: makeProvider("openai-chat", mockServer.port!),
        model: "m",
        systemPrompt: "",
        userPrompt: "hi",
        searchMode: "off",
        searchSettings: DEFAULT_SETTINGS.search,
        signal: new AbortController().signal,
        onEvent: () => {},
      })
    ).rejects.toThrow();
    mockServer.stop(true);

    // 2. OpenAI Responses missing response.completed
    mockServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        new Response(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: "partial" })}\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        }),
    });
    await expect(
      runOpenAIResponses({
        provider: makeProvider("openai-responses", mockServer.port!),
        model: "m",
        systemPrompt: "",
        userPrompt: "hi",
        searchMode: "off",
        searchSettings: DEFAULT_SETTINGS.search,
        signal: new AbortController().signal,
        onEvent: () => {},
      })
    ).rejects.toThrow();
    mockServer.stop(true);

    // 3. Anthropic missing message_stop
    mockServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        new Response(
          `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "partial" } })}\n\n`,
          { headers: { "Content-Type": "text/event-stream" } }
        ),
    });
    await expect(
      runAnthropic({
        provider: makeProvider("anthropic", mockServer.port!),
        model: "m",
        systemPrompt: "",
        userPrompt: "hi",
        searchMode: "off",
        searchSettings: DEFAULT_SETTINGS.search,
        signal: new AbortController().signal,
        onEvent: () => {},
      })
    ).rejects.toThrow();
    mockServer.stop(true);

    // 4. Gemini missing finishReason STOP
    mockServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        new Response(
          `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "partial" }] } }] })}\n\n`,
          { headers: { "Content-Type": "text/event-stream" } }
        ),
    });
    await expect(
      runGemini({
        provider: makeProvider("gemini", mockServer.port!),
        model: "m",
        systemPrompt: "",
        userPrompt: "hi",
        searchMode: "off",
        searchSettings: DEFAULT_SETTINGS.search,
        signal: new AbortController().signal,
        onEvent: () => {},
      })
    ).rejects.toThrow();
  });

  test("High #4: forceSynthesize after failed round 3 does NOT restore round 2 consensus", async () => {
    let failR3 = true;
    const mockRunner: ModelRunner = async (input) => {
      if (input.systemPrompt.includes("首席综合官")) {
        return { text: "Summary", toolEvents: [], citations: [] };
      }
      if (input.systemPrompt.includes("独立盲答")) {
        return { text: "opening", toolEvents: [], citations: [] };
      }
      if (input.userPrompt.includes("当前是第 3 轮") && failR3) {
        throw new Error("all failed in R3");
      }
      return {
        text: `ok\n\`\`\`stance\n{"status":"agree","agreements":[],"disagreements":[],"summary":"ok"}\n\`\`\``,
        toolEvents: [],
        citations: [],
      };
    };

    const manager = new DebateManager({ runner: mockRunner, settingsLookup: () => DEFAULT_SETTINGS });
    const d = manager.createAndStartDebate({
      topic: "Obsolete consensus guard",
      maxRounds: 2,
      participants: [
        { providerId: "p1", model: "p1-model" },
        { providerId: "p2", model: "p2-model" },
      ],
    });
    await manager.waitForCompletion(d.id);
    expect(getDebateById(d.id)?.status).toBe("consensus");

    manager.interjectAndContinue(d.id, "New constraint", 1);
    await manager.waitForCompletion(d.id);
    expect(getDebateById(d.id)?.status).toBe("error");

    manager.forceSynthesize(d.id);
    await manager.waitForCompletion(d.id);
    expect(getDebateById(d.id)?.status).toBe("deadlock");
  });

  test("High #5: regenerating older debate does NOT resurrect a superseded decision", () => {
    const proj = createProject({ id: "proj-norez", name: "No Rez" });
    const oldDec = createProjectDecision({
      id: "dec-old",
      projectId: proj.id,
      sourceDebateId: "deb-A",
      title: "Storage",
      decision: "JSON",
      status: "active",
    });
    const newDec = createProjectDecision({
      id: "dec-new",
      projectId: proj.id,
      sourceDebateId: "deb-B",
      title: "Storage v2",
      decision: "SQLite",
      status: "active",
    });
    updateProjectDecision(oldDec.id, proj.id, { status: "superseded", supersededBy: newDec.id });

    applyDebateToProjectMemory(
      {
        id: "deb-A",
        title: "A",
        topic: "A",
        context: "",
        status: "consensus",
        maxRounds: 2,
        currentRound: 2,
        anonymousMode: true,
        searchMode: "auto",
        projectId: proj.id,
        useProjectMemory: true,
        synthesizer: null,
        participants: [],
        synthesisContent: "",
        synthesisSources: [],
        createdAt: 1,
        updatedAt: 1,
      },
      [],
      [{ title: "Storage", decision: "JSON updated", rationale: "old", status: "active" }]
    );

    const refreshedOld = listProjectDecisions(proj.id).find((x) => x.id === oldDec.id)!;
    expect(refreshedOld.status).toBe("superseded");
    expect(refreshedOld.supersededBy).toBe(newDec.id);
  });

  test("High #6: clearing Anthropic baseUrl triggers effective-origin key clearing", async () => {
    upsertProvider({
      id: "anth-custom",
      name: "Anthropic Relay",
      kind: "api",
      protocol: "anthropic",
      presetId: "custom",
      baseUrl: "https://relay.example.com",
      apiKey: "sk-ant-relay-secret",
      searchMode: "auto",
      enabled: true,
      models: ["claude-sonnet-4-6"],
      defaultModel: "claude-sonnet-4-6",
      extra: {},
    });

    const app = createApp({ skipStartupDiscovery: true, serveStatic: false });
    const res = await app.request("/api/providers/anth-custom", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: "", apiKey: "" }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { keyClearedForOriginChange: boolean; provider: { hasKey: boolean } };
    expect(json.keyClearedForOriginChange).toBe(true);
    expect(json.provider.hasKey).toBe(false);
    expect(getProviderById("anth-custom")?.apiKey).toBe("");
  });

  test("Medium #1 & Low #11: stance string disagreement & mid-body quote + safe HTML entity decode", () => {
    const s1 = parseStance(`\`\`\`stance\n{"status":"agree","disagreements":"still unresolved"}\n\`\`\``).stance;
    expect(s1.disagreements).toEqual(["still unresolved"]);
    expect(evaluateConsensus([s1, s1], 2).reached).toBe(false);

    const quoted = `example\n\`\`\`stance\n{"status":"agree","disagreements":[]}\n\`\`\`\nI disagree.`;
    expect(parseStance(quoted).stance.status).toBe("unknown");

    expect(decodeHtmlEntities("bad &#99999999; and &#x110000;")).toBe("bad \uFFFD and \uFFFD");
  });

  test("3rd-pass High #3: manual watchlist edit clears provenance and resists regeneration overwrite", async () => {
    const proj = createProject({ id: "proj-man", name: "Manual Edit" });
    const app = createApp({ skipStartupDiscovery: true, serveStatic: false });

    // Debate A writes initial watchlist
    const debateA = {
      id: "deb-man-A",
      title: "A",
      topic: "A",
      context: "",
      status: "consensus" as const,
      maxRounds: 2,
      currentRound: 2,
      anonymousMode: true,
      searchMode: "auto" as const,
      projectId: proj.id,
      useProjectMemory: true,
      synthesizer: null,
      participants: [
        { id: "pa", providerId: "p1", model: "p1-model", displayName: "P1", anonymousLabel: "A", color: "#000" },
      ],
      synthesisContent: "",
      synthesisSources: [],
      createdAt: 100,
      updatedAt: 100,
    };
    const turnA = {
      id: "turn-man-A",
      debateId: debateA.id,
      roundNumber: 2,
      roundType: "debate" as const,
      participantId: "pa",
      providerId: "p1",
      model: "p1-model",
      displayName: "P1",
      anonymousLabel: "A",
      content: "ok",
      rawContent: "ok",
      stance: { status: "agree" as const, agreements: [], disagreements: [], summary: "ok", watchlist: ["old-auto"] },
      toolEvents: [],
      citations: [],
      status: "done" as const,
      errorMessage: null,
      durationMs: 10,
      createdAt: 100,
    };
    applyDebateToProjectMemory(debateA, [turnA], []);

    // User manually edits watchlist via HTTP API
    await app.request(`/api/projects/${proj.id}/notes`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerId: "p1",
        model: "p1-model",
        displayName: "P1",
        roleFocus: "My focus",
        watchlist: ["user-edited-item"],
      }),
    });

    // Re-running debate A's synthesis MUST NOT overwrite the manual edit
    applyDebateToProjectMemory(debateA, [turnA], []);
    const detail = (await (await app.request(`/api/projects/${proj.id}`)).json()).project;
    expect(detail.notes[0].watchlist).toEqual(["user-edited-item"]);
    expect(detail.notes[0].updatedFromDebateId).toBeNull();
  });

  test("3rd-pass Medium #3: interjectAndContinue with extraRounds=1 runs only 1 round", async () => {
    let roundsSeen: number[] = [];
    const mockRunner: ModelRunner = async (input) => {
      if (input.systemPrompt.includes("首席综合官")) {
        return { text: "Summary", toolEvents: [], citations: [] };
      }
      if (input.systemPrompt.includes("独立盲答")) {
        roundsSeen.push(1);
        return { text: "r1", toolEvents: [], citations: [] };
      }
      const m = input.userPrompt.match(/当前是第\s*(\d+)\s*轮/);
      const r = m ? Number(m[1]) : 0;
      roundsSeen.push(r);
      const status = r === 2 ? "agree" : "disagree";
      return {
        text: `r${r}\n\`\`\`stance\n{"status":"${status}","agreements":[],"disagreements":${status === "disagree" ? '["open"]' : "[]"},"summary":"x"}\n\`\`\``,
        toolEvents: [],
        citations: [],
      };
    };

    const manager = new DebateManager({ runner: mockRunner, settingsLookup: () => DEFAULT_SETTINGS });
    const d = manager.createAndStartDebate({
      topic: "Continuation cap test",
      maxRounds: 6,
      participants: [
        { providerId: "p1", model: "p1-model" },
        { providerId: "p2", model: "p2-model" },
      ],
    });
    await manager.waitForCompletion(d.id);
    expect(getDebateById(d.id)?.currentRound).toBe(2);

    roundsSeen = [];
    manager.interjectAndContinue(d.id, "New constraint", 1);
    await manager.waitForCompletion(d.id);
    expect(Math.max(...roundsSeen)).toBe(3); // Ran ONLY round 3, NOT rounds 4-6!
  });

  test("4th-pass High #1 & #2: malformed stance object and quoted memory_updates are rejected", () => {
    const badStance = parseStance(
      `\`\`\`stance\n{"status":"agree","disagreements":{"reason":"budget"}}\n\`\`\``
    ).stance;
    expect(badStance.status).toBe("unknown");
    expect(evaluateConsensus([badStance, { status: "agree", agreements: [], disagreements: [], summary: "ok" }], 2).reached).toBe(false);

    const quotedMem = `\`\`\`memory_updates\n{"decisions":[{"title":"B","decision":"Use B","supersedesTitle":"A"}]}\n\`\`\`\nReject B. Keep A.`;
    const parsedMem = parseMemoryUpdates(quotedMem);
    expect(parsedMem.decisions).toEqual([]);
    expect(parsedMem.cleanContent).toContain("Reject B. Keep A.");
  });

  test("4th-pass Low #2: invalid synthesize JSON returns 400 without triggering synthesis", async () => {
    const app = createApp({ skipStartupDiscovery: true, serveStatic: false });
    const bad = await app.request("/api/debates/nonexistent/synthesize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ synthesizer: { providerId: "", model: "" } }),
    });
    expect(bad.status).toBe(400);

    const badJson = await app.request("/api/debates/nonexistent/synthesize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad",
    });
    expect(badJson.status).toBe(400);
  });

  test("5th-pass High #1 & #2 + Medium #1 & #2: isManual protects decisions, malformed memory_updates rejected", async () => {
    const proj = createProject({ id: "proj-man-dec", name: "Manual Dec" });
    const app = createApp({ skipStartupDiscovery: true, serveStatic: false });

    const debateA = {
      id: "deb-A-5",
      title: "A",
      topic: "A",
      context: "",
      status: "consensus" as const,
      maxRounds: 2,
      currentRound: 2,
      anonymousMode: true,
      searchMode: "auto" as const,
      projectId: proj.id,
      useProjectMemory: true,
      synthesizer: null,
      participants: [],
      synthesisContent: "",
      synthesisSources: [],
      createdAt: 100,
      updatedAt: 100,
    };

    applyDebateToProjectMemory(debateA, [], [
      { title: "Cache", decision: "Use Redis", rationale: "fast", status: "active" },
    ]);
    const orig = listProjectDecisions(proj.id)[0];

    // User manually marks Cache as superseded via API
    await app.request(`/api/projects/${proj.id}/decisions/${orig.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "superseded" }),
    });

    // Re-running debate A MUST NOT insert a duplicate active Cache!
    applyDebateToProjectMemory(debateA, [], [
      { title: "Cache", decision: "Use Redis again", rationale: "fast", status: "active" },
    ]);
    const afterRegen = listProjectDecisions(proj.id);
    expect(afterRegen.length).toBe(1);
    expect(afterRegen[0].status).toBe("superseded");
    expect(afterRegen[0].isManual).toBe(true);

    // Debate B MUST NOT auto-supersede a manually edited decision
    const manualActive = createProjectDecision({
      id: "dec-manual-act",
      projectId: proj.id,
      title: "Auth Mode",
      decision: "Manual choice",
      status: "active",
      isManual: true,
    });
    const debateB = { ...debateA, id: "deb-B-5", createdAt: 200, updatedAt: 200 };
    applyDebateToProjectMemory(debateB, [], [
      { title: "Auth v2", decision: "Auto choice", rationale: "", status: "active", supersedesTitle: manualActive.id },
    ]);
    expect(listProjectDecisions(proj.id).find((x) => x.id === manualActive.id)?.status).toBe("active");

    // Malformed memory_updates object/invalid status rejected without coercion
    const parsedBad = parseMemoryUpdates(
      `\`\`\`memory_updates\n{"decisions":[{"title":"Storage","decision":{},"status":"superseded"}]}\n\`\`\``
    );
    expect(parsedBad.decisions).toEqual([]);
  });

  test("5th-pass Low #2: malformed test endpoints return HTTP 400", async () => {
    const app = createApp({ skipStartupDiscovery: true, serveStatic: false });
    const badSearch = await app.request("/api/search/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: 42 }),
    });
    expect(badSearch.status).toBe(400);

    const badProvTest = await app.request("/api/providers/p1/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "null",
    });
    expect(badProvTest.status).toBe(400);
  });
});
