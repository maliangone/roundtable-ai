import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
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
import { MarkdownView } from "./MarkdownView.tsx";
import { ModelCombobox } from "./ModelCombobox.tsx";

interface DebateViewProps {
  debate: Debate;
  project: ProjectSummary | null;
  providers: Provider[];
  turns: Turn[];
  running: boolean;
  synthesisStale: boolean;
  notices: Record<string, string[]>;
  onOpenProjectKb: (projectId: string) => void;
  onInterject: (message: string) => Promise<boolean>;
  onRetryTurn: (turnId: string) => Promise<void>;
  onCloneDebate: (debate: Debate) => void;
  onSynthesize: (synthesizer?: {
    providerId: string;
    model: string;
    reasoningEffort?: ReasoningEffort;
  }) => Promise<void>;
  onCancel: () => Promise<void>;
}

function StancePill({ stance }: { stance: Stance }) {
  const { tr } = useI18n();
  if (stance.status === "agree") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
        <CheckCircle2 className="h-3 w-3" />
        {tr("同意共识", "Consensus")}
      </span>
    );
  }
  if (stance.status === "conditional_agree") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-700">
        <AlertTriangle className="h-3 w-3" />
        {tr("有条件同意", "Conditional")}
      </span>
    );
  }
  if (stance.status === "disagree") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
        <XCircle className="h-3 w-3" />
        {tr("存在异议", "Disagree")}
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
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] font-medium text-stone-600 hover:text-stone-900 cursor-pointer"
      >
        <span className="inline-flex items-center gap-1.5">
          {runningCount > 0 ? (
            <Loader2 className="h-3 w-3 animate-spin text-blue-600" />
          ) : (
            <Globe className="h-3 w-3 text-stone-500" />
          )}
          {tr(`联网检索 ${events.length} 次`, `${events.length} web searches`)}
          <span className="rounded bg-white px-1 py-0.5 text-[10px] text-stone-500 border border-stone-200">
            {nativeCount > 0 ? tr("原生", "Native") : tr("本地工具", "Local")}
          </span>
        </span>
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
      </button>
      {open && (
        <div className="space-y-1.5 border-t border-stone-200/70 px-2.5 py-2 text-[11px]">
          {events.map((ev) => (
            <div key={ev.id} className="rounded bg-white px-2 py-1.5 border border-stone-100">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] text-stone-500">
                  {ev.isNative ? tr("原生 · ", "Native · ") : tr("本地 · ", "Local · ")}
                  {ev.name}
                </span>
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
                  {ev.urls.slice(0, 4).map((u) => (
                    <a
                      key={u.url}
                      href={u.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex max-w-[200px] items-center gap-0.5 truncate rounded bg-stone-50 px-1.5 py-0.5 text-[10px] text-blue-600 hover:underline border border-stone-200/70"
                    >
                      <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                      <span className="truncate">{u.title || new URL(u.url).hostname}</span>
                    </a>
                  ))}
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
  turnNotices,
  highlighted,
  canRetry,
  onRetry,
}: {
  turn: Turn;
  participant: ParticipantConfig | undefined;
  anonymousMode: boolean;
  turnNotices: string[];
  highlighted: boolean;
  canRetry: boolean;
  onRetry: () => void;
}) {
  const { tr } = useI18n();
  const accent = participant?.color || "#57534e";

  return (
    <div
      id={`turn-${turn.id}`}
      className={`flex flex-col rounded-xl border bg-white shadow-xs overflow-hidden transition-all duration-300 ${
        highlighted ? "border-blue-500 ring-2 ring-blue-200" : "border-stone-200"
      }`}
      style={{ borderTopWidth: "3px", borderTopColor: accent }}
    >
      <div className="flex items-start justify-between gap-2 border-b border-stone-100 px-4 py-2.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-semibold text-stone-900">{turn.displayName}</span>
            {anonymousMode && turn.anonymousLabel && (
              <span className="shrink-0 rounded bg-stone-100 px-1.5 py-0.5 text-[10px] font-medium text-stone-500">
                {turn.anonymousLabel}
              </span>
            )}
            {participant?.reasoningEffort && (
              <span className="shrink-0 rounded bg-violet-50 px-1.5 py-0.5 text-[10px] font-medium text-violet-700">
                {tr("推理: ", "Effort: ")}
                {participant.reasoningEffort}
              </span>
            )}
            {participant?.roleHint && (
              <span className="shrink-0 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                {participant.roleHint}
              </span>
            )}
          </div>
          {turn.model && (
            <div className="truncate font-mono text-[11px] text-stone-400">{turn.model}</div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {turn.status === "streaming" && (
            <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] text-blue-700">
              <Loader2 className="h-3 w-3 animate-spin" />
              {tr("思考中", "Thinking")}
            </span>
          )}
          {turn.status === "done" && turn.stance && <StancePill stance={turn.stance} />}
          {turn.status === "done" && turn.durationMs > 0 && (
            <span className="text-[10px] text-stone-400">{(turn.durationMs / 1000).toFixed(1)}s</span>
          )}
        </div>
      </div>

      <div className="flex-1 px-4 py-3.5">
        {turnNotices.map((n, i) => (
          <div
            key={i}
            className="mb-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] text-amber-800"
          >
            {n}
          </div>
        ))}
        <ToolTraces events={turn.toolEvents} />
        {turn.status === "error" ? (
          <div className="space-y-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-700">
            <div>
              {tr("调用失败：", "Error: ")}
              {turn.errorMessage || tr("未知错误", "Unknown error")}
            </div>
            {canRetry && (
              <button
                onClick={onRetry}
                className="inline-flex items-center gap-1 rounded-md border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" />
                {tr("重试此模型", "Retry Turn")}
              </button>
            )}
          </div>
        ) : turn.content ? (
          <MarkdownView content={turn.content} />
        ) : turn.status === "streaming" ? (
          <div className="flex items-center gap-2 py-4 text-xs text-stone-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {tr("正在生成回答…", "Generating response…")}
          </div>
        ) : (
          <div className="py-3 text-xs italic text-stone-400">
            {tr("（该回合仅包含立场声明，无正文输出）", "(This turn contained only a stance block.)")}
          </div>
        )}
      </div>

      {turn.stance && turn.stance.status !== "unknown" && (
        <div className="border-t border-stone-100 bg-stone-50/70 px-4 py-2.5 text-xs">
          {turn.stance.summary && (
            <div className="text-stone-700">
              <span className="font-medium text-stone-900">{tr("立场小结：", "Summary: ")}</span>
              {turn.stance.summary}
            </div>
          )}
          {turn.stance.disagreements.length > 0 && (
            <div className="mt-1 text-amber-800">
              <span className="font-medium">{tr("未决分歧：", "Disagreements: ")}</span>
              {turn.stance.disagreements.join(tr("；", "; "))}
            </div>
          )}
        </div>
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
        {tr(`参考来源汇总 (${sources.length})`, `Reference Sources (${sources.length})`)}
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
  debate,
  project,
  providers,
  turns,
  running,
  synthesisStale,
  notices,
  onOpenProjectKb,
  onInterject,
  onRetryTurn,
  onCloneDebate,
  onSynthesize,
  onCancel,
}: DebateViewProps) {
  const { locale, tr } = useI18n();
  const [interjectText, setInterjectText] = useState("");
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState(false);
  const [highlightedTurnId, setHighlightedTurnId] = useState<string | null>(null);
  const [selectedSynthIdx, setSelectedSynthIdx] = useState<number>(-1);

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

  const rounds = useMemo(() => {
    const map = new Map<number, Turn[]>();
    for (const t of turns) {
      if (t.roundType === "synthesis") continue;
      const arr = map.get(t.roundNumber) ?? [];
      arr.push(t);
      map.set(t.roundNumber, arr);
    }
    return Array.from(map.entries()).sort((a, b) => a[0] - b[0]);
  }, [turns]);

  // NEVER display an older report under a newer failed synthesis turn's model name (#7)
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

  function handleJumpToTurn(turnId: string) {
    const el = document.getElementById(`turn-${turnId}`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightedTurnId(turnId);
    setTimeout(() => setHighlightedTurnId((cur) => (cur === turnId ? null : cur)), 1800);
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
    const picked = synthOptions.find((o) => o.key === effectiveSynthKey);
    if (!picked) return;
    setSelectedSynthIdx(-1);
    await onSynthesize({
      providerId: picked.providerId,
      model: picked.model,
      ...(chosenSynthEffort ? { reasoningEffort: chosenSynthEffort } : {}),
    });
  }

  async function handleCopy() {
    if (!synthMarkdown) return;
    await navigator.clipboard.writeText(synthMarkdown);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  async function handleInterject() {
    if (!interjectText.trim() || sending) return;
    setSending(true);
    try {
      const ok = await onInterject(interjectText.trim());
      if (ok) setInterjectText("");
    } finally {
      setSending(false);
    }
  }

  const gridCols =
    debate.participants.length <= 2
      ? "grid-cols-1 lg:grid-cols-2"
      : debate.participants.length === 3
        ? "grid-cols-1 lg:grid-cols-3"
        : "grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3";

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <header className="relative z-20 flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#e8e5de] bg-white/85 px-6 py-3.5 backdrop-blur-md">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-base font-semibold text-stone-900">{debate.title}</h2>
            {debate.status === "consensus" && (
              <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {tr("已达成共识", "Consensus Reached")}
              </span>
            )}
            {debate.status === "deadlock" && (
              <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800">
                <AlertTriangle className="h-3.5 w-3.5" />
                {tr("仍有分歧（已汇总）", "Open Disagreements")}
              </span>
            )}
            {running && (
              <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-blue-100 px-2.5 py-0.5 text-xs font-medium text-blue-800">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {tr(
                  `第 ${Math.max(debate.currentRound, 1)} / ${debate.maxRounds} 轮进行中`,
                  `Round ${Math.max(debate.currentRound, 1)} / ${debate.maxRounds}`
                )}
              </span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-stone-500">
            {debate.participants.map((p) => (
              <span key={p.id} className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: p.color }} />
                {p.displayName} ({p.model}
                {p.reasoningEffort ? ` · ${p.reasoningEffort}` : ""})
              </span>
            ))}
            <span>·</span>
            <span>{debate.anonymousMode ? tr("匿名互评", "Anonymous") : tr("实名辩论", "Named")}</span>
          </div>
        </div>

        <div className="flex flex-wrap shrink-0 items-center gap-2">
          {project && (
            <button
              onClick={() => onOpenProjectKb(project.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 cursor-pointer"
            >
              <BookOpen className="h-3.5 w-3.5" />
              {project.name} · {tr("知识库", "KB")}
            </button>
          )}
          {synthOptions.length > 0 && (
            <div className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-stone-50 p-0.5">
              <ModelCombobox
                value={effectiveSynthKey}
                allowCustom={false}
                compact
                options={synthOptions.map((o) => {
                  const prov = providers.find((x) => x.id === o.providerId);
                  return {
                    value: o.key,
                    label: `${tr("总结：", "Synth: ")}${o.label}`,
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
                title={tr(
                  "指定最终总结模型（可选任意模型，不限于参会者）",
                  "Pick synthesizer model (any enabled model)"
                )}
                className="w-[215px]"
              />
              {effectiveSynthReasoning.levels.length > 0 && (
                <select
                  value={chosenSynthEffort}
                  onChange={(e) => setChosenSynthEffort(e.target.value as ReasoningEffort | "")}
                  title={tr("总结模型 Reasoning 推理强度", "Synthesizer reasoning effort")}
                  className="rounded-md border border-stone-200/70 bg-white px-1.5 py-0.5 text-[10px] font-medium text-stone-600 focus:outline-none"
                >
                  <option value="">
                    {effectiveSynthReasoning.defaultLevel
                      ? tr(
                          `推理: 默认(${effectiveSynthReasoning.defaultLevel})`,
                          `Effort: Default(${effectiveSynthReasoning.defaultLevel})`
                        )
                      : tr("推理: 默认", "Effort: Default")}
                  </option>
                  {effectiveSynthReasoning.levels.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {formatReasoningLabel(lvl, locale)}
                    </option>
                  ))}
                </select>
              )}
              <button
                onClick={() => void triggerSynthesize()}
                className="inline-flex items-center gap-1 rounded-md bg-stone-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-stone-800 cursor-pointer"
              >
                <Sparkles className="h-3 w-3" />
                {running ? tr("立即总结", "Synthesize Now") : tr("用此模型总结", "Synthesize")}
              </button>
            </div>
          )}
          {running && (
            <button
              onClick={onCancel}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
            >
              <Square className="h-3 w-3 fill-current" />
              {tr("停止", "Stop")}
            </button>
          )}
          <button
            onClick={() => onCloneDebate(debate)}
            title={tr("基于此议题和模型配置再开一局", "Clone topic and models into a new debate")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {tr("复用再开", "Clone")}
          </button>
          <a
            href={`/api/debates/${encodeURIComponent(debate.id)}/export`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
          >
            <Download className="h-3.5 w-3.5" />
            {tr("导出", "Export")}
          </a>
        </div>
      </header>

      {/* Main scroll area */}
      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-[1440px] space-y-6 animate-fade-in">
          {/* Topic card */}
          <div className="rounded-2xl border border-[#e6e3db] bg-white px-6 py-4.5 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
            <div className="text-[11px] font-semibold tracking-wider text-stone-400">
              {tr("原始议题", "TOPIC")}
            </div>
            <p className="mt-1.5 whitespace-pre-wrap text-[14.5px] leading-relaxed text-stone-800">
              {debate.topic}
            </p>
            {debate.context && (
              <div className="mt-3 border-t border-[#f0eee9] pt-2.5 text-xs leading-relaxed text-stone-600">
                <span className="font-medium text-stone-700">{tr("约束条件：", "Constraints: ")}</span>
                {debate.context}
              </div>
            )}
          </div>

          {/* Trajectory matrix (traceable stance evolution) */}
          <DebateTrajectory debate={debate} turns={turns} onJumpToTurn={handleJumpToTurn} />

          {/* Stale report banner after retrying a turn (#8) */}
          {synthesisStale && !running && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-2.5 text-xs text-amber-900">
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                {tr(
                  "有参会模型刚重试更新了发言，当前总结报告可能已过期，建议重新生成。",
                  "A participant turn was retried. The current synthesis report may be outdated."
                )}
              </span>
              <button
                onClick={() => void triggerSynthesize()}
                className="rounded-lg bg-amber-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-amber-700 cursor-pointer"
              >
                {tr("立即重新总结", "Re-synthesize")}
              </button>
            </div>
          )}

          {/* Synthesis card (pinned near top when ready, streaming, or failed) */}
          {(synthMarkdown || activeSynthesisTurn?.status === "streaming" || activeSynthFailed) && (
            <section
              className={`rounded-2xl border p-6 shadow-[0_2px_12px_rgba(28,25,23,0.04)] ${
                activeSynthFailed
                  ? "border-rose-200 bg-rose-50/40"
                  : "border-emerald-200/90 bg-gradient-to-b from-emerald-50/50 via-white to-white"
              }`}
            >
              <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div
                    className={`flex h-8 w-8 items-center justify-center rounded-xl text-white shadow-xs ${
                      activeSynthFailed ? "bg-rose-600" : "bg-emerald-600"
                    }`}
                  >
                    {activeSynthFailed ? <XCircle className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-stone-900">
                      {activeSynthFailed
                        ? tr("综合报告生成失败", "Synthesis Failed")
                        : debate.status === "consensus"
                          ? tr("最终共识方案", "Final Consensus Solution")
                          : tr("综合汇总报告", "Synthesis Report")}
                    </h3>
                    {activeSynthesisTurn?.model && (
                      <div className="text-[11px] text-stone-500">
                        {tr("总结模型：", "Synthesizer: ")}
                        {activeSynthesisTurn.displayName} ({activeSynthesisTurn.model})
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
                            {st.status === "error" ? tr(" (失败)", " (failed)") : ""}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {activeSynthFailed && (
                    <button
                      onClick={() => void triggerSynthesize()}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-rose-700 cursor-pointer"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {tr("重试总结", "Retry Synthesis")}
                    </button>
                  )}
                  {synthMarkdown && (
                    <button
                      onClick={handleCopy}
                      className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50 cursor-pointer"
                    >
                      {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                      {copied ? tr("已复制", "Copied") : tr("复制方案", "Copy")}
                    </button>
                  )}
                </div>
              </div>
              {activeSynthFailed ? (
                <div className="space-y-2 rounded-xl border border-rose-200 bg-white px-4 py-3 text-xs text-rose-700">
                  <div>
                    {tr("错误原因：", "Error: ")}
                    {activeSynthesisTurn?.errorMessage || tr("总结模型调用失败", "Synthesis model failed")}
                  </div>
                  {activeSynthesisTurn?.content && (
                    <div className="border-t border-rose-100 pt-2 text-stone-600">
                      <div className="mb-1 text-[10px] font-medium text-stone-400">
                        {tr("已接收的部分内容：", "Partial output:")}
                      </div>
                      <MarkdownView content={activeSynthesisTurn.content} />
                    </div>
                  )}
                </div>
              ) : synthMarkdown ? (
                <MarkdownView content={synthMarkdown} />
              ) : (
                <div className="text-xs text-stone-500">
                  {tr("正在汇总各方观点与证据…", "Synthesizing arguments and evidence…")}
                </div>
              )}
              <SourcesFooter sources={synthSources} />
            </section>
          )}

          {/* Rounds */}
          {rounds.map(([roundNum, roundTurns]) => {
            const humanTurns = roundTurns.filter((t) => t.roundType === "human");
            const modelTurns = roundTurns.filter((t) => t.roundType !== "human");
            return (
              <section key={roundNum} className="space-y-4">
                {humanTurns.map((h) => (
                  <div
                    key={h.id}
                    className="flex items-start gap-3 rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-3 text-sm text-indigo-950"
                  >
                    <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white">
                      <User className="h-3.5 w-3.5" />
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-indigo-700">
                        {tr("人类主持人插话", "Human Moderator")}
                      </div>
                      <p className="mt-0.5 whitespace-pre-wrap">{h.content}</p>
                    </div>
                  </div>
                ))}

                {modelTurns.length > 0 && (
                  <>
                    <div className="flex items-center gap-3">
                      <h3 className="text-xs font-semibold tracking-wide text-stone-600">
                        {roundNum === 1
                          ? tr("第 1 轮 · 独立盲答", "Round 1 · Blind Opening")
                          : tr(`第 ${roundNum} 轮 · 交叉质询与修正`, `Round ${roundNum} · Cross-Examination`)}
                      </h3>
                      <div className="h-px flex-1 bg-stone-200" />
                    </div>
                    <div className={`grid gap-4 ${gridCols}`}>
                      {modelTurns.map((t) => (
                        <TurnCard
                          key={t.id}
                          turn={t}
                          participant={t.participantId ? participantMap.get(t.participantId) : undefined}
                          anonymousMode={debate.anonymousMode}
                          turnNotices={notices[t.id] ?? []}
                          highlighted={highlightedTurnId === t.id}
                          canRetry={!running && (t.roundType === "opening" || t.roundType === "debate")}
                          onRetry={() => void onRetryTurn(t.id)}
                        />
                      ))}
                    </div>
                  </>
                )}
              </section>
            );
          })}
        </div>
      </div>

      {/* Human moderator bar */}
      <footer className="shrink-0 border-t border-[#e8e5de] bg-white/90 px-6 py-3 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1440px] items-center gap-2.5">
          <input
            type="text"
            value={interjectText}
            onChange={(e) => setInterjectText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !running) {
                e.preventDefault();
                void handleInterject();
              }
            }}
            disabled={running}
            placeholder={
              running
                ? tr(
                    "当前轮次进行中，结束后可插话引导下一轮…",
                    "Round in progress. You can steer the next round once it finishes…"
                  )
                : tr(
                    "作为主持人插话：补充新约束、否决某个方向或追问细节，然后继续辩论…",
                    "Interject as moderator: add constraints, veto an option, or ask a follow-up…"
                  )
            }
            className="flex-1 rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-stone-400 focus:bg-white focus:outline-none disabled:opacity-60"
          />
          <button
            onClick={handleInterject}
            disabled={running || sending || !interjectText.trim()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {tr("插话并继续辩论", "Interject & Continue")}
          </button>
        </div>
      </footer>
    </div>
  );
}
