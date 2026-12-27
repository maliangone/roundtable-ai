import { MarkdownActions } from "./MarkdownActions.tsx";
import { Brand, Avatar } from "./Identity.tsx";
import { CHAT } from "../../shared/chat.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Download,
  ExternalLink,
  GitCommitHorizontal,
  Globe,
  Loader2,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  User,
  XCircle,
} from "lucide-react";
import type {
  ChairFollowUpMode,
  Citation,
  Debate,
  ParticipantConfig,
  ProjectSummary,
  Provider,
  ReasoningEffort,
  Stance,
  ToolEvent,
  Turn,
} from "../api.ts";
import { formatReasoningLabel, getReasoningOptionsFor } from "../reasoning.ts";
import { useI18n } from "../i18n.tsx";
import { DebateTrajectory } from "./DebateTrajectory.tsx";
import { ReadAloud, Studio } from "./Studio.tsx";
import { MarkdownView } from "./MarkdownView.tsx";
import { ModelCombobox } from "./ModelCombobox.tsx";
import {
  computeSessionStats,
  formatCacheRate,
  formatCompactNumber,
  SessionStatsPanel,
} from "./SessionStatsPanel.tsx";

interface DebateViewProps {
  mapVersion: number;
  debate: Debate;
  project: ProjectSummary | null;
  providers: Provider[];
  turns: Turn[];
  running: boolean;
  synthesisStale: boolean;
  notices: Record<string, string[]>;
  onOpenProjectKb: (projectId: string) => void;
  onInterject: (message: string) => Promise<boolean>;
  onChairChat: (message: string, mode: ChairFollowUpMode, extraRounds?: number) => Promise<boolean>;
  onRetryTurn: (turnId: string) => Promise<void>;
  onCloneDebate: (debate: Debate) => void;
  onSynthesize: (synthesizer?: {
    providerId: string;
    model: string;
    reasoningEffort?: ReasoningEffort;
  }) => Promise<void>;
  onCancel: () => Promise<void>;
}

type PhaseTab = "synthesis" | "all" | number;

function StancePill({ stance }: { stance: Stance }) {
  const { tr } = useI18n();
  if (stance.status === "agree") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
        <CheckCircle2 className="h-3 w-3" />
        {tr("同意", "Agree")}
      </span>
    );
  }
  if (stance.status === "conditional_agree") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-medium text-sky-700">
        <AlertTriangle className="h-3 w-3" />
        {tr("有条件", "Cond.")}
      </span>
    );
  }
  if (stance.status === "disagree") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800">
        <XCircle className="h-3 w-3" />
        {tr("异议", "Dispute")}
      </span>
    );
  }
  return null;
}

function ToolTraces({ events }: { events: ToolEvent[] }) {
  const { tr } = useI18n();
  const [open, setOpen] = useState(false);
  if (!events || events.length === 0) return null;
  const runningCount = events.filter((e) => e.status === "running").length;
  const nativeCount = events.filter((e) => e.isNative).length;

  return (
    <div className="mb-3 rounded-lg border border-stone-200/80 bg-stone-50/80">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] font-medium text-stone-600 hover:text-stone-900 cursor-pointer"
      >
        <span className="inline-flex items-center gap-1.5">
          {runningCount > 0 ? (
            <Loader2 className="h-3 w-3 animate-spin text-blue-600" />
          ) : (
            <Globe className="h-3 w-3 text-stone-500" />
          )}
          {tr(`联网 ${events.length}`, `${events.length} searches`)}
          <span className="rounded border border-stone-200 bg-white px-1 py-0.5 text-[10px] text-stone-500">
            {nativeCount > 0 ? tr("原生", "Native") : tr("本地", "Local")}
          </span>
        </span>
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
      </button>
      {open && (
        <div className="space-y-1.5 border-t border-stone-200/70 px-2.5 py-2 text-[11px]">
          {events.map((ev) => (
            <div key={ev.id} className="rounded border border-stone-100 bg-white px-2 py-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] text-stone-500">{ev.name}</span>
                <span
                  className={`text-[10px] ${
                    ev.status === "running"
                      ? "text-blue-600"
                      : ev.status === "error"
                        ? "text-rose-600"
                        : "text-emerald-600"
                  }`}
                >
                  {ev.status === "running"
                    ? tr("检索中…", "Searching…")
                    : ev.summary || tr("完成", "Done")}
                </span>
              </div>
              {ev.input && (
                <div className="mt-0.5 truncate text-stone-700" title={ev.input}>
                  “{ev.input}”
                </div>
              )}
              {ev.urls && ev.urls.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {ev.urls.slice(0, 4).map((u) => {
                    let host = u.url;
                    try {
                      host = new URL(u.url).hostname;
                    } catch {
                      // keep raw url
                    }
                    return (
                      <a
                        key={u.url}
                        href={u.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex max-w-[200px] items-center gap-0.5 truncate rounded border border-stone-200/70 bg-stone-50 px-1.5 py-0.5 text-[10px] text-blue-600 hover:underline"
                      >
                        <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                        <span className="truncate">{u.title || host}</span>
                      </a>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function TurnCard({
  turn,
  participant,
  anonymousMode,
  hidden,
  turnNotices,
  highlighted,
  collapsed,
  onToggleCollapse,
  canRetry,
  onRetry,
}: {
  turn: Turn;
  participant: ParticipantConfig | undefined;
  anonymousMode: boolean;
  hidden: boolean;
  turnNotices: string[];
  highlighted: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  canRetry: boolean;
  onRetry: () => void;
}) {
  const { tr } = useI18n();
  const accent = participant?.color || "#57534e";
  const cacheRate =
    turn.usage && turn.usage.cachedInputTokens !== undefined && turn.usage.inputTokens > 0
      ? turn.usage.cachedInputTokens / turn.usage.inputTokens
      : null;

  return (
    <div
      id={`turn-${turn.id}`}
      className={`flex flex-col rounded-xl border bg-white shadow-xs overflow-hidden transition-all duration-300 ${
        highlighted ? "border-blue-500 ring-2 ring-blue-200" : "border-stone-200"
      }`}
      style={{ borderTopWidth: "3px", borderTopColor: accent }}
    >
      <div className="flex items-center justify-between gap-2 border-b border-stone-100 px-3.5 py-2">
        <button
          type="button"
          onClick={onToggleCollapse}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
          title={collapsed ? tr("展开", "Expand") : tr("折叠", "Collapse")}
        >
          {collapsed ? (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-stone-400" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-stone-400" />
          )}
          {participant && <Avatar label={participant.anonymousLabel} size={38} active={turn.status === "streaming"} />}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate text-sm font-semibold text-stone-900">
                {!hidden && <Brand source={turn} />} {turn.displayName}
              </span>
              {!hidden && anonymousMode && turn.anonymousLabel && (
                <span className="shrink-0 rounded bg-stone-100 px-1.5 py-0.5 text-[10px] font-medium text-stone-500">
                  {turn.anonymousLabel}
                </span>
              )}
              {participant?.reasoningEffort && (
                <span className="shrink-0 rounded bg-violet-50 px-1.5 py-0.5 text-[10px] font-medium text-violet-700">
                  {participant.reasoningEffort}
                </span>
              )}
              {participant?.roleHint && (
                <span className="shrink-0 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                  {participant.roleHint}
                </span>
              )}
            </div>
            {turn.model && !collapsed && (
              <div className="truncate font-mono text-[10px] text-stone-400">{turn.model}</div>
            )}
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {turn.status === "done" && turn.content && <ReadAloud text={turn.content} />}
          {turn.status === "streaming" && (
            <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] text-blue-700">
              <Loader2 className="h-3 w-3 animate-spin" />
              {tr("思考中", "Live")}
            </span>
          )}
          {turn.status === "done" && turn.stance && <StancePill stance={turn.stance} />}
          {turn.status === "done" && turn.durationMs > 0 && (
            <span className="text-[10px] text-stone-400 tabular-nums">
              {(turn.durationMs / 1000).toFixed(1)}s
            </span>
          )}
        </div>
      </div>

      {collapsed ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-[11px] text-stone-500">
          <span className="min-w-0 flex-1 truncate">
            {turn.status === "error"
              ? `${tr("失败：", "Error: ")}${turn.errorMessage || tr("未知错误", "Unknown")}`
              : turn.stance?.summary || turn.content.slice(0, 90) || tr("（已折叠）", "(Collapsed)")}
          </span>
          {turn.usage && (
            <span className="shrink-0 font-mono text-[10px] text-stone-400 tabular-nums">
              {formatCompactNumber(turn.usage.inputTokens)}/{formatCompactNumber(turn.usage.outputTokens)}
              {cacheRate !== null ? ` · ${formatCacheRate(cacheRate)}` : ""}
            </span>
          )}
        </div>
      ) : (
        <>
          <div className="flex-1 px-4 py-3.5">
            {turnNotices.map((n, i) => (
              <div
                key={i}
                className="mb-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] text-amber-800"
              >
                {n}
              </div>
            ))}
            {!hidden && <ToolTraces events={turn.toolEvents} />}
            {turn.status === "error" ? (
              <div className="space-y-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-700">
                <div>
                  {tr("调用失败：", "Error: ")}
                  {turn.errorMessage || tr("未知错误", "Unknown error")}
                </div>
                {canRetry && (
                  <button
                    type="button"
                    onClick={onRetry}
                    className="inline-flex items-center gap-1 rounded-md border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" />
                    {tr("重试", "Retry")}
                  </button>
                )}
              </div>
            ) : turn.content ? (
              <>
                <MarkdownView content={turn.content} />
                {turn.status === "done" && <div className="mt-3"><MarkdownActions text={turn.content}
                  title={`R${turn.roundNumber}-${turn.anonymousLabel || turn.displayName}`} sources={[...turn.citations, ...turn.toolEvents.flatMap(e => e.status === "done" ? e.urls ?? [] : [])]}/></div>}
              </>
            ) : turn.status === "streaming" ? (
              <div className="flex items-center gap-2 py-4 text-xs text-stone-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {tr("生成中…", "Generating…")}
              </div>
            ) : (
              <div className="py-3 text-xs italic text-stone-400">
                {tr("（仅含立场声明）", "(Stance block only)")}
              </div>
            )}
          </div>

          {turn.stance && turn.stance.status !== "unknown" && (
            <div className="border-t border-stone-100 bg-stone-50/70 px-4 py-2 text-xs">
              {turn.stance.summary && (
                <div className="text-stone-700">
                  <span className="font-medium text-stone-900">{tr("小结：", "Summary: ")}</span>
                  {turn.stance.summary}
                </div>
              )}
              {turn.stance.disagreements.length > 0 && (
                <div className="mt-1 text-amber-800">
                  <span className="font-medium">{tr("分歧：", "Disputes: ")}</span>
                  {turn.stance.disagreements.join(tr("；", "; "))}
                </div>
              )}
            </div>
          )}

          {turn.status === "done" && turn.usage && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 bg-stone-50/70 px-4 py-1.5 text-[10px] text-stone-500 tabular-nums">
              <span>
                {formatCompactNumber(turn.usage.inputTokens)} {tr("输入", "in")} ·{" "}
                {formatCompactNumber(turn.usage.outputTokens)} {tr("输出", "out")}
                {cacheRate !== null && ` · ${tr("缓存", "cache")} ${formatCacheRate(cacheRate)}`}
                {turn.usage.costUsd !== undefined && ` · $${turn.usage.costUsd.toFixed(4)}`}
              </span>
              {turn.durationMs > 0 && <span>{(turn.durationMs / 1000).toFixed(1)}s</span>}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function SourcesFooter({ sources }: { sources: Citation[] }) {
  const { tr } = useI18n();
  if (!sources || sources.length === 0) return null;
  return (
    <div className="mt-4 border-t border-stone-200/80 pt-3">
      <div className="mb-1.5 text-[11px] font-medium text-stone-500">
        {tr(`来源 (${sources.length})`, `Sources (${sources.length})`)}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {sources.map((s) => {
          let label = s.title || s.url;
          if (!s.title) {
            try {
              label = new URL(s.url).hostname;
            } catch {
              label = s.url;
            }
          }
          return (
            <a
              key={s.url}
              href={s.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex max-w-[260px] items-center gap-1 rounded-md border border-stone-200 bg-white px-2 py-1 text-[11px] text-blue-700 hover:bg-blue-50"
            >
              <ExternalLink className="h-3 w-3 shrink-0" />
              <span className="truncate">{label}</span>
            </a>
          );
        })}
      </div>
    </div>
  );
}

export function DebateView({
  mapVersion,
  debate: original,
  project,
  providers,
  turns: originalTurns,
  running,
  synthesisStale,
  notices,
  onOpenProjectKb,
  onInterject,
  onChairChat,
  onRetryTurn,
  onCloneDebate,
  onSynthesize,
  onCancel,
}: DebateViewProps) {
  const { locale, tr } = useI18n();
  const hidden = !!original.studio?.maskIdentities;
  // Project only the display data. Keep routing and future cloned configurations intact.
  const debate = useMemo(() => ({
    ...original,
    participants: original.participants.map(p => {
      if (hidden) return { ...p, displayName: p.anonymousLabel, model: "", roleHint: undefined, reasoningEffort: undefined };
      const provider = providers.find(item => item.id === p.providerId);
      return { ...p, presetId: provider?.presetId, protocol: provider?.protocol, kind: provider?.kind, baseUrl: provider?.baseUrl };
    }),
  }), [original, providers, hidden]);
  const turns = useMemo(() => originalTurns.map(t => {
    if (t.roundType === "human") return t;
    const p = providers.find(item => item.id === t.providerId);
    if (!hidden) return { ...t, presetId: p?.presetId, protocol: p?.protocol, kind: p?.kind, baseUrl: p?.baseUrl };
    return { ...t, displayName: t.anonymousLabel ?? tr("综合官", "Synthesizer"),
      model: null, providerId: t.participantId, errorMessage: null };
  }), [originalTurns, providers, hidden, tr]);
  const interjectRef = useRef<HTMLInputElement>(null);
  const [interjectText, setInterjectText] = useState("");
  const [followUpMode, setFollowUpMode] = useState<ChairFollowUpMode>("auto");
  const [extraRounds, setExtraRounds] = useState(1);
  const [sending, setSending] = useState(false);
  const [highlightedTurnId, setHighlightedTurnId] = useState<string | null>(null);
  const [selectedSynthIdx, setSelectedSynthIdx] = useState<number>(-1);

  // Navigation & progressive disclosure states
  const [activeTab, setActiveTab] = useState<PhaseTab>("all");
  const [userPinnedTab, setUserPinnedTab] = useState(false);
  const [showTrajectory, setShowTrajectory] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [topicExpanded, setTopicExpanded] = useState(false);
  const [synthPopoverOpen, setSynthPopoverOpen] = useState(false);
  const [collapsedRounds, setCollapsedRounds] = useState<Record<number, boolean>>({});
  const [collapsedCards, setCollapsedCards] = useState<Record<string, boolean>>({});
  const [synthesisCollapsed, setSynthesisCollapsed] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const synthPopoverRef = useRef<HTMLDivElement | null>(null);
  const initializedDebateIdRef = useRef<string | null>(null);
  const lastSynthTurnIdRef = useRef<string | null>(null);
  const lastChairTurnIdRef = useRef<string | null>(null);
  const lastMaxRoundRef = useRef<number>(0);

  const synthOptions = useMemo(() => {
    const out: Array<{ key: string; providerId: string; model: string; label: string }> = [];
    const seen = new Set<string>();
    for (const p of providers.filter((x) => x.enabled)) {
      const cleanName = p.name.replace(/\s*\(本机订阅\)/, "");
      const modelList = Array.from(new Set([p.defaultModel, ...p.models].filter(Boolean)));
      for (const m of modelList) {
        const key = `${p.id}::${m}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ key, providerId: p.id, model: m, label: `${cleanName} · ${m}` });
      }
    }
    return out;
  }, [providers]);

  const currentSynthKey = debate.synthesizer
    ? `${debate.synthesizer.providerId}::${debate.synthesizer.model}`
    : synthOptions[0]?.key ?? "";
  const [chosenSynthKey, setChosenSynthKey] = useState<string>(currentSynthKey);
  const [chosenSynthEffort, setChosenSynthEffort] = useState<ReasoningEffort | "">(
    debate.synthesizer?.reasoningEffort ?? ""
  );

  useEffect(() => {
    setChosenSynthKey(currentSynthKey);
    setChosenSynthEffort(debate.synthesizer?.reasoningEffort ?? "");
    setSelectedSynthIdx(-1);
  }, [debate.id, currentSynthKey, debate.synthesizer?.reasoningEffort]);

  // Close synthesizer popover on outside click / Escape
  useEffect(() => {
    if (!synthPopoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (synthPopoverRef.current && !synthPopoverRef.current.contains(e.target as Node)) {
        setSynthPopoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSynthPopoverOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [synthPopoverOpen]);

  const participantMap = useMemo(
    () => new Map(debate.participants.map((p) => [p.id, p])),
    [debate.participants]
  );

  const synthesisTurns = useMemo(
    () => turns.filter((t) => t.roundType === "synthesis"),
    [turns]
  );

  const activeSynthesisTurn =
    synthesisTurns.length > 0
      ? synthesisTurns[
          selectedSynthIdx >= 0 && selectedSynthIdx < synthesisTurns.length
            ? selectedSynthIdx
            : synthesisTurns.length - 1
        ]
      : null;

  const latestSynthesisTurn =
    synthesisTurns.length > 0 ? synthesisTurns[synthesisTurns.length - 1] : null;

  const chairQaTurns = useMemo(
    () =>
      turns.filter(
        (t) =>
          t.roundType === "chair_chat" ||
          (t.roundType === "human" && t.anonymousLabel === "to_chair")
      ),
    [turns]
  );

  const rounds = useMemo(() => {
    const map = new Map<number, Turn[]>();
    for (const t of turns) {
      if (t.roundType === "synthesis" || t.roundType === "chair_chat") continue;
      if (t.roundType === "human" && t.anonymousLabel === "to_chair") continue;
      const arr = map.get(t.roundNumber) ?? [];
      arr.push(t);
      map.set(t.roundNumber, arr);
    }
    return Array.from(map.entries()).sort((a, b) => a[0] - b[0]);
  }, [turns]);

  const stats = useMemo(() => computeSessionStats(debate, turns), [debate, turns]);

  // NEVER display an older report under a newer failed synthesis turn's model name
  const activeSynthFailed = activeSynthesisTurn?.status === "error";
  const synthMarkdown = activeSynthFailed
    ? ""
    : activeSynthesisTurn?.content || (!activeSynthesisTurn ? debate.synthesisContent : "") || "";
  const synthSources = activeSynthFailed
    ? []
    : activeSynthesisTurn?.citations?.length
      ? activeSynthesisTurn.citations
      : !activeSynthesisTurn
        ? debate.synthesisSources ?? []
        : [];
  const hasSynthesis = Boolean(synthMarkdown || activeSynthesisTurn);

  // Smart auto-focus: land on Conclusion when ready, follow live round / streaming synthesis
  useEffect(() => {
    const isNewDebate = initializedDebateIdRef.current !== debate.id;
    const isDebateRoundStreaming = turns.some(
      (t) => (t.roundType === "opening" || t.roundType === "debate") && t.status === "streaming"
    );
    const latestRoundNum = rounds.length > 0 ? rounds[rounds.length - 1][0] : 1;

    if (isNewDebate) {
      initializedDebateIdRef.current = debate.id;
      setUserPinnedTab(false);
      setCollapsedRounds({});
      setCollapsedCards({});
      setSynthesisCollapsed(false);
      setShowTrajectory(false);
      setShowStats(false);
      setTopicExpanded(false);
      lastSynthTurnIdRef.current = latestSynthesisTurn?.id ?? null;
      lastChairTurnIdRef.current = chairQaTurns.filter((t) => t.roundType === "chair_chat").at(-1)?.id ?? null;
      lastMaxRoundRef.current = latestRoundNum;

      if (hasSynthesis && !isDebateRoundStreaming) {
        setActiveTab("synthesis");
      } else {
        setActiveTab(latestRoundNum);
      }
      return;
    }

    const latestChairTurn = chairQaTurns.filter((t) => t.roundType === "chair_chat").at(-1);
    if (
      !userPinnedTab &&
      latestChairTurn &&
      latestChairTurn.id !== lastChairTurnIdRef.current
    ) {
      lastChairTurnIdRef.current = latestChairTurn.id;
      setActiveTab("synthesis");
      return;
    }

    // Wait until snapshot turns arrive for a debate where synthesis exists
    if (
      !userPinnedTab &&
      latestSynthesisTurn &&
      latestSynthesisTurn.id !== lastSynthTurnIdRef.current
    ) {
      lastSynthTurnIdRef.current = latestSynthesisTurn.id;
      setActiveTab("synthesis");
      setSynthesisCollapsed(false);
      scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    if (!userPinnedTab && running && !isDebateRoundStreaming && latestSynthesisTurn?.status === "streaming") {
      setActiveTab("synthesis");
      return;
    }

    if (latestRoundNum > lastMaxRoundRef.current) {
      lastMaxRoundRef.current = latestRoundNum;
      if (!userPinnedTab && running) {
        setActiveTab(latestRoundNum);
        scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
      }
    }
  }, [debate.id, hasSynthesis, latestSynthesisTurn?.id, latestSynthesisTurn?.status, rounds, running, turns, userPinnedTab]);

  function selectTab(tab: PhaseTab) {
    setUserPinnedTab(true);
    setActiveTab(tab);
    scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }

  function handleJumpToTurn(turnId: string, roundNumber: number) {
    setCollapsedCards((prev) => ({ ...prev, [turnId]: false }));
    setCollapsedRounds((prev) => ({ ...prev, [roundNumber]: false }));
    if (activeTab !== "all" && activeTab !== roundNumber) {
      setUserPinnedTab(true);
      setActiveTab(roundNumber);
    }
    setTimeout(() => {
      const el = document.getElementById(`turn-${turnId}`);
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      setHighlightedTurnId(turnId);
      setTimeout(() => setHighlightedTurnId((cur) => (cur === turnId ? null : cur)), 1800);
    }, 60);
  }

  function handleJumpToSynthesis() {
    setSynthesisCollapsed(false);
    if (activeTab === "all") {
      const el = document.getElementById("synthesis-section");
      el?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    setUserPinnedTab(true);
    setActiveTab("synthesis");
    scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }

  function setAllSectionsCollapsed(collapsed: boolean) {
    const nextRounds: Record<number, boolean> = {};
    for (const [rNum] of rounds) nextRounds[rNum] = collapsed;
    setCollapsedRounds(nextRounds);
    setSynthesisCollapsed(collapsed);
  }

  const effectiveSynthKey = synthOptions.some((o) => o.key === chosenSynthKey)
    ? chosenSynthKey
    : synthOptions[0]?.key ?? "";
  const effectiveSynthOpt = synthOptions.find((o) => o.key === effectiveSynthKey);
  const effectiveSynthProv = effectiveSynthOpt
    ? providers.find((x) => x.id === effectiveSynthOpt.providerId)
    : undefined;
  const effectiveSynthReasoning = effectiveSynthOpt
    ? getReasoningOptionsFor(effectiveSynthProv, effectiveSynthOpt.model)
    : { levels: [] as ReasoningEffort[] };

  async function triggerSynthesize() {
    if (hidden) {
      setSynthPopoverOpen(false);
      setSelectedSynthIdx(-1);
      setUserPinnedTab(false);
      await onSynthesize();
      return;
    }
    const picked = synthOptions.find((o) => o.key === effectiveSynthKey);
    if (!picked) return;
    setSynthPopoverOpen(false);
    setSelectedSynthIdx(-1);
    setUserPinnedTab(false);
    await onSynthesize({
      providerId: picked.providerId,
      model: picked.model,
      ...(chosenSynthEffort ? { reasoningEffort: chosenSynthEffort } : {}),
    });
  }

  const paused = !running && debate.studio?.quick && debate.status === "waiting_user";
  const batchCount = turns.filter(t => t.roundNumber === debate.currentRound && t.participantId && t.roundType !== "synthesis").length;
  async function handleInterject() {
    if ((!interjectText.trim() && !paused) || sending) return;
    setSending(true);
    try {
      const msg = interjectText.trim();
      const ok = debate.studio?.quick
        ? await onInterject(msg)
        : await onChairChat(msg, followUpMode, extraRounds);
      if (ok) {
        setInterjectText("");
        setUserPinnedTab(false);
      }
    } finally {
      setSending(false);
    }
  }

  const liveChat = running && debate.studio?.quick && latestSynthesisTurn?.status !== "streaming";
  const gridCols = debate.studio?.quick ? "grid-cols-1" :
    debate.participants.length <= 2
      ? "grid-cols-1 lg:grid-cols-2"
      : debate.participants.length === 3
        ? "grid-cols-1 lg:grid-cols-3"
        : "grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3";

  const showTopicToggle = debate.topic.length > 90 || Boolean(debate.context);

  const statsPillLabel = useMemo(() => {
    const base = tr(
      `${stats.apiCalls} 次 · ${stats.roundsRun} 轮`,
      `${stats.apiCalls} calls · ${stats.roundsRun}R`
    );
    if (stats.turnsWithUsage === 0) return base;
    const tokPart = `${formatCompactNumber(stats.totalTokens)} tok`;
    const cachePart =
      stats.cacheHitRate !== null
        ? ` · ${tr("缓存", "cache")} ${formatCacheRate(stats.cacheHitRate)}`
        : "";
    return `${base} · ${tokPart}${cachePart}`;
  }, [stats, tr]);

  const renderSynthesisCard = (collapsible = false) => {
    if (!hasSynthesis) {
      return (
        <div className="rounded-2xl border border-dashed border-stone-200 bg-white px-6 py-10 text-center">
          <Sparkles className="mx-auto h-6 w-6 text-stone-300" />
          <div className="mt-2 text-sm font-medium text-stone-700">
            {tr("尚未生成最终总结", "No conclusion yet")}
          </div>
          <p className="mt-1 text-xs text-stone-400">
            {tr(
              "辩论完成后会自动汇总，也可点击右上角「总结」提前生成。",
              "Synthesis runs automatically after debate, or click Summarize above."
            )}
          </p>
          {synthOptions.length > 0 && (
            <button
              type="button"
              onClick={() => void triggerSynthesize()}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-stone-800 cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {running ? tr("立即总结", "Summarize Now") : tr("立即生成总结", "Generate Summary")}
            </button>
          )}
        </div>
      );
    }

    return (
      <section
        id="synthesis-section"
        className={`rounded-2xl border p-5 shadow-[0_2px_12px_rgba(28,25,23,0.04)] ${
          activeSynthFailed
            ? "border-rose-200 bg-rose-50/40"
            : "border-emerald-200/90 bg-gradient-to-b from-emerald-50/50 via-white to-white"
        }`}
      >
        <div className={`flex flex-wrap items-center justify-between gap-2 ${synthesisCollapsed && collapsible ? "" : "mb-3.5"}`}>
          <div className="flex items-center gap-2.5">
            {collapsible && (
              <button
                type="button"
                onClick={() => setSynthesisCollapsed((v) => !v)}
                className="rounded p-0.5 text-stone-500 hover:bg-stone-100 cursor-pointer"
              >
                {synthesisCollapsed ? (
                  <ChevronRight className="h-4 w-4" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </button>
            )}
            <div
              className={`flex h-7 w-7 items-center justify-center rounded-lg text-white shadow-xs ${
                activeSynthFailed ? "bg-rose-600" : "bg-emerald-600"
              }`}
            >
              {activeSynthFailed ? <XCircle className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
            </div>
            <div>
              <h3 className="text-sm font-semibold text-stone-900">
                {activeSynthFailed
                  ? tr("总结生成失败", "Synthesis Failed")
                  : debate.status === "consensus"
                    ? tr("最终共识方案", "Final Consensus")
                    : tr("最终综合结论", "Synthesis Conclusion")}
              </h3>
              {activeSynthesisTurn?.model && (
                <div className="text-[11px] text-stone-500">
                  {activeSynthesisTurn.displayName.replace(/\s*·\s*(综合官|Synthesizer)$/, "")} ·{" "}
                  <span className="font-mono">{activeSynthesisTurn.model}</span>
                  {activeSynthesisTurn.usage && (
                    <span className="ml-2 font-mono text-[10px] text-stone-400 tabular-nums">
                      {formatCompactNumber(activeSynthesisTurn.usage.inputTokens)}/
                      {formatCompactNumber(activeSynthesisTurn.usage.outputTokens)} tok
                    </span>
                  )}
                </div>
              )}
            </div>
            {activeSynthesisTurn?.status === "streaming" && (
              <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {synthesisTurns.length > 1 && (
              <div className="flex flex-wrap items-center gap-1 rounded-lg bg-stone-100/80 p-0.5">
                {synthesisTurns.map((st, idx) => {
                  const isActive = st.id === activeSynthesisTurn?.id;
                  return (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => setSelectedSynthIdx(idx)}
                      className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                        isActive
                          ? st.status === "error"
                            ? "bg-rose-600 text-white shadow-xs"
                            : "bg-white text-emerald-800 shadow-xs"
                          : "text-stone-500 hover:text-stone-800"
                      }`}
                    >
                      v{idx + 1} · {st.model || st.displayName}
                    </button>
                  );
                })}
              </div>
            )}
            {activeSynthFailed && (
              <button
                type="button"
                onClick={() => void triggerSynthesize()}
                className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-rose-700 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {tr("重试", "Retry")}
              </button>
            )}
            {synthMarkdown && !running && <ReadAloud text={synthMarkdown} />}
            {synthMarkdown && <MarkdownActions key={activeSynthesisTurn?.id} text={synthMarkdown}
              title={debate.title + tr("-总结", "-summary")} sources={synthSources}/>}
          </div>
        </div>

        {!(synthesisCollapsed && collapsible) && (
          <>
            {activeSynthFailed ? (
              <div className="space-y-2 rounded-xl border border-rose-200 bg-white px-4 py-3 text-xs text-rose-700">
                <div>
                  {tr("错误：", "Error: ")}
                  {activeSynthesisTurn?.errorMessage || tr("总结模型调用失败", "Synthesis failed")}
                </div>
                {activeSynthesisTurn?.content && (
                  <div className="border-t border-rose-100 pt-2 text-stone-600">
                    <MarkdownView content={activeSynthesisTurn.content} />
                  </div>
                )}
              </div>
            ) : synthMarkdown ? (
              <MarkdownView content={synthMarkdown} />
            ) : (
              <div className="text-xs text-stone-500">
                {tr("正在汇总各方观点…", "Synthesizing arguments…")}
              </div>
            )}
            <SourcesFooter sources={synthSources} />
          </>
        )}
      </section>
    );
  };

  const renderRoundSection = (roundNum: number, roundTurns: Turn[], accordion: boolean) => {
    const humanTurns = debate.studio?.quick ? [] : roundTurns.filter((t) => t.roundType === "human");
    const modelTurns = roundTurns.filter((t) => t.roundType !== "human");
    const isRoundCollapsed = accordion && Boolean(collapsedRounds[roundNum]);
    const doneCount = modelTurns.filter((t) => t.status === "done").length;
    const failCount = modelTurns.filter((t) => t.status === "error").length;
    const searchTotal = modelTurns.reduce((s, t) => s + t.toolEvents.length, 0);

    return (
      <section key={roundNum} className="space-y-3">
        {humanTurns.map((h) => (
          <div
            key={h.id}
            className="flex items-start gap-2.5 rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-2.5 text-sm text-indigo-950"
          >
            <div className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white">
              <User className="h-3 w-3" />
            </div>
            <div>
              <div className="text-[11px] font-semibold text-indigo-700">
                {tr("主持人插话", "Moderator")}
              </div>
              <p className="mt-0.5 whitespace-pre-wrap text-xs">{h.content}</p>
            </div>
          </div>
        ))}

        {modelTurns.length > 0 && (
          <>
            {accordion ? (
              <button
                type="button"
                onClick={() =>
                  setCollapsedRounds((prev) => ({ ...prev, [roundNum]: !prev[roundNum] }))
                }
                className="flex w-full items-center gap-2.5 rounded-lg border border-stone-200 bg-white px-3.5 py-2 text-left transition hover:bg-stone-50 cursor-pointer"
              >
                {isRoundCollapsed ? (
                  <ChevronRight className="h-4 w-4 shrink-0 text-stone-400" />
                ) : (
                  <ChevronDown className="h-4 w-4 shrink-0 text-stone-400" />
                )}
                <span className="text-xs font-semibold text-stone-800">
                  {debate.studio?.quick ? `R${roundNum}` : roundNum === 1
                    ? tr("第 1 轮 · 盲答", "Round 1 · Blind")
                    : tr(`第 ${roundNum} 轮 · 质询`, `Round ${roundNum} · Critique`)}
                </span>
                <span className="text-[11px] text-stone-400 tabular-nums">
                  {doneCount}/{modelTurns.length} {tr("完成", "done")}
                  {failCount > 0 ? ` · ${failCount} ${tr("失败", "fail")}` : ""}
                  {searchTotal > 0 ? ` · ${searchTotal} ${tr("次联网", "search")}` : ""}
                </span>
              </button>
            ) : null}

            {!isRoundCollapsed && (
              <div className={`grid gap-4 ${gridCols}`}>
                {(debate.studio?.quick ? roundTurns : modelTurns).map((t) => t.roundType === "human" ?
                  <p key={t.id} className="ml-auto max-w-[85%] whitespace-pre-wrap break-words rounded-xl bg-indigo-50 p-3 text-sm text-indigo-900">{t.displayName} · {t.content}</p> : (
                  <TurnCard
                    key={t.id}
                    turn={t}
                    participant={t.participantId ? participantMap.get(t.participantId) : undefined}
                    anonymousMode={debate.anonymousMode}
                    hidden={hidden}
                    turnNotices={hidden ? [] : notices[t.id] ?? []}
                    highlighted={highlightedTurnId === t.id}
                    collapsed={Boolean(collapsedCards[t.id])}
                    onToggleCollapse={() =>
                      setCollapsedCards((prev) => ({ ...prev, [t.id]: !prev[t.id] }))
                    }
                    canRetry={!running && (t.roundType === "opening" || t.roundType === "debate")}
                    onRetry={() => void onRetryTurn(t.id)}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </section>
    );
  };

  return (
    <div className="debate-pane flex h-full flex-col">
      {/* Compact single-row Header */}
      <header className="relative z-20 flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#e8e5de] bg-white/85 px-5 py-2.5 backdrop-blur-md">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {hidden && <span title={tr("匿名展示", "Hidden identities")}><Brand source={{}} hidden size={23}/></span>}
            <h2 className="truncate text-sm font-semibold text-stone-900">{debate.title}</h2>
            {debate.status === "consensus" && (
              <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-800">
                <CheckCircle2 className="h-3 w-3" />
                {tr("共识", "Consensus")}
              </span>
            )}
            {debate.studio?.quick && <span className="shrink-0 text-xs text-sky-700">{tr("快聊", "Chat")}</span>}
            {debate.status === "deadlock" && (
              <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                <AlertTriangle className="h-3 w-3" />
                {debate.studio?.quick ? tr("已总结", "Summarized") : tr("有分歧", "Dispute")}
              </span>
            )}
            {debate.status === "error" && (
              <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-medium text-rose-700">
                <XCircle className="h-3 w-3" />
                {tr("出错", "Error")}
              </span>
            )}
            {running && (
              <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-medium text-blue-800">
                <Loader2 className="h-3 w-3 animate-spin" />
                {debate.studio?.quick ? batchCount + "/" + CHAT.turns : "R" + Math.max(debate.currentRound, 1) + "/" + debate.maxRounds}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-stone-500">
            {debate.participants.map((p) => (
              <span
                key={p.id}
                className="inline-flex shrink-0 items-center gap-1"
                title={hidden ? p.displayName : `${p.displayName} (${p.model}${p.reasoningEffort ? ` · ${p.reasoningEffort}` : ""})`}
              >
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: p.color }} />
                <span className="max-w-[120px] truncate">{p.displayName}</span>
              </span>
            ))}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {project && (
            <button
              type="button"
              onClick={() => onOpenProjectKb(project.id)}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 cursor-pointer"
            >
              <BookOpen className="h-3.5 w-3.5" />
              {tr("知识库", "KB")}
            </button>
          )}

          {synthOptions.length > 0 && (
            <div ref={synthPopoverRef} className="relative">
              <button
                type="button"
                onClick={() => setSynthPopoverOpen((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-stone-800 cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {tr("总结", "Summarize")}
                <ChevronDown className="h-3 w-3 opacity-80" />
              </button>

              {synthPopoverOpen && (
                <div className="fixed inset-x-3 top-24 z-30 mt-1.5 max-h-[65dvh] overflow-y-auto sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:w-[280px] space-y-2.5 rounded-xl border border-stone-200 bg-white p-3 shadow-xl animate-fade-in">
                  {!hidden && <><div className="text-[11px] font-medium text-stone-600">
                    {tr("选择总结模型", "Choose synthesizer")}
                  </div>
                  <ModelCombobox
                    value={effectiveSynthKey}
                    allowCustom={false}
                    options={synthOptions.map((o) => {
                      const prov = providers.find((x) => x.id === o.providerId);
                      return {
                        value: o.key,
                        label: o.label,
                        isDefault: Boolean(prov && prov.defaultModel === o.model),
                      };
                    })}
                    onChange={(nextKey) => {
                      setChosenSynthKey(nextKey);
                      const opt = synthOptions.find((o) => o.key === nextKey);
                      const prov = opt ? providers.find((x) => x.id === opt.providerId) : undefined;
                      const { levels } = opt
                        ? getReasoningOptionsFor(prov, opt.model)
                        : { levels: [] as ReasoningEffort[] };
                      if (chosenSynthEffort && !levels.includes(chosenSynthEffort)) {
                        setChosenSynthEffort("");
                      }
                    }}
                    placeholder={tr("搜索模型…", "Search model…")}
                  />
                  {effectiveSynthReasoning.levels.length > 0 && (
                    <select
                      value={chosenSynthEffort}
                      onChange={(e) => setChosenSynthEffort(e.target.value as ReasoningEffort | "")}
                      className="w-full rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs text-stone-700 focus:border-stone-400 focus:outline-none"
                    >
                      <option value="">
                        {effectiveSynthReasoning.defaultLevel
                          ? tr(
                              `默认 (${effectiveSynthReasoning.defaultLevel})`,
                              `Default (${effectiveSynthReasoning.defaultLevel})`
                            )
                          : tr("默认", "Default")}
                      </option>
                      {effectiveSynthReasoning.levels.map((lvl) => (
                        <option key={lvl} value={lvl}>
                          {formatReasoningLabel(lvl, locale)}
                        </option>
                      ))}
                    </select>
                  )}</>}
                  <button
                    type="button"
                    onClick={() => void triggerSynthesize()}
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-800 cursor-pointer"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {running
                      ? tr("立即总结", "Summarize Now")
                      : hasSynthesis
                        ? tr("重新总结", "Re-summarize")
                        : tr("开始总结", "Summarize")}
                  </button>
                </div>
              )}
            </div>
          )}

          {running && (
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
            >
              <Square className="h-3 w-3 fill-current" />
              {tr("停止", "Stop")}
            </button>
          )}
          <button
            type="button"
            onClick={() => onCloneDebate(original)}
            title={tr("复用此议题再开一局", "Clone into a new debate")}
            className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{tr("复用", "Clone")}</span>
          </button>
          <a
            href={`/api/debates/${encodeURIComponent(debate.id)}/export`}
            title={tr("导出 Markdown", "Export Markdown")}
            className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{tr("导出", "Export")}</span>
          </a>
        </div>
      </header>

      {/* Fixed Phase Tabs & Stats Strip (2 clean rows on mobile, 1 row on desktop) */}
      <nav className="relative z-10 flex shrink-0 flex-col gap-1.5 border-b border-[#e8e5de] bg-[#fbfaf7] px-3 py-1.5 sm:px-5 lg:flex-row lg:items-center lg:justify-between lg:gap-2">
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto pb-0.5 lg:pb-0">
          {/* Tab 1: Conclusion */}
          <button
            type="button"
            onClick={() => selectTab("synthesis")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
              activeTab === "synthesis"
                ? "bg-white text-stone-900 shadow-xs border border-stone-200"
                : hasSynthesis
                  ? "text-stone-600 hover:bg-stone-100 hover:text-stone-900"
                  : "text-stone-400 hover:bg-stone-100"
            }`}
          >
            {latestSynthesisTurn?.status === "streaming" ? (
              <Loader2 className="h-3 w-3 animate-spin text-emerald-600" />
            ) : latestSynthesisTurn?.status === "error" ? (
              <span className="h-2 w-2 rounded-full bg-rose-500" />
            ) : hasSynthesis ? (
              <span
                className={`h-2 w-2 rounded-full ${
                  debate.status === "consensus" ? "bg-emerald-500" : "bg-amber-500"
                }`}
              />
            ) : (
              <Sparkles className="h-3 w-3 opacity-50" />
            )}
            {tr("最终结论", "Conclusion")}
          </button>

          {/* Round tabs */}
          {rounds.map(([roundNum, roundTurns]) => {
            const mTurns = roundTurns.filter((t) => t.roundType !== "human");
            const streaming = mTurns.some((t) => t.status === "streaming");
            const failed = mTurns.filter((t) => t.status === "error").length;
            const active = activeTab === roundNum;
            return (
              <button
                key={roundNum}
                type="button"
                onClick={() => selectTab(roundNum)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                  active
                    ? "bg-white text-stone-900 shadow-xs border border-stone-200"
                    : "text-stone-600 hover:bg-stone-100 hover:text-stone-900"
                }`}
              >
                {streaming && <Loader2 className="h-3 w-3 animate-spin text-blue-600" />}
                {!streaming && failed > 0 && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-rose-500"
                    title={tr(`${failed} 个模型失败`, `${failed} failed`)}
                  />
                )}
                {debate.studio?.quick ? tr(`第 ${roundNum} 段`, `Chat ${roundNum}`) : tr(`第 ${roundNum} 轮`, `R${roundNum}`)}
              </button>
            );
          })}

          {/* All view tab */}
          <button
            type="button"
            onClick={() => selectTab("all")}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
              activeTab === "all"
                ? "bg-white text-stone-900 shadow-xs border border-stone-200"
                : "text-stone-500 hover:bg-stone-100 hover:text-stone-900"
            }`}
          >
            {tr("全部", "All")}
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1.5 lg:justify-end">
          {rounds.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setShowTrajectory((v) => {
                  if (!v) scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                  return !v;
                });
              }}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                showTrajectory
                  ? "border-stone-300 bg-white text-stone-900 shadow-xs"
                  : "border-transparent text-stone-500 hover:bg-stone-100 hover:text-stone-800"
              }`}
            >
              <GitCommitHorizontal className="h-3.5 w-3.5" />
              {tr("轨迹", "Matrix")}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setShowStats((v) => {
                if (!v) scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                return !v;
              });
            }}
            title={tr("查看本场 API 调用、Token 与缓存命中率", "View API calls, tokens, and cache hit rate")}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium tabular-nums transition cursor-pointer ${
              showStats
                ? "border-emerald-300 bg-emerald-50/80 text-emerald-800"
                : "border-stone-200 bg-white text-stone-600 hover:border-stone-300 hover:text-stone-900"
            }`}
          >
            <Activity className="h-3 w-3 shrink-0 text-emerald-600" />
            <span className="truncate">{statsPillLabel}</span>
          </button>
        </div>
      </nav>

      {/* Main scroll area */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-2 py-3 sm:px-5 sm:py-4 lg:px-6">
        <div className="mx-auto max-w-[1440px] space-y-4 animate-fade-in">
          {/* Expandable Session Stats & Trajectory Drawers pinned right beneath the tabs bar */}
          {showStats && <SessionStatsPanel masked={hidden} stats={stats} />}
          {showTrajectory && (
            <DebateTrajectory
              debate={debate}
              turns={turns}
              onJumpToTurn={handleJumpToTurn}
              onJumpToSynthesis={handleJumpToSynthesis}
            />
          )}
          <Studio ask={q => { setInterjectText(prev => prev ? prev + " " + q : q); interjectRef.current?.focus(); }} mapVersion={mapVersion} key={debate.id} debate={debate} turns={turns} running={running} jump={handleJumpToTurn} />

          {/* Slim collapsible topic strip */}
          <div className="rounded-xl border border-[#e6e3db] bg-white px-4 py-2.5">
            <div className="flex items-start justify-between gap-3">
              <p
                className={`min-w-0 flex-1 whitespace-pre-wrap text-xs leading-relaxed text-stone-700 ${
                  topicExpanded ? "" : "line-clamp-1"
                }`}
              >
                <span className="mr-1.5 font-semibold text-stone-400">{tr("议题", "TOPIC")}</span>
                {debate.topic}
              </p>
              {showTopicToggle && (
                <button
                  type="button"
                  onClick={() => setTopicExpanded((v) => !v)}
                  className="shrink-0 text-[11px] font-medium text-blue-600 hover:text-blue-700 cursor-pointer"
                >
                  {topicExpanded ? tr("收起", "Less") : tr("展开", "More")}
                </button>
              )}
            </div>
            {topicExpanded && debate.context && (
              <div className="mt-2 border-t border-stone-100 pt-2 text-xs leading-relaxed text-stone-500">
                <span className="font-medium text-stone-700">{tr("约束：", "Constraints: ")}</span>
                {debate.context}
              </div>
            )}
          </div>

          {/* Stale report banner after retrying a turn */}
          {synthesisStale && !running && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-2 text-xs text-amber-900">
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                {tr("发言已更新，建议重新总结。", "A turn was retried. Consider re-summarizing.")}
              </span>
              <button
                type="button"
                onClick={() => void triggerSynthesize()}
                className="rounded-lg bg-amber-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-amber-700 cursor-pointer"
              >
                {tr("重新总结", "Re-summarize")}
              </button>
            </div>
          )}

          {/* Phase Tab Body */}
          {activeTab === "synthesis" ? (
            <>
              {renderSynthesisCard(false)}
              {chairQaTurns.length > 0 && (
                <section className="space-y-3 pt-1">
                  <div className="flex items-center gap-2 text-xs font-semibold text-stone-600">
                    <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
                    {tr("与主持人追问对话", "Chair Follow-Up Conversation")}
                  </div>
                  <div className="space-y-2.5">
                    {chairQaTurns.map((t) =>
                      t.roundType === "human" ? (
                        <div key={t.id} className="flex justify-end">
                          <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-stone-900 px-3.5 py-2 text-xs leading-relaxed text-white whitespace-pre-wrap break-words">
                            {t.content}
                          </div>
                        </div>
                      ) : (
                        <div
                          key={t.id}
                          className="rounded-2xl rounded-tl-sm border border-stone-200 bg-white px-4 py-3 shadow-xs"
                        >
                          <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-stone-500">
                            <span className="inline-flex items-center gap-1.5 font-medium text-stone-800">
                              <Sparkles className="h-3 w-3 text-emerald-600" />
                              {t.displayName}
                              {!hidden && t.model && (
                                <span className="font-mono text-[10px] text-stone-400">{t.model}</span>
                              )}
                            </span>
                            <div className="flex items-center gap-1.5">
                              {t.status === "streaming" && (
                                <Loader2 className="h-3 w-3 animate-spin text-blue-600" />
                              )}
                              {t.status === "done" && t.content && <ReadAloud text={t.content} />}
                            </div>
                          </div>
                          {t.status === "error" ? (
                            <div className="text-xs text-rose-700">
                              {t.errorMessage || tr("回复失败", "Reply failed")}
                            </div>
                          ) : t.content ? (
                            <><MarkdownView content={t.content} />
                          {t.status === "done" && t.content && <MarkdownActions text={t.content} title={tr("主持人回复", "Chair reply")} sources={t.citations}/>}</>
                          ) : (
                            <div className="flex items-center gap-2 text-xs text-stone-400">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              {tr("主持人思考中…", "Chair thinking…")}
                            </div>
                          )}
                          {t.status === "done" && t.usage && (
                            <div className="mt-2 flex items-center justify-between border-t border-stone-100 pt-1.5 text-[10px] text-stone-500 tabular-nums">
                              <span>
                                {formatCompactNumber(t.usage.inputTokens)} {tr("输入", "in")} ·{" "}
                                {formatCompactNumber(t.usage.outputTokens)} {tr("输出", "out")}
                              </span>
                              {t.durationMs > 0 && <span>{(t.durationMs / 1000).toFixed(1)}s</span>}
                            </div>
                          )}
                        </div>
                      )
                    )}
                  </div>
                </section>
              )}
            </>
          ) : activeTab === "all" ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAllSectionsCollapsed(false)}
                    className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2 py-1 text-[11px] text-stone-600 hover:bg-stone-50 cursor-pointer"
                  >
                    <ChevronsUpDown className="h-3 w-3" />
                    {tr("全部展开", "Expand all")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setAllSectionsCollapsed(true)}
                    className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2 py-1 text-[11px] text-stone-600 hover:bg-stone-50 cursor-pointer"
                  >
                    <ChevronsDownUp className="h-3 w-3" />
                    {tr("全部折叠", "Collapse all")}
                  </button>
                </div>
                {hasSynthesis && (
                  <button
                    type="button"
                    onClick={handleJumpToSynthesis}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50/70 px-2.5 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 cursor-pointer"
                  >
                    <ArrowDown className="h-3 w-3" />
                    {tr("跳至结论", "Jump to conclusion")}
                  </button>
                )}
              </div>

              {rounds.map(([roundNum, roundTurns]) => renderRoundSection(roundNum, roundTurns, true))}
              {hasSynthesis && renderSynthesisCard(true)}
              {chairQaTurns.length > 0 && (
                <section className="space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-stone-600">
                    <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
                    {tr("与主持人追问对话", "Chair Follow-Up Conversation")}
                  </div>
                  {chairQaTurns.map((t) =>
                    t.roundType === "human" ? (
                      <div key={t.id} className="flex justify-end">
                        <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-stone-900 px-3.5 py-2 text-xs text-white whitespace-pre-wrap break-words">
                          {t.content}
                        </div>
                      </div>
                    ) : (
                      <div
                        key={t.id}
                        className="rounded-xl border border-stone-200 bg-white px-4 py-3 shadow-xs"
                      >
                        <div className="mb-1 text-[11px] font-medium text-stone-700">{t.displayName}</div>
                        <MarkdownView content={t.content || ""} />
                        {t.status === "done" && t.content && <MarkdownActions text={t.content} title={tr("主持人回复", "Chair reply")} sources={t.citations}/>}
                      </div>
                    )
                  )}
                </section>
              )}
            </>
          ) : (
            (() => {
              const found = rounds.find(([rNum]) => rNum === activeTab);
              if (!found) {
                if (running) {
                  return (
                    <div className={`grid gap-4 ${gridCols}`}>
                      {debate.participants.map((p) => (
                        <div
                          key={p.id}
                          className="rounded-xl border border-stone-200 bg-white p-4 shadow-xs"
                          style={{ borderTopWidth: "3px", borderTopColor: p.color }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <Avatar label={p.anonymousLabel} size={32} active />
                              <div className="min-w-0">
                                <div className="truncate text-sm font-semibold text-stone-900">
                                  {p.displayName}
                                </div>
                                {!hidden && (
                                  <div className="truncate font-mono text-[10px] text-stone-400">
                                    {p.model}
                                  </div>
                                )}
                              </div>
                            </div>
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] text-blue-700">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              {tr("准备中", "Starting")}
                            </span>
                          </div>
                          <div className="mt-3 flex items-center gap-2 text-xs text-stone-400">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            {tr("正在建立推理连接并准备首轮作答…", "Connecting and preparing opening response…")}
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                }
                return (
                  <div className="rounded-xl border border-dashed border-stone-200 bg-white px-6 py-8 text-center text-xs text-stone-400">
                    {tr("该轮暂无发言", "No turns in this round yet")}
                  </div>
                );
              }
              return renderRoundSection(found[0], found[1], false);
            })()
          )}
        </div>
      </div>

      {/* Human moderator bar */}
      <footer className="shrink-0 border-t border-[#e8e5de] bg-white/90 px-3 py-2 sm:px-5 sm:py-2.5 backdrop-blur-md">
        {debate.studio?.quick && (liveChat || paused) && <div className="mx-auto mb-1 flex max-w-[1440px] flex-wrap items-center gap-2 text-[11px] text-stone-600">
          <span>{paused ? tr("已暂停 · 继续或点上方总结", "Paused · continue or summarize") : tr("点名", "Address")}</span>
          {debate.participants.map(p => <button key={p.id} type="button" className="rounded-md border bg-white px-2 py-1"
            title={p.displayName} onClick={() => {
              setInterjectText(text => "@" + p.anonymousLabel.slice(-1) + " " + text.replace(/^@[A-J]\s*/i, ""));
              interjectRef.current?.focus();
            }}><Avatar label={p.anonymousLabel} size={20} /> @{p.anonymousLabel.slice(-1)}</button>)}
        </div>}
        {!debate.studio?.quick && !running && (
          <div className="mx-auto mb-1.5 flex max-w-[1440px] flex-wrap items-center gap-1.5 text-[11px]">
            {(
              [
                { value: "auto" as ChairFollowUpMode, label: tr("主持人调度", "Chair Auto") },
                { value: "chair" as ChairFollowUpMode, label: tr("仅问主持人", "Ask Chair 1:1") },
                { value: "debate" as ChairFollowUpMode, label: tr("再辩论", "Debate More") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setFollowUpMode(opt.value)}
                className={`rounded-md border px-2 py-0.5 font-medium transition cursor-pointer ${
                  followUpMode === opt.value
                    ? "border-stone-900 bg-stone-900 text-white"
                    : "border-stone-200 bg-stone-50 text-stone-600 hover:bg-stone-100"
                }`}
              >
                {opt.label}
              </button>
            ))}
            {followUpMode === "debate" && (
              <select
                value={extraRounds}
                onChange={(e) => setExtraRounds(Number(e.target.value))}
                aria-label={tr("增加轮数", "Extra rounds")}
                className="rounded-md border border-stone-200 bg-white px-1.5 py-0.5 text-[11px] text-stone-700 focus:outline-none"
              >
                <option value={1}>{tr("1 轮", "1 round")}</option>
                <option value={2}>{tr("2 轮", "2 rounds")}</option>
                <option value={3}>{tr("3 轮", "3 rounds")}</option>
              </select>
            )}
          </div>
        )}
        <div className="mx-auto flex max-w-[1440px] items-center gap-2">
          <input
            type="text"
            ref={interjectRef}
            value={interjectText}
            onChange={(e) => setInterjectText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (!running || liveChat)) {
                e.preventDefault();
                void handleInterject();
              }
            }}
            disabled={running && !liveChat}
            placeholder={
              paused
                ? tr("补充问题，或直接继续…", "Ask or continue…")
                : liveChat
                  ? tr("加入快聊，下一位会看到你的话…", "Join in before the next speaker…")
                  : running
                    ? tr("本轮进行中，结束后可继续…", "Round in progress…")
                    : followUpMode === "chair"
                      ? tr("直接向主持人追问最终方案细节…", "Ask the Chair about the conclusion…")
                      : followUpMode === "debate"
                        ? tr(`补充指令，让各模型再辩论 ${extraRounds} 轮…`, `Steer the panel for ${extraRounds} more round(s)…`)
                        : tr("向主持人提问，或让主持人安排继续辩论…", "Ask the Chair or instruct them to run more rounds…")
            }
            className="min-w-0 flex-1 rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2 text-xs text-stone-900 placeholder:text-stone-400 focus:border-stone-400 focus:bg-white focus:outline-none disabled:opacity-60"
          />
          <button
            type="button"
            onClick={handleInterject}
            disabled={(running && !liveChat) || sending || (!paused && !interjectText.trim())}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-stone-900 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
          >
            {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            {paused && !interjectText.trim()
              ? tr("继续快聊", "Continue")
              : debate.studio?.quick
                ? tr("发送", "Send")
                : followUpMode === "debate"
                  ? tr(`辩论 ${extraRounds} 轮`, `Run ${extraRounds}R`)
                  : tr("发送", "Send")}
          </button>
        </div>
      </footer>
    </div>
  );
}
