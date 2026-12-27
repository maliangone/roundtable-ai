import { beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createApp } from "../app.ts";
import { createDebate, insertTurn, setDbForTesting } from "../db.ts";

describe("Hono HTTP API", () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    setDbForTesting(new Database(":memory:"));
    app = createApp({ skipStartupDiscovery: true, serveStatic: false });
  });

  test("discussion defaults survive unrelated settings writes and exclude audit consent", async () => {
    const discussion = { quick: true, useSeatEffort: true, host: "off", scoring: false,
      maskIdentities: true, useProjectMemory: false };
    const put = (data: unknown) => app.request("/api/settings", { method: "PUT", body: JSON.stringify(data) });
    expect((await put({ discussion: { ...discussion, audit: true }, defaultMaxRounds: 5 })).status).toBe(200);
    expect((await put({ discussion: { ...discussion, host: "invalid" } })).status).toBe(400);
    await put({ defaultSearchMode: "off" });
    const fresh = createApp({ skipStartupDiscovery: true, serveStatic: false });
    const { settings } = await (await fresh.request("/api/settings")).json() as { settings: Record<string, unknown> };
    expect(settings.discussion).toEqual(discussion);
    expect(settings.defaultMaxRounds).toBe(5);
    expect(settings.defaultSearchMode).toBe("off");
  });

  test("health and presets endpoints respond cleanly", async () => {
    const h = await app.request("/api/health");
    expect(h.status).toBe(200);
    expect((await h.json()).ok).toBe(true);

    const p = await app.request("/api/presets");
    expect(p.status).toBe(200);
    const body = (await p.json()) as { presets: Array<{ id: string }> };
    expect(body.presets.some((x) => x.id === "deepseek")).toBe(true);
    expect(body.presets.some((x) => x.id === "openai")).toBe(true);
  });

  test("provider CRUD masks apiKey, preserves on blank PUT, clears on clearApiKey", async () => {
    const createRes = await app.request("/api/providers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "My DeepSeek",
        protocol: "openai-chat",
        presetId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "sk-1234567890abcdef",
        defaultModel: "deepseek-chat",
      }),
    });
    expect(createRes.status).toBe(201);
    const rawCreate = await createRes.text();
    expect(rawCreate).not.toContain("sk-1234567890abcdef");
    const created = JSON.parse(rawCreate).provider;
    expect(created.hasKey).toBe(true);
    expect(created.keyPreview).toBe("sk-1••••cdef");

    // Blank apiKey update preserves existing key
    const updRes = await app.request(`/api/providers/${created.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Renamed DeepSeek", apiKey: "" }),
    });
    expect(updRes.status).toBe(200);
    const upd = (await updRes.json()).provider;
    expect(upd.name).toBe("Renamed DeepSeek");
    expect(upd.hasKey).toBe(true);

    // clearApiKey removes it
    const clearRes = await app.request(`/api/providers/${created.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clearApiKey: true }),
    });
    expect((await clearRes.json()).provider.hasKey).toBe(false);

    const delRes = await app.request(`/api/providers/${created.id}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
  });

  test("persists shared helper choices independently of search settings and validates effort", async () => {
    const save = (data: unknown) => app.request("/api/settings", { method: "PUT", body: JSON.stringify(data) });
    const helpers = { selection: "auto", profiles: [{ providerId: "cli", model: "mini", effort: "low" }] };
    expect((await save({ helpers })).status).toBe(200);
    await save({ search: { backend: "ddg" } });
    expect((await (await app.request("/api/settings")).json()).settings.helpers).toEqual(helpers);
    expect((await save({ helpers: { ...helpers, profiles: [{ providerId: "cli", effort: "invalid" }] } })).status).toBe(400);
  });

  test("settings endpoint masks search API keys", async () => {
    const res = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        search: { backend: "tavily", tavilyApiKey: "tvly-secret-99998888" },
      }),
    });
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain("tvly-secret-99998888");
    const json = JSON.parse(text);
    expect(json.settings.search.hasTavilyKey).toBe(true);
  });

  test("projects, decisions, deduplicated evidence, and model notes API", async () => {
    const pRes = await app.request("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Test Proj", description: "desc" }),
    });
    expect(pRes.status).toBe(201);
    const pid = (await pRes.json()).project.id;

    // Duplicate evidence URL -> stored once
    await app.request(`/api/projects/${pid}/evidence`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/doc", title: "Doc 1", foundBy: "Claude" }),
    });
    await app.request(`/api/projects/${pid}/evidence`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/doc", title: "Doc 2", foundBy: "Codex" }),
    });

    await app.request(`/api/projects/${pid}/decisions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Choice", decision: "Use SQLite", status: "active" }),
    });

    await app.request(`/api/projects/${pid}/notes`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerId: "p1",
        model: "m1",
        displayName: "M1",
        roleFocus: "Perf",
        watchlist: ["a", "b", "c", "d", "e"],
      }),
    });

    const detail = (await (await app.request(`/api/projects/${pid}`)).json()).project;
    expect(detail.evidence.length).toBe(1);
    expect(detail.decisions.length).toBe(1);
    expect(detail.notes.length).toBe(1);
    expect(detail.notes[0].watchlist.length).toBe(5);
  });

  test("history edits preserve topic and activity time, validate input and isolate deletion", async () => {
    const make = (id: string) => createDebate({
      id, title: id, topic: "Original question", context: "", status: "consensus",
      maxRounds: 2, currentRound: 2, anonymousMode: true, searchMode: "auto",
      projectId: null, useProjectMemory: false, synthesizer: null, participants: [],
      synthesisContent: "Answer", synthesisSources: [],
    });
    const first = make("first");
    make("other");
    const url = "/api/debates/first";
    const patch = (body: unknown) => app.request(url, { method: "PATCH", body: JSON.stringify(body) });
    for (const bad of [{}, { title: "  " }, { title: "x".repeat(121) }, { topic: "changed" }, { pinned: 1 }]) {
      expect((await patch(bad)).status).toBe(400);
    }
    expect((await patch({ title: "  讨论一  " })).status).toBe(200);
    expect((await patch({ pinned: true })).status).toBe(200);
    const list = async () => (await (await app.request("/api/debates")).json() as { debates: { id: string; pinned: boolean }[] }).debates;
    expect((await list())[0]).toMatchObject({ id: first.id, pinned: true, title: "讨论一", updatedAt: first.updatedAt });
    expect(await (await app.request(url)).json()).toMatchObject({
      debate: { title: "讨论一", topic: first.topic, synthesisContent: "Answer" },
    });
    expect((await patch({ pinned: false })).status).toBe(200);
    expect((await list()).find(d => d.id === first.id)?.pinned).toBe(false);
    expect((await app.request(url, { method: "DELETE" })).status).toBe(200);
    expect((await patch({ pinned: true })).status).toBe(404);
    expect((await list()).map(d => d.id)).toEqual(["other"]);
  });

  test("markdown export includes trajectory table, synthesis, and transcript", async () => {
    const d = createDebate({
      id: "exp-1",
      title: "Export Test",
      topic: "Which runtime?",
      context: "",
      status: "consensus",
      maxRounds: 2,
      currentRound: 2,
      anonymousMode: true,
      searchMode: "auto",
      projectId: null,
      useProjectMemory: false,
      synthesizer: null,
      participants: [
        { id: "pa", providerId: "p1", model: "m1", displayName: "Alpha", anonymousLabel: "方案 A", color: "#000" },
        { id: "pb", providerId: "p2", model: "m2", displayName: "Beta", anonymousLabel: "方案 B", color: "#111" },
      ],
      synthesisContent: "Use Bun.",
      synthesisSources: [{ url: "https://bun.sh", title: "Bun" }],
    });
    insertTurn({
      id: "t-1",
      debateId: d.id,
      roundNumber: 1,
      roundType: "opening",
      participantId: "pa",
      providerId: "p1",
      model: "m1",
      displayName: "Alpha",
      anonymousLabel: "方案 A",
      content: "Bun is fast.",
      rawContent: "Bun is fast.",
      stance: null,
      toolEvents: [],
      citations: [],
      status: "done",
      errorMessage: null,
      durationMs: 120,
    });
    insertTurn({
      id: "t-2",
      debateId: d.id,
      roundNumber: 2,
      roundType: "debate",
      participantId: "pa",
      providerId: "p1",
      model: "m1",
      displayName: "Alpha",
      anonymousLabel: "方案 A",
      content: "Agreed.",
      rawContent: "Agreed.",
      stance: { status: "agree", agreements: ["Bun"], disagreements: [], summary: "Bun" },
      toolEvents: [],
      citations: [],
      status: "done",
      errorMessage: null,
      durationMs: 150,
    });

    const exp = await app.request(`/api/debates/${d.id}/export`);
    expect(exp.status).toBe(200);
    const md = await exp.text();
    expect(md).toContain("## 辩论演进轨迹");
    expect(md).toContain("| 参与者 | 第 1 轮 (盲答) | 第 2 轮 (质询) |");
    expect(md).toContain("Use Bun.");
    expect(md).toContain("https://bun.sh");
  });
});
