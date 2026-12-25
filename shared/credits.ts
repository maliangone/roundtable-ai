export type Rating = { seat: string; speech?: number; marks: number[]; why: string };
export type Review = Rating & { by: string };

export function ratings(raw: unknown, bySpeech = false): Rating[] {
  if (!Array.isArray(raw)) return [];
  const accepted = new Map<string, Rating>();
  for (const row of raw.slice(0, 20)) {
    const speech = bySpeech && Number.isSafeInteger(row?.speech) && row.speech > 0 ? row.speech as number : undefined;
    const key = speech ? String(speech) : row?.seat;
    if (!row || typeof row.seat !== "string" || !/^[A-J]$/.test(row.seat) ||
        accepted.has(key) || typeof row.why !== "string" || !row.why.trim() ||
        !Array.isArray(row.marks) || row.marks.length !== 5 ||
        !row.marks.every((n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 5)) continue;
    accepted.set(key, { seat: row.seat, ...(speech && { speech }), marks: row.marks, why: row.why.trim().slice(0, 160) });
  }
  return [...accepted.values()];
}

export const points = (rating: Rating) => rating.marks.reduce((n, v) => n + v * 4, 0);

export function credit(reviews: Review[]) {
  const scores = reviews.filter(r => r.by !== "host").map(points).sort((a, b) => a - b);
  const mid = Math.floor(scores.length / 2);
  const peer = !scores.length ? null : scores.length % 2 ? scores[mid] : (scores[mid - 1] + scores[mid]) / 2;
  const host = reviews.find(r => r.by === "host");
  const chair = host ? points(host) : null;
  const total = peer === null ? chair : chair === null ? peer : Math.round((7 * peer + 3 * chair) / 10);
  return { peer, chair, total };
}

// Compare averages, not sums. A missing ballot is not a zero or a win.
export function leaders<T extends { average: number | null; count: number; expected: number }>(rows: T[]) {
  if (rows.length < 2 || rows.some(r => !r.count || r.count < r.expected || r.average === null)) return [];
  const high = Math.max(...rows.map(r => r.average!));
  return rows.filter(r => r.average === high);
}

interface ScoreTurn {
  id: string;
  roundNumber: number;
  status: string;
  participantId: string | null;
  anonymousLabel: string | null;
  roundType: string;
  stance: { reviews?: Rating[] } | null;
}

export interface ChairCall {
  kind: string;
  turnId: string | null;
  roundNumber: number;
  result: string | null;
}

// Bind numeric labels against the original snapshot, never against a reordered retry.
export function chairGrades(turns: ScoreTurn[], calls: ChairCall[]) {
  const speeches = turns.filter(t => t.status === "done" && t.participantId && t.roundType !== "synthesis");
  const byId = new Map(speeches.map(t => [t.id, t]));
  const chairs = new Map<string, Rating>();
  for (const c of calls) {
    if (c.kind !== "host" || !c.result) continue;
    try {
      const report = JSON.parse(c.result);
      for (const r of ratings(report.ratings, true)) {
        const key = r.speech ?? r.seat;
        const saved = report.targets?.[key];
        // Compatibility with reports written before durable rating targets.
        const target = report.targets ? byId.get(saved) : r.speech ? speeches[r.speech - 1] :
          speeches.findLast(t => t.roundNumber === c.roundNumber && t.anonymousLabel?.slice(-1) === r.seat);
        if (target && target.anonymousLabel?.slice(-1) === r.seat && !chairs.has(target.id)) chairs.set(target.id, r);
      }
    } catch { /* Ignore unstructured legacy notes. */ }
  }
  return chairs;
}

export function scoreTable(
  debate: { participants: { id: string; displayName: string; anonymousLabel: string; model: string; color: string }[];
    currentRound: number; studio?: { host?: boolean } },
  turns: ScoreTurn[], calls: ChairCall[]
) {
  const speeches = turns.filter(t => t.status === "done" && t.participantId && t.roundType !== "synthesis");
  const chairs = chairGrades(turns, calls);
  const rows = debate.participants.map(p => {
    const seat = p.anonymousLabel.slice(-1);
    const entries = speeches.filter(t => t.participantId === p.id).map(t => {
      const reviews: Review[] = [];
      for (const next of speeches) {
        if (next.roundNumber !== t.roundNumber + 1 || next.participantId === p.id) continue;
        const r = next.stance?.reviews?.find(r => r.seat === seat);
        if (r) reviews.push({ ...r, by: next.anonymousLabel!.slice(-1) });
      }
      const chair = chairs.get(t.id);
      if (chair) reviews.push({ ...chair, by: "host" });
      return { t, reviews, ...credit(reviews) };
    });
    const rated = entries.flatMap(e => e.total === null ? [] : [e.total]);
    const average = rated.length ? Math.round(rated.reduce((a, b) => a + b, 0) / rated.length) : null;
    const expected = entries.filter(e => debate.studio?.host || e.t.roundNumber < debate.currentRound).length;
    return { p, seat, entries, average, count: rated.length, expected };
  });
  return rows;
}
