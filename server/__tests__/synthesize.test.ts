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

describe("Flexible user-specified synthesizer", () => {
  beforeEach(() => {
    setDbForTesting(new Database(":memory:"));
    for (const id of ["p1", "p2", "judge"]) {
      upsertProvider({
        id,
        name: id === "judge" ? "Independent Judge" : `Model ${id.toUpperCase()}`,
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

  test("preserves summary history when re-synthesizing with a different non-participant judge model", async () => {
    const mockRunner: ModelRunner = async (input) => {
      if (input.systemPrompt.includes("首席综合官")) {
        return { text: `Summary by ${input.model}`, toolEvents: [], citations: [] };
      }
      if (input.systemPrompt.includes("独立盲答")) {
        return { text: `Opening from ${input.model}`, toolEvents: [], citations: [] };
      }
      return {
        text: `Debate from ${input.model}\n\n\`\`\`stance\n{"status":"agree","agreements":["ok"],"disagreements":[],"summary":"ok"}\n\`\`\``,
        toolEvents: [],
        citations: [],
      };
    };

    const manager = new DebateManager({ runner: mockRunner, settingsLookup: () => DEFAULT_SETTINGS });
    const debate = manager.createAndStartDebate({
      topic: "测试独立总结官",
      maxRounds: 3,
      participants: [
        { providerId: "p1", model: "p1-model" },
        { providerId: "p2", model: "p2-model" },
      ],
    });
    await manager.waitForCompletion(debate.id);

    let synthTurns = listTurnsByDebate(debate.id).filter((t) => t.roundType === "synthesis");
    expect(synthTurns.length).toBe(1);
    expect(synthTurns[0].content).toBe("Summary by p1-model");

    // Re-summarize using non-participant independent judge model
    manager.forceSynthesize(debate.id, { providerId: "judge", model: "judge-model" });
    await manager.waitForCompletion(debate.id);

    const updated = getDebateById(debate.id)!;
    expect(updated.synthesizer?.providerId).toBe("judge");
    expect(updated.synthesizer?.model).toBe("judge-model");
    expect(updated.synthesisContent).toBe("Summary by judge-model");

    synthTurns = listTurnsByDebate(debate.id).filter((t) => t.roundType === "synthesis");
    expect(synthTurns.length).toBe(2);
    expect(synthTurns[0].content).toBe("Summary by p1-model");
    expect(synthTurns[1].content).toBe("Summary by judge-model");
  });
});
