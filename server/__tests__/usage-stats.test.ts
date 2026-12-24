import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createApp } from "../app.ts";
import { DEFAULT_SETTINGS, getDebateById, listTurnsByDebate, setDbForTesting, upsertProvider } from "../db.ts";
import { DebateManager } from "../debate/engine.ts";
import { runOpenAIChat } from "../providers/adapters/openai-chat.ts";
import { runOpenAIResponses } from "../providers/adapters/openai-responses.ts";
import { runAnthropic } from "../providers/adapters/anthropic.ts";
import { runGemini } from "../providers/adapters/gemini.ts";
import type { ModelRunInput, ProviderRecord } from "../types.ts";

let mockServer: ReturnType<typeof Bun.serve> | null = null;
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  mockServer?.stop(true);
  mockServer = null;
});

function makeProvider(overrides: Partial<ProviderRecord>): ProviderRecord {
  const now = Date.now();
  return {
    id: "p-usage",
    name: "Usage Provider",
    kind: "api",
    protocol: "openai-chat",
    presetId: null,
    baseUrl: "https://example.test/v1",
    apiKey: "sk-test",
    searchMode: "off",
    enabled: true,
    models: ["m1"],
    defaultModel: "m1",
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
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

describe("Adapter usage, cache & API call tracking", () => {
  test("openai-chat sums usage across tool loop steps and sends stream_options", async () => {
    let callCount = 0;
    const bodies: Array<Record<string, unknown>> = [];
    mockServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        callCount++;
        const payload = (await req.json()) as Record<string, unknown>;
        bodies.push(payload);
        if (callCount === 1) {
          return makeSseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"fetch_webpage","arguments":"{\\"url\\":\\"http://127.0.0.1:1/x\\"}"}}]}}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
            'data: {"choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":50,"total_tokens":1050,"prompt_tokens_details":{"cached_tokens":400}}}\n\n',
            "data: [DONE]\n\n",
          ]);
        }
        return makeSseResponse([
          'data: {"choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}]}\n\n',
          'data: {"choices":[],"usage":{"prompt_tokens":1200,"completion_tokens":80,"total_tokens":1280,"prompt_tokens_details":{"cached_tokens":600},"completion_tokens_details":{"reasoning_tokens":20}}}\n\n',
          "data: [DONE]\n\n",
        ]);
      },
    });

    const res = await runOpenAIChat({
      provider: makeProvider({
        baseUrl: `http://127.0.0.1:${mockServer.port}/v1`,
        searchMode: "local",
      }),
      model: "gpt-test",
      systemPrompt: "sys",
      userPrompt: "hi",
      searchMode: "local",
      searchSettings: DEFAULT_SETTINGS.search,
      signal: new AbortController().signal,
      onEvent: () => {},
    });

    expect(bodies[0].stream_options).toEqual({ include_usage: true });
    expect(res.usage).toEqual({
      apiCalls: 2,
      inputTokens: 2200,
      outputTokens: 130,
      totalTokens: 2330,
      cachedInputTokens: 1000,
      reasoningTokens: 20,
    });
  });

  test("openai-chat silently retries without stream_options on HTTP 400", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    let callCount = 0;
    globalThis.fetch = (async (_url, init) => {
      callCount++;
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      if (callCount === 1) {
        return new Response('{"error":"Unknown parameter: stream_options"}', { status: 400 });
      }
      return makeSseResponse([
        'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
        "data: [DONE]\n\n",
      ]);
    }) as typeof fetch;

    const notices: string[] = [];
    const res = await runOpenAIChat({
      provider: makeProvider({ protocol: "openai-chat" }),
      model: "compat",
      systemPrompt: "",
      userPrompt: "hi",
      searchMode: "off",
      searchSettings: DEFAULT_SETTINGS.search,
      signal: new AbortController().signal,
      onEvent: (ev) => {
        if (ev.type === "notice") notices.push(ev.message);
      },
    });

    expect(callCount).toBe(2);
    expect(bodies[0].stream_options).toEqual({ include_usage: true });
    expect("stream_options" in bodies[1]).toBe(false);
    expect(notices.length).toBe(0);
    expect(res.usage).toBeUndefined();
  });

  test("openai-responses extracts input/output/cached/reasoning tokens on response.completed", async () => {
    globalThis.fetch = (async () =>
      makeSseResponse([
        'data: {"type":"response.output_text.delta","delta":"hello"}\n\n',
        'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":2000,"input_tokens_details":{"cached_tokens":1500},"output_tokens":300,"output_tokens_details":{"reasoning_tokens":120},"total_tokens":2300}}}\n\n',
      ])) as unknown as typeof fetch;

    const res = await runOpenAIResponses({
      provider: makeProvider({ protocol: "openai-responses" }),
      model: "gpt-5",
      systemPrompt: "",
      userPrompt: "hi",
      searchMode: "off",
      searchSettings: DEFAULT_SETTINGS.search,
      signal: new AbortController().signal,
      onEvent: () => {},
    });

    expect(res.usage).toEqual({
      apiCalls: 1,
      inputTokens: 2000,
      outputTokens: 300,
      totalTokens: 2300,
      cachedInputTokens: 1500,
      reasoningTokens: 120,
    });
  });

  test("anthropic sums raw input_tokens + cache_read + cache_creation", async () => {
    globalThis.fetch = (async () =>
      makeSseResponse([
        'data: {"type":"message_start","message":{"usage":{"input_tokens":100,"cache_read_input_tokens":800,"cache_creation_input_tokens":200,"output_tokens":1}}}\n\n',
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}\n\n',
        'data: {"type":"content_block_stop","index":0}\n\n',
        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":45}}\n\n',
        'data: {"type":"message_stop"}\n\n',
      ])) as unknown as typeof fetch;

    const res = await runAnthropic({
      provider: makeProvider({ protocol: "anthropic", baseUrl: "https://api.anthropic.com" }),
      model: "claude-opus-5-5",
      systemPrompt: "",
      userPrompt: "hi",
      searchMode: "off",
      searchSettings: DEFAULT_SETTINGS.search,
      signal: new AbortController().signal,
      onEvent: () => {},
    });

    expect(res.usage).toEqual({
      apiCalls: 1,
      inputTokens: 1100,
      outputTokens: 45,
      totalTokens: 1145,
      cachedInputTokens: 800,
      cacheCreationTokens: 200,
    });
  });

  test("gemini extracts usageMetadata including cached and thoughts tokens", async () => {
    globalThis.fetch = (async () =>
      makeSseResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"gem"}]}}],"usageMetadata":{"promptTokenCount":1000,"candidatesTokenCount":60,"cachedContentTokenCount":500,"thoughtsTokenCount":40,"totalTokenCount":1100}}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":" ok"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":1000,"candidatesTokenCount":80,"cachedContentTokenCount":500,"thoughtsTokenCount":40,"totalTokenCount":1120}}\n\n',
      ])) as unknown as typeof fetch;

    const res = await runGemini({
      provider: makeProvider({
        protocol: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      }),
      model: "gemini-2.5-pro",
      systemPrompt: "",
      userPrompt: "hi",
      searchMode: "off",
      searchSettings: DEFAULT_SETTINGS.search,
      signal: new AbortController().signal,
      onEvent: () => {},
    });

    expect(res.usage).toEqual({
      apiCalls: 1,
      inputTokens: 1000,
      outputTokens: 120,
      totalTokens: 1120,
      cachedInputTokens: 500,
      reasoningTokens: 40,
    });
  });
});

describe("SQLite usage_json persistence & Markdown export", () => {
  test("persists turn and synthesis usage and includes summary in /export", async () => {
    setDbForTesting(new Database(":memory:"));
    const p1 = upsertProvider(
      makeProvider({ id: "pa", name: "Claude", protocol: "claude-cli", kind: "subscription", searchMode: "auto" })
    );
    const p2 = upsertProvider(
      makeProvider({ id: "pb", name: "Codex", protocol: "codex-cli", kind: "subscription", searchMode: "auto" })
    );

    const manager = new DebateManager({
      runner: async (input: ModelRunInput) => {
        const isSynth = input.searchMode === "off";
        const text = isSynth
          ? "Final synthesis report."
          : 'Proposal.\n```stance\n{"status":"agree","agreements":["yes"],"disagreements":[],"summary":"ok"}\n```';
        return {
          text,
          toolEvents: [],
          citations: [],
          usage: isSynth
            ? { apiCalls: 1, inputTokens: 3000, outputTokens: 500, cachedInputTokens: 1500, totalTokens: 3500, costUsd: 0.01 }
            : { apiCalls: 1, inputTokens: 1000, outputTokens: 200, cachedInputTokens: 500, totalTokens: 1200, costUsd: 0.005 },
        };
      },
      providerLookup: (id) => (id === p1.id ? p1 : id === p2.id ? p2 : null),
      settingsLookup: () => ({ search: DEFAULT_SETTINGS.search }),
    });

    const debate = manager.createAndStartDebate({
      topic: "Test usage persistence",
      maxRounds: 2,
      participants: [
        { providerId: p1.id, model: "m-a" },
        { providerId: p2.id, model: "m-b" },
      ],
    });
    await manager.waitForCompletion(debate.id);

    expect(getDebateById(debate.id)?.status).toBe("consensus");
    const turns = listTurnsByDebate(debate.id);
    const modelTurns = turns.filter((t) => t.roundType !== "human");
    expect(modelTurns.length).toBe(5); // 2 opening + 2 debate + 1 synthesis
    expect(modelTurns.every((t) => t.usage && t.usage.apiCalls === 1)).toBe(true);
    const synthTurn = modelTurns.find((t) => t.roundType === "synthesis");
    expect(synthTurn?.usage?.inputTokens).toBe(3000);
    expect(synthTurn?.usage?.cachedInputTokens).toBe(1500);

    const app = createApp({ skipStartupDiscovery: true, serveStatic: false });
    const apiRes = await app.request(`/api/debates/${debate.id}`);
    expect(apiRes.status).toBe(200);
    const apiJson = (await apiRes.json()) as { debate: { turns: Array<{ usage?: { inputTokens?: number } }> } };
    expect(apiJson.debate.turns.some((t) => t.usage?.inputTokens === 3000)).toBe(true);

    const exportRes = await app.request(`/api/debates/${debate.id}/export`);
    expect(exportRes.status).toBe(200);
    const md = await exportRes.text();
    expect(md).toContain("用量统计");
    expect(md).toContain("5 次调用");
    expect(md).toContain("50.0%");
    expect(md).toContain("$0.0300");
  });
});
