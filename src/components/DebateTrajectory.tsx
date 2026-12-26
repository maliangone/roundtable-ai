import { useMemo } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Globe,
  Loader2,
  Sparkles,
  User,
  XCircle,
} from "lucide-react";
import type { Debate, Turn } from "../api.ts";
import { useI18n } from "../i18n.tsx";

interface DebateTrajectoryProps {
  debate: Debate;
  turns: Turn[];
  onJumpToTurn: (turnId: string, roundNumber: number) => void;
  onJumpToSynthesis: () => void;
}

export function DebateTrajectory({
  debate,
  turns,
  onJumpToTurn,
  onJumpToSynthesis,
}: DebateTrajectoryProps) {
  const { tr } = useI18n();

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

  const latestSynthesis = useMemo(() => {
    const list = turns.filter((t) => t.roundType === "synthesis");
    return list.length > 0 ? list[list.length - 1] : null;
  }, [turns]);

  const hasConclusion = Boolean(latestSynthesis || debate.synthesisContent);

  if (modelRounds.length === 0) return null;

  return (
    <section className="rounded-xl border border-stone-200 bg-white px-3.5 py-3 sm:px-4 shadow-xs animate-fade-in">
      {modelRounds.length > 2 && (
        <div className="mb-1.5 text-[10px] text-stone-400 sm:hidden">
          {tr("← 左右滑动查看全部轮次 →", "← Swipe horizontally for more rounds →")}
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-stone-100 text-[11px] text-stone-500">
              <th className="sticky left-0 z-10 bg-white py-1.5 pr-3 text-left font-medium border-r border-stone-100">
                {tr("参与者", "Participant")}
              </th>
              {modelRounds.map((r) => {
                const humans = humanByRound.get(r) ?? [];
                return (
                  <th key={r} className="px-2 py-1.5 text-left font-medium whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      <span>{debate.studio?.quick ? `R${r}` : r === 1 ? tr("R1 盲答", "R1 Blind") : tr(`R${r} 质询`, `R${r} Critique`)}</span>
                      {humans.length > 0 && (
                        <span
                          className="inline-flex items-center rounded bg-indigo-50 px-1 py-0.5 text-[9px] text-indigo-700"
                          title={tr("含主持人插话", "Includes moderator input")}
                        >
                          <User className="h-2.5 w-2.5" />
                        </span>
                      )}
                    </div>
                  </th>
                );
              })}
              <th className="px-2 py-1.5 text-left font-medium whitespace-nowrap">
                {tr("结论", "Conclusion")}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {debate.participants.map((p, rowIdx) => (
              <tr key={p.id}>
                <td className="sticky left-0 z-10 bg-white py-2 pr-3 whitespace-nowrap border-r border-stone-100">
                  <div className="flex items-center gap-2">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: p.color }}
                    />
                    <span className="font-medium text-stone-800">{p.displayName}</span>
                    {debate.anonymousMode && !debate.studio?.maskIdentities && (
                      <span className="rounded bg-stone-100 px-1 py-0.5 text-[10px] text-stone-500">
                        {p.anonymousLabel}
                      </span>
                    )}
                  </div>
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
                        type="button"
                        onClick={() => onJumpToTurn(turn.id, r)}
                        className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-stone-50/70 px-2 py-0.5 text-[11px] transition hover:border-stone-400 hover:bg-white cursor-pointer"
                      >
                        {turn.status === "streaming" ? (
                          <span className="inline-flex items-center gap-1 text-blue-700">
                            <Loader2 className="h-3 w-3 animate-spin" />
                            {tr("思考中", "Live")}
                          </span>
                        ) : turn.status === "error" ? (
                          <span className="inline-flex items-center gap-1 text-rose-700">
                            <XCircle className="h-3 w-3" />
                            {tr("失败", "Fail")}
                          </span>
                        ) : r === 1 ? (
                          <span className="text-stone-700">{tr("提案", "Init")}</span>
                        ) : turn.stance?.status === "agree" ? (
                          <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                            <CheckCircle2 className="h-3 w-3" />
                            {tr("同意", "Agree")}
                          </span>
                        ) : turn.stance?.status === "conditional_agree" ? (
                          <span className="inline-flex items-center gap-1 font-medium text-sky-700">
                            <AlertTriangle className="h-3 w-3" />
                            {tr("有条件", "Cond.")}
                          </span>
                        ) : turn.stance?.status === "disagree" ? (
                          <span className="inline-flex items-center gap-1 font-medium text-amber-800">
                            <XCircle className="h-3 w-3" />
                            {tr("异议", "Disagree")}
                          </span>
                        ) : (
                          <span className="text-stone-500">{tr("完成", "Done")}</span>
                        )}

                        {shiftedToAgree && <ArrowUpRight className="h-3 w-3 text-emerald-600" />}

                        {searchCount > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-[9px] text-stone-400">
                            <Globe className="h-2.5 w-2.5" />
                            {searchCount}
                          </span>
                        )}
                      </button>
                    </td>
                  );
                })}

                {rowIdx === 0 && (
                  <td
                    rowSpan={debate.participants.length}
                    className="px-2 py-2 align-middle border-l border-stone-100"
                  >
                    {hasConclusion ? (
                      <button
                        type="button"
                        onClick={onJumpToSynthesis}
                        className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                          latestSynthesis?.status === "error"
                            ? "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
                            : latestSynthesis?.status === "streaming"
                              ? "border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100"
                              : "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                        }`}
                      >
                        {latestSynthesis?.status === "streaming" ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : latestSynthesis?.status === "error" ? (
                          <XCircle className="h-3 w-3" />
                        ) : (
                          <Sparkles className="h-3 w-3" />
                        )}
                        {latestSynthesis?.status === "streaming"
                          ? tr("汇总中", "Running")
                          : latestSynthesis?.status === "error"
                            ? tr("失败", "Failed")
                            : tr("查看结论", "View")}
                      </button>
                    ) : (
                      <span className="text-[11px] text-stone-300">{tr("待总结", "Pending")}</span>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
