import { beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  DEFAULT_SETTINGS,
  createDebate,
  getDebateById,
  insertTurn,
  listTurnsByDebate,
  recoverStaleRunningDebates,
  setDbForTesting,
  upsertProvider,
} from "../db.ts";
import { DebateManager } from "../debate/engine.ts";
import type { ModelRunner } from "../types.ts";

describe("Reliability & audit fixes", () => {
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
        searchMode: "auto",
        enabled: true,
        models: [`${id}-model`],
        defaultModel: `${id}-model`,
        extra: {},
      });
    }
  });

  test("recoverStaleRunningDebates recovers stuck running debates and streaming turns", () => {
    const d = createDebate({
      id: "stale-d1",
      title: "Stale debate",
      topic: "test",
      context: "",
      status: "running",
      maxRounds: 3,
      currentRound: 1,
      anonymousMode: true,
      searchMode: "auto",
      projectId: null,
      useProjectMemory: false,
      synthesizer: null,
      participants: [],
      synthesisContent: "",
      synthesisSources: [],
    });
    const t = insertTurn({
      id: "stale-t1",
      debateId: d.id,
      roundNumber: 1,
      roundType: "opening",
      participantId: "p1",
      providerId: "p1",
      model: "p1-model",
      displayName: "P1",
      anonymousLabel: "方案 A",
      content: "partial",
      rawContent: "partial",
      stance: null,
      toolEvents: [],
      citations: [],
      status: "streaming",
      errorMessage: null,
      durationMs: 0,
    });

    const res = recoverStaleRunningDebates();
    expect(res.debatesRecovered).toBe(1);
    expect(res.turnsRecovered).toBe(1);
    expect(getDebateById(d.id)?.status).toBe("cancelled");
    const recoveredTurn = listTurnsByDebate(d.id).find((x) => x.id === t.id)!;
    expect(recoveredTurn.status).toBe("error");
    expect(recoveredTurn.errorMessage).toContain("重启");
  });

  test("getTurnsSnapshot exposes live in-flight partial text and tool events before completion", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });

    const mockRunner: ModelRunner = async (input) => {
      if (input.systemPrompt.includes("独立盲答")) {
        input.onEvent({ type: "delta", text: "实时输出中..." });
        input.onEvent({
          type: "tool_start",
          id: "t-search-1",
          name: "web_search",
          input: "Bun sqlite",
          isNative: false,
        });
        await gate;
        return { text: "实时输出中...完成", toolEvents: [], citations: [] };
      }
      if (input.systemPrompt.includes("首席综合官")) {
        return { text: "Final", toolEvents: [], citations: [] };
      }
      return {
        text: `ok\n\`\`\`stance\n{"status":"agree","agreements":[],"disagreements":[],"summary":"ok"}\n\`\`\``,
        toolEvents: [],
        citations: [],
      };
    };

    const manager = new DebateManager({ runner: mockRunner, settingsLookup: () => DEFAULT_SETTINGS });
    const d = manager.createAndStartDebate({
      topic: "测试快照",
      maxRounds: 2,
      participants: [
        { providerId: "p1", model: "p1-model" },
        { providerId: "p2", model: "p2-model" },
      ],
    });

    await Bun.sleep(25);
    const snap = manager.getTurnsSnapshot(d.id);
    expect(snap.length).toBe(2);
    expect(snap[0].status).toBe("streaming");
    expect(snap[0].content).toBe("实时输出中...");
    expect(snap[0].toolEvents.length).toBe(1);
    expect(snap[0].toolEvents[0].input).toBe("Bun sqlite");

    release();
    await manager.waitForCompletion(d.id);
  });

  test("forceSynthesize while actively running avoids cancelled race condition", async () => {
    const mockRunner: ModelRunner = async (input) => {
      if (input.systemPrompt.includes("首席综合官")) {
        await Bun.sleep(15);
        return { text: "## 提前汇总报告", toolEvents: [], citations: [] };
      }
      // Block until aborted by forceSynthesize
      await new Promise<void>((_, reject) => {
        input.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
      return { text: "", toolEvents: [], citations: [] };
    };

    const manager = new DebateManager({ runner: mockRunner, settingsLookup: () => DEFAULT_SETTINGS });
    const d = manager.createAndStartDebate({
      topic: "竞态测试",
      maxRounds: 3,
      participants: [
        { providerId: "p1", model: "p1-model" },
        { providerId: "p2", model: "p2-model" },
      ],
    });

    await Bun.sleep(20);
    manager.forceSynthesize(d.id);
    await manager.waitForCompletion(d.id);

    const finished = getDebateById(d.id)!;
    expect(finished.status).not.toBe("cancelled");
    expect(finished.status).toBe("deadlock");
    expect(finished.synthesisContent).toContain("提前汇总报告");
  });

  test("retryTurn recovers a single failed turn in place and preserves peers", async () => {
    let failP2Once = true;
    const mockRunner: ModelRunner = async (input) => {
      if (input.systemPrompt.includes("首席综合官")) {
        return { text: "Summary", toolEvents: [], citations: [] };
      }
      if (input.provider.id === "p2" && input.systemPrompt.includes("独立盲答") && failP2Once) {
        failP2Once = false;
        throw new Error("Simulated network timeout");
      }
      if (input.systemPrompt.includes("独立盲答")) {
        return { text: `Opening ok from ${input.provider.id}`, toolEvents: [], citations: [] };
      }
      return {
        text: `Debate ok\n\`\`\`stance\n{"status":"agree","agreements":["ok"],"disagreements":[],"summary":"ok"}\n\`\`\``,
        toolEvents: [],
        citations: [],
      };
    };

    const manager = new DebateManager({ runner: mockRunner, settingsLookup: () => DEFAULT_SETTINGS });
    const d = manager.createAndStartDebate({
      topic: "单模型重试测试",
      maxRounds: 2,
      participants: [
        { providerId: "p1", model: "p1-model" },
        { providerId: "p2", model: "p2-model" },
      ],
    });
    await manager.waitForCompletion(d.id);

    const beforeTurns = listTurnsByDebate(d.id);
    const failed = beforeTurns.find((t) => t.providerId === "p2" && t.roundType === "opening")!;
    expect(failed.status).toBe("error");

    manager.retryTurn(d.id, failed.id);
    await manager.waitForCompletion(d.id);

    const afterTurns = listTurnsByDebate(d.id);
    const retried = afterTurns.find((t) => t.id === failed.id)!;
    expect(retried.status).toBe("done");
    expect(retried.content).toBe("Opening ok from p2");
    expect(afterTurns.filter((t) => t.roundType === "opening").length).toBe(2);
  });

  test("injects participant roleHint into Round 1 and Round 2 prompts", async () => {
    const seenPrompts: Record<string, string[]> = { p1: [], p2: [] };
    const mockRunner: ModelRunner = async (input) => {
      if (input.systemPrompt.includes("首席综合官")) {
        return { text: "Summary", toolEvents: [], citations: [] };
      }
      seenPrompts[input.provider.id]?.push(input.systemPrompt + input.userPrompt);
      if (input.systemPrompt.includes("独立盲答")) {
        return { text: "ok", toolEvents: [], citations: [] };
      }
      return {
        text: `ok\n\`\`\`stance\n{"status":"agree","agreements":[],"disagreements":[],"summary":"ok"}\n\`\`\``,
        toolEvents: [],
        citations: [],
      };
    };

    const manager = new DebateManager({ runner: mockRunner, settingsLookup: () => DEFAULT_SETTINGS });
    const d = manager.createAndStartDebate({
      topic: "角色视角测试",
      maxRounds: 2,
      participants: [
        { providerId: "p1", model: "p1-model", roleHint: "红队安全挑刺" },
        { providerId: "p2", model: "p2-model", roleHint: "成本与运维" },
      ],
    });
    await manager.waitForCompletion(d.id);

    expect(seenPrompts.p1[0]).toContain("红队安全挑刺");
    expect(seenPrompts.p1[1]).toContain("红队安全挑刺");
    expect(seenPrompts.p2[0]).toContain("成本与运维");
    expect(seenPrompts.p2[1]).toContain("成本与运维");
  });
});
