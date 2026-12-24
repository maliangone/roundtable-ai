import { describe, expect, test } from "bun:test";
import { evaluateConsensus, mergeCitations, parseStance } from "../debate/consensus.ts";

describe("parseStance", () => {
  test("extracts explicit fenced stance block and strips it from cleanContent", () => {
    const raw = `我同意方案 A 的主体架构，并补充了 WAL 模式。\n\n\`\`\`stance\n{"status":"agree","agreements":["使用 SQLite WAL"],"disagreements":[],"summary":"采用 SQLite + WAL 作为本地存储。"}\n\`\`\``;
    const { cleanContent, stance } = parseStance(raw);
    expect(cleanContent).toBe("我同意方案 A 的主体架构，并补充了 WAL 模式。");
    expect(stance.status).toBe("agree");
    expect(stance.agreements).toEqual(["使用 SQLite WAL"]);
    expect(stance.disagreements).toEqual([]);
    expect(stance.summary).toBe("采用 SQLite + WAL 作为本地存储。");
  });

  test("falls back to trailing json fenced block containing status", () => {
    const raw = `这里仍有一处风险。\n\n\`\`\`json\n{"status":"disagree","agreements":[],"disagreements":["缺少备份机制"],"summary":"需要先补备份方案。"}\n\`\`\``;
    const { cleanContent, stance } = parseStance(raw);
    expect(cleanContent).toBe("这里仍有一处风险。");
    expect(stance.status).toBe("disagree");
    expect(stance.disagreements).toEqual(["缺少备份机制"]);
  });

  test("handles missing or malformed stance gracefully", () => {
    const { cleanContent, stance } = parseStance("这是一段没有立场块的话。\n```stance\n{bad json\n```");
    expect(cleanContent).toContain("没有立场块");
    expect(stance.status).toBe("unknown");
  });
});

describe("evaluateConsensus", () => {
  test("reaches consensus only when >= 2 participants explicitly agree with zero disagreements", () => {
    const res = evaluateConsensus([
      { status: "agree", agreements: ["A"], disagreements: [], summary: "ok" },
      { status: "agree", agreements: ["A"], disagreements: [], summary: "ok" },
      { status: "agree", agreements: ["A"], disagreements: [], summary: "ok" },
    ]);
    expect(res.reached).toBe(true);
    expect(res.agreeCount).toBe(3);
    expect(res.openDisagreements).toEqual([]);
  });

  test("does not reach consensus if any participant has conditional_agree or disagreement", () => {
    const res = evaluateConsensus([
      { status: "agree", agreements: ["A"], disagreements: [], summary: "ok" },
      { status: "conditional_agree", agreements: ["A"], disagreements: ["需确认延迟"], summary: "almost" },
    ]);
    expect(res.reached).toBe(false);
    expect(res.openDisagreements).toEqual(["需确认延迟"]);
  });

  test("requires at least 2 stances", () => {
    const res = evaluateConsensus([{ status: "agree", agreements: [], disagreements: [], summary: "" }]);
    expect(res.reached).toBe(false);
  });
});

describe("mergeCitations", () => {
  test("deduplicates citations by URL preserving first metadata", () => {
    const merged = mergeCitations([
      [{ url: "https://example.com/a", title: "A" }],
      [
        { url: "https://example.com/a", title: "A duplicate" },
        { url: "https://example.com/b", title: "B" },
      ],
    ]);
    expect(merged.length).toBe(2);
    expect(merged[0].title).toBe("A");
    expect(merged[1].url).toBe("https://example.com/b");
  });
});
