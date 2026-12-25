import { CHAT, seatLimit } from "../../shared/chat.ts";
import type { DebateRecord, ParticipantConfig, TurnRecord, ProviderRecord } from "../types.ts";

export const seatId = (p: ParticipantConfig) => p.anonymousLabel.slice(-1);
export const routing = /(?:^|\n)NEXT:\s*([A-J]|STOP)\s*$/i;

export function nextSpeaker(debate: DebateRecord, history: TurnRecord[], suggestion?: string, round = debate.currentRound) {
  const last = history.findLast(t => t.participantId && t.roundType !== "synthesis");
  const human = history.findLast(t => t.roundType === "human");
  const newQuestion = human && (!last || history.indexOf(human) > history.indexOf(last));
  const counts = new Map<string, number>();
  for (const t of history) {
    if (t.participantId && t.roundNumber === round && t.roundType !== "synthesis")
      counts.set(t.participantId, (counts.get(t.participantId) ?? 0) + 1);
  }
  const count = (p: ParticipantConfig) => counts.get(p.id) ?? 0;
  const seats = debate.participants.filter(p => count(p) < seatLimit(debate.participants.length));
  if (newQuestion) {
    const target = human.content.match(/(?:^|\s)@([A-J])(?=\s|$|[^a-z0-9])/i)?.[1]?.toUpperCase();
    const named = seats.find(p => seatId(p) === target) ??
      seats.find(p => [p.displayName, p.model].some(name => name.length > 2 &&
        human.content.toLowerCase().includes(name.toLowerCase())));
    if (named) return named;
    // A follow-up without an explicit addressee goes to the speaker the user heard.
    const prior = history.slice(0, history.indexOf(human)).findLast(t => t.status === "done" &&
      t.participantId && t.roundType !== "synthesis" && t.createdAt + t.durationMs <= human.createdAt);
    const previous = seats.find(p => p.id === prior?.participantId);
    if (previous) return previous;
  }
  const minimum = Math.min(...seats.map(count));
  const pool = seats.filter(p => count(p) === minimum);
  const proposed = pool.find(p => seatId(p) === suggestion && p.id !== last?.participantId);
  if (proposed) return proposed;
  // Prefer the least recently heard seat, including when a model omits NEXT.
  const seen = new Map(history.map((t, i) => [t.participantId, i]));
  const oldest = Math.min(...pool.map(p => seen.get(p.id) ?? -1));
  const tied = pool.filter(p => (seen.get(p.id) ?? -1) === oldest);
  return tied[debate.studio?.scoring ? Math.floor(Math.random() * tied.length) : 0];
}

export function chatEffort(provider: ProviderRecord, p: Pick<ParticipantConfig, "model" | "reasoningEffort">) {
  const levels = (provider.extra.modelReasoningLevels as Record<string, unknown> | undefined)?.[p.model] ?? provider.extra.reasoningLevels;
  if (Array.isArray(levels)) return levels.includes("low") ? "low" : levels.includes("medium") ? "medium" : undefined;
  return p.reasoningEffort ? "low" : undefined;
}

// Only the public transcript is addressable. Never read rawContent, tool traces or private notes.
export function chatMemory(history: TurnRecord[]) {
  const done = history.filter(t => t.status === "done" && t.roundType !== "synthesis");
  const split = Math.max(0, done.length - CHAT.recent);
  const archive = new Map<string, string>();
  const index: string[] = [];
  for (const [i, t] of done.slice(0, split).entries()) {
    const id = "H" + (i + 1);
    archive.set(id, t.content);
    index.push(id + " " + (t.anonymousLabel?.slice(-1) || "user") + " " + t.content.slice(0, 30));
  }
  const constraints = done.slice(0, split).filter(t => t.roundType === "human").map(t => t.content);
  const all = constraints.join("\n");
  return {
    archive, recent: done.slice(split), index: index.slice(-8),
    constraints: all.length > 1000 ? all.slice(0, 400) + "\n[…]\n" + all.slice(-580) : all,
  };
}
