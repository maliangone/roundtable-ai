import { beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  DEFAULT_SETTINGS,
  getDebateById,
  listTurnsByDebate,
  setDbForTesting,
  upsertProvider,
} from "../db.ts";
import { DebateManager } from "../debate/engine.ts";
import type { ModelRunner } from "../types.ts";

describe("DebateManager lifecycle", () => {
  beforeEach(() => {
    setDbForTesting(new Database(":memory:"));
    for (const id of ["p1", "p2", "p3"]) {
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

  test("runs parallel blind opening -> cross-exam -> consensus -> synthesis, then human interjection", async () => {
    const calls: Array<{ model: string; prompt: string }> = [];
    const mockRunner: ModelRunner = async (input) => {
      calls.push({ model: input.model, prompt: input.userPrompt });

      // Synthesis prompt
      if (input.systemPrompt.includes("首席综合官")) {
        const text = "## 最终方案\n采用 SQLite + WAL。\n\n### 参考来源\n- https://sqlite.org";
        input.onEvent({ type: "delta", text });
        return { text, toolEvents: [], citations: [] };
      }

      // Round 1 (blind opening): must NOT contain other participants' answers
      if (input.systemPrompt.includes("独立盲答")) {
        expect(input.userPrompt).not.toContain("方案 A");
        expect(input.userPrompt).not.toContain("方案 B");
        const text = `初始建议来自 ${input.model}，参考 https://sqlite.org`;
        input.onEvent({ type: "delta", text });
        return {
          text,
          toolEvents: [],
          citations: [{ url: "https://sqlite.org", title: "SQLite Docs", source: "local" }],
        };
      }

      // Round 2 (debate): all agree -> consensus reached!
      if (input.userPrompt.includes("当前是第 2 轮")) {
        expect(input.userPrompt).toContain("初始建议来自");
        const text =
          `经过交叉质询，我认为应该统一采用 SQLite + WAL。\n\n\`\`\`stance\n` +
          JSON.stringify({
            status: "agree",
            agreements: ["采用 SQLite + WAL"],
            disagreements: [],
            summary: "一致同意 SQLite + WAL",
          }) +
          `\n\`\`\``;
        input.onEvent({ type: "delta", text });
        return { text, toolEvents: [], citations: [] };
      }

      // Round 3 (after human interjection): verify human guidance was injected
      expect(input.userPrompt).toContain("需要支持全文检索");
      const text =
        `收到主持人约束，加入 FTS5 全文检索！\n\n\`\`\`stance\n` +
        JSON.stringify({
          status: "agree",
          agreements: ["SQLite + WAL + FTS5"],
          disagreements: [],
          summary: "SQLite + WAL + FTS5",
        }) +
        `\n\`\`\``;
      input.onEvent({ type: "delta", text });
      return { text, toolEvents: [], citations: [] };
    };

    const manager = new DebateManager({
      runner: mockRunner,
      settingsLookup: () => DEFAULT_SETTINGS,
    });

    const debate = manager.createAndStartDebate({
      topic: "本地数据库选型",
      maxRounds: 4,
      anonymousMode: true,
      searchMode: "auto",
      participants: [
        { providerId: "p1", model: "p1-model" },
        { providerId: "p2", model: "p2-model" },
        { providerId: "p3", model: "p3-model" },
      ],
    });

    await manager.waitForCompletion(debate.id);

    const finished = getDebateById(debate.id)!;
    expect(finished.status).toBe("consensus");
    expect(finished.currentRound).toBe(2); // stopped early on consensus!
    expect(finished.synthesisContent).toContain("采用 SQLite + WAL");
    expect(finished.synthesisSources.length).toBe(1);

    const turns = listTurnsByDebate(debate.id);
    expect(turns.filter((t) => t.roundType === "opening").length).toBe(3);
    expect(turns.filter((t) => t.roundType === "debate").length).toBe(3);
    expect(turns.filter((t) => t.roundType === "synthesis").length).toBe(1);

    // Human interjection triggers Round 3 + updated synthesis
    manager.interjectAndContinue(debate.id, "新约束：需要支持全文检索", 1);
    await manager.waitForCompletion(debate.id);

    const after = getDebateById(debate.id)!;
    expect(after.status).toBe("consensus");
    expect(after.currentRound).toBe(3);
    const turnsAfter = listTurnsByDebate(debate.id);
    expect(turnsAfter.some((t) => t.roundType === "human" && t.content.includes("需要支持全文检索"))).toBe(true);
    expect(turnsAfter.filter((t) => t.roundNumber === 3 && t.roundType === "debate").length).toBe(3);
  });
});
