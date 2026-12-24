import { randomUUID } from "node:crypto";
import type {
  DebateRecord,
  MemorySyncSummary,
  MemoryUpdateDecisionInput,
  TurnRecord,
} from "../types.ts";
import {
  createProjectDecision,
  getProjectById,
  getProjectModelNote,
  listProjectDecisions,
  listProjectEvidence,
  runInTransaction,
  sanitizeWatchlistItems,
  supersedeDecisionByTitle,
  updateProjectDecision,
  upsertProjectEvidence,
  upsertProjectModelNote,
} from "../db.ts";

export function makeModelKey(providerId: string, model: string): string {
  return `${providerId}::${model}`;
}

export function normalizeWatchlist(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  // Reject non-string items instead of coercing objects to "[object Object]" (L2)
  if (value.some((x) => typeof x !== "string")) return undefined;
  return sanitizeWatchlistItems(value as string[]);
}

export interface ParsedMemoryUpdates {
  cleanContent: string;
  decisions: MemoryUpdateDecisionInput[];
}

export function parseMemoryUpdates(rawText: string): ParsedMemoryUpdates {
  const text = rawText.trim();
  const regex = /```memory_updates\s*([\s\S]*?)```/gi;
  let lastMatch: RegExpExecArray | null = null;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    lastMatch = m;
  }
  if (!lastMatch) {
    return { cleanContent: text, decisions: [] };
  }

  // Require ONLY whitespace after the closing fence so illustrative examples mid-report are ignored (High #2)
  const trailingText = text.slice(lastMatch.index + lastMatch[0].length);
  if (trailingText.trim() !== "") {
    return { cleanContent: text, decisions: [] };
  }

  const cleanContent = text.slice(0, lastMatch.index).trim();

  try {
    const parsed = JSON.parse(lastMatch[1].trim()) as { decisions?: unknown };
    const rawList = Array.isArray(parsed?.decisions) ? parsed.decisions : [];
    const decisions: MemoryUpdateDecisionInput[] = [];

    for (const item of rawList) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      // Strictly validate field types and allowed statuses — never coerce invalid values (Medium #2)
      if (typeof rec.title !== "string" || typeof rec.decision !== "string") continue;
      const title = rec.title.trim().slice(0, 120);
      const decision = rec.decision.trim().slice(0, 400);
      if (!title || !decision) continue;
      if (rec.rationale !== undefined && typeof rec.rationale !== "string") continue;
      const rationale = typeof rec.rationale === "string" ? rec.rationale.trim().slice(0, 320) : "";
      if (rec.status !== undefined && rec.status !== "active" && rec.status !== "open_dispute") continue;
      const status = rec.status === "open_dispute" ? "open_dispute" : "active";
      if (rec.supersedesTitle !== undefined && typeof rec.supersedesTitle !== "string") continue;
      const supersedesTitle =
        typeof rec.supersedesTitle === "string" && rec.supersedesTitle.trim()
          ? rec.supersedesTitle.trim()
          : undefined;
      decisions.push({ title, decision, rationale, status, supersedesTitle });
      if (decisions.length >= 5) break;
    }

    return { cleanContent, decisions };
  } catch {
    return { cleanContent, decisions: [] };
  }
}

export function buildProjectMemoryContext(projectId: string, modelKey: string): string {
  const project = getProjectById(projectId);
  if (!project) return "";

  const decisions = listProjectDecisions(projectId)
    .filter((d) => d.status === "active" || d.status === "open_dispute")
    .slice(0, 12);
  const evidence = listProjectEvidence(projectId).slice(0, 15);
  const myNote = getProjectModelNote(projectId, modelKey);

  const hasContent =
    Boolean(project.description) ||
    decisions.length > 0 ||
    evidence.length > 0 ||
    Boolean(myNote && (myNote.roleFocus || myNote.watchlist.length > 0));

  if (!hasContent) {
    return `## 所属项目：${project.name}\n（该项目尚无历史共识与证据，本次讨论结束后会自动沉淀到项目共享库。）`;
  }

  const lines: string[] = [`## 所属项目共享记忆：${project.name}`];
  if (project.description) {
    lines.push(`项目简介：${project.description}`);
  }

  if (decisions.length > 0) {
    lines.push("");
    lines.push("### 共享共识账本（唯一事实来源，若发现新证据推翻旧结论请明确指出并附其 ID）");
    for (const d of decisions) {
      const tag = d.status === "active" ? "生效中" : "悬而未决";
      const why = d.rationale ? `（依据：${d.rationale}）` : "";
      lines.push(`- [${tag} | ID: \`${d.id}\`] **${d.title}**：${d.decision}${why}`);
    }
  }

  if (evidence.length > 0) {
    lines.push("");
    lines.push("### 共享证据池（已按 URL 去重，直接引用即可，无需重复复制）");
    for (const ev of evidence) {
      const by = ev.foundBy ? ` · 发现者: ${ev.foundBy}` : "";
      lines.push(`- [${ev.title || ev.url}](${ev.url})${by}`);
    }
  }

  if (myNote && (myNote.roleFocus || myNote.watchlist.length > 0)) {
    lines.push("");
    lines.push("### 你在本项目的个人关注卡（非事实库，仅提醒你的视角与待核实疑点）");
    if (myNote.roleFocus) {
      lines.push(`- **你的角色视角**：${myNote.roleFocus}`);
    }
    if (myNote.watchlist.length > 0) {
      lines.push(`- **你上次标记需盯紧的疑点（≤5条，若已被新共识解决或证伪请主动删除，不要固执己见）**：`);
      for (const item of myNote.watchlist) {
        lines.push(`  - ${item}`);
      }
    }
  }

  return lines.join("\n");
}

export function applyDebateToProjectMemory(
  debate: DebateRecord,
  allTurns: TurnRecord[],
  extractedDecisions: MemoryUpdateDecisionInput[]
): MemorySyncSummary {
  const summary: MemorySyncSummary = {
    decisionsAdded: 0,
    decisionsSuperseded: 0,
    evidenceUpserted: 0,
    notesUpdated: 0,
  };
  if (!debate.projectId) return summary;
  const projectId = debate.projectId;
  const project = getProjectById(projectId);
  if (!project) return summary;

  // Wrap entire memory sync inside one atomic SQLite transaction
  runInTransaction(() => {
    // 1. Upsert all citations from debate turns into deduplicated shared evidence pool
    const seenUrls = new Set<string>();
    for (const t of allTurns) {
      if (t.roundType === "human" || t.roundType === "synthesis") continue;
      const foundBy = t.model ? `${t.displayName} (${t.model})` : t.displayName;
      for (const c of t.citations) {
        const url = c.url?.trim();
        if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) continue;
        if (seenUrls.has(url)) continue;
        seenUrls.add(url);
        upsertProjectEvidence({
          id: randomUUID(),
          projectId,
          url,
          title: c.title || "",
          snippet: c.snippet || "",
          foundBy,
          sourceDebateId: debate.id,
        });
        summary.evidenceUpserted++;
      }
    }

    // 2. Insert or update synthesized decisions from this debate (never silently drop corrections)
    const existingByTitle = new Map(
      listProjectDecisions(projectId)
        .filter((d) => d.sourceDebateId === debate.id)
        .map((d) => [d.title.trim().toLowerCase().replace(/\s+/g, " "), d])
    );

    for (const d of extractedDecisions) {
      const key = d.title.trim().toLowerCase().replace(/\s+/g, " ");
      const existing = existingByTitle.get(key);
      let decisionId: string;

      if (existing) {
        // NEVER resurrect a superseded decision, overwrite a manual edit, or let it supersede others!
        if (existing.status === "superseded" || existing.isManual) {
          continue;
        }
        updateProjectDecision(existing.id, projectId, {
          decision: d.decision,
          rationale: d.rationale,
          status: d.status,
        });
        decisionId = existing.id;
        summary.decisionsAdded++;
      } else {
        const created = createProjectDecision({
          id: randomUUID(),
          projectId,
          sourceDebateId: debate.id,
          title: d.title,
          decision: d.decision,
          rationale: d.rationale,
          status: d.status,
        });
        existingByTitle.set(key, created);
        decisionId = created.id;
        summary.decisionsAdded++;
      }

      if (d.supersedesTitle) {
        summary.decisionsSuperseded += supersedeDecisionByTitle(
          projectId,
          d.supersedesTitle,
          decisionId,
          debate.createdAt || undefined
        );
      }
    }

    // 3. Overwrite each participant's compact watchlist card from their latest debate turn
    for (const p of debate.participants) {
      const latestTurn = [...allTurns]
        .reverse()
        .find((t) => t.participantId === p.id && t.roundType === "debate" && t.status === "done");
      if (!latestTurn?.stance || latestTurn.stance.watchlist === undefined) continue;

      const modelKey = makeModelKey(p.providerId, p.model);
      const existingNote = getProjectModelNote(projectId, modelKey);
      // Never overwrite a manual edit (updatedFromDebateId === null) or a newer debate's note (High #3)
      if (
        existingNote &&
        (existingNote.updatedFromDebateId === null ||
          (latestTurn.createdAt &&
            existingNote.updatedAt > latestTurn.createdAt &&
            existingNote.updatedFromDebateId !== debate.id))
      ) {
        continue;
      }

      upsertProjectModelNote({
        id: randomUUID(),
        projectId,
        modelKey,
        providerId: p.providerId,
        model: p.model,
        displayName: p.displayName,
        watchlist: latestTurn.stance.watchlist,
        updatedFromDebateId: debate.id,
      });
      summary.notesUpdated++;
    }
  });

  return summary;
}
