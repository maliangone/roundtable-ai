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
  const note = calls.findLast(c => c.kind === "host" && c.turnId === latest.id)?.result;
  const map = readMap(note, seats.map(s => s.seat));
  const groups = new Map<string, { seat: string; t: Turn; pos: Position }[]>();
  for (const { seat, t } of seats) {
    const pos: Position = map?.points.find(p => p.seat === seat) ?? {
      seat, theme: "", point: t.stance?.summary || t.content, reason: t.stance?.disagreements.join(" · ") || "",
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
    <div className="map-root">{map?.headline || debate.topic.slice(0, 120)}</div>
    <div className="map-branches" style={{ "--branches": Math.min(groups.size, 3) } as React.CSSProperties}>
      {[...groups].map(([theme, group]) => <section key={theme}>
        <h4>{theme}</h4>
        <div className="map-leaves">
          {group.map(({ seat, t, pos }) => {
            const [label, Icon] = labels[pos.relation];
            return <button key={seat} type="button" className="map-point" data-relation={pos.relation}
              onClick={() => jump(t.id, t.roundNumber)} title={tr("查看原话", "View speech")}>
              <span className="map-meta">
                <b>{seat}</b><span className="truncate">{t.displayName}</span>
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
    {map?.question && <div className="map-question">
      <MessageCircleQuestion size={18} />
      <span>{map.question}</span>
      <button type="button" onClick={() => ask(map.question)}><Plus size={14} />{tr("填入输入框", "Add to input")}</button>
    </div>}
  </div>;
}
