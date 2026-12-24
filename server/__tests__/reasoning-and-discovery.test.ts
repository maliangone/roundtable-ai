import { describe, expect, it, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../app.ts";
import { setDbForTesting, upsertProvider } from "../db.ts";
import { DebateManager } from "../debate/engine.ts";
import {
  parseClaudeLocalDiscovery,
  parseCodexModelsCache,
  sortClaudeModels,
} from "../providers/discovery.ts";
import { buildClaudeCliArgs, mapClaudeEffort } from "../providers/adapters/claude-cli.ts";
import { buildCodexCliArgs, mapCodexEffort } from "../providers/adapters/codex-cli.ts";
import { runOpenAIChat } from "../providers/adapters/openai-chat.ts";
import { runOpenAIResponses } from "../providers/adapters/openai-responses.ts";
import { runAnthropic } from "../providers/adapters/anthropic.ts";
import { runGemini } from "../providers/adapters/gemini.ts";
import type { ModelRunInput, ProviderRecord } from "../types.ts";

function makeProvider(overrides: Partial<ProviderRecord>): ProviderRecord {
  const now = Date.now();
  return {
    id: "p-test",
    name: "Test Provider",
    kind: "api",
    protocol: "openai-chat",
    presetId: null,
    baseUrl: "https://example.test/v1",
    apiKey: "sk-test",
    searchMode: "off",
    enabled: true,
    models: ["test-model"],
    defaultModel: "test-model",
    extra: {},
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeSseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

const tempDirs: string[] = [];
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("Local model discovery & sorting", () => {
  it("sortClaudeModels orders versions descending, family priority, and aliases last", () => {
    const sorted = sortClaudeModels([
      "haiku",
      "claude-opus-4-6",
      "claude-sonnet-5",
      "opus",
      "claude-fable-5-2",
      "claude-opus-5-5",
      "claude-opus-4-8",
      "claude-sonnet-5-5",
      "claude-opus-5",
      "sonnet",
      "fable",
      "claude-haiku-5-5",
    ]);
    expect(sorted).toEqual([
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
      "claude-fable-5-2",
      "claude-opus-5",
      "claude-sonnet-5",
      "claude-opus-4-8",
      "claude-opus-4-6",
      "opus",
      "sonnet",
      "fable",
      "haiku",
    ]);
  });

  it("parseClaudeLocalDiscovery reads ~/.claude.json cache and ~/.claude/settings.json", () => {
    const home = mkdtempSync(join(tmpdir(), "claude-disc-"));
    tempDirs.push(home);
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({
        additionalModelCostsCache: {
          "claude-opus-4-6": {},
          "claude-opus-5-5": {},
          "claude-sonnet-5-5": {},
          "claude-fable-5-2": {},
          "claude-3-5-sonnet": {},
        },
      }),
      "utf8"
    );
    writeFileSync(
      join(home, ".claude", "settings.json"),
      JSON.stringify({
        model: "opus",
        effortLevel: "xhigh",
        modelSettings: { "claude-haiku-5-5": { effortLevel: "high" } },
      }),
      "utf8"
    );

    const parsed = parseClaudeLocalDiscovery(home);
    expect(parsed.cacheLoaded).toBe(true);
    expect(parsed.defaultModel).toBe("claude-opus-5-5");
    expect(parsed.defaultReasoningEffort).toBe("xhigh");
    expect(parsed.models[0]).toBe("claude-opus-5-5");
    expect(parsed.models).toContain("claude-sonnet-5-5");
    expect(parsed.models).toContain("claude-fable-5-2");
    expect(parsed.models).toContain("claude-haiku-5-5");
    expect(parsed.models).not.toContain("claude-3-5-sonnet");
  });

  it("parseCodexModelsCache filters visibility=list, orders by priority, and extracts reasoning levels", () => {
    const codexHome = mkdtempSync(join(tmpdir(), "codex-disc-"));
    tempDirs.push(codexHome);
    writeFileSync(
      join(codexHome, "config.toml"),
      'model = "gpt-6.3-astra"\nmodel_reasoning_effort = "xhigh"\n',
      "utf8"
    );
    writeFileSync(
      join(codexHome, "models_cache.json"),
      JSON.stringify({
        models: [
          {
            slug: "gpt-6.2-sol",
            visibility: "list",
            priority: 2,
            supported_reasoning_levels: [
              { effort: "low" },
              { effort: "high" },
              { effort: "ultra" },
            ],
          },
          {
            slug: "hidden-internal",
            visibility: "hide",
            priority: 0,
            supported_reasoning_levels: [{ effort: "medium" }],
          },
          {
            slug: "gpt-6.3-astra",
            visibility: "list",
            priority: 1,
            supported_reasoning_levels: [
              { effort: "low" },
              { effort: "medium" },
              { effort: "high" },
              { effort: "xhigh" },
              { effort: "max" },
              { effort: "ultra" },
              { effort: "persistent" },
            ],
          },
        ],
      }),
      "utf8"
    );

    const parsed = parseCodexModelsCache(codexHome);
    expect(parsed.cacheLoaded).toBe(true);
    expect(parsed.defaultModel).toBe("gpt-6.3-astra");
    expect(parsed.defaultReasoningEffort).toBe("xhigh");
    expect(parsed.models).toEqual(["gpt-6.3-astra", "gpt-6.2-sol"]);
    expect(parsed.modelReasoningLevels["gpt-6.3-astra"]).toContain("persistent");
    expect(parsed.modelReasoningLevels["gpt-6.2-sol"]).toEqual(["low", "high", "ultra"]);
    expect(parsed.reasoningLevels).toContain("persistent");
  });
});

describe("CLI adapter reasoning flags & clamping", () => {
  it("buildClaudeCliArgs passes --effort and clamps ultra/persistent to max", () => {
    expect(mapClaudeEffort("ultra")).toBe("max");
    expect(mapClaudeEffort("persistent")).toBe("max");
    expect(mapClaudeEffort("xhigh")).toBe("xhigh");

    const args = buildClaudeCliArgs({
      model: "claude-opus-5-5",
      searchMode: "auto",
      reasoningEffort: "ultra",
    });
    expect(args).toContain("--model");
    expect(args).toContain("claude-opus-5-5");
    expect(args).toContain("--effort");
    expect(args[args.indexOf("--effort") + 1]).toBe("max");
  });

  it("buildCodexCliArgs passes -c model_reasoning_effort after exec and clamps per model", () => {
    expect(mapCodexEffort("persistent", ["low", "medium", "high", "xhigh", "max"])).toBe("max");
    expect(mapCodexEffort("high", ["low", "medium", "high", "ultra"])).toBe("high");

    const codexProvider = makeProvider({
      id: "sub-codex",
      kind: "subscription",
      protocol: "codex-cli",
      extra: {
        modelReasoningLevels: {
          "gpt-6.2-sol": ["low", "medium", "high", "xhigh", "max", "ultra"],
          "gpt-6.3-astra": ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"],
        },
      },
    });

    const argsClamped = buildCodexCliArgs({
      provider: codexProvider,
      model: "gpt-6.2-sol",
      searchMode: "auto",
      reasoningEffort: "persistent",
    });
    expect(argsClamped.indexOf("--search")).toBeLessThan(argsClamped.indexOf("exec"));
    expect(argsClamped.indexOf("-c")).toBeGreaterThan(argsClamped.indexOf("exec"));
    expect(argsClamped).toContain('model_reasoning_effort="ultra"');

    const argsExact = buildCodexCliArgs({
      provider: codexProvider,
      model: "gpt-6.3-astra",
      searchMode: "off",
      reasoningEffort: "persistent",
    });
    expect(argsExact).toContain('model_reasoning_effort="persistent"');
  });
});

describe("HTTP adapters send reasoning parameters and fall back on 400", () => {
  it("runOpenAIChat sends reasoning_effort and retries without it on 400", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const notices: string[] = [];
    let callCount = 0;

    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      callCount++;
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      if (callCount === 1) {
        return new Response('{"error":"Unknown parameter: reasoning_effort"}', { status: 400 });
      }
      return makeSseResponse([
        'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
        "data: [DONE]\n\n",
      ]);
    }) as typeof fetch;

    const res = await runOpenAIChat({
      provider: makeProvider({ protocol: "openai-chat" }),
      model: "gpt-4o",
      systemPrompt: "",
      userPrompt: "hi",
      searchMode: "off",
      searchSettings: { backend: "ddg", tavilyApiKey: "", braveApiKey: "", exaApiKey: "", searxngUrl: "" },
      reasoningEffort: "max",
      signal: new AbortController().signal,
      onEvent: (ev) => {
        if (ev.type === "notice") notices.push(ev.message);
      },
    });

    expect(res.text).toBe("ok");
    expect(bodies[0].reasoning_effort).toBe("high");
    expect("reasoning_effort" in bodies[1]).toBe(false);
    expect(notices.length).toBeGreaterThan(0);
  });

  it("runOpenAIResponses sends reasoning.effort and retries without it on 400", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    let callCount = 0;

    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      callCount++;
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      if (callCount === 1) {
        return new Response('{"error":"Unsupported parameter: reasoning"}', { status: 400 });
      }
      return makeSseResponse([
        'data: {"type":"response.output_text.delta","delta":"hello"}\n\n',
        'data: {"type":"response.completed","response":{"status":"completed"}}\n\n',
      ]);
    }) as typeof fetch;

    const res = await runOpenAIResponses({
      provider: makeProvider({ protocol: "openai-responses" }),
      model: "gpt-5.4",
      systemPrompt: "",
      userPrompt: "hi",
      searchMode: "off",
      searchSettings: { backend: "ddg", tavilyApiKey: "", braveApiKey: "", exaApiKey: "", searxngUrl: "" },
      reasoningEffort: "xhigh",
      signal: new AbortController().signal,
      onEvent: () => {},
    });

    expect(res.text).toBe("hello");
    expect(bodies[0].reasoning).toEqual({ effort: "xhigh" });
    expect("reasoning" in bodies[1]).toBe(false);
  });

  it("runAnthropic sends thinking budget, ignores thinking delta in answer, and falls back on 400", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    let callCount = 0;

    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      callCount++;
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      if (callCount === 1) {
        return makeSseResponse([
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"secret thoughts"}}\n\n',
          'data: {"type":"content_block_stop","index":0}\n\n',
          'data: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
          'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"final answer"}}\n\n',
          'data: {"type":"content_block_stop","index":1}\n\n',
          'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
          'data: {"type":"message_stop"}\n\n',
        ]);
      }
      return new Response('{"error":{"message":"thinking is not supported"}}', { status: 400 });
    }) as typeof fetch;

    const first = await runAnthropic({
      provider: makeProvider({ protocol: "anthropic", baseUrl: "https://api.anthropic.com" }),
      model: "claude-opus-5-5",
      systemPrompt: "",
      userPrompt: "hi",
      searchMode: "off",
      searchSettings: { backend: "ddg", tavilyApiKey: "", braveApiKey: "", exaApiKey: "", searxngUrl: "" },
      reasoningEffort: "high",
      signal: new AbortController().signal,
      onEvent: () => {},
    });

    expect(first.text).toBe("final answer");
    expect(bodies[0].thinking).toEqual({ type: "enabled", budget_tokens: 12000 });
    expect(bodies[0].max_tokens).toBe(16096);

    // Verify 400 fallback
    callCount = 0;
    const fallbackBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      callCount++;
      fallbackBodies.push(JSON.parse(String(init?.body ?? "{}")));
      if (callCount === 1) {
        return new Response('{"error":{"message":"thinking is not supported"}}', { status: 400 });
      }
      return makeSseResponse([
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
        'data: {"type":"content_block_stop","index":0}\n\n',
        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
        'data: {"type":"message_stop"}\n\n',
      ]);
    }) as typeof fetch;

    const second = await runAnthropic({
      provider: makeProvider({ protocol: "anthropic", baseUrl: "https://api.anthropic.com" }),
      model: "legacy-claude",
      systemPrompt: "",
      userPrompt: "hi",
      searchMode: "off",
      searchSettings: { backend: "ddg", tavilyApiKey: "", braveApiKey: "", exaApiKey: "", searxngUrl: "" },
      reasoningEffort: "low",
      signal: new AbortController().signal,
      onEvent: () => {},
    });
    expect(second.text).toBe("ok");
    expect("thinking" in fallbackBodies[1]).toBe(false);
    expect(fallbackBodies[1].max_tokens).toBe(4096);
  });

  it("runGemini sends generationConfig.thinkingConfig and falls back on 400", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    let callCount = 0;

    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      callCount++;
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      if (callCount === 1) {
        return new Response('{"error":{"message":"thinkingConfig not supported"}}', { status: 400 });
      }
      return makeSseResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"gem ok"}]},"finishReason":"STOP"}]}\n\n',
      ]);
    }) as typeof fetch;

    const res = await runGemini({
      provider: makeProvider({
        protocol: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      }),
      model: "gemini-2.5-pro",
      systemPrompt: "",
      userPrompt: "hi",
      searchMode: "off",
      searchSettings: { backend: "ddg", tavilyApiKey: "", braveApiKey: "", exaApiKey: "", searxngUrl: "" },
      reasoningEffort: "medium",
      signal: new AbortController().signal,
      onEvent: () => {},
    });

    expect(res.text).toBe("gem ok");
    expect(bodies[0].generationConfig).toEqual({ thinkingConfig: { thinkingBudget: 4096 } });
    expect("generationConfig" in bodies[1]).toBe(false);
  });
});

describe("DebateManager & HTTP API reasoningEffort propagation", () => {
  it("forwards reasoningEffort for participants and synthesizer", async () => {
    setDbForTesting(new Database(":memory:"));
    const p1 = upsertProvider(
      makeProvider({ id: "pa", name: "Claude", protocol: "claude-cli", kind: "subscription", searchMode: "auto" })
    );
    const p2 = upsertProvider(
      makeProvider({ id: "pb", name: "Codex", protocol: "codex-cli", kind: "subscription", searchMode: "auto" })
    );

    const captured: Array<{ providerId: string; model: string; effort?: string; isSynth: boolean }> = [];
    const manager = new DebateManager({
      runner: async (input: ModelRunInput) => {
        const isSynth = input.searchMode === "off";
        captured.push({
          providerId: input.provider.id,
          model: input.model,
          effort: input.reasoningEffort,
          isSynth,
        });
        const text = isSynth
          ? "Final summary."
          : 'Proposal.\n```stance\n{"status":"agree","agreements":["ok"],"disagreements":[],"summary":"ok"}\n```';
        input.onEvent({ type: "delta", text });
        return { text, toolEvents: [], citations: [] };
      },
      providerLookup: (id) => (id === p1.id ? p1 : id === p2.id ? p2 : null),
      settingsLookup: () => ({
        search: { backend: "ddg", tavilyApiKey: "", braveApiKey: "", exaApiKey: "", searxngUrl: "" },
      }),
    });

    const debate = manager.createAndStartDebate({
      topic: "Test reasoning effort",
      maxRounds: 2,
      participants: [
        { providerId: p1.id, model: "claude-opus-5-5", reasoningEffort: "max" },
        { providerId: p2.id, model: "gpt-6.3-astra", reasoningEffort: "persistent" },
      ],
      synthesizer: { providerId: p1.id, model: "claude-sonnet-5-5", reasoningEffort: "high" },
    });

    await manager.waitForCompletion(debate.id);
    expect(debate.participants[0].reasoningEffort).toBe("max");
    expect(debate.participants[1].reasoningEffort).toBe("persistent");
    expect(debate.synthesizer?.reasoningEffort).toBe("high");

    expect(captured.some((c) => !c.isSynth && c.providerId === p1.id && c.effort === "max")).toBe(true);
    expect(captured.some((c) => !c.isSynth && c.providerId === p2.id && c.effort === "persistent")).toBe(true);
    expect(captured.some((c) => c.isSynth && c.providerId === p1.id && c.effort === "high")).toBe(true);
  });

  it("inherits provider.extra.userDefaultReasoningEffort when seat omits override", async () => {
    setDbForTesting(new Database(":memory:"));
    const p1 = upsertProvider(
      makeProvider({
        id: "pa-def",
        name: "Claude",
        protocol: "claude-cli",
        kind: "subscription",
        searchMode: "auto",
        extra: { userDefaultReasoningEffort: "medium" },
      })
    );
    const p2 = upsertProvider(
      makeProvider({
        id: "pb-def",
        name: "Antigravity",
        protocol: "antigravity-cli",
        kind: "subscription",
        searchMode: "auto",
        extra: { userDefaultReasoningEffort: "low" },
      })
    );

    const captured: Array<{ providerId: string; effort?: string; isSynth: boolean }> = [];
    const manager = new DebateManager({
      runner: async (input: ModelRunInput) => {
        const isSynth = input.searchMode === "off";
        captured.push({ providerId: input.provider.id, effort: input.reasoningEffort, isSynth });
        const text = isSynth
          ? "Final summary."
          : 'Proposal.\n```stance\n{"status":"agree","agreements":["ok"],"disagreements":[],"summary":"ok"}\n```';
        return { text, toolEvents: [], citations: [] };
      },
      providerLookup: (id) => (id === p1.id ? p1 : id === p2.id ? p2 : null),
      settingsLookup: () => ({
        search: { backend: "ddg", tavilyApiKey: "", braveApiKey: "", exaApiKey: "", searxngUrl: "" },
      }),
    });

    const debate = manager.createAndStartDebate({
      topic: "Test provider default reasoning",
      maxRounds: 2,
      participants: [
        { providerId: p1.id, model: "claude-opus-5-5" }, // inherits medium
        { providerId: p2.id, model: "gemini-4-neon", reasoningEffort: "xhigh" }, // explicit override
      ],
      synthesizer: { providerId: p2.id, model: "gemini-4-hydrogen" }, // inherits p2 default low
    });

    await manager.waitForCompletion(debate.id);
    expect(debate.participants[0].reasoningEffort).toBe("medium");
    expect(debate.participants[1].reasoningEffort).toBe("xhigh");
    expect(debate.synthesizer?.reasoningEffort).toBe("low");
    expect(captured.some((c) => !c.isSynth && c.providerId === p1.id && c.effort === "medium")).toBe(true);
    expect(captured.some((c) => !c.isSynth && c.providerId === p2.id && c.effort === "xhigh")).toBe(true);
    expect(captured.some((c) => c.isSynth && c.providerId === p2.id && c.effort === "low")).toBe(true);
  });

  it("POST /api/debates validates and rejects invalid reasoningEffort", async () => {
    setDbForTesting(new Database(":memory:"));
    upsertProvider(makeProvider({ id: "p1", name: "Claude", protocol: "claude-cli", kind: "subscription" }));
    upsertProvider(makeProvider({ id: "p2", name: "Codex", protocol: "codex-cli", kind: "subscription" }));
    const app = createApp({ skipStartupDiscovery: true, serveStatic: false });

    const res = await app.request("/api/debates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        topic: "Invalid reasoning test",
        participants: [
          { providerId: "p1", model: "claude-opus-5-5", reasoningEffort: "galaxy-brain" },
          { providerId: "p2", model: "gpt-6.3-astra" },
        ],
      }),
    });
    expect(res.status).toBe(400);
  });
});
