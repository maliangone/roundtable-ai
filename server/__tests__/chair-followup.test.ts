import { beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createApp } from "../app.ts";
import {
  DEFAULT_SETTINGS,
  createDebate,
  getDebateById,
  getProviderById,
  insertTurn,
  listTurnsByDebate,
  setDbForTesting,
  upsertProvider,
  updateDebate,
} from "../db.ts";
import { DebateManager } from "../debate/engine.ts";
import { parseChairDispatch } from "../debate/prompts.ts";
import { estimateCostUsd, matchModelRate } from "../../shared/pricing.ts";
import type { ModelRunner } from "../types.ts";

describe("parseChairDispatch", () => {
  test("parses valid trailing DISPATCH_DEBATE block and strips marker", () => {
    const raw =
      '我先让模型围绕 SQLite 写入并发再辩论 2 轮。\n\nDISPATCH_DEBATE: {"rounds": 2, "focus": "验证 WAL 锁冲突"}';
    const parsed = parseChairDispatch(raw);
    expect(parsed.cleanContent).toBe("我先让模型围绕 SQLite 写入并发再辩论 2 轮。");
    expect(parsed.dispatch).toEqual({ rounds: 2, focus: "验证 WAL 锁冲突" });
  });

  test("clamps rounds to 1..3 and rejects 0 or malformed JSON", () => {
    expect(parseChairDispatch('Plan\nDISPATCH_DEBATE: {"rounds": 9, "focus": "x"}').dispatch?.rounds).toBe(3);
    expect(parseChairDispatch('Plan\nDISPATCH_DEBATE: {"rounds": 0, "focus": "x"}').dispatch).toBeNull();
    const bad = parseChairDispatch("Plan\nDISPATCH_DEBATE: {broken json}");
    expect(bad.dispatch).toBeNull();
    expect(bad.cleanContent).toContain("Plan");
    expect(parseChairDispatch("Direct 1-on-1 answer without marker.").dispatch).toBeNull();
  });
});

describe("shared/pricing", () => {
  test("matches cheap and flagship models across Claude, GPT, and Gemini", () => {
    expect(matchModelRate("claude-haiku-4-5")?.input).toBe(0.8);
    expect(matchModelRate("claude-opus-5-6")?.input).toBe(15);
    expect(matchModelRate("gpt-5.6-luna")?.input).toBe(0.4);
    expect(matchModelRate("gpt-6.3-astra")?.input).toBe(2.5);
    expect(matchModelRate("gemini-helium")?.input).toBe(0.15);
    expect(matchModelRate("gemini-4-neon")?.input).toBe(1.25);
    expect(matchModelRate("totally-unknown-custom-llm")).toBeNull();
  });

  test("calculates cost accounting for cache reads and writes", () => {
    const cost = estimateCostUsd("gpt-6.3-astra", {
      inputTokens: 1_000_000,
      cachedInputTokens: 800_000,
      outputTokens: 100_000,
    });
    expect(cost).not.toBeNull();
    expect(Math.abs((cost ?? 0) - 1.7)).toBeLessThan(1e-6);
    expect(estimateCostUsd("gpt-6.3-astra", { inputTokens: 0, outputTokens: 0 })).toBeNull();
  });
});

describe("Chair follow-up flows & SSE/export endpoints", () => {
  beforeEach(() => {
    setDbForTesting(new Database(":memory:"));
    for (const id of ["p1", "p2"]) {
      upsertProvider({
        id,
        name: `Model ${id.toUpperCase()}`,
        kind: "api",
        protocol: "openai-chat",
        presetId: "custom",
        baseUrl: "https://example.com/v1",
        apiKey: "test-key",
        searchMode: "off",
        enabled: true,
        models: [`${id}-model`],
        defaultModel: `${id}-model`,
        extra: {},
      });
    }
  });

  function seedFinishedDebate() {
    const debate = createDebate({
      id: `chair-test-${Math.random().toString(36).slice(2, 8)}`,
      title: "本地知识库选型",
      topic: "本地知识库选型",
      context: "",
      status: "consensus",
      maxRounds: 2,
      currentRound: 2,
      anonymousMode: true,
      searchMode: "off",
      language: "zh",
      projectId: null,
      useProjectMemory: false,
      participants: [
        {
          id: "part-1",
          providerId: "p1",
          displayName: "Model P1",
          model: "p1-model",
          anonymousLabel: "方案 A",
          color: "#2563eb",
        },
        {
          id: "part-2",
          providerId: "p2",
          displayName: "Model P2",
          model: "p2-model",
          anonymousLabel: "方案 B",
          color: "#7c3aed",
        },
      ],
      synthesizer: {
        id: "synth-1",
        providerId: "p1",
        displayName: "Model P1",
        model: "p1-model",
        anonymousLabel: "总结官",
        color: "#059669",
      },
      synthesisContent: "## 最终方案\n采用 SQLite + WAL。",
      synthesisSources: [],
    });
    insertTurn({
      id: "turn-open-1",
      debateId: debate.id,
      roundNumber: 1,
      roundType: "opening",
      participantId: "part-1",
      providerId: "p1",
      displayName: "Model P1",
      model: "p1-model",
      anonymousLabel: "方案 A",
      content: "推荐 SQLite。",
      rawContent: "推荐 SQLite。",
      stance: null,
      toolEvents: [],
      citations: [],
      status: "done",
      errorMessage: null,
      durationMs: 120,
    });
    return debate;
  }

  test("mode=chair answers 1-on-1 without running extra rounds and keeps consensus status", async () => {
    const debate = seedFinishedDebate();
    const calls: string[] = [];
    const runner: ModelRunner = async (input) => {
      calls.push(input.systemPrompt.slice(0, 20));
      const text = "SQLite WAL 适合单机并发读，写入需串行化。";
      input.onEvent({ type: "delta", text });
      return {
        text,
        toolEvents: [],
        citations: [],
        usage: { apiCalls: 1, inputTokens: 100, outputTokens: 40, totalTokens: 140 },
      };
    };

    const mgr = new DebateManager({
      runner,
      settingsLookup: () => DEFAULT_SETTINGS,
    });
    mgr.chairFollowUp(debate.id, "WAL 有什么缺点？", "chair");
    await mgr.waitForCompletion(debate.id);

    expect(calls.length).toBe(1);
    const updated = getDebateById(debate.id)!;
    expect(updated.status).toBe("consensus");
    expect(updated.currentRound).toBe(2);

    const turns = listTurnsByDebate(debate.id);
    expect(turns.some((t) => t.roundType === "human" && t.anonymousLabel === "to_chair")).toBe(true);
    const chairTurn = turns.find((t) => t.roundType === "chair_chat");
    expect(chairTurn?.content).toBe("SQLite WAL 适合单机并发读，写入需串行化。");
    expect(chairTurn?.usage?.outputTokens).toBe(40);
  });

  test("chair history stays out of panel prompts and each new question appears once", async () => {
    const debate = seedFinishedDebate();
    const prompts: string[] = [];
    const runner: ModelRunner = async (input) => {
      prompts.push(input.userPrompt);
      return { text: prompts.length === 1 ? "private-answer" : "ok", toolEvents: [], citations: [] };
    };
    const mgr = new DebateManager({ runner, settingsLookup: () => DEFAULT_SETTINGS });
    mgr.chairFollowUp(debate.id, "private-question", "chair");
    await mgr.waitForCompletion(debate.id);
    mgr.chairFollowUp(debate.id, "second-question", "chair");
    await mgr.waitForCompletion(debate.id);
    mgr.chairFollowUp(debate.id, "public-guidance", "debate");
    await mgr.waitForCompletion(debate.id);

    expect(prompts[1]).toContain("private-answer");
    expect(prompts[1]).toContain("private-question");
    expect(prompts.length).toBe(5);
    for (const prompt of prompts.slice(2)) {
      expect(prompt).toContain("public-guidance");
      expect(prompt).not.toContain("private-question");
      expect(prompt).not.toContain("second-question");
      expect(prompt).not.toContain("private-answer");
    }
    expect(prompts[0].split("private-question").length).toBe(2);
    expect(prompts[1].split("second-question").length).toBe(2);
  });

  test("chair Q&A preserves a cancelled session", async () => {
    const debate = seedFinishedDebate();
    updateDebate(debate.id, { status: "cancelled" });
    const mgr = new DebateManager({
      runner: async () => ({ text: "ok", toolEvents: [], citations: [] }),
      settingsLookup: () => DEFAULT_SETTINGS,
    });
    mgr.chairFollowUp(debate.id, "check", "chair");
    await mgr.waitForCompletion(debate.id);
    expect(getDebateById(debate.id)?.status).toBe("cancelled");
  });

  test("disabled providers cannot receive follow-ups", () => {
    const debate = seedFinishedDebate();
    const mgr = new DebateManager({
      providerLookup: id => ({ ...getProviderById(id)!, enabled: false }),
      runner: async () => { throw new Error("unexpected model call"); },
    });
    expect(() => mgr.chairFollowUp(debate.id, "check", "chair")).toThrow("未找到可用的主持人模型");
    expect(listTurnsByDebate(debate.id).length).toBe(1);
  });

  test("chair errors report the same session status to SSE and storage", async () => {
    const debate = seedFinishedDebate();
    const mgr = new DebateManager({
      runner: async () => { throw new Error("offline"); },
      settingsLookup: () => DEFAULT_SETTINGS,
    });
    let status: unknown;
    const unsubscribe = mgr.subscribe(debate.id, event => {
      if (event.type === "debate_error") status = event.status;
    });
    mgr.chairFollowUp(debate.id, "check", "chair");
    await mgr.waitForCompletion(debate.id);
    unsubscribe();
    expect(status).toBe("consensus");
    expect(getDebateById(debate.id)?.status).toBe("consensus");
  });

  test("mode=auto dispatches extra rounds when chair returns DISPATCH_DEBATE marker", async () => {
    const debate = seedFinishedDebate();
    const runner: ModelRunner = async (input) => {
      if (input.systemPrompt.includes("主持人兼首席综合官")) {
        const text =
          '这个问题涉及新约束，我安排 2 轮交叉质询。\nDISPATCH_DEBATE: {"rounds": 2, "focus": "评估多进程写入"}';
        input.onEvent({ type: "delta", text });
        return { text, toolEvents: [], citations: [] };
      }
      if (input.systemPrompt.includes("首席综合官")) {
        const text = "## 最终方案\n升级为 Postgres。";
        input.onEvent({ type: "delta", text });
        return { text, toolEvents: [], citations: [] };
      }
      const text =
        '多进程写入建议切到 Postgres。\n\n```stance\n' +
        JSON.stringify({
          status: "partial",
          agreements: [],
          disagreements: ["写入并发"],
          summary: "仍需复核",
        }) +
        "\n```";
      input.onEvent({ type: "delta", text });
      return { text, toolEvents: [], citations: [] };
    };

    const mgr = new DebateManager({
      runner,
      settingsLookup: () => DEFAULT_SETTINGS,
    });
    mgr.chairFollowUp(debate.id, "如果改成多进程写入呢？", "auto");
    await mgr.waitForCompletion(debate.id);

    const updated = getDebateById(debate.id)!;
    expect(updated.currentRound).toBe(4);
    expect(updated.synthesisContent).toContain("Postgres");
    const turns = listTurnsByDebate(debate.id);
    const chairTurn = turns.find((t) => t.roundType === "chair_chat")!;
    expect(chairTurn.content).toContain("我安排 2 轮交叉质询");
    expect(chairTurn.content).not.toContain("DISPATCH_DEBATE");
    expect(turns.filter((t) => t.roundType === "debate").length).toBe(4);
  });

  test("mode=auto without marker stays 1-on-1 Q&A", async () => {
    const debate = seedFinishedDebate();
    let count = 0;
    const runner: ModelRunner = async (input) => {
      count += 1;
      const text = "直接回答你的疑问：单机无需引入 Redis。";
      input.onEvent({ type: "delta", text });
      return { text, toolEvents: [], citations: [] };
    };
    const mgr = new DebateManager({
      runner,
      settingsLookup: () => DEFAULT_SETTINGS,
    });
    mgr.chairFollowUp(debate.id, "需要加 Redis 吗？", "auto");
    await mgr.waitForCompletion(debate.id);
    expect(count).toBe(1);
    expect(getDebateById(debate.id)!.status).toBe("consensus");
    expect(listTurnsByDebate(debate.id).some((t) => t.roundType === "chair_chat")).toBe(true);
  });

  test("mode=debate manually runs requested number of extra rounds", async () => {
    const debate = seedFinishedDebate();
    const runner: ModelRunner = async (input) => {
      if (input.systemPrompt.includes("首席综合官")) {
        const text = "## 最终方案\n维持 SQLite。";
        input.onEvent({ type: "delta", text });
        return { text, toolEvents: [], citations: [] };
      }
      const text =
        '补充论证。\n\n```stance\n' +
        JSON.stringify({
          status: "partial",
          agreements: [],
          disagreements: ["备份"],
          summary: "继续讨论",
        }) +
        "\n```";
      input.onEvent({ type: "delta", text });
      return { text, toolEvents: [], citations: [] };
    };
    const mgr = new DebateManager({
      runner,
      settingsLookup: () => DEFAULT_SETTINGS,
    });
    mgr.chairFollowUp(debate.id, "再深入讨论备份方案", "debate", 2);
    await mgr.waitForCompletion(debate.id);
    expect(getDebateById(debate.id)!.currentRound).toBe(4);
    expect(listTurnsByDebate(debate.id).filter((t) => t.roundType === "debate").length).toBe(4);
  });

  test("HTTP stream headers disable proxy buffering, chair-chat validates input, and export includes Chair Q&A", async () => {
    const debate = seedFinishedDebate();
    insertTurn({
      id: "turn-human-chair",
      debateId: debate.id,
      roundNumber: 2,
      roundType: "human",
      participantId: null,
      providerId: null,
      displayName: "主持人",
      model: "",
      anonymousLabel: "to_chair",
      content: "WAL 上限怎么调？",
      rawContent: "WAL 上限怎么调？",
      stance: null,
      toolEvents: [],
      citations: [],
      status: "done",
      errorMessage: null,
      durationMs: 0,
    });
    insertTurn({
      id: "turn-chair-1",
      debateId: debate.id,
      roundNumber: 2,
      roundType: "chair_chat",
      participantId: null,
      providerId: "p1",
      displayName: "Model P1",
      model: "p1-model",
      anonymousLabel: "chair",
      content: "可用 PRAGMA wal_autocheckpoint=1000。",
      rawContent: "可用 PRAGMA wal_autocheckpoint=1000。",
      stance: null,
      toolEvents: [],
      citations: [],
      status: "done",
      errorMessage: null,
      durationMs: 200,
      usage: { apiCalls: 1, inputTokens: 120, outputTokens: 30, totalTokens: 150 },
    });

    const app = createApp({ skipStartupDiscovery: true, serveStatic: false });

    const ac = new AbortController();
    const streamRes = await app.request(`/api/debates/${debate.id}/stream`, { signal: ac.signal });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("Cache-Control")).toBe("no-cache, no-transform");
    expect(streamRes.headers.get("X-Accel-Buffering")).toBe("no");
    expect(streamRes.headers.get("Content-Encoding")).toBe("identity");
    ac.abort();

    const badReq = await app.request(`/api/debates/${debate.id}/chair-chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "   ", mode: "chair" }),
    });
    expect(badReq.status).toBe(400);

    const missingReq = await app.request("/api/debates/nonexistent-id/chair-chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "hi", mode: "chair" }),
    });
    expect(missingReq.status).toBe(404);

    const expRes = await app.request(`/api/debates/${debate.id}/export`);
    expect(expRes.status).toBe(200);
    const md = await expRes.text();
    expect(md).toContain("与主持人对话");
    expect(md).toContain("WAL 上限怎么调？");
    expect(md).toContain("PRAGMA wal_autocheckpoint=1000");
    expect(md).not.toContain("第 2 轮 · ");
  });
});
