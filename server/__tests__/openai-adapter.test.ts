import { afterEach, describe, expect, test } from "bun:test";
import { runOpenAIChat } from "../providers/adapters/openai-chat.ts";
import { DEFAULT_SETTINGS } from "../db.ts";
import type { AdapterEvent, ProviderRecord } from "../types.ts";

let mockServer: ReturnType<typeof Bun.serve> | null = null;

afterEach(() => {
  mockServer?.stop(true);
  mockServer = null;
});

function sseResponse(events: unknown[]): Response {
  const body =
    events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + `data: [DONE]\n\n`;
  return new Response(body, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

describe("runOpenAIChat adapter", () => {
  test("streams SSE deltas and executes local tool call fallback loop", async () => {
    let callCount = 0;
    mockServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        callCount++;
        const payload = (await req.json()) as { tools?: unknown[]; messages: Array<{ role: string }> };
        if (callCount === 1) {
          expect(Array.isArray(payload.tools)).toBe(true);
          // Ask the adapter to invoke fetch_webpage on blocked localhost to verify loop returns tool error cleanly
          return sseResponse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_1",
                        function: { name: "fetch_webpage", arguments: '{"url":"http://127.0.0.1:1/secret"}' },
                      },
                    ],
                  },
                },
              ],
            },
            { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
          ]);
        }
        // Second round must include the tool result message
        expect(payload.messages.some((m) => m.role === "tool")).toBe(true);
        return sseResponse([
          { choices: [{ delta: { content: "Final " } }] },
          { choices: [{ delta: { content: "answer." }, finish_reason: "stop" }] },
        ]);
      },
    });

    const provider: ProviderRecord = {
      id: "mock-oai",
      name: "Mock OpenAI",
      kind: "api",
      protocol: "openai-chat",
      presetId: "custom",
      baseUrl: `http://127.0.0.1:${mockServer.port}/v1`,
      apiKey: "test-key",
      searchMode: "local",
      enabled: true,
      models: ["mock-model"],
      defaultModel: "mock-model",
      extra: {},
      createdAt: 0,
      updatedAt: 0,
    };

    const events: AdapterEvent[] = [];
    const res = await runOpenAIChat({
      provider,
      model: "mock-model",
      systemPrompt: "sys",
      userPrompt: "hi",
      searchMode: "local",
      searchSettings: DEFAULT_SETTINGS.search,
      signal: new AbortController().signal,
      onEvent: (e) => events.push(e),
    });

    expect(callCount).toBe(2);
    expect(res.text).toBe("Final answer.");
    expect(res.toolEvents.length).toBe(1);
    expect(res.toolEvents[0].name).toBe("fetch_webpage");
    expect(res.toolEvents[0].status).toBe("error"); // SSRF blocked cleanly!
  });

  test("automatically falls back without tools when upstream returns 400 rejecting tools", async () => {
    let callCount = 0;
    mockServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        callCount++;
        const payload = (await req.json()) as { tools?: unknown[] };
        if (callCount === 1) {
          expect(Array.isArray(payload.tools)).toBe(true);
          return new Response('{"error":{"message":"tools parameter is not supported"}}', {
            status: 400,
          });
        }
        expect(payload.tools).toBeUndefined();
        return sseResponse([{ choices: [{ delta: { content: "Fallback ok" }, finish_reason: "stop" }] }]);
      },
    });

    const provider: ProviderRecord = {
      id: "mock-legacy",
      name: "Legacy Model",
      kind: "api",
      protocol: "openai-chat",
      presetId: "custom",
      baseUrl: `http://127.0.0.1:${mockServer.port}/v1`,
      apiKey: "test-key",
      searchMode: "auto",
      enabled: true,
      models: ["legacy"],
      defaultModel: "legacy",
      extra: {},
      createdAt: 0,
      updatedAt: 0,
    };

    const notices: string[] = [];
    const res = await runOpenAIChat({
      provider,
      model: "legacy",
      systemPrompt: "",
      userPrompt: "hello",
      searchMode: "auto",
      searchSettings: DEFAULT_SETTINGS.search,
      signal: new AbortController().signal,
      onEvent: (e) => {
        if (e.type === "notice") notices.push(e.message);
      },
    });

    expect(callCount).toBe(2);
    expect(res.text).toBe("Fallback ok");
    expect(notices.length).toBe(1);
    expect(notices[0]).toContain("自动降级");
  });
});

test("quick chat sets a provider output limit and stops offering tools after one step", async () => {
  const payloads: Record<string, unknown>[] = [];
  mockServer = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
    payloads.push(await req.json() as Record<string, unknown>);
    if (payloads.length === 1) return sseResponse([{ choices: [{ delta: { tool_calls: [{
      index: 0, id: "t", type: "function", function: { name: "web_search", arguments: "{}" },
    }] }, finish_reason: "tool_calls" }] }]);
    return sseResponse([{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }]);
  } });
  await runOpenAIChat({
    provider: { id: "a", name: "mock", kind: "api", protocol: "openai-chat", presetId: "deepseek",
      baseUrl: `http://127.0.0.1:${mockServer.port}/v1`, apiKey: "", searchMode: "local", enabled: true,
      models: ["mock"], defaultModel: "mock", extra: {}, createdAt: 0, updatedAt: 0 },
    model: "mock", quickReply: true, systemPrompt: "sys", userPrompt: "hi", searchMode: "local",
    searchSettings: DEFAULT_SETTINGS.search, signal: new AbortController().signal, onEvent: () => {},
  });
  expect(payloads.map(p => p.max_tokens)).toEqual([640, 640]);
  expect(payloads[0].tools).toBeDefined();
  expect(payloads[1].tools).toBeUndefined();
});
