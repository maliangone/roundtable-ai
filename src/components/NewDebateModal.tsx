import { DiscussionGroups, useDiscussionGroups } from "./DiscussionGroups.tsx";
import { mention } from "../../shared/groups.ts";
import { Brand, Avatar } from "./Identity.tsx";
import { helpers } from "../../shared/helpers.ts";
import { useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  FolderKanban,
  Globe,
  Loader2,
  Plus,
  Settings2,
  ShieldCheck,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import type { AppSettings, ProjectSummary, Provider, ReasoningEffort, SearchMode } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { formatReasoningLabel, getReasoningOptionsFor } from "../reasoning.ts";
import { ModelCombobox } from "./ModelCombobox.tsx";

export interface DebateDraft {
  topic: string;
  context?: string;
  maxRounds?: number;
  anonymousMode?: boolean;
  maskIdentities?: boolean;
  searchMode?: SearchMode;
  projectId?: string | null;
  useProjectMemory?: boolean;
  synthesizer?: { providerId: string; model: string; reasoningEffort?: ReasoningEffort } | null;
  participants?: Array<{
    providerId: string;
    model: string;
    roleHint?: string;
    reasoningEffort?: ReasoningEffort;
  }>;
}

const SCENARIO_TEMPLATES: Array<{
  labelZh: string;
  labelEn: string;
  contextHintZh: string;
  contextHintEn: string;
  maxRounds: number;
  anonymousMode: boolean;
  searchMode: SearchMode;
}> = [
  {
    labelZh: "技术选型",
    labelEn: "Tech Stack",
    contextHintZh: "请从性能、Windows 兼容性、生态成熟度、长期维护成本和迁移代价五个维度对比，并给出最终落地建议。",
    contextHintEn: "Compare along performance, Windows compatibility, ecosystem maturity, long-term maintenance cost, and migration effort, then recommend a concrete choice.",
    maxRounds: 3,
    anonymousMode: true,
    searchMode: "auto",
  },
  {
    labelZh: "红队排雷",
    labelEn: "Red-Team",
    contextHintZh: "假设该方案即将上线：请重点寻找最可能导致失败的隐含假设、边界条件、安全隐患与单点故障，给出最小代价修复措施。",
    contextHintEn: "Assume this design ships tomorrow: focus on hidden assumptions, edge cases, security risks, and single points of failure most likely to break it, with minimal-cost fixes.",
    maxRounds: 3,
    anonymousMode: true,
    searchMode: "auto",
  },
  {
    labelZh: "深度核查",
    labelEn: "Fact-Check",
    contextHintZh: "请务必联网检索最新官方文档、版本动态、定价或基准测试数据，并对相互矛盾的说法交叉核验，附上真实来源链接。",
    contextHintEn: "Search for the latest official docs, releases, pricing, or benchmarks, cross-verify conflicting claims, and cite real URLs.",
    maxRounds: 3,
    anonymousMode: true,
    searchMode: "auto",
  },
  {
    labelZh: "产品策略",
    labelEn: "Strategy",
    contextHintZh: "请明确列出各方案的核心取舍（收益、成本、风险、可逆性），给出分阶段 MVP 路线图而不是泛泛而谈。",
    contextHintEn: "List concrete trade-offs (upside, cost, risk, reversibility) and propose a phased MVP roadmap instead of generic advice.",
    maxRounds: 3,
    anonymousMode: true,
    searchMode: "auto",
  },
];

interface NewDebateProps {
  providers: Provider[];
  projects: ProjectSummary[];
  defaultProjectId: string | null;
  initialDraft?: DebateDraft | null;
  settings: AppSettings | null;
  onCreateProject: (name: string) => Promise<ProjectSummary>;
  onCreate: (payload: {
    topic: string;
    context?: string;
    maxRounds: number;
    studio?: { maskIdentities?: boolean; quick?: boolean; useSeatEffort?: boolean; host?: boolean; scoring?: boolean; workerId?: string; workerModel?: string; audit?: boolean };
    anonymousMode: boolean;
    searchMode: SearchMode;
    projectId?: string | null;
    useProjectMemory?: boolean;
    participants: Array<{
      providerId: string;
      model: string;
      roleHint?: string;
      reasoningEffort?: ReasoningEffort;
    }>;
    synthesizer?: { providerId: string; model: string; reasoningEffort?: ReasoningEffort } | null;
  }) => Promise<void>;
  onOpenSettings: (tab?: "subscriptions" | "api" | "search") => void;
}

interface SelectedSlot {
  key: string;
  providerId: string;
  model: string;
  roleHint?: string;
  reasoningEffort?: ReasoningEffort;
}

export function NewDebateComposer({
  providers,
  projects,
  defaultProjectId,
  initialDraft,
  settings,
  onCreateProject,
  onCreate,
  onOpenSettings,
}: NewDebateProps) {
  const { locale, isEn, tr } = useI18n();
  const enabledProviders = providers.filter((p) => p.enabled);

  const [topic, setTopic] = useState(initialDraft?.topic ?? "");
  const [context, setContext] = useState(initialDraft?.context ?? "");
  const [projectId, setProjectId] = useState<string>(
    initialDraft ? (initialDraft.projectId ?? "") : (defaultProjectId ?? "")
  );
  const [useProjectMemory, setUseProjectMemory] = useState(initialDraft?.useProjectMemory ?? true);
  const [creatingProj, setCreatingProj] = useState(false);
  const [newProjName, setNewProjName] = useState("");
  const [quick, setQuick] = useState(false);
  const [useSeatEffort, setUseSeatEffort] = useState(false);
  const autoLow = quick && !useSeatEffort;
  const [scoring, setScoring] = useState(true);
  const [hostChoice, setHost] = useState<boolean>();
  const host = hostChoice ?? quick;
  const [workerOverride, setWorkerOverride] = useState("");
  const [audit, setAudit] = useState(false);
  const workerId = workerOverride || settings?.helpers?.selection || "off";
  const available = helpers(providers, "auto");
  const [maxRounds, setMaxRounds] = useState(
    Math.min(Math.max(initialDraft?.maxRounds ?? settings?.defaultMaxRounds ?? 3, 2), 6)
  );
  const [maskIdentities, setMaskIdentities] = useState(initialDraft?.maskIdentities ?? false);
  const [anonymousMode, setAnonymousMode] = useState(
    initialDraft?.anonymousMode ?? settings?.defaultAnonymousMode ?? true
  );
  const [searchMode, setSearchMode] = useState<SearchMode>(
    initialDraft?.searchMode ?? settings?.defaultSearchMode ?? "auto"
  );
  const [selected, setSelected] = useState<SelectedSlot[]>(
    initialDraft?.participants?.map((p, i) => ({
      key: `${p.providerId}-draft-${i}`,
      providerId: p.providerId,
      model: p.model,
      roleHint: p.roleHint ?? "",
      reasoningEffort: p.reasoningEffort,
    })) ?? []
  );
  const [customSynthKey, setCustomSynthKey] = useState<string>(
    initialDraft?.synthesizer
      ? `${initialDraft.synthesizer.providerId}::${initialDraft.synthesizer.model}`
      : ""
  );
  const [customSynthEffort, setCustomSynthEffort] = useState<ReasoningEffort | "">(
    initialDraft?.synthesizer?.reasoningEffort ?? ""
  );
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showRoles, setShowRoles] = useState(
    Boolean(initialDraft?.participants?.some((p) => p.roleHint?.trim()))
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!initialDraft) return;
    setTopic(initialDraft.topic);
    setContext(initialDraft.context ?? "");
    setProjectId(initialDraft.projectId ?? "");
    if (initialDraft.useProjectMemory !== undefined) setUseProjectMemory(initialDraft.useProjectMemory);
    if (initialDraft.maxRounds) setMaxRounds(Math.min(Math.max(initialDraft.maxRounds, 2), 6));
    setMaskIdentities(initialDraft.maskIdentities ?? false);
    if (initialDraft.anonymousMode !== undefined) setAnonymousMode(initialDraft.anonymousMode);
    if (initialDraft.searchMode) setSearchMode(initialDraft.searchMode);
    setCustomSynthKey(
      initialDraft.synthesizer
        ? `${initialDraft.synthesizer.providerId}::${initialDraft.synthesizer.model}`
        : ""
    );
    setCustomSynthEffort(initialDraft.synthesizer?.reasoningEffort ?? "");
    if (initialDraft.participants && initialDraft.participants.length > 0) {
      setSelected(
        initialDraft.participants.map((p, i) => ({
          key: `${p.providerId}-draft-${Date.now()}-${i}`,
          providerId: p.providerId,
          model: p.model,
          roleHint: p.roleHint ?? "",
          reasoningEffort: p.reasoningEffort,
        }))
      );
      setShowRoles(initialDraft.participants.some((p) => Boolean(p.roleHint?.trim())));
    }
  }, [initialDraft]);

  const allModelOptions = enabledProviders.flatMap((p) => {
    const cleanName = p.name.replace(/\s*\(本机订阅\)/, "");
    const list = Array.from(new Set([p.defaultModel, ...p.models].filter(Boolean)));
    return list.map((m) => ({
      key: `${p.id}::${m}`,
      providerId: p.id,
      model: m,
      label: `${cleanName} · ${m}`,
    }));
  });

  useEffect(() => {
    if (!initialDraft) {
      setProjectId(defaultProjectId ?? "");
    }
  }, [defaultProjectId, initialDraft]);

  const selectedProject = projects.find((p) => p.id === projectId) ?? null;

  useEffect(() => {
    if (selected.length === 0 && enabledProviders.length > 0) {
      const initial = enabledProviders.slice(0, Math.min(3, enabledProviders.length)).map((p, i) => {
        const chosenModel = p.defaultModel || p.models[0] || "";
        const userEffort = getReasoningOptionsFor(p, chosenModel).userDefaultLevel;
        return {
          key: `${p.id}-${i}`,
          providerId: p.id,
          model: chosenModel,
          ...(userEffort ? { reasoningEffort: userEffort } : {}),
        };
      });
      setSelected(initial);
    }
  }, [enabledProviders.length]);

  const subs = enabledProviders.filter((p) => p.kind === "subscription");
  const apis = enabledProviders.filter((p) => p.kind === "api");

  function addParticipant(provider: Provider, model?: string) {
    if (selected.length >= 10) return;
    const chosenModel = model || provider.defaultModel || provider.models[0] || "";
    const userEffort = getReasoningOptionsFor(provider, chosenModel).userDefaultLevel;
    setSelected((prev) => [
      ...prev,
      {
        key: `${provider.id}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        providerId: provider.id,
        model: chosenModel,
        ...(userEffort ? { reasoningEffort: userEffort } : {}),
      },
    ]);
  }

  function applySoloSelfDebate() {
    const baseProv =
      (selected[0] && enabledProviders.find((p) => p.id === selected[0].providerId)) ||
      enabledProviders[0];
    if (!baseProv) return;
    const baseModel =
      (selected[0] && selected[0].providerId === baseProv.id && selected[0].model) ||
      baseProv.defaultModel ||
      baseProv.models[0] ||
      "";
    const baseEffort =
      selected[0] && selected[0].providerId === baseProv.id
        ? selected[0].reasoningEffort
        : undefined;
    const roles = isEn
      ? [
          "Advocate Architect",
          "Red-Team Critic",
          "Ops & Cost Auditor",
        ]
      : [
          "支持派架构师",
          "红队挑刺官",
          "运维与成本审查",
        ];
    const stamp = Date.now();
    setSelected(
      roles.map((roleHint, idx) => ({
        key: `${baseProv.id}-solo-${stamp}-${idx}`,
        providerId: baseProv.id,
        model: baseModel,
        roleHint,
        ...(baseEffort ? { reasoningEffort: baseEffort } : {}),
      }))
    );
    setShowRoles(true);
    setCustomSynthKey("");
    setCustomSynthEffort("");
  }

  function removeParticipant(key: string) {
    setSelected((prev) => prev.filter((s) => s.key !== key));
  }

  function updateSlotModel(key: string, model: string) {
    setSelected((prev) =>
      prev.map((s) => {
        if (s.key !== key) return s;
        const p = providers.find((x) => x.id === s.providerId);
        const { levels, userDefaultLevel } = getReasoningOptionsFor(p, model);
        const nextEffort =
          s.reasoningEffort && levels.includes(s.reasoningEffort)
            ? s.reasoningEffort
            : userDefaultLevel;
        return { ...s, model, reasoningEffort: nextEffort };
      })
    );
  }

  function updateSlotEffort(key: string, effort: ReasoningEffort | "") {
    setSelected((prev) =>
      prev.map((s) => (s.key === key ? { ...s, reasoningEffort: effort || undefined } : s))
    );
  }

  function updateSlotRole(key: string, roleHint: string) {
    setSelected((prev) => prev.map((s) => (s.key === key ? { ...s, roleHint } : s)));
  }


  const [editing, setEditing] = useState(false);
  const judge = allModelOptions.find(o => o.key === customSynthKey);
  const setup = {
    quick, useSeatEffort, host, scoring, workerId, maxRounds, anonymousMode, maskIdentities, searchMode,
    participants: selected.map(({ providerId, model, roleHint, reasoningEffort }) => ({
      providerId, model: model.trim(), roleHint: roleHint?.trim() || undefined, reasoningEffort,
    })),
    synthesizer: judge ? { providerId: judge.providerId, model: judge.model, reasoningEffort: customSynthEffort || undefined } : null,
  };
  const groups = useDiscussionGroups(projectId, !!initialDraft, g => {
    setSelected(g.participants.map((slot, i) => ({ ...slot, key: g.id + "-" + i })));
    setCustomSynthKey(g.synthesizer ? g.synthesizer.providerId + "::" + g.synthesizer.model : "");
    setCustomSynthEffort(g.synthesizer?.reasoningEffort ?? "");
    setQuick(g.quick);
    setUseSeatEffort(!!g.useSeatEffort);
    setHost(g.host);
    setScoring(g.scoring);
    setWorkerOverride(g.workerId);
    setMaxRounds(g.maxRounds);
    setAnonymousMode(g.anonymousMode);
    setMaskIdentities(g.maskIdentities);
    setSearchMode(g.searchMode);
    setShowRoles(g.participants.some(p => !!p.roleHint));
    setEditing(false);
    setError(null);
  });
  const invalid = selected.length < 2 || selected.some(s => !s.model.trim())
    ? tr("请先选好至少两个席位的模型。", "Choose models for at least two seats.")
    : selected.some(s => !enabledProviders.some(p => p.id === s.providerId))
    ? tr("有席位不可用，请更换或移除。", "Replace or remove unavailable seats.")
    : customSynthKey && !judge
    ? tr("主持模型不可用，请重新选择。", "Choose an available chair.")
    : workerId !== "auto" && workerId !== "off" && !available.some(p => p.id === workerId)
    ? tr("请在更多设置中更换不可用的小兵。", "Change the unavailable helper in More settings.")
    : "";

  async function handleSubmit() {
    setError(null);
    if (!topic.trim()) return setError(tr("请输入讨论议题", "Enter a topic"));
    if (groups.book?.groups.length && (mention(topic) || /^[@＠][\p{L}\p{N}_-]+$/u.test(topic)))
      return setError(tr("请点选已有讨论组，再输入议题。", "Select a saved group and enter a topic."));
    if (invalid) return setError(invalid);
    setSubmitting(true);
    try {
      const synthSlot = setup.synthesizer ?? setup.participants[0];
      const synth = { providerId: synthSlot.providerId, model: synthSlot.model, reasoningEffort: synthSlot.reasoningEffort };
      await onCreate({
        topic: topic.trim(),
        context: context.trim() || undefined,
        maxRounds,
        studio: { maskIdentities, quick, useSeatEffort, host, scoring: scoring && (!quick || host), workerId, audit },
        anonymousMode: maskIdentities || anonymousMode,
        searchMode,
        projectId: projectId || null,
        useProjectMemory: !!projectId && useProjectMemory,
        participants: setup.participants,
        synthesizer: synth,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  const searchLabel =
    searchMode === "auto"
      ? tr("自动联网", "Auto search")
      : searchMode === "native"
        ? tr("原生搜索", "Native search")
        : searchMode === "local"
          ? tr("本地搜索", "Local search")
          : tr("关闭联网", "No search");

  return (
    <div className="h-full w-full overflow-y-auto px-2 py-3 sm:px-6 sm:py-8 lg:px-10">
      <div className="mx-auto flex w-full max-w-[880px] flex-col">
        <div className="mb-5">
          <h2 className="text-xl font-semibold tracking-tight text-stone-900">
            {tr("发起圆桌讨论", "New Roundtable")}
          </h2>
        </div>

        <div className="space-y-5 rounded-2xl border border-[#e6e3db] bg-white p-3 sm:p-6 shadow-[0_4px_24px_rgba(28,25,23,0.04)] animate-fade-in">
          <div className="flex flex-wrap items-center gap-2">
            <FolderKanban className="size-4 text-stone-500"/>
            <select
              aria-label={tr("所属项目", "Project")} value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="min-w-0 flex-1 max-w-full rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs text-stone-800 focus:border-stone-400 focus:outline-none"
            >
              <option value="">{tr("独立讨论（不归属项目）", "No project")}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {selectedProject && (
              <label className="flex items-center gap-1.5 text-xs text-stone-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useProjectMemory}
                  onChange={(e) => setUseProjectMemory(e.target.checked)}
                  className="h-3.5 w-3.5 accent-stone-900"
                />
                {tr("注入项目记忆", "Use memory")}
              </label>
            )}
            <button
              type="button"
              onClick={() => setCreatingProj((v) => !v)}
              className="text-[11px] font-medium text-blue-600 hover:text-blue-700 cursor-pointer"
            >
              {creatingProj ? tr("取消", "Cancel") : tr("+ 新建", "+ New")}
            </button>
          </div>
          {creatingProj && (
            <div className="flex gap-2">
              <input
                value={newProjName}
                onChange={(e) => setNewProjName(e.target.value)}
                placeholder={tr("项目名称…", "Project name…")}
                className="min-w-0 flex-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs"
              />
              <button
                type="button"
                onClick={async () => {
                  if (!newProjName.trim()) return;
                  const created = await onCreateProject(newProjName.trim());
                  setProjectId(created.id);
                  setNewProjName("");
                  setCreatingProj(false);
                }}
                className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
              >
                {tr("创建", "Create")}
              </button>
            </div>
          )}

          <DiscussionGroups state={groups} setup={setup} invalid={invalid} topic={topic} onTopic={setTopic}/>
          <div>
            <textarea
              aria-label={tr("讨论议题", "Topic")}
              value={topic}
              onChange={e => {
                setError(null);
                setTopic((e.nativeEvent as InputEvent).isComposing ? e.target.value : groups.editTopic(e.target.value));
              }}
              onCompositionEnd={e => setTopic(groups.editTopic(e.currentTarget.value))}
              rows={4}
              placeholder={groups.book?.groups.length
                ? tr("输入议题，或 @组名 加空格选择讨论组…", "Enter a topic or type @group followed by a space…")
                : tr("今天想讨论什么？", "What would you like to discuss?")}
              className="w-full resize-y rounded-xl border border-stone-200 bg-stone-50/50 px-3.5 py-2.5 text-sm leading-relaxed text-stone-900 placeholder:text-stone-400 focus:border-stone-400 focus:bg-white focus:outline-none"
            />
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex rounded-lg bg-stone-100 p-1">
                {[false, true].map(mode => <button key={String(mode)} aria-pressed={quick === mode}
                  onClick={() => setQuick(mode)} className="cursor-pointer rounded-md px-4 py-1.5 text-xs font-medium text-stone-500 aria-pressed:bg-white aria-pressed:text-stone-950 aria-pressed:shadow-sm">
                  {mode ? tr("快聊", "Chat") : tr("辩论", "Debate")}
                </button>)}
              </div>
              <button aria-expanded={editing} onClick={() => setEditing(!editing)} className="flex items-center gap-1 text-xs font-medium text-emerald-800 cursor-pointer">
                <Users className="size-4"/>{editing ? tr("收起", "Collapse") : tr("调整阵容", "Edit seats")}
                {editing ? <ChevronUp className="size-4"/> : <ChevronDown className="size-4"/>}
              </button>
            </div>
            {!editing && <div className="flex flex-wrap gap-2">
              {selected.map(slot => <button key={slot.key} onClick={() => setEditing(true)}
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-stone-200 px-2.5 py-2 text-xs hover:bg-stone-50 cursor-pointer">
                <Brand source={providers.find(p => p.id === slot.providerId) ?? {}}/>
                <span className="truncate">{slot.model || "—"}</span>
                {!autoLow && slot.reasoningEffort && <span className="text-stone-500">{formatReasoningLabel(slot.reasoningEffort, locale)}</span>}
              </button>)}
            </div>}
            <p className="break-words text-xs leading-5 text-stone-500">
              {host ? tr("主持兼总结", "Chair & judge") : tr("总结", "Judge")} · {customSynthKey ? judge?.model ?? "—" : selected[0]?.model ?? "—"}
              {autoLow && tr(" · 快聊优先低推理", " · Auto-low effort")}
            </p>
            {invalid && <p className="text-xs text-amber-800">{invalid}</p>}
          </div>
          {(editing || !enabledProviders.length) && <div className="space-y-3">
          {quick && <label className="flex items-center gap-2 text-xs text-stone-700">
            <input type="checkbox" checked={useSeatEffort} onChange={e => setUseSeatEffort(e.target.checked)}/>
            {tr("快聊沿用各席位的推理强度", "Use each seat’s reasoning effort in chat")}
          </label>}
          {/* Participants */}
          <div className="border-t border-stone-100 pt-4">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-sm font-medium text-stone-800">
                <Users className="h-4 w-4 text-stone-500" />
                {tr(`参会模型 (${selected.length}/10)`, `Participants (${selected.length}/10)`)}
              </div>
              <div className="flex items-center gap-2">
                {enabledProviders.length > 0 && (
                  <button
                    type="button"
                    onClick={applySoloSelfDebate}
                    title={tr(
                      "用同一个可用模型分饰 3 个角色互搏",
                      "Fill 3 seats using one provider with distinct roles"
                    )}
                    className="rounded-lg border border-violet-200 bg-violet-50/80 px-2.5 py-1 text-[11px] font-medium text-violet-800 transition hover:bg-violet-100 cursor-pointer"
                  >
                    {tr("左右互搏", "Self-Debate")}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onOpenSettings("api")}
                  className="text-xs font-medium text-blue-600 hover:text-blue-700 cursor-pointer"
                >
                  {tr("+ 配置", "+ Providers")}
                </button>
              </div>
            </div>

            {enabledProviders.length === 0 ? (
              <div className="rounded-xl border border-dashed border-amber-300 bg-amber-50/60 p-4 text-sm text-amber-800">
                {tr(
                  "尚未检测到可用模型，请先打开「设置」扫描本机订阅或添加 API Key。",
                  "No models detected yet. Open Settings to scan local CLIs or add an API key."
                )}
              </div>
            ) : (
              <>
                {selected.length > 0 && (
                  <div className="mb-3 space-y-2">
                    {selected.map((slot, idx) => {
                      const p = providers.find((x) => x.id === slot.providerId && x.enabled);
                      if (!p) {
                        return (
                          <div
                            key={slot.key}
                            className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
                          >
                            <span>
                              {tr("不可用：", "Unavailable: ")}
                              {slot.providerId} ({slot.model})
                            </span>
                            <button
                              type="button"
                              onClick={() => removeParticipant(slot.key)}
                              className="rounded p-1 hover:bg-rose-100 cursor-pointer"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        );
                      }
                      const modelList = Array.from(new Set([slot.model, ...p.models].filter(Boolean)));
                      const reasoningOpts = getReasoningOptionsFor(p, slot.model);
                      const cleanName = p.name.replace(/\s*\(本机订阅\)/, "");
                      return (
                        <div
                          key={slot.key}
                          className="flex flex-wrap items-center gap-2 rounded-xl border border-stone-200 bg-stone-50/80 px-3 py-2"
                        >
                          <Avatar label={String.fromCharCode(65 + idx)} size={28} />
                          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-stone-900 text-[11px] font-semibold text-white">
                            {String.fromCharCode(65 + idx)}
                          </span>
                          <span
                            className="min-w-[110px] max-w-[155px] truncate text-xs font-medium text-stone-800"
                            title={p.name}
                          >
                            <Brand source={{...p, model: slot.model}} /> {cleanName}
                          </span>
                          <ModelCombobox
                            value={slot.model}
                            options={modelList}
                            defaultValue={p.defaultModel}
                            allowCustom
                            onChange={(m) => updateSlotModel(slot.key, m)}
                            placeholder={tr("搜索或输入模型…", "Search model…")}
                            className="min-w-0 basis-full sm:min-w-[180px] sm:flex-1"
                          />
                          {!autoLow && reasoningOpts.levels.length > 0 && (
                            <select
                              value={slot.reasoningEffort ?? ""}
                              onChange={(e) =>
                                updateSlotEffort(slot.key, e.target.value as ReasoningEffort | "")
                              }
                              title={tr("Reasoning 推理强度", "Reasoning effort")}
                              aria-label={tr("Reasoning 推理强度", "Reasoning effort")}
                              className="min-w-[130px] flex-1 sm:flex-none rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs text-stone-700 focus:border-stone-400 focus:outline-none"
                            >
                              <option value="">
                                {reasoningOpts.defaultLevel
                                  ? tr(
                                      `推理: 默认 (${reasoningOpts.defaultLevel})`,
                                      `Effort: Default (${reasoningOpts.defaultLevel})`
                                    )
                                  : tr("推理: 默认", "Effort: Default")}
                              </option>
                              {reasoningOpts.levels.map((lvl) => (
                                <option key={lvl} value={lvl}>
                                  {formatReasoningLabel(lvl, locale)}
                                </option>
                              ))}
                            </select>
                          )}
                          {autoLow && reasoningOpts.levels.length > 0 && (
                            <span
                              className="inline-flex items-center rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[11px] font-medium text-sky-700"
                              title={tr(
                                "快聊模式自动优先使用低推理强度",
                                "Chat mode automatically prefers low reasoning effort"
                              )}
                            >
                              {tr("推理: 快聊低档", "Effort: Auto-low")}
                            </span>
                          )}
                          {showRoles && (
                            <input
                              value={slot.roleHint ?? ""}
                              onChange={(e) => updateSlotRole(slot.key, e.target.value)}
                              maxLength={120}
                              placeholder={tr("角色视角", "Role lens")}
                              className="w-36 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs text-stone-700 placeholder:text-stone-400 focus:border-stone-400 focus:outline-none"
                            />
                          )}
                          <button
                            type="button"
                            onClick={() => removeParticipant(slot.key)}
                            className="ml-auto shrink-0 rounded p-1 text-stone-400 hover:bg-stone-200 hover:text-stone-700 cursor-pointer"
                            title={tr("移除", "Remove")}
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {selected.length < 10 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {subs.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => addParticipant(p)}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1 text-xs font-medium text-emerald-800 transition hover:bg-emerald-100 cursor-pointer"
                      >
                        <Plus className="h-3 w-3" /><Brand source={p} />
                        {p.name.replace(/\s*\(本机订阅\)/, "")}
                      </button>
                    ))}
                    {apis.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => addParticipant(p)}
                        className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 transition hover:bg-stone-100 cursor-pointer"
                      >
                        <Plus className="h-3 w-3" /><Brand source={p} />
                        {p.name}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
              {/* Synthesizer override + Role lens toggle */}
              {allModelOptions.length > 0 && (() => {
                const pickedOpt = customSynthKey
                  ? allModelOptions.find((o) => o.key === customSynthKey)
                  : null;
                const pickedProv = pickedOpt
                  ? providers.find((x) => x.id === pickedOpt.providerId)
                  : undefined;
                const synthReasoningOpts = pickedOpt
                  ? getReasoningOptionsFor(pickedProv, pickedOpt.model)
                  : { levels: [] as ReasoningEffort[] };
                return (
                  <div className="flex flex-wrap items-center gap-2 border-t border-stone-200/70 pt-3 text-xs">
                    <span className="font-medium text-stone-600">
                      {tr("主持 / 总结", "Chair / judge")}
                    </span>
                    <ModelCombobox
                      value={customSynthKey}
                      allowCustom={false}
                      options={[
                        {
                          value: "",
                          label: tr("默认使用席位 A", "Default (Seat A)"),
                        },
                        ...allModelOptions.map((o) => {
                          const prov = providers.find((x) => x.id === o.providerId);
                          return {
                            value: o.key,
                            label: o.label,
                            isDefault: Boolean(prov && prov.defaultModel === o.model),
                          };
                        }),
                      ]}
                      onChange={(nextKey) => {
                        setCustomSynthKey(nextKey);
                        const opt = nextKey ? allModelOptions.find((o) => o.key === nextKey) : null;
                        if (!opt) {
                          setCustomSynthEffort("");
                          return;
                        }
                        const prov = providers.find((x) => x.id === opt.providerId);
                        const { levels } = getReasoningOptionsFor(prov, opt.model);
                        if (customSynthEffort && !levels.includes(customSynthEffort)) {
                          setCustomSynthEffort("");
                        }
                      }}
                      placeholder={tr("搜索总结模型…", "Search judge…")}
                      className="min-w-0 basis-full sm:min-w-[200px] sm:flex-1"
                    />
                    {pickedOpt && synthReasoningOpts.levels.length > 0 && (
                      <select
                        value={customSynthEffort}
                        onChange={(e) => setCustomSynthEffort(e.target.value as ReasoningEffort | "")}
                        className="rounded-lg border border-stone-200 bg-white px-2 py-1.5 text-xs text-stone-700 focus:border-stone-400 focus:outline-none"
                      >
                        <option value="">
                          {synthReasoningOpts.defaultLevel
                            ? tr(
                                `默认 (${synthReasoningOpts.defaultLevel})`,
                                `Default (${synthReasoningOpts.defaultLevel})`
                              )
                            : tr("默认", "Default")}
                        </option>
                        {synthReasoningOpts.levels.map((lvl) => (
                          <option key={lvl} value={lvl}>
                            {formatReasoningLabel(lvl, locale)}
                          </option>
                        ))}
                      </select>
                    )}
                    <label className="ml-auto flex items-center gap-1.5 text-xs text-stone-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={showRoles}
                        onChange={(e) => setShowRoles(e.target.checked)}
                        className="h-3.5 w-3.5 accent-stone-900"
                      />
                      {tr("编辑角色视角", "Edit roles")}
                    </label>
                  </div>
                );
              })()}
                <label className="block text-xs text-stone-600"><input type="checkbox" checked={host} onChange={e => setHost(e.target.checked)} /> {quick ? tr("总结模型兼任主持，第 5 次发言后梳理共同点和分歧", "Use judge as chair after five replies") : tr("总结模型兼任主持，每轮额外调用一次，更新观点图并追问", "Use judge as host. One extra call per round for the map and follow-up.")}</label>
          </div>}
          <div>
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                  showAdvanced
                    ? "border-stone-300 bg-stone-100 text-stone-900"
                    : "border-stone-200 bg-white text-stone-600 hover:bg-stone-50"
                }`}
              >
                <Settings2 className="h-3.5 w-3.5" />
                {tr("更多设置", "More settings")}
                {showAdvanced ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
          </div>
          {/* Collapsible Advanced Drawer */}
          {showAdvanced && (
            <div className="space-y-4 rounded-xl border border-stone-200 bg-stone-50/60 p-4 animate-fade-in">
              <div>
              <div className="mb-3 flex flex-wrap items-center gap-1.5">
                {SCENARIO_TEMPLATES.map((tpl) => {
                  const hint = isEn ? tpl.contextHintEn : tpl.contextHintZh;
                  return (
                    <button
                      key={tpl.labelEn}
                      type="button"
                      onClick={() => {
                        setContext((prev) => (prev.trim() ? `${prev.trim()}\n${hint}` : hint));
                        setMaxRounds(tpl.maxRounds);
                        setAnonymousMode(tpl.anonymousMode);
                        setSearchMode(tpl.searchMode);
                      }}
                      className="rounded-md border border-stone-200 bg-stone-50 px-2 py-0.5 text-[11px] text-stone-600 transition hover:border-stone-300 hover:bg-stone-100 cursor-pointer"
                    >
                      {isEn ? tpl.labelEn : tpl.labelZh}
                    </button>
                  );
                })}
              </div>
                <label className="mb-1 block text-xs font-medium text-stone-600">
                  {tr("背景与约束", "Context & Constraints")}
                </label>
                <textarea
                  value={context}
                  onChange={(e) => setContext(e.target.value)}
                  rows={2}
                  placeholder={tr(
                    "可选：运行环境、预算、硬性限制…",
                    "Optional: environment, budget, hard constraints…"
                  )}
                  className="w-full resize-y rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs text-stone-900 placeholder:text-stone-400 focus:border-stone-400 focus:outline-none"
                />
              </div>

              <div className="grid gap-2 rounded-xl border border-stone-200 p-3 text-xs text-stone-700">
                {scoring && (!quick || host) && <p className="text-stone-500">{quick
                  ? tr("每席每段最多 " + Math.ceil(6 / Math.max(2, selected.length)) + " 次，每次 200 字。手动总结时主持按需补评，每次最多 12 条。", "Up to " + Math.ceil(6 / Math.max(2, selected.length)) + " replies per seat, 200 characters each. Summarizing grades pending speeches in batches of 12.")
                  : tr("每席每轮一次，计分时每次最多 800 字。按平均积分评选最佳辩手。", "One turn per seat per round. Scored speeches are capped at 800 characters. Highest average earns best debater.")}</p>}
                <label><input type="checkbox" checked={scoring && (!quick || host)} disabled={quick && !host}
                  onChange={e => setScoring(e.target.checked)} /> {quick
                    ? tr("快聊仅由主持评分，需开启主持", "Chat ratings require the chair")
                    : tr("发言评分 · 下一轮席位互评，开启主持后加入主持分", "Speech credits · next-round peer ratings plus optional chair ratings")}</label>
                <div className="flex flex-wrap items-center gap-2">
                  <label>{tr("本场共享小兵", "Helper for this debate")}
                    <select className="mx-2 rounded-lg border border-stone-200 bg-white p-1.5"
                      value={workerId} onChange={e => setWorkerOverride(e.target.value)}>
                      <option value="off">{tr("关闭", "Off")}</option>
                      <option value="auto">{tr("自动选择", "Automatic")}</option>
                      {available.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                      {workerId !== "auto" && workerId !== "off" && !available.some(p => p.id === workerId) &&
                        <option value={workerId}>{tr("不可用", "Unavailable")}</option>}
                    </select>
                  </label>
                  <button type="button" className="text-blue-700" onClick={() => onOpenSettings("subscriptions")}>
                    {tr("设置小兵模型与思考深度", "Configure model and effort")}
                  </button>
                  {workerId === "auto" && <span>{tr("失败会转交其他已启用的 CLI，可能额外计费。", "Fallback shares tasks with other enabled CLIs and may incur charges.")}</span>}
                </div>
                <label><input type="checkbox" checked={audit} onChange={e => setAudit(e.target.checked)} /> {tr("上下文审计 · 本地明文保存提示词和工具回复，删除讨论时清除", "Audit context · save prompts and helper replies locally in plaintext until debate deletion")}</label>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {quick ? <p className="text-xs leading-5 text-stone-600">{tr(
                  "每段最多 6 次发言、2 次小兵执行，插话不加轮，暂停后可继续或总结。",
                  "Up to 6 turns and 2 helper attempts per batch. Interjections do not extend it. Continue or summarize when paused."
                )}</p> : <div>
                  <label className="mb-1 block text-xs font-medium text-stone-600">
                    {tr("最大轮数", "Max Rounds")}
                  </label>
                  <select
                    value={maxRounds}
                    onChange={(e) => setMaxRounds(Number(e.target.value))}
                    className="w-full rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs text-stone-800 focus:border-stone-400 focus:outline-none"
                  >
                    <option value={2}>{tr("2 轮", "2 rounds")}</option>
                    <option value={3}>{tr("3 轮（推荐）", "3 rounds")}</option>
                    <option value={4}>{tr("4 轮", "4 rounds")}</option>
                    <option value={5}>{tr("5 轮", "5 rounds")}</option>
                    <option value={6}>{tr("6 轮", "6 rounds")}</option>
                  </select>
                </div>}

                <div>
                  <label className="mb-1 flex items-center gap-1 text-xs font-medium text-stone-600">
                    <Globe className="h-3 w-3" />
                    {tr("联网搜索", "Web Search")}
                  </label>
                  <select
                    value={searchMode}
                    onChange={(e) => setSearchMode(e.target.value as SearchMode)}
                    className="w-full rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs text-stone-800 focus:border-stone-400 focus:outline-none"
                  >
                    <option value="auto">{tr("原生优先 + 本地回退", "Native + local fallback")}</option>
                    <option value="native">{tr("仅原生搜索", "Native only")}</option>
                    <option value="local">{tr("仅本地工具", "Local only")}</option>
                    <option value="off">{tr("关闭联网", "Off")}</option>
                  </select>
                </div>

                <div className="flex flex-col justify-end gap-1.5">
                  <label className="flex items-center gap-2 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs text-stone-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={maskIdentities || anonymousMode} disabled={maskIdentities}
                      onChange={(e) => setAnonymousMode(e.target.checked)}
                      className="h-3.5 w-3.5 accent-stone-900"
                    />
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                    {tr("匿名互评", "Anonymous reviews")}
                  </label>
                  <label className="mt-1 flex items-center gap-2 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs">
                    <input type="checkbox" checked={maskIdentities} onChange={e => setMaskIdentities(e.target.checked)} />
                    <Brand source={{}} hidden size={20}/>{tr("匿名展示", "Hide identities")}
                  </label>
                  {maskIdentities && <small className="text-stone-500">{tr(
                    "讨论页和导出隐藏模型标识。正文、配置和本地记录仍可能透露身份。",
                    "Hides model labels in the discussion and export. Text, settings and local records may reveal identities."
                  )}</small>}
                </div>
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          {/* Single clean bottom action bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 pt-4">
            <div className="flex flex-wrap items-center gap-2">
              {audit && <span className="text-xs text-amber-800">{tr("明文审计已开", "Audit on")}</span>}
              <span className="text-[11px] text-stone-500">
                {quick ? tr("最多 6 次发言后暂停", "Pause after up to 6 replies") : tr(`${maxRounds} 轮`, `${maxRounds}R`)} · {searchLabel}
                {maskIdentities ? tr(" · 匿名展示", " · Hidden") : anonymousMode ? ` · ${tr("匿名", "Anon")}` : ""}
              </span>
              {context.trim() && (
                <span className="rounded-md border border-stone-200 bg-stone-50 px-2 py-0.5 text-[11px] text-stone-600">
                  {tr("已设约束", "Context")}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={handleSubmit}
              disabled={submitting || groups.busy || (!groups.book && !groups.problem) || selected.length < 2}
              className="inline-flex items-center gap-2 rounded-xl bg-stone-900 px-5 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {tr("启动中…", "Starting…")}
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  {quick ? tr("开始快聊", "Start chat") : tr("开始辩论", "Start debate")}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
