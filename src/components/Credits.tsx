import { Avatar, Brand } from "./Identity.tsx";
import { leaders, scoreTable, points } from "../../shared/credits.ts";
import type { api, Debate, Turn } from "../api.ts";
import { useI18n } from "../i18n.tsx";

export function Credits({ debate, turns, calls, jump }: {
  debate: Debate; turns: Turn[]; calls: Awaited<ReturnType<typeof api.calls>>;
  jump: (id: string, round: number) => void;
}) {
  const { tr, isEn } = useI18n();
  const categories = isEn ? ["Evidence", "Logic", "Relevance", "Actionability", "Insight"] : ["证据", "逻辑", "切题", "可执行", "启发性"];
  const rows = scoreTable(debate, turns, calls);
  const hidden = debate.studio?.maskIdentities;
  const winners = leaders(rows);
  const final = ["consensus", "deadlock"].includes(debate.status);
  return <>
    <div className="flex flex-wrap items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-amber-900">
      <strong>{final ? tr("🏆 最佳辩手", "🏆 Best debater") : tr("积分领先", "Leading")}</strong>
      {winners.length ? winners.map(r => <span key={r.p.id}>
        {hidden ? <Avatar label={r.seat} size={24}/> : <Brand source={r.p} />} {hidden ? r.p.anonymousLabel : r.seat + " · " + r.p.displayName} · {r.average}%</span>)
        : tr("评分未齐，暂不评选", "Waiting for comparable ratings")}
      {winners.length > 1 && tr("并列", "Tie")}
    </div>
    <details className="rounded-xl border border-stone-200 px-3 py-2">
    <summary className="cursor-pointer font-semibold">
      {tr("发言评分", "Speech credits")} · {rows.map(r => r.seat + " " + (r.average === null ? "—" : r.average + "%")).join("   ·   ")}
    </summary>
    <p className="my-2 leading-relaxed text-stone-500">{tr(
      "每项 0–5 分。前四项按统一标准共 80 分，主观启发性 20 分。同行中位数占 70%，主持占 30%。单一来源单独计分，缺评不计入均分。评分不参与共识判定。",
      "Each dimension is 0–5. Four criteria contribute 80 points and subjective insight 20. Peer median 70%, chair 30%. A lone source stands alone. Missing scores are excluded. Ratings do not determine consensus."
    )}</p>
    {rows.map(({ p, seat, entries, average, count }) => <details key={p.id} className="border-t border-stone-100 py-2">
      <summary className="cursor-pointer">
        {hidden ? <Avatar label={seat} size={24}/> : <Brand source={p} />} <span className="font-medium">{hidden ? p.anonymousLabel : seat + " · " + p.displayName}</span> · {count}/{entries.length} {tr("条已评", "rated")}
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
  </details></>;
}
