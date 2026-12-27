import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createApp } from "../app.ts";
import { DEFAULT_SETTINGS, setDbForTesting, upsertProvider } from "../db.ts";
import { runOpenAIChat } from "../providers/adapters/openai-chat.ts";
import { roundSearch } from "../search/deepseek.ts";
import { runWebSearch } from "../search/providers.ts";
import type { ModelRunInput, ProviderRecord } from "../types.ts";
import { helperOptions, helpers } from "../../shared/helpers.ts";

const provider: ProviderRecord = {
  id: "ds", name: "DS", kind: "api", presetId: "deepseek", protocol: "openai-chat",
  baseUrl: "https://api.deepseek.com/v1", apiKey: "test-secret", enabled: true, searchMode: "auto",
  models: ["deepseek-flash"], defaultModel: "deepseek-flash", extra: {}, createdAt: 0, updatedAt: 0,
};
const settings = { ...DEFAULT_SETTINGS.search, backend: "deepseek" as const, deepseekProviderId: "ds" };
const original = globalThis.fetch;
const requests: Request[] = [];
function respond(fn: (req: Request) => Response) {
  globalThis.fetch = (async (url, init) => {
    const req = new Request(url, init);
    requests.push(req);
    return fn(req);
  }) as typeof fetch;
}
function sse(choices: unknown[]) {
  return new Response(choices.map(c => "data: " + JSON.stringify({ choices: [c] }) + "\n\n").join("") + "data: [DONE]\n\n");
}
const input: ModelRunInput = {
  provider, model: "deepseek-flash", searchMode: "auto", systemPrompt: "rules", userPrompt: "topic",
  searchSettings: settings, signal: new AbortController().signal, onEvent: () => {},
};
beforeEach(() => {
  requests.length = 0;
  setDbForTesting(new Database(":memory:"));
  upsertProvider(provider);
  respond(() => { throw new Error("Unexpected request"); });
});
afterEach(() => { globalThis.fetch = original; });

test("Flash native streaming deduplicates final calls, keeps sources and excludes private fields", async () => {
  const call = { id: "a", type: "deepseek_web_search", action: { queries: ["test"] } };
  const source = { url: "https://example.org/1", title: "Ref" };
  const done = { ...call, status: "completed", sources: [source] };
  respond(() => sse([
    { server_tool_event: { type: "call_started", call } },
    { server_tool_event: { type: "call_completed", call: done } },
    { delta: { content: "answer" } },
    { finish_reason: "stop", delta: {
      server_tool_calls: [{ reasoning_content: "private", calls: [done,
        { id: "b", type: "deepseek_read_url", signature: "private", status: "completed", page: { url: "https://example.org/2" } },
        { id: "c", type: "deepseek_web_search", status: "failed" }] }],
      annotations: [{ url_citation: source }, { url_citation: { url: "https://example.org/3" } }],
    } },
  ]));
  const result = await runOpenAIChat(input);
  expect(result.text).toBe("answer");
  expect(result.citations).toHaveLength(3);
  expect(result.toolEvents.map(e => e.status)).toEqual(["done", "done", "error"]);
  expect(JSON.stringify(result)).not.toContain("private");
  expect(requests[0].url).toBe("https://api.deepseek.com/chat/completions");
  expect(await requests[0].json()).toMatchObject({ tools: [{ type: "deepseek_web_search" }, { type: "deepseek_read_url" }] });
});

test("off, local, other models and gateways never acquire Flash native tools", async () => {
  respond(() => sse([{ delta: { content: "ok" }, finish_reason: "stop" }]));
  await runOpenAIChat({ ...input, searchMode: "off" });
  expect(await requests[0].json()).not.toHaveProperty("tools");
  for (const override of [{ searchMode: "local" as const }, { model: "deepseek-v4-pro" },
    { provider: { ...provider, baseUrl: "https://example.org/v1" } }]) {
    await runOpenAIChat({ ...input, ...override });
    expect((await requests.at(-1)!.json() as { tools: { type: string }[] }).tools[0].type).toBe("function");
  }
  await expect(runOpenAIChat({ ...input, searchMode: "native", model: "deepseek-v4-pro" })).rejects.toThrow("deepseek-flash");
  expect(requests).toHaveLength(4);
});

test("Search reuses only the pinned official key, deduplicates per round and rejects unavailable accounts", async () => {
  respond(() => Response.json({ results: [{ url: "https://example.com", snippet: "text" }, { url: "file:///tmp" }] }));
  const round = {};
  const query = (scope: object) => runWebSearch("test", roundSearch(settings, scope), 5);
  const [first] = await Promise.all([query(round), query(round)]);
  expect(requests).toHaveLength(1);
  expect(first.results).toHaveLength(1);
  expect(requests[0].headers.get("Authorization")).toBe("Bearer test-secret");
  expect(requests[0].url).toBe("https://api.deepseek.com/v1/tools/search");
  expect(await requests[0].json()).toMatchObject({ query: "test", count: 5 });
  await query({});
  expect(requests).toHaveLength(2);
  for (const patch of [{ enabled: false }, { apiKey: "" }, { baseUrl: "https://api.deepseek.com.example.org" }]) {
    upsertProvider({ ...provider, ...patch });
    await expect(query(round)).rejects.toThrow("DeepSeek");
  }
  expect(requests).toHaveLength(2);
});

test("shared search settings store a provider reference and paid helpers are opt-in", async () => {
  const app = createApp({ skipStartupDiscovery: true, serveStatic: false });
  const save = (id: string) => app.request("/api/settings", { method: "PUT",
    body: JSON.stringify({ search: { backend: "deepseek", deepseekProviderId: id } }) });
  expect((await save("missing")).status).toBe(400);
  expect((await save("ds")).status).toBe(200);
  const saved = await (await app.request("/api/settings")).text();
  expect(saved).toContain('"deepseekProviderId":"ds"');
  expect(saved).not.toContain(provider.apiKey);
  expect(helperOptions([provider])).toHaveLength(1);
  expect(helpers([provider], "auto")).toHaveLength(0);
  expect(helpers([provider], "ds")).toHaveLength(1);
});

test("two seats can share one pinned Flash search and keep its citations in project files", async () => {
  const { DebateManager } = await import("../debate/engine.ts");
  const { createProject, listTurnsByDebate } = await import("../db.ts");
  const { readProjectFile } = await import("../debate/files.ts");
  createProject({ id: "research", name: "Research" });
  for (const id of ["one", "two"]) upsertProvider({ ...provider, id, presetId: "custom", baseUrl: "https://example.org" });
  const source = "https://example.org/evidence";
  respond(() => sse([{ finish_reason: "stop", delta: { content: "evidence",
    annotations: [{ type: "url_citation", url_citation: { url: source } }] } }]));
  const manager = new DebateManager({ runner: async request => {
    if (request.provider.id === "ds") return runOpenAIChat(request);
    const delegate = request.seat && !request.seat.previous && !request.userPrompt.includes("The helper has already run");
    return { text: delegate ? "HELPER:search research question" : "reply", citations: [], toolEvents: [] };
  } });
  const debate = manager.createAndStartDebate({ topic: "Example", maxRounds: 2, projectId: "research",
    studio: { workerId: provider.id }, participants: ["one", "two"].map(providerId => ({ providerId, model: "test" })) });
  await manager.waitForCompletion(debate.id);
  expect(requests).toHaveLength(1);
  expect(await requests[0].json()).toMatchObject({ model: "deepseek-flash",
    tools: [{ type: "deepseek_web_search" }, { type: "deepseek_read_url" }] });
  const opening = listTurnsByDebate(debate.id).filter(t => t.roundType === "opening");
  expect(opening).toHaveLength(2);
  for (const t of opening) expect(readProjectFile("research", t.id, false)).toContain(source);
});

test("local tool loop uses independent search and reports its source without a second search key", async () => {
  respond(req => {
    if (req.url.endsWith("/tools/search")) return Response.json({ results: [{ url: "https://example.org/doc" }] });
    if (requests.length === 1) return sse([{ finish_reason: "tool_calls", delta: { tool_calls: [{
      index: 0, id: "t", type: "function", function: { name: "web_search", arguments: '{"query":"roundtable"}' },
    }] } }]);
    return sse([{ finish_reason: "stop", delta: { content: "answer" } }]);
  });
  const result = await runOpenAIChat({ ...input, searchMode: "local",
    provider: { ...provider, presetId: "custom", baseUrl: "https://example.org", apiKey: "different" } });
  expect(requests.map(r => r.headers.get("Authorization"))).toEqual(["Bearer different", "Bearer test-secret", "Bearer different"]);
  expect(result.citations[0].url).toBe("https://example.org/doc");
  expect(result.toolEvents[0].summary).toContain("deepseek");
});
