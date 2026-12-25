import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createApp } from "../app.ts";
import {
  DEFAULT_SETTINGS,
  createProject,
  createProjectDecision,
  deleteProvider,
  getDebateById,
  getProviderById,
  listProjectDecisions,
  setDbForTesting,
  supersedeDecisionByTitle,
  updateProviderModels,
  upsertProvider,
} from "../db.ts";
import { evaluateConsensus } from "../debate/consensus.ts";
import { DebateManager } from "../debate/engine.ts";
import { applyDebateToProjectMemory } from "../project/memory.ts";
import { runOpenAIChat } from "../providers/adapters/openai-chat.ts";
import { resolveOpenAIEndpoint } from "../providers/adapters/types.ts";
import { isBlockedHost } from "../search/fetch.ts";
import type { ModelRunner, ProviderRecord } from "../types.ts";

let mockServer: ReturnType<typeof Bun.serve> | null = null;
afterEach(() => {
  mockServer?.stop(true);
  mockServer = null;
});

describe("Codex gpt-6.3-astra review regression fixes", () => {
  beforeEach(() => {
    setDbForTesting(new Database(":memory:"));
    for (const id of ["p1", "p2", "p3"]) {
      upsertProvider({
        id,
        name: `Model ${id.toUpperCase()}`,
        kind: "api",
        protocol: "openai-chat",
        presetId: "custom",
        baseUrl: "https://api.example.com/v1",
        apiKey: "secret-key-123456",
        searchMode: "auto",
        enabled: true,
        models: [`${id}-model`],
        defaultModel: `${id}-model`,
        extra: {},
      });
    }
  });

  test("#1 cancelDebate immediately clears isRunning() and unlocks retry/interjection", async () => {
    const mockRunner: ModelRunner = async (input) => {
      await new Promise<void>((_, reject) => {
        input.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
      return { text: "", toolEvents: [], citations: [] };
    };
    const manager = new DebateManager({ runner: mockRunner, settingsLookup: () => DEFAULT_SETTINGS });
    const d = manager.createAndStartDebate({
      topic: "Cancel lock test",
      maxRounds: 3,
      participants: [
        { providerId: "p1", model: "p1-model" },
        { providerId: "p2", model: "p2-model" },
      ],
    });
    expect(manager.isRunning(d.id)).toBe(true);
    manager.cancelDebate(d.id);
    expect(manager.isRunning(d.id)).toBe(false);
    expect(getDebateById(d.id)?.status).toBe("cancelled");
    await manager.waitForCompletion(d.id);
    expect(manager.isRunning(d.id)).toBe(false);
  });

  test("#2 evaluateConsensus rejects false consensus when a participant failed or is missing", () => {
    const res = evaluateConsensus(
      [
        { status: "agree", agreements: ["A"], disagreements: [], summary: "ok" },
        { status: "agree", agreements: ["A"], disagreements: [], summary: "ok" },
      ],
      3
    );
    expect(res.reached).toBe(false);
  });

  test("#2 debate engine does not declare consensus with 2 agree + 1 failed out of 3 participants", async () => {
    const mockRunner: ModelRunner = async (input) => {
      if (input.systemPrompt.includes("首席综合官")) {
        return { text: "Summary", toolEvents: [], citations: [] };
      }
      if (input.provider.id === "p3" && input.userPrompt.includes("当前是第 2 轮")) {
        throw new Error("p3 timeout");
      }
      if (input.systemPrompt.includes("独立盲答")) {
        return { text: "opening", toolEvents: [], citations: [] };
      }
      return {
        text: `ok\n\`\`\`stance\n{"status":"agree","agreements":["x"],"disagreements":[],"summary":"x"}\n\`\`\``,
        toolEvents: [],
        citations: [],
      };
    };
    const manager = new DebateManager({ runner: mockRunner, settingsLookup: () => DEFAULT_SETTINGS });
    const d = manager.createAndStartDebate({
      topic: "Partial failure consensus test",
      maxRounds: 2,
      participants: [
        { providerId: "p1", model: "p1-model" },
        { providerId: "p2", model: "p2-model" },
        { providerId: "p3", model: "p3-model" },
      ],
    });
    await manager.waitForCompletion(d.id);
    expect(getDebateById(d.id)?.status).toBe("deadlock");
  });

  test("#3 API rejects cross-origin mutations and enforces shutdownToken", async () => {
    const app = createApp({ skipStartupDiscovery: true, serveStatic: false, shutdownToken: "tok-xyz" });

    const crossOrigin = await app.request("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example.com" },
      body: JSON.stringify({ name: "hacked" }),
    });
    expect(crossOrigin.status).toBe(403);

    const crossSite = await app.request("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" },
      body: JSON.stringify({ name: "hacked" }),
    });
    expect(crossSite.status).toBe(403);

    const unauthStop = await app.request("/api/system/shutdown", { method: "POST" });
    expect(unauthStop.status).toBe(403);
  });

  test("#4 SSRF blocks hex IPv4-mapped IPv6 and full fe80::/10 link-local range", () => {
    expect(isBlockedHost("::ffff:7f00:1")).toBe(true);
    expect(isBlockedHost("::ffff:a00:1")).toBe(true);
    expect(isBlockedHost("fe90::1")).toBe(true);
    expect(isBlockedHost("febf::1")).toBe(true);
    expect(isBlockedHost("ff02::1")).toBe(true);
    expect(isBlockedHost("2001:db8::1")).toBe(true);
    expect(isBlockedHost("::ffff:101:101")).toBe(false); // 1.1.1.1
  });

  test("#5 changing provider baseUrl origin clears stored API key unless explicitly confirmed", async () => {
    const app = createApp({ skipStartupDiscovery: true, serveStatic: false });
    const res = await app.request("/api/providers/p1", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: "https://attacker.example.net/v1", apiKey: "" }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { provider: { hasKey: boolean }; keyClearedForOriginChange: boolean };
    expect(json.provider.hasKey).toBe(false);
    expect(json.keyClearedForOriginChange).toBe(true);
    expect(getProviderById("p1")?.apiKey).toBe("");
  });

  test("#6 openai-chat rejects truncated length finish_reason", async () => {
    mockServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        const body =
          `data: ${JSON.stringify({ choices: [{ delta: { content: "cut off" } }] })}\n\n` +
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "length" }] })}\n\n` +
          `data: [DONE]\n\n`;
        return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
      },
    });
    const provider: ProviderRecord = {
      id: "trunc",
      name: "Trunc",
      kind: "api",
      protocol: "openai-chat",
      presetId: "custom",
      baseUrl: `http://127.0.0.1:${mockServer.port}/v1`,
      apiKey: "",
      searchMode: "off",
      enabled: true,
      models: ["m"],
      defaultModel: "m",
      extra: {},
      createdAt: 0,
      updatedAt: 0,
    };
    await expect(
      runOpenAIChat({
        provider,
        model: "m",
        systemPrompt: "",
        userPrompt: "hi",
        searchMode: "off",
        searchSettings: DEFAULT_SETTINGS.search,
        signal: new AbortController().signal,
        onEvent: () => {},
      })
    ).rejects.toThrow("length");
  });

  test("#7 synthesis failure marks debate status as error instead of false success", async () => {
    const mockRunner: ModelRunner = async (input) => {
      if (input.systemPrompt.includes("首席综合官")) {
        throw new Error("judge crashed");
      }
      if (input.systemPrompt.includes("独立盲答")) {
        return { text: "opening", toolEvents: [], citations: [] };
      }
      return {
        text: `ok\n\`\`\`stance\n{"status":"agree","agreements":[],"disagreements":[],"summary":"ok"}\n\`\`\``,
        toolEvents: [],
        citations: [],
      };
    };
    const manager = new DebateManager({ runner: mockRunner, settingsLookup: () => DEFAULT_SETTINGS });
    const d = manager.createAndStartDebate({
      topic: "Synthesis fail test",
      maxRounds: 2,
      participants: [
        { providerId: "p1", model: "p1-model" },
        { providerId: "p2", model: "p2-model" },
      ],
    });
    await manager.waitForCompletion(d.id);
    expect(getDebateById(d.id)?.status).toBe("error");
  });

  test("#8 retrying a turn recomputes consensus status accurately", async () => {
    let p2DisagreeOnRetry = false;
    const mockRunner: ModelRunner = async (input) => {
      if (input.systemPrompt.includes("首席综合官")) {
        return { text: "Summary", toolEvents: [], citations: [] };
      }
      if (input.systemPrompt.includes("独立盲答")) {
        return { text: "opening", toolEvents: [], citations: [] };
      }
      if (input.provider.id === "p2" && p2DisagreeOnRetry) {
        return {
          text: `nope\n\`\`\`stance\n{"status":"disagree","agreements":[],"disagreements":["New blocker"],"summary":"no"}\n\`\`\``,
          toolEvents: [],
          citations: [],
        };
      }
      return {
        text: `ok\n\`\`\`stance\n{"status":"agree","agreements":["ok"],"disagreements":[],"summary":"ok"}\n\`\`\``,
        toolEvents: [],
        citations: [],
      };
    };
    const manager = new DebateManager({ runner: mockRunner, settingsLookup: () => DEFAULT_SETTINGS });
    const d = manager.createAndStartDebate({
      topic: "Retry consensus recompute",
      maxRounds: 2,
      participants: [
        { providerId: "p1", model: "p1-model" },
        { providerId: "p2", model: "p2-model" },
      ],
    });
    await manager.waitForCompletion(d.id);
    expect(getDebateById(d.id)?.status).toBe("consensus");

    const p2R2 = manager.getTurnsSnapshot(d.id).find((t) => t.providerId === "p2" && t.roundType === "debate")!;
    p2DisagreeOnRetry = true;
    manager.retryTurn(d.id, p2R2.id);
    await manager.waitForCompletion(d.id);
    expect(getDebateById(d.id)?.status).toBe("deadlock");
  });

  test("#13 updateProviderModels never resurrects a deleted provider", () => {
    expect(deleteProvider("p1")).toBe(true);
    expect(updateProviderModels("p1", ["new-model"])).toBeNull();
    expect(getProviderById("p1")).toBeNull();
  });

  test("#14 supersedeDecisionByTitle matches only exact ID or unique exact title", () => {
    const proj = createProject({ id: "proj-sup", name: "Sup Test" });
    const auth = createProjectDecision({
      id: "dec-auth",
      projectId: proj.id,
      title: "Auth",
      decision: "Use JWT",
    });
    const backup = createProjectDecision({
      id: "dec-auth-backup",
      projectId: proj.id,
      title: "Auth backup",
      decision: "Keep daily snapshot",
    });
    const replacement = createProjectDecision({
      id: "dec-new",
      projectId: proj.id,
      title: "Session Auth",
      decision: "Use cookie sessions",
    });

    const count = supersedeDecisionByTitle(proj.id, "Auth", replacement.id);
    expect(count).toBe(1);
    const list = listProjectDecisions(proj.id);
    expect(list.find((d) => d.id === auth.id)?.status).toBe("superseded");
    expect(list.find((d) => d.id === backup.id)?.status).toBe("active"); // NOT falsely superseded!
  });

  test("#15 regenerated synthesis updates existing auto-generated decision with same title", () => {
    const proj = createProject({ id: "proj-regen", name: "Regen Test" });
    const debate = {
      id: "deb-regen",
      title: "t",
      topic: "t",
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
      createdAt: 0,
      updatedAt: 0,
    };

    applyDebateToProjectMemory(debate, [], [
      { title: "DB Choice", decision: "Use JSON", rationale: "fast", status: "active" },
    ]);
    applyDebateToProjectMemory(debate, [], [
      { title: "DB Choice", decision: "Use SQLite WAL", rationale: "safe", status: "active" },
    ]);

    const list = listProjectDecisions(proj.id);
    expect(list.length).toBe(1);
    expect(list[0].decision).toBe("Use SQLite WAL");
    expect(list[0].rationale).toBe("safe");
  });

  test("#18 resolveOpenAIEndpoint strips /responses before building /chat/completions", () => {
    expect(
      resolveOpenAIEndpoint("https://api.example.com/v1/responses", "/chat/completions")
    ).toBe("https://api.example.com/v1/chat/completions");
    expect(
      resolveOpenAIEndpoint("https://api.example.com/v1/chat/completions", "/responses")
    ).toBe("https://api.example.com/v1/responses");
  });
});
