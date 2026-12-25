import { Brand, Avatar } from "./Identity.tsx";
import { useState } from "react";
import { ArrowUpRight, GitBranch, Lightbulb, MessageCircleQuestion, Plus, ThumbsUp, TriangleAlert } from "lucide-react";
import { readMap, type Position } from "../../shared/map.ts";
import type { api, Debate, Turn } from "../api.ts";
import { useI18n } from "../i18n.tsx";

type Props = {
  debate: Debate;
  turns: Turn[];
  calls: Awaited<ReturnType<typeof api.calls>>;
  jump: (turnId: string, round: number) => void;
  ask: (question: string) => void;
};

export function ViewpointMap({ debate, turns, calls, jump, ask }: Props) {
  const { tr } = useI18n();
  const [round, setRound] = useState(0);
  const done = turns.filter(t => t.status === "done" && t.participantId && t.roundType !== "synthesis");
  const rounds = [...new Set(done.map(t => t.roundNumber))];
  const current = done.filter(t => !round || t.roundNumber <= round);
  const seats = debate.participants.flatMap(p => {
    const t = current.findLast(t => t.participantId === p.id);
    return t ? [{ seat: p.anonymousLabel.slice(-1), p, t }] : [];
  });
  if (!seats.length) return <p className="py-2 text-stone-500">{tr("等待首位发言…", "Waiting for the first speaker…")}</p>;
  const latest = current.at(-1)!;
  const note = calls.findLast(c => c.kind === "host" && c.roundNumber === latest.roundNumber && c.result);
  const cutoff = current.findIndex(t => t.id === note?.turnId);
  const snapshot = current.slice(0, cutoff + 1);
  const map = readMap(note?.result, [...new Set(snapshot.map(t => t.anonymousLabel!.slice(-1)))]);
  const groups = new Map<string, { seat: string; t: Turn; pos: Position }[]>();
  for (const { seat, t } of seats) {
    const updated = map && !snapshot.includes(t);
    const pos: Position = (!updated && map?.points.find(p => p.seat === seat)) || {
      seat, theme: updated ? tr("梳理后新发言", "New since review") : "", point: t.stance?.summary || t.content, reason: t.stance?.disagreements.join(" · ") || "",
      relation: "idea", target: "",
    };
    const key = pos.theme || tr("各席观点", "Positions");
    const group = groups.get(key) ?? [];
    group.push({ seat, t, pos });
    groups.set(key, group);
  }
  const labels = {
    idea: [tr("提议", "Idea"), Lightbulb],
    support: [tr("支持", "Supports"), ThumbsUp],
    challenge: [tr("质疑", "Challenges"), TriangleAlert],
    question: [tr("待确认", "Question"), MessageCircleQuestion],
  } as const;
  return <div className="position-map">
    <div className="map-heading">
      <span><GitBranch size={15} />{map ? tr("主持人梳理", "Chair overview") : tr("公开发言摘录", "Public excerpts")}</span>
      <select aria-label={tr("查看轮次", "Show round")} value={round} onChange={e => setRound(Number(e.target.value))}>
        <option value={0}>{tr("最新", "Latest")} · {seats.length}/{debate.participants.length}</option>
        {rounds.map(n => <option value={n} key={n}>R{n}</option>)}
      </select>
    </div>
    {map?.stale && <p className="mb-2 text-amber-800">{tr(
      "历史快照 · 较早的发言已重试，此图保留当时的观点。", "Historical snapshot · an earlier speech has since been retried."
    )}</p>}
    <div className="map-root">{map?.headline || debate.topic.slice(0, 120)}</div>
    {map?.common && <p className="mb-1 break-words text-emerald-800">{tr("共同点", "Shared ground")} · {map.common}</p>}
    {map?.open && <p className="mb-1 break-words text-amber-800">{tr("待解决", "Open")} · {map.open}</p>}
    <div className="map-branches" style={{ "--branches": Math.min(groups.size, 3) } as React.CSSProperties}>
      {[...groups].map(([theme, group]) => <section key={theme}>
        <h4>{theme}</h4>
        <div className="map-leaves">
          {group.map(({ seat, t, pos }) => {
            const [label, Icon] = labels[pos.relation];
            return <button key={seat} type="button" className="map-point" data-relation={pos.relation}
              onClick={() => jump(t.id, t.roundNumber)} title={tr("查看原话", "View speech")}>
              <span className="map-meta">
                <Avatar label={seat} size={27} /><b>{seat}</b>{!debate.studio?.maskIdentities && <><Brand source={t} /><span className="truncate">{t.displayName}</span></>}
                <small>R{t.roundNumber}</small><ArrowUpRight size={14} />
              </span>
              <span className="map-tag"><Icon size={13} />{label} {pos.target}</span>
              <strong>{pos.point.length > 100 ? pos.point.slice(0, 100) + "…" : pos.point}</strong>
              {pos.reason && <span className="map-reason">{pos.reason.slice(0, 120)}</span>}
            </button>;
          })}
        </div>
      </section>)}
    </div>
    {!map?.stale && map?.question && <div className="map-question">
      <MessageCircleQuestion size={18} />
      <span>{map.question}</span>
      <button type="button" onClick={() => ask(map.question)}><Plus size={14} />{tr("填入输入框", "Add to input")}</button>
    </div>}
  </div>;
}
