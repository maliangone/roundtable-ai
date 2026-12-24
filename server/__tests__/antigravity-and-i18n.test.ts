import { describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { createApp } from "../app.ts";
import { createDebate, getDebateById, setDbForTesting, upsertProvider } from "../db.ts";
import { debateManager, DebateManager } from "../debate/engine.ts";
import {
  buildDebatePrompts,
  buildOpeningPrompts,
  buildSynthesisPrompts,
} from "../debate/prompts.ts";
import {
  buildAntigravityCliArgs,
  mapAntigravityEffort,
  parseAgyModelsOutput,
} from "../providers/adapters/antigravity-cli.ts";
import type { DebateRecord, ParticipantConfig, ProviderRecord, TurnRecord } from "../types.ts";

function makeProvider(overrides: Partial<ProviderRecord> = {}): ProviderRecord {
  const now = Date.now();
  return {
    id: "sub-antigravity-cli",
    name: "Antigravity CLI",
    kind: "subscription",
    protocol: "antigravity-cli",
    presetId: "antigravity-cli",
    baseUrl: "",
    apiKey: "",
    searchMode: "auto",
    enabled: true,
    models: ["gemini-4-neon-high"],
    defaultModel: "gemini-4-neon-high",
    extra: {},
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeEnDebate(): DebateRecord {
  const p1: ParticipantConfig = {
    id: "p1",
    providerId: "sub-claude-code",
    model: "claude-opus-5-5",
    displayName: "Claude Code",
    anonymousLabel: "Proposal A",
    color: "#2563eb",
    reasoningEffort: "high",
  };
  const p2: ParticipantConfig = {
    id: "p2",
    providerId: "sub-antigravity-cli",
    model: "gemini-4-neon-high",
    displayName: "Antigravity CLI",
    anonymousLabel: "Proposal B",
    color: "#7c3aed",
  };
  const now = Date.now();
  return {
    id: "deb-en-1",
    title: "SQLite vs LanceDB",
    topic: "Should a local Windows KB use SQLite+sqlite-vec or LanceDB?",
    context: "Single user, 50k docs, no Docker.",
    status: "consensus",
    maxRounds: 3,
    currentRound: 2,
    anonymousMode: true,
    searchMode: "auto",
    language: "en",
    projectId: null,
    useProjectMemory: false,
    synthesizer: p1,
    participants: [p1, p2],
    synthesisContent: "Use SQLite + sqlite-vec for simplicity and Windows portability.",
    synthesisSources: [],
    createdAt: now,
    updatedAt: now,
  };
}

describe("Antigravity CLI model parsing & args", () => {
  it("parseAgyModelsOutput groups effort variants and preserves fixed-budget models", () => {
    const sample = [
      "Fetching available models...",
      "gemini-4-neon-high\tGemini Neon (High)",
      "gemini-4-neon-xhigh\tGemini Neon (XHigh)",
      "gemini-4-neon-medium\tGemini Neon (Medium)",
      "gemini-4-neon-low\tGemini Neon (Low)",
      "gemini-pro-orchestrator-neon\tOrchestrator (Neon)",
      "gemini-pro-orchestrator\tOrchestrator (Carbon)",
      "claude-opus-5-5-low\tClaude Opus 5.5 (Low)",
      "claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)",
      "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
    ].join("\n");

    const parsed = parseAgyModelsOutput(sample);
    expect(parsed.models).toEqual([
      "gemini-4-neon",
      "gemini-pro-orchestrator-neon",
      "gemini-pro-orchestrator",
      "claude-opus-5-5",
    ]);
    expect(parsed.defaultModel).toBe("gemini-4-neon");
    expect(parsed.modelReasoningLevels["gemini-4-neon"]).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    expect(parsed.modelReasoningLevels["claude-opus-5-5"]).toEqual([
      "low",
      "medium",
      "high",
    ]);
    // Fixed-budget Orchestrator models explicitly carry []
    expect(parsed.modelReasoningLevels["gemini-pro-orchestrator-neon"]).toEqual([]);
    expect(parsed.modelReasoningLevels["gemini-pro-orchestrator"]).toEqual([]);
    expect(parsed.reasoningLevels).toEqual(["low", "medium", "high", "xhigh"]);
  });

  it("buildAntigravityCliArgs resolves effort suffix cleanly and omits --effort for fixed-budget models", () => {
    const provider = makeProvider({
      extra: {
        modelReasoningLevels: {
          "gemini-4-neon": ["low", "medium", "high", "xhigh"],
          "gemini-pro-orchestrator-neon": [],
        },
      },
    });

    expect(mapAntigravityEffort("max", ["low", "medium", "high", "xhigh"])).toBe("xhigh");
    expect(mapAntigravityEffort("high", [])).toBeNull();

    const argsMax = buildAntigravityCliArgs({
      provider,
      model: "gemini-4-neon",
      reasoningEffort: "max",
    });
    expect(argsMax).toContain("--input-format");
    expect(argsMax).toContain("stream-json");
    expect(argsMax).toContain("--output-format");
    expect(argsMax).toContain("--model");
    expect(argsMax[argsMax.indexOf("--model") + 1]).toBe("gemini-4-neon-xhigh");
    expect(argsMax).not.toContain("--effort");

    const argsLow = buildAntigravityCliArgs({
      provider,
      model: "gemini-4-neon",
      reasoningEffort: "low",
    });
    expect(argsLow[argsLow.indexOf("--model") + 1]).toBe("gemini-4-neon-low");
    expect(argsLow).not.toContain("--effort");

    const argsDefault = buildAntigravityCliArgs({
      provider,
      model: "gemini-4-neon",
    });
    expect(argsDefault[argsDefault.indexOf("--model") + 1]).toBe("gemini-4-neon-high");

    const argsFixed = buildAntigravityCliArgs({
      provider,
      model: "gemini-pro-orchestrator-neon",
      reasoningEffort: "high",
    });
    expect(argsFixed[argsFixed.indexOf("--model") + 1]).toBe("gemini-pro-orchestrator-neon");
    expect(argsFixed).not.toContain("--effort");
  });
});

describe("Bilingual English debate prompts & export", () => {
  it("generates English opening, debate, and synthesis prompts with JSON stance schema", () => {
    const debate = makeEnDebate();
    const opening = buildOpeningPrompts(debate, debate.participants[0]);
    expect(opening.systemPrompt).toContain("Round 1: Blind Opening");
    expect(opening.systemPrompt).toContain("Respond in clear English");
    expect(opening.userPrompt).toContain("Discussion Topic");

    const prevTurn: TurnRecord = {
      id: "t1",
      debateId: debate.id,
      roundNumber: 1,
      roundType: "opening",
      participantId: "p2",
      providerId: "sub-antigravity-cli",
      model: "gemini-4-neon-high",
      displayName: "Antigravity CLI",
      anonymousLabel: "Proposal B",
      content: "SQLite is great on Windows.",
      rawContent: "SQLite is great on Windows.",
      stance: null,
      toolEvents: [],
      citations: [],
      status: "done",
      errorMessage: null,
      durationMs: 100,
      createdAt: Date.now(),
    };

    const round2 = buildDebatePrompts(debate, debate.participants[0], [prevTurn], 2);
    expect(round2.systemPrompt).toContain("Cross-Examination & Convergence");
    expect(round2.systemPrompt).toContain("```stance");
    expect(round2.userPrompt).toContain("Previous Round Arguments");

    const synth = buildSynthesisPrompts(debate, [prevTurn], true, []);
    expect(synth.systemPrompt).toContain("Chief Synthesizer");
    expect(synth.systemPrompt).toContain("English Markdown");
    expect(synth.userPrompt).toContain("Full Debate Transcript");
  });

  it("exports English Markdown headings and accepts language=en via API", async () => {
    setDbForTesting(new Database(":memory:"));
    upsertProvider(makeProvider({ id: "p1", name: "Claude" }));
    upsertProvider(makeProvider({ id: "p2", name: "Antigravity" }));
    const app = createApp({ skipStartupDiscovery: true, serveStatic: false });

    const debate = makeEnDebate();
    createDebate({
      id: debate.id,
      title: debate.title,
      topic: debate.topic,
      context: debate.context,
      status: debate.status,
      maxRounds: debate.maxRounds,
      currentRound: debate.currentRound,
      anonymousMode: debate.anonymousMode,
      searchMode: debate.searchMode,
      language: "en",
      projectId: null,
      useProjectMemory: false,
      synthesizer: debate.synthesizer,
      participants: debate.participants,
      synthesisContent: debate.synthesisContent,
      synthesisSources: [],
    });

    const expRes = await app.request(`/api/debates/${debate.id}/export`);
    expect(expRes.status).toBe(200);
    const md = await expRes.text();
    expect(md).toContain("## Discussion Topic");
    expect(md).toContain("## Final Consensus Report");
    expect(md).toContain("## Debate Trajectory");
    expect(md).toContain("## Full Debate Transcript");
    expect(md).toContain("[Reasoning: high]");
  });
});

describe("Participant resilience & 10-seat flexibility", () => {
  it("completes debate and falls back synthesizer to working model when 2 of 3 fail", async () => {
    setDbForTesting(new Database(":memory:"));
    const pDead1 = upsertProvider(makeProvider({ id: "dead-1", name: "Dead 1" }));
    const pDead2 = upsertProvider(makeProvider({ id: "dead-2", name: "Dead 2" }));
    const pAlive = upsertProvider(makeProvider({ id: "alive-1", name: "Alive 1" }));

    const synthCalls: string[] = [];
    const manager = new DebateManager({
      runner: async (input) => {
        if (input.provider.id !== "alive-1") {
          throw new Error("unreachable provider");
        }
        if (input.systemPrompt.includes("首席综合官")) {
          synthCalls.push(input.provider.id);
          return { text: "Fallback synthesis ok.", toolEvents: [], citations: [] };
        }
        return {
          text: 'Only working response.\n```stance\n{"status":"agree","agreements":["ok"],"disagreements":[],"summary":"ok"}\n```',
          toolEvents: [],
          citations: [],
        };
      },
      providerLookup: (id) =>
        id === pDead1.id ? pDead1 : id === pDead2.id ? pDead2 : id === pAlive.id ? pAlive : null,
      settingsLookup: () => ({
        search: { backend: "ddg", tavilyApiKey: "", braveApiKey: "", exaApiKey: "", searxngUrl: "" },
      }),
    });

    const debate = manager.createAndStartDebate({
      topic: "3-pick-1 resilience",
      maxRounds: 2,
      participants: [
        { providerId: pDead1.id, model: "m-dead-1" },
        { providerId: pDead2.id, model: "m-dead-2" },
        { providerId: pAlive.id, model: "m-alive-1" },
      ],
      synthesizer: { providerId: pDead1.id, model: "m-dead-1" },
    });

    await manager.waitForCompletion(debate.id);
    const finalDebate = getDebateById(debate.id);
    // Must NOT declare fake consensus when only 1 of 3 succeeded, and must synthesize via fallback alive provider
    expect(finalDebate?.status).toBe("deadlock");
    expect(finalDebate?.synthesisContent).toContain("Fallback synthesis ok.");
    expect(synthCalls).toEqual(["alive-1"]);
  });

  it("POST /api/debates accepts up to 10 participants including same-provider seats", async () => {
    setDbForTesting(new Database(":memory:"));
    upsertProvider(makeProvider({ id: "same-prov", name: "Claude Code" }));
    const app = createApp({ skipStartupDiscovery: true, serveStatic: false });

    const participants = Array.from({ length: 10 }, (_, idx) => ({
      providerId: "same-prov",
      model: idx % 2 === 0 ? "claude-opus-5-5" : "claude-sonnet-5-5",
      roleHint: `Lens ${idx + 1}`,
    }));

    const res = await app.request("/api/debates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        topic: "10-seat same-provider debate",
        maxRounds: 2,
        participants,
      }),
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as { debate: { id: string; participants: ParticipantConfig[] } };
    debateManager.cancelDebate(json.debate.id);
    expect(json.debate.participants.length).toBe(10);
    expect(json.debate.participants[9].anonymousLabel).toBe("方案 J");
  });
});
