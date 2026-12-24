import { beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  DEFAULT_SETTINGS,
  createProject,
  getProjectSummary,
  listDebates,
  listProjectDecisions,
  listProjectEvidence,
  listProjectModelNotes,
  setDbForTesting,
  upsertProjectEvidence,
  upsertProjectModelNote,
  upsertProvider,
} from "../db.ts";
import { parseStance } from "../debate/consensus.ts";
import { DebateManager } from "../debate/engine.ts";
import { buildProjectMemoryContext, makeModelKey, parseMemoryUpdates } from "../project/memory.ts";
import type { ModelRunner } from "../types.ts";

describe("Project memory (Scheme B)", () => {
  beforeEach(() => {
    setDbForTesting(new Database(":memory:"));
    for (const id of ["p1", "p2"]) {
      upsertProvider({
        id,
        name: id === "p1" ? "Claude" : "Codex",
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

  test("deduplicates shared evidence by URL and enforces 5-item overwrite cap on watchlists", () => {
    const proj = createProject({ id: "proj-1", name: "本地知识库", description: "Windows 个人版" });

    upsertProjectEvidence({
      id: "ev-1",
      projectId: proj.id,
      url: "https://sqlite.org/fts5.html",
      title: "SQLite FTS5",
      foundBy: "Claude",
    });
    // Same URL found by another model: must NOT duplicate!
    upsertProjectEvidence({
      id: "ev-2",
      projectId: proj.id,
      url: "https://sqlite.org/fts5.html",
      title: "Duplicate Title",
      foundBy: "Codex",
    });

    const evidence = listProjectEvidence(proj.id);
    expect(evidence.length).toBe(1);
    expect(evidence[0].foundBy).toBe("Claude");
    expect(evidence[0].title).toBe("SQLite FTS5");

    // Watchlist enforces max 5 items and overwrites (never appends)
    const key = makeModelKey("p1", "p1-model");
    upsertProjectModelNote({
      id: "n-1",
      projectId: proj.id,
      modelKey: key,
      providerId: "p1",
      model: "p1-model",
      displayName: "Claude",
      roleFocus: "盯 Windows 兼容性",
      watchlist: ["1", "2", "3", "4", "5", "6", "7"],
    });
    let notes = listProjectModelNotes(proj.id);
    expect(notes.length).toBe(1);
    expect(notes[0].watchlist).toEqual(["1", "2", "3", "4", "5"]);

    // Second write overwrites watchlist while preserving roleFocus
    upsertProjectModelNote({
      id: "n-2",
      projectId: proj.id,
      modelKey: key,
      providerId: "p1",
      model: "p1-model",
      displayName: "Claude",
      watchlist: ["仅剩一项疑点"],
    });
    notes = listProjectModelNotes(proj.id);
    expect(notes.length).toBe(1);
    expect(notes[0].roleFocus).toBe("盯 Windows 兼容性");
    expect(notes[0].watchlist).toEqual(["仅剩一项疑点"]);
  });

  test("parseMemoryUpdates extracts decisions and strips fenced block", () => {
    const raw = `## 最终方案\n选 SQLite。\n\n\`\`\`memory_updates\n{"decisions":[{"title":"存储引擎","decision":"采用 SQLite + WAL","rationale":"单机零运维","status":"active","supersedesTitle":"旧存储选型"}]}\n\`\`\``;
    const parsed = parseMemoryUpdates(raw);
    expect(parsed.cleanContent).toBe("## 最终方案\n选 SQLite。");
    expect(parsed.decisions.length).toBe(1);
    expect(parsed.decisions[0].title).toBe("存储引擎");
    expect(parsed.decisions[0].supersedesTitle).toBe("旧存储选型");
  });

  test("parseStance parses optional watchlist without dropping omitted field", () => {
    const without = parseStance(`\`\`\`stance\n{"status":"agree","agreements":[],"disagreements":[],"summary":"ok"}\n\`\`\``);
    expect(without.stance.watchlist).toBeUndefined();

    const withList = parseStance(
      `\`\`\`stance\n{"status":"agree","agreements":[],"disagreements":[],"summary":"ok","watchlist":["盯锁超时","盯 Windows 路径"]}\n\`\`\``
    );
    expect(withList.stance.watchlist).toEqual(["盯锁超时", "盯 Windows 路径"]);
  });

  test("two-session DebateManager flow: Session 1 populates memory, Session 2 reads and supersedes Decision 1", async () => {
    const proj = createProject({ id: "proj-e2e", name: "Agent 选型", description: "个人桌面端" });
    let sessionNum = 1;
    let session2SawInjectedContext = false;

    const mockRunner: ModelRunner = async (input) => {
      if (input.systemPrompt.includes("首席综合官")) {
        if (sessionNum === 1) {
          return {
            text:
              `## 最终方案\n先用 JSON 文件。\n\n\`\`\`memory_updates\n` +
              JSON.stringify({
                decisions: [
                  {
                    title: "配置存储方案",
                    decision: "暂用 JSON 文件存储",
                    rationale: "初期实现最快",
                    status: "active",
                  },
                ],
              }) +
              `\n\`\`\``,
            toolEvents: [],
            citations: [],
          };
        }
        return {
          text:
            `## 最终方案\n改为 SQLite 存储。\n\n\`\`\`memory_updates\n` +
            JSON.stringify({
              decisions: [
                {
                  title: "持久化存储方案",
                  decision: "全面迁移到 SQLite + WAL",
                  rationale: "JSON 并发写入容易丢数据",
                  status: "active",
                  supersedesTitle: "配置存储方案",
                },
              ],
            }) +
            `\n\`\`\``,
          toolEvents: [],
          citations: [],
        };
      }

      if (sessionNum === 2 && input.systemPrompt.includes("独立盲答")) {
        if (
          input.userPrompt.includes("暂用 JSON 文件存储") &&
          input.userPrompt.includes("https://example.com/bench")
        ) {
          if (input.provider.id === "p1" && input.userPrompt.includes("并发写入是否丢失")) {
            session2SawInjectedContext = true;
          }
          // Make sure P2 does NOT see P1's personal watchlist!
          if (input.provider.id === "p2") {
            expect(input.userPrompt).not.toContain("并发写入是否丢失");
          }
        }
      }

      if (input.systemPrompt.includes("独立盲答")) {
        return {
          text: "初始观点",
          toolEvents: [],
          citations: [{ url: "https://example.com/bench", title: "Benchmark", source: "local" }],
        };
      }

      // Debate round
      const wl =
        input.provider.id === "p1"
          ? sessionNum === 1
            ? ["并发写入是否丢失"]
            : [] // resolved in session 2 -> cleared!
          : [];
      return {
        text:
          `讨论意见\n\n\`\`\`stance\n` +
          JSON.stringify({
            status: "agree",
            agreements: ["ok"],
            disagreements: [],
            summary: "ok",
            watchlist: wl,
          }) +
          `\n\`\`\``,
        toolEvents: [],
        citations: [{ url: "https://example.com/bench", title: "Benchmark Dup", source: "local" }],
      };
    };

    const manager = new DebateManager({ runner: mockRunner, settingsLookup: () => DEFAULT_SETTINGS });

    // Session 1
    const d1 = manager.createAndStartDebate({
      topic: "初期存储怎么选",
      projectId: proj.id,
      useProjectMemory: true,
      maxRounds: 3,
      participants: [
        { providerId: "p1", model: "p1-model" },
        { providerId: "p2", model: "p2-model" },
      ],
    });
    await manager.waitForCompletion(d1.id);

    expect(listProjectEvidence(proj.id).length).toBe(1);
    expect(listProjectDecisions(proj.id).length).toBe(1);
    expect(buildProjectMemoryContext(proj.id, makeModelKey("p1", "p1-model"))).toContain("并发写入是否丢失");

    // Session 2
    sessionNum = 2;
    const d2 = manager.createAndStartDebate({
      topic: "并发场景下存储要不要重构",
      projectId: proj.id,
      useProjectMemory: true,
      maxRounds: 3,
      participants: [
        { providerId: "p1", model: "p1-model" },
        { providerId: "p2", model: "p2-model" },
      ],
    });
    await manager.waitForCompletion(d2.id);

    expect(session2SawInjectedContext).toBe(true);
    expect(listDebates(proj.id).length).toBe(2);

    const decisions = listProjectDecisions(proj.id);
    expect(decisions.length).toBe(2);
    const oldDec = decisions.find((d) => d.title === "配置存储方案")!;
    const newDec = decisions.find((d) => d.title === "持久化存储方案")!;
    expect(oldDec.status).toBe("superseded");
    expect(oldDec.supersededBy).toBe(newDec.id);
    expect(newDec.status).toBe("active");

    const p1Note = listProjectModelNotes(proj.id).find((n) => n.providerId === "p1")!;
    expect(p1Note.watchlist).toEqual([]); // Cleared via overwrite!

    const summary = getProjectSummary(proj.id)!;
    expect(summary.debateCount).toBe(2);
    expect(summary.activeDecisionCount).toBe(1);
    expect(summary.evidenceCount).toBe(1);
  });
});
