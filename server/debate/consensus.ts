import { ratings } from "../../shared/credits.ts";
import type { Citation, DebateRecord, ParticipantConfig, Stance, StanceStatus, TurnRecord } from "../types.ts";
import { normalizeWatchlist } from "../project/memory.ts";

export interface ParsedStance {
  cleanContent: string;
  stance: Stance;
}

const VALID_STATUSES = new Set<StanceStatus>(["agree", "conditional_agree", "disagree"]);

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item ?? "").trim()).filter(Boolean).slice(0, 8);
}

function normalizeStanceObject(obj: unknown): Stance | null {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const rec = obj as Record<string, unknown>;
  if (typeof rec.status !== "string") return null;
  const rawStatus = rec.status.toLowerCase().trim() as StanceStatus;
  if (!VALID_STATUSES.has(rawStatus)) return null;

  // Strictly validate disagreements type — reject malformed objects/numbers/booleans as unknown (High #1)
  let disagreements: string[] = [];
  if (rec.disagreements === undefined) {
    disagreements = [];
  } else if (typeof rec.disagreements === "string") {
    const t = rec.disagreements.trim();
    disagreements = t ? [t] : [];
  } else if (Array.isArray(rec.disagreements)) {
    if (rec.disagreements.some((x) => typeof x !== "string")) return null;
    disagreements = normalizeStringArray(rec.disagreements);
  } else {
    return null;
  }

  let agreements: string[] = [];
  if (rec.agreements === undefined) {
    agreements = [];
  } else if (Array.isArray(rec.agreements)) {
    if (rec.agreements.some((x) => typeof x !== "string")) return null;
    agreements = normalizeStringArray(rec.agreements);
  } else {
    return null;
  }

  const reviews = ratings(rec.reviews);
  const watchlist = normalizeWatchlist(rec.watchlist);
  return {
    status: rawStatus,
    agreements,
    disagreements,
    summary: typeof rec.summary === "string" ? rec.summary.trim() : "",
    ...(reviews.length ? { reviews } : {}),
    ...(watchlist !== undefined ? { watchlist } : {}),
  };
}

export function parseStance(rawText: string): ParsedStance {
  const text = rawText.trim();
  const emptyStance: Stance = {
    status: "unknown",
    agreements: [],
    disagreements: [],
    summary: "",
  };

  // 1. Prefer explicit ```stance ... ``` fenced block
  const stanceRegex = /```stance\s*([\s\S]*?)```/gi;
  let lastMatch: RegExpExecArray | null = null;
  let m: RegExpExecArray | null;
  while ((m = stanceRegex.exec(text)) !== null) {
    lastMatch = m;
  }

  if (lastMatch) {
    const trailingText = text.slice(lastMatch.index + lastMatch[0].length);
    // Require ONLY whitespace after the closing fence so quoted examples never trigger false consensus (High #2)
    if (trailingText.trim() === "") {
      try {
        const parsed = JSON.parse(lastMatch[1].trim());
        const stance = normalizeStanceObject(parsed);
        if (stance) {
          const cleanContent = text.slice(0, lastMatch.index).trim();
          return { cleanContent, stance };
        }
      } catch {
        // fall through
      }
    }
  }

  // 2. Fallback: trailing ```json ... ``` block containing "status"
  const jsonRegex = /```json\s*([\s\S]*?)```/gi;
  let lastJson: RegExpExecArray | null = null;
  while ((m = jsonRegex.exec(text)) !== null) {
    lastJson = m;
  }
  if (lastJson && lastJson[1].includes('"status"')) {
    const trailingText = text.slice(lastJson.index + lastJson[0].length);
    if (trailingText.trim() === "") {
      try {
        const parsed = JSON.parse(lastJson[1].trim());
        const stance = normalizeStanceObject(parsed);
        if (stance) {
          const cleanContent = text.slice(0, lastJson.index).trim();
          return { cleanContent, stance };
        }
      } catch {
        // fall through
      }
    }
  }

  return { cleanContent: text, stance: emptyStance };
}

export interface ConsensusEvaluation {
  reached: boolean;
  agreeCount: number;
  conditionalCount: number;
  disagreeCount: number;
  unknownCount: number;
  totalCount: number;
  openDisagreements: string[];
}

export function evaluateConsensus(
  stances: Array<Stance | null | undefined>,
  expectedParticipants?: number
): ConsensusEvaluation {
  const valid = stances.filter((s): s is Stance => Boolean(s));
  let agreeCount = 0;
  let conditionalCount = 0;
  let disagreeCount = 0;
  let unknownCount = 0;
  const openDisagreements: string[] = [];

  for (const s of valid) {
    if (s.status === "agree") agreeCount++;
    else if (s.status === "conditional_agree") conditionalCount++;
    else if (s.status === "disagree") disagreeCount++;
    else unknownCount++;

    for (const d of s.disagreements) {
      if (d && !openDisagreements.includes(d)) {
        openDisagreements.push(d);
      }
    }
  }

  // Strict consensus: every configured participant (at least 2) must succeed and explicitly agree
  const minRequired = Math.max(expectedParticipants ?? 2, 2);
  const reached =
    valid.length >= minRequired &&
    agreeCount === valid.length &&
    disagreeCount === 0 &&
    conditionalCount === 0 &&
    unknownCount === 0 &&
    openDisagreements.length === 0;

  return {
    reached,
    agreeCount,
    conditionalCount,
    disagreeCount,
    unknownCount,
    totalCount: valid.length,
    openDisagreements,
  };
}

export function mergeCitations(lists: Citation[][]): Citation[] {
  const seen = new Set<string>();
  const out: Citation[] = [];
  for (const list of lists) {
    for (const item of list) {
      const url = item.url?.trim();
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push({ ...item, url });
    }
  }
  return out;
}

export function labelForTurn(
  debate: DebateRecord,
  participant: ParticipantConfig | undefined,
  turn: TurnRecord
): string {
  if (turn.roundType === "human") return "人类主持人";
  if (debate.anonymousMode) {
    return turn.anonymousLabel || participant?.anonymousLabel || "匿名参与者";
  }
  return turn.displayName || participant?.displayName || turn.model || "参与者";
}
