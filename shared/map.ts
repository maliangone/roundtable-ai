import { ratings, type Rating } from "./credits.ts";

export type Position = {
  seat: string;
  theme: string;
  point: string;
  reason: string;
  relation: "idea" | "support" | "challenge" | "question";
  target: string;
};

export interface DiscussionMap {
  common: string;
  open: string;
  stale?: boolean;
  headline: string;
  question: string;
  points: Position[];
  ratings: Rating[];
}

// Accept only public seats actually present in this snapshot. Never infer an edge from a vote.
export function readMap(raw: string | null | undefined, seats: string[]): DiscussionMap | null {
  if (!raw) return null;
  const clean = (v: unknown, n: number) => typeof v === "string" ? v.trim().slice(0, n) : "";
  try {
    const data = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
    if (!Array.isArray(data?.points)) return null;
    const points: Position[] = [];
    const seen = new Set<string>();
    for (const row of data.points) {
      const seat = clean(row?.seat, 1);
      if (!seats.includes(seat) || row.seat !== seat || seen.has(seat)) continue;
      const point = clean(row.point, 100);
      if (!point) continue;
      const target = row.target !== seat && seats.includes(row.target) ? row.target : "";
      const relation = row.relation === "question" ? "question" :
        target && (row.relation === "support" || row.relation === "challenge") ? row.relation : "idea";
      points.push({ seat, point, reason: clean(row.reason, 120), theme: clean(row.theme, 36),
        relation, target: relation === "idea" ? "" : target });
      seen.add(seat);
    }
    if (points.length !== seats.length || !points.length) return null;
    return { stale: data.stale === true, common: clean(data.common, 200), open: clean(data.open, 200), ratings: ratings(data.ratings, true), headline: clean(data.headline, 130), question: clean(data.question, 140), points };
  } catch { return null; }
}
