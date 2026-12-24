export type Rating = { seat: string; marks: number[]; why: string };
export type Review = Rating & { by: string };

export function ratings(raw: unknown): Rating[] {
  if (!Array.isArray(raw)) return [];
  const accepted = new Map<string, Rating>();
  for (const row of raw.slice(0, 20)) {
    if (!row || typeof row.seat !== "string" || !/^[A-J]$/.test(row.seat) ||
        accepted.has(row.seat) || typeof row.why !== "string" || !row.why.trim() ||
        !Array.isArray(row.marks) || row.marks.length !== 5 ||
        !row.marks.every((n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 5)) continue;
    accepted.set(row.seat, { seat: row.seat, marks: row.marks, why: row.why.trim().slice(0, 160) });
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
