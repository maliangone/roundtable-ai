import { credit, points, ratings, type Review } from "../../shared/credits.ts";
import type { api, Debate, Turn } from "../api.ts";
import { useI18n } from "../i18n.tsx";

export function Credits({ debate, turns, calls, jump }: {
  debate: Debate; turns: Turn[]; calls: Awaited<ReturnType<typeof api.calls>>;
  jump: (id: string, round: number) => void;
}) {
  const { tr, isEn } = useI18n();
  const speeches = turns.filter(t => t.status === "done" && t.participantId && t.roundType !== "synthesis");
  const chairs = new Map<number, ReturnType<typeof ratings>>();
  for (const c of calls) {
    if (c.kind !== "host") continue;
    try { chairs.set(c.roundNumber, ratings(JSON.parse(c.result || "{}").ratings)); }
    catch { chairs.delete(c.roundNumber); }
  }
  const categories = isEn ? ["Evidence", "Logic", "Relevance", "Actionability", "Insight"] : ["证据", "逻辑", "切题", "可执行", "启发性"];
  const rows = debate.participants.map(p => {
    const seat = p.anonymousLabel.slice(-1);
    const entries = speeches.filter(t => t.participantId === p.id).map(t => {
      const reviews: Review[] = [];
      for (const next of speeches) {
        if (next.roundNumber !== t.roundNumber + 1 || next.participantId === p.id) continue;
        const r = next.stance?.reviews?.find(r => r.seat === seat);
        if (r) reviews.push({ ...r, by: next.anonymousLabel!.slice(-1) });
      }
      const chair = chairs.get(t.roundNumber)?.find(r => r.seat === seat);
      if (chair) reviews.push({ ...chair, by: "host" });
      return { t, reviews, ...credit(reviews) };
    });
    const rated = entries.flatMap(e => e.total === null ? [] : [e.total]);
    const average = rated.length ? Math.round(rated.reduce((a, b) => a + b, 0) / rated.length) : null;
    return { p, seat, entries, average, count: rated.length };
  });
  return <details className="rounded-xl border border-stone-200 px-3 py-2">
    <summary className="cursor-pointer font-semibold">
      {tr("发言评分", "Speech credits")} · {rows.map(r => r.seat + " " + (r.average === null ? "—" : r.average + "%")).join("   ·   ")}
    </summary>
    <p className="my-2 leading-relaxed text-stone-500">{tr(
      "每项 0–5 分。前四项按统一标准共 80 分，主观启发性 20 分。同行中位数占 70%，主持占 30%。单一来源单独计分，缺评不计入均分。评分不参与共识判定。",
      "Each dimension is 0–5. Four criteria contribute 80 points and subjective insight 20. Peer median 70%, chair 30%. A lone source stands alone. Missing scores are excluded. Ratings do not determine consensus."
    )}</p>
    {rows.map(({ p, seat, entries, average, count }) => <details key={p.id} className="border-t border-stone-100 py-2">
      <summary className="cursor-pointer">
        <span className="font-medium">{seat} · {p.displayName}</span> · {count}/{entries.length} {tr("条已评", "rated")}
        <strong className="float-right">{average === null ? "—" : average + "%"}</strong>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-stone-100">
          <div className="h-full rounded-full" style={{ backgroundColor: p.color, width: (average ?? 0) + "%" }} />
        </div>
      </summary>
      {entries.map(({ t, peer, chair, total, reviews }) => <div key={t.id} className="mt-3 rounded-lg bg-stone-50 p-3">
        <button onClick={() => jump(t.id, t.roundNumber)} className="font-semibold underline">R{t.roundNumber} ↗</button>
        {" · "}{tr("同行", "Peers")} {peer ?? "—"} · {tr("主持", "Chair")} {chair ?? "—"} · {tr("本条", "Score")} {total ?? "—"}
        {reviews.map(r => <div key={r.by} className="mt-2 border-t border-stone-200 pt-2">
          <b>{r.by === "host" ? tr("主持", "Chair") : r.by} · {points(r)}%</b>
          {" · "}{tr("统一标准", "Rubric")} {points(r) - r.marks[4] * 4}/80 · {tr("主观", "Subjective")} {r.marks[4] * 4}/20
          <div className="my-1 flex flex-wrap gap-x-3 gap-y-1 text-stone-500">
            {r.marks.map((n, i) => <span key={i}>{categories[i]} {n}/5</span>)}
          </div>
          <p className="break-words">{r.why}</p>
        </div>)}
      </div>)}
    </details>)}
  </details>;
}
