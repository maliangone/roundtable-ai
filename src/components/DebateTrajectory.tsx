import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  GitCommitHorizontal,
  Globe,
  Loader2,
  User,
  XCircle,
} from "lucide-react";
import type { Debate, Turn } from "../api.ts";
import { useI18n } from "../i18n.tsx";

interface DebateTrajectoryProps {
  debate: Debate;
  turns: Turn[];
  onJumpToTurn: (turnId: string) => void;
}

export function DebateTrajectory({ debate, turns, onJumpToTurn }: DebateTrajectoryProps) {
  const { tr } = useI18n();
  const [open, setOpen] = useState(true);

  const modelRounds = useMemo(() => {
    const nums = new Set<number>();
    for (const t of turns) {
      if (t.roundType === "opening" || t.roundType === "debate") {
        nums.add(t.roundNumber);
      }
    }
    return Array.from(nums).sort((a, b) => a - b);
  }, [turns]);

  const humanByRound = useMemo(() => {
    const map = new Map<number, Turn[]>();
    for (const t of turns) {
      if (t.roundType === "human") {
        const arr = map.get(t.roundNumber) ?? [];
        arr.push(t);
        map.set(t.roundNumber, arr);
      }
    }
    return map;
  }, [turns]);

  const disputeTrail = useMemo(() => {
    return modelRounds
      .filter((r) => r >= 2)
      .map((r) => {
        const rTurns = turns.filter((t) => t.roundNumber === r && t.roundType === "debate" && t.status === "done");
        const items: string[] = [];
        for (const t of rTurns) {
          for (const d of t.stance?.disagreements ?? []) {
            if (d && !items.includes(d)) items.push(d);
          }
        }
        return { roundNumber: r, disputes: items };
      });
  }, [modelRounds, turns]);

  if (modelRounds.length === 0) return null;

  return (
    <section className="rounded-xl border border-stone-200 bg-white shadow-xs overflow-hidden">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left hover:bg-stone-50/70 cursor-pointer"
      >
        <div className="flex items-center gap-2">
          <GitCommitHorizontal className="h-4 w-4 text-stone-600" />
          <span className="text-xs font-semibold text-stone-800">
            {tr("辩论演进轨迹", "Debate Trajectory")}
          </span>
          <span className="text-[11px] text-stone-400">
            {tr("点击任意单元格可定位到该轮发言", "Click any cell to jump to that turn")}
          </span>
        </div>
        {open ? (
          <ChevronDown className="h-4 w-4 text-stone-400" />
        ) : (
          <ChevronRight className="h-4 w-4 text-stone-400" />
        )}
      </button>

      {open && (
        <div className="border-t border-stone-100 px-4 py-3 space-y-3">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-stone-100 text-[11px] text-stone-500">
                  <th className="py-1.5 pr-3 text-left font-medium">{tr("参与者", "Participant")}</th>
                  {modelRounds.map((r) => {
                    const humans = humanByRound.get(r) ?? [];
                    return (
                      <th key={r} className="px-2 py-1.5 text-left font-medium whitespace-nowrap">
                        <div>
                          {r === 1
                            ? tr("R1 · 盲答", "R1 · Blind")
                            : tr(`R${r} · 交叉质询`, `R${r} · Critique`)}
                        </div>
                        {humans.length > 0 && (
                          <div className="mt-0.5 inline-flex items-center gap-0.5 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                            <User className="h-2.5 w-2.5" />
                            {tr("含主持人插话", "Moderator input")}
                          </div>
                        )}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {debate.participants.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: p.color }}
                        />
                        <span className="font-medium text-stone-800">{p.displayName}</span>
                        {debate.anonymousMode && (
                          <span className="rounded bg-stone-100 px-1 py-0.5 text-[10px] text-stone-500">
                            {p.anonymousLabel}
                          </span>
                        )}
                      </div>
                      <div className="pl-4.5 font-mono text-[10px] text-stone-400">{p.model}</div>
                    </td>

                    {modelRounds.map((r, idx) => {
                      const turn = turns.find(
                        (t) =>
                          t.roundNumber === r &&
                          t.participantId === p.id &&
                          (t.roundType === "opening" || t.roundType === "debate")
                      );
                      if (!turn) {
                        return (
                          <td key={r} className="px-2 py-2 text-stone-300">
                            —
                          </td>
                        );
                      }

                      const prevTurn =
                        idx > 0
                          ? turns.find(
                              (t) =>
                                t.roundNumber === modelRounds[idx - 1] &&
                                t.participantId === p.id &&
                                t.roundType === "debate"
                            )
                          : null;
                      const shiftedToAgree =
                        r >= 2 &&
                        turn.stance?.status === "agree" &&
                        prevTurn?.stance?.status &&
                        prevTurn.stance.status !== "agree" &&
                        prevTurn.stance.status !== "unknown";

                      const searchCount = turn.toolEvents.length;

                      return (
                        <td key={r} className="px-2 py-2 align-middle">
                          <button
                            onClick={() => onJumpToTurn(turn.id)}
                            className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-stone-200 bg-stone-50/70 px-2 py-1 text-[11px] transition hover:border-stone-400 hover:bg-white cursor-pointer"
                            title={tr("点击跳转到该轮发言", "Jump to this turn")}
                          >
                            {turn.status === "streaming" ? (
                              <span className="inline-flex items-center gap-1 text-blue-700">
                                <Loader2 className="h-3 w-3 animate-spin" />
                                {tr("思考中", "Thinking")}
                              </span>
                            ) : turn.status === "error" ? (
                              <span className="inline-flex items-center gap-1 text-rose-700">
                                <XCircle className="h-3 w-3" />
                                {tr("失败", "Failed")}
                              </span>
                            ) : r === 1 ? (
                              <span className="text-stone-700">{tr("独立提案", "Proposal")}</span>
                            ) : turn.stance?.status === "agree" ? (
                              <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                                <CheckCircle2 className="h-3 w-3" />
                                {tr("同意", "Agree")}
                              </span>
                            ) : turn.stance?.status === "conditional_agree" ? (
                              <span className="inline-flex items-center gap-1 font-medium text-sky-700">
                                <AlertTriangle className="h-3 w-3" />
                                {tr("有条件", "Conditional")}
                              </span>
                            ) : turn.stance?.status === "disagree" ? (
                              <span className="inline-flex items-center gap-1 font-medium text-amber-800">
                                <XCircle className="h-3 w-3" />
                                {tr("异议", "Disagree")}
                              </span>
                            ) : (
                              <span className="text-stone-500">{tr("已发言", "Replied")}</span>
                            )}

                            {shiftedToAgree && (
                              <span className="inline-flex items-center rounded bg-emerald-100 px-1 py-0.5 text-[9px] font-medium text-emerald-800">
                                <ArrowUpRight className="h-2.5 w-2.5" />
                                {tr("转向共识", "Converged")}
                              </span>
                            )}

                            {searchCount > 0 && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-white px-1 py-0.5 text-[9px] text-stone-500 border border-stone-200/80">
                                <Globe className="h-2.5 w-2.5" />
                                {searchCount}
                              </span>
                            )}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {disputeTrail.length > 0 && (
            <div className="flex flex-wrap gap-2 border-t border-stone-100 pt-2.5 text-[11px]">
              {disputeTrail.map((item) => (
                <div
                  key={item.roundNumber}
                  className={`rounded-lg border px-2.5 py-1 ${
                    item.disputes.length === 0
                      ? "border-emerald-200 bg-emerald-50/70 text-emerald-800"
                      : "border-amber-200 bg-amber-50/70 text-amber-900"
                  }`}
                >
                  <span className="font-semibold">R{item.roundNumber}: </span>
                  {item.disputes.length === 0
                    ? tr("无未决分歧 ✓", "No open disagreements ✓")
                    : item.disputes.slice(0, 3).join(tr("；", "; ")) +
                      (item.disputes.length > 3
                        ? tr(`（共 ${item.disputes.length} 项）`, ` (${item.disputes.length} total)`)
                        : "")}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
