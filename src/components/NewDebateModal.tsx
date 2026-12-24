import { useEffect, useState } from "react";
import { FolderKanban, Globe, Plus, ShieldCheck, Sparkles, Users, X, Loader2 } from "lucide-react";
import type { AppSettings, ProjectSummary, Provider, ReasoningEffort, SearchMode } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { formatReasoningLabel, getReasoningOptionsFor } from "../reasoning.ts";
import { ModelCombobox } from "./ModelCombobox.tsx";

export interface DebateDraft {
  topic: string;
  context?: string;
  maxRounds?: number;
  anonymousMode?: boolean;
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
    labelZh: "技术选型评审",
    labelEn: "Tech Stack Review",
    contextHintZh: "请从性能、Windows 兼容性、生态成熟度、长期维护成本和迁移代价五个维度对比，并给出最终落地建议。",
    contextHintEn: "Compare along performance, Windows compatibility, ecosystem maturity, long-term maintenance cost, and migration effort, then recommend a concrete choice.",
    maxRounds: 3,
    anonymousMode: true,
    searchMode: "auto",
  },
  {
    labelZh: "方案红队排雷",
    labelEn: "Red-Team Audit",
    contextHintZh: "假设该方案即将上线：请重点寻找最可能导致失败的隐含假设、边界条件、安全隐患与单点故障，给出最小代价修复措施。",
    contextHintEn: "Assume this design ships tomorrow: focus on hidden assumptions, edge cases, security risks, and single points of failure most likely to break it, with minimal-cost fixes.",
    maxRounds: 3,
    anonymousMode: true,
    searchMode: "auto",
  },
  {
    labelZh: "深度调研核查",
    labelEn: "Deep Fact-Check",
    contextHintZh: "请务必联网检索最新官方文档、版本动态、定价或基准测试数据，并对相互矛盾的说法交叉核验，附上真实来源链接。",
    contextHintEn: "Search for the latest official docs, releases, pricing, or benchmarks, cross-verify conflicting claims, and cite real URLs.",
    maxRounds: 3,
    anonymousMode: true,
    searchMode: "auto",
  },
  {
    labelZh: "产品策略权衡",
    labelEn: "Product Strategy",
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
  const [maxRounds, setMaxRounds] = useState(
    Math.min(Math.max(initialDraft?.maxRounds ?? settings?.defaultMaxRounds ?? 3, 2), 6)
  );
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
  const [synthIdx, setSynthIdx] = useState(0);
  const [customSynthKey, setCustomSynthKey] = useState<string>(
    initialDraft?.synthesizer
      ? `${initialDraft.synthesizer.providerId}::${initialDraft.synthesizer.model}`
      : ""
  );
  const [customSynthEffort, setCustomSynthEffort] = useState<ReasoningEffort | "">(
    initialDraft?.synthesizer?.reasoningEffort ?? ""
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
          "Advocate Architect (propose the best practical plan)",
          "Red-Team Critic (attack hidden flaws & edge cases)",
          "Long-Term Ops & Cost Auditor (weigh maintenance & risks)",
        ]
      : [
          "支持派架构师（提出最优落地方案）",
          "红队挑刺官（深挖隐含漏洞与边界风险）",
          "长期运维与成本审查官（权衡代价与可持续性）",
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
    setSynthIdx(0);
    setCustomSynthKey("");
    setCustomSynthEffort("");
  }

  function removeParticipant(key: string) {
    setSelected((prev) => {
      const next = prev.filter((s) => s.key !== key);
      if (synthIdx >= next.length) setSynthIdx(0);
      return next;
    });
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

  async function handleSubmit() {
    setError(null);
    if (!topic.trim()) {
      setError(tr("请输入你要让模型们讨论的问题或方案", "Please enter a topic or question to debate"));
      return;
    }
    if (selected.length < 2) {
      setError(tr("请至少选择 2 个模型参与辩论", "Please select at least 2 models"));
      return;
    }
    const missingProvider = selected.find((s) => !providers.some((p) => p.id === s.providerId && p.enabled));
    if (missingProvider) {
      setError(
        tr(
          "存在已删除或未启用的参会模型，请先移除后再开始辩论",
          "One or more selected providers are deleted or disabled. Remove them first."
        )
      );
      return;
    }
    if (selected.some((s) => !s.model.trim())) {
      setError(tr("请为每个参会模型填写或选择具体的模型名称", "Please choose or enter a model ID for every participant"));
      return;
    }

    setSubmitting(true);
    try {
      const customSynth = customSynthKey ? allModelOptions.find((o) => o.key === customSynthKey) : null;
      const synthSlot = selected[synthIdx] ?? selected[0];
      const synth = customSynth
        ? {
            providerId: customSynth.providerId,
            model: customSynth.model,
            ...(customSynthEffort ? { reasoningEffort: customSynthEffort } : {}),
          }
        : synthSlot
          ? {
              providerId: synthSlot.providerId,
              model: synthSlot.model.trim(),
              ...(synthSlot.reasoningEffort ? { reasoningEffort: synthSlot.reasoningEffort } : {}),
            }
          : null;
      await onCreate({
        topic: topic.trim(),
        context: context.trim() || undefined,
        maxRounds,
        anonymousMode,
        searchMode,
        projectId: projectId || null,
        useProjectMemory: projectId ? useProjectMemory : false,
        participants: selected.map((s) => ({
          providerId: s.providerId,
          model: s.model.trim(),
          ...(s.roleHint?.trim() ? { roleHint: s.roleHint.trim() } : {}),
          ...(s.reasoningEffort ? { reasoningEffort: s.reasoningEffort } : {}),
        })),
        synthesizer: synth,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="h-full w-full overflow-y-auto px-6 py-8 lg:px-10">
      <div className="mx-auto flex w-full max-w-[1360px] flex-col">
      <div className="mb-7">
        <div className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-white px-3 py-1 text-xs font-medium text-stone-600 shadow-xs">
          <Sparkles className="h-3.5 w-3.5 text-amber-500" />
          {tr("盲答 → 匿名交叉质询 → 共识收敛", "Blind Opening → Anonymous Critique → Consensus")}
        </div>
        <h2 className="mt-3 text-2xl font-semibold tracking-tight text-stone-900">
          {tr("发起一场多模型圆桌辩论", "Start a Multi-Model Roundtable")}
        </h2>
        <p className="mt-1.5 text-sm text-stone-500">
          {tr(
            "把 2–10 个席位（可跨供应商，也可同一供应商多开不同模型或角色）拉到一起，允许它们自主联网查证、互相挑刺，直到收敛出经得起推敲的方案。",
            "Bring 2–10 seats (across labs, or multiple models/roles from the same provider) together to search the web, critique each other, and converge on a battle-tested solution."
          )}
        </p>
      </div>

      <div className="space-y-5 rounded-2xl border border-[#e6e3db] bg-white p-7 shadow-[0_4px_24px_rgba(28,25,23,0.04)] animate-fade-in">
        <div>
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <label className="text-sm font-medium text-stone-800">{tr("讨论议题", "Topic")}</label>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-stone-400">{tr("快速模板：", "Templates:")}</span>
              {SCENARIO_TEMPLATES.map((tpl) => {
                const hint = isEn ? tpl.contextHintEn : tpl.contextHintZh;
                return (
                  <button
                    key={tpl.labelEn}
                    onClick={() => {
                      setContext((prev) => (prev.trim() ? `${prev.trim()}\n${hint}` : hint));
                      setMaxRounds(tpl.maxRounds);
                      setAnonymousMode(tpl.anonymousMode);
                      setSearchMode(tpl.searchMode);
                    }}
                    className="rounded-md border border-stone-200 bg-stone-50 px-2 py-0.5 text-[11px] text-stone-600 hover:border-stone-300 hover:bg-stone-100 cursor-pointer"
                  >
                    {isEn ? tpl.labelEn : tpl.labelZh}
                  </button>
                );
              })}
            </div>
          </div>
          <textarea
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            rows={4}
            placeholder={tr(
              "例如：我要做一个面向个人使用的本地知识库 + Agent 助手，应该选 SQLite + sqlite-vec 还是 LanceDB？请在性能、Windows 兼容性、维护成本和生态上帮我辩论出最优方案。",
              "Example: I'm building a local personal knowledge base + Agent assistant. Should I pick SQLite + sqlite-vec or LanceDB? Debate performance, Windows compatibility, maintenance cost, and ecosystem."
            )}
            className="w-full resize-y rounded-xl border border-stone-200 bg-stone-50/50 px-3.5 py-2.5 text-sm leading-relaxed text-stone-900 placeholder:text-stone-400 focus:border-stone-400 focus:bg-white focus:outline-none"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-medium text-stone-800">
            {tr("背景信息与硬性约束", "Context & Constraints")}{" "}
            <span className="font-normal text-stone-400">{tr("（可选）", "(optional)")}</span>
          </label>
          <textarea
            value={context}
            onChange={(e) => setContext(e.target.value)}
            rows={2}
            placeholder={tr(
              "例如：运行环境为 Windows 11 个人电脑，单人使用，文档量约 5 万条，不希望部署 Docker...",
              "Example: Single-user Windows 11 machine, ~50k docs, no Docker required..."
            )}
            className="w-full resize-y rounded-xl border border-stone-200 bg-stone-50/50 px-3.5 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-stone-400 focus:bg-white focus:outline-none"
          />
        </div>

        <div className="rounded-xl border border-stone-200/80 bg-stone-50/60 p-3.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-xs font-medium text-stone-700">
              <FolderKanban className="h-3.5 w-3.5 text-stone-500" />
              {tr(
                "所属项目（跨 Session 共享共识与去重证据）",
                "Project (shared consensus ledger & deduplicated evidence)"
              )}
            </label>
            <button
              onClick={() => setCreatingProj((v) => !v)}
              className="text-xs font-medium text-blue-600 hover:text-blue-700 cursor-pointer"
            >
              {creatingProj ? tr("取消", "Cancel") : tr("+ 新建项目", "+ New Project")}
            </button>
          </div>
          {creatingProj && (
            <div className="flex gap-2">
              <input
                value={newProjName}
                onChange={(e) => setNewProjName(e.target.value)}
                placeholder={tr("例如：个人知识库选型", "e.g., Local KB Architecture")}
                className="flex-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs"
              />
              <button
                onClick={async () => {
                  if (!newProjName.trim()) return;
                  const created = await onCreateProject(newProjName.trim());
                  setProjectId(created.id);
                  setNewProjName("");
                  setCreatingProj(false);
                }}
                className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
              >
                {tr("创建并选中", "Create & Select")}
              </button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="min-w-[200px] flex-1 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs text-stone-800 focus:border-stone-400 focus:outline-none"
            >
              <option value="">{tr("不归属项目（独立单次讨论）", "No project (standalone debate)")}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {tr(
                    `${p.name}（${p.activeDecisionCount} 共识 · ${p.evidenceCount} 证据 · ${p.noteCount} 关注卡）`,
                    `${p.name} (${p.activeDecisionCount}D · ${p.evidenceCount}E · ${p.noteCount}N)`
                  )}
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
                {tr("注入共享记忆与关注卡", "Inject project memory & watchlists")}
              </label>
            )}
          </div>
          {selectedProject && useProjectMemory && (
            <div className="text-[11px] text-stone-500">
              {tr(
                `将注入 ${selectedProject.activeDecisionCount} 条生效共识、${selectedProject.openDisputeCount} 条悬而未决分歧、${selectedProject.evidenceCount} 条去重证据，以及各模型自己的 ≤5 条覆写制关注卡。`,
                `Injects ${selectedProject.activeDecisionCount} active decisions, ${selectedProject.openDisputeCount} open disputes, ${selectedProject.evidenceCount} deduplicated evidence URLs, and each model's ≤5-item watchlist.`
              )}
            </div>
          )}
        </div>

        <div className="border-t border-stone-100 pt-5">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-sm font-medium text-stone-800">
              <Users className="h-4 w-4 text-stone-500" />
              {tr(`参会模型（已选 ${selected.length} / 10）`, `Participants (${selected.length} / 10)`)}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {enabledProviders.length > 0 && (
                <button
                  type="button"
                  onClick={applySoloSelfDebate}
                  title={tr(
                    "用同一个可用模型分饰 3 个不同角色互相辩论",
                    "Fill 3 seats using one provider with Advocate / Red-Team / Ops roles"
                  )}
                  className="rounded-lg border border-violet-200 bg-violet-50/80 px-2.5 py-1 text-[11px] font-medium text-violet-800 transition hover:bg-violet-100 cursor-pointer"
                >
                  {tr("单模型左右互搏", "Solo Self-Debate")}
                </button>
              )}
              <button
                onClick={() => onOpenSettings("api")}
                className="text-xs font-medium text-blue-600 hover:text-blue-700 cursor-pointer"
              >
                {tr("+ 配置更多订阅或 API Key", "+ Configure subscriptions or API keys")}
              </button>
            </div>
          </div>

          {enabledProviders.length === 0 ? (
            <div className="rounded-xl border border-dashed border-amber-300 bg-amber-50/60 p-4 text-sm text-amber-800">
              {tr(
                "尚未检测到可用的模型源。请先前往「模型与联网搜索配置」扫描本机订阅或添加 API Key。",
                "No model providers detected yet. Open Models & Search settings to scan local subscriptions or add an API key."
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
                            {tr("已失效模型：", "Unavailable model: ")}
                            {slot.providerId} ({slot.model})
                          </span>
                          <button
                            onClick={() => removeParticipant(slot.key)}
                            className="rounded p-1 hover:bg-rose-100 cursor-pointer"
                            title={tr("移除失效项", "Remove unavailable entry")}
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    }
                    const modelList = Array.from(new Set([slot.model, ...p.models].filter(Boolean)));
                    const reasoningOpts = getReasoningOptionsFor(p, slot.model);
                    return (
                      <div
                        key={slot.key}
                        className="flex flex-wrap items-center gap-1.5 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2"
                      >
                        <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-stone-900 text-[11px] font-semibold text-white">
                          {String.fromCharCode(65 + idx)}
                        </span>
                        <span className="min-w-[115px] max-w-[155px] truncate text-xs font-medium text-stone-800" title={p.name}>
                          {p.name}
                        </span>
                        <ModelCombobox
                          value={slot.model}
                          options={modelList}
                          defaultValue={p.defaultModel}
                          allowCustom
                          onChange={(m) => updateSlotModel(slot.key, m)}
                          placeholder={tr("搜索或输入模型 ID…", "Search or enter model ID…")}
                          className="min-w-[155px] max-w-[205px] flex-1"
                        />
                        {reasoningOpts.levels.length > 0 && (
                          <select
                            value={slot.reasoningEffort ?? ""}
                            onChange={(e) =>
                              updateSlotEffort(slot.key, e.target.value as ReasoningEffort | "")
                            }
                            title={tr("Reasoning 推理强度", "Reasoning effort")}
                            className="rounded-lg border border-stone-200 bg-white px-2 py-1 text-[11px] text-stone-700 focus:border-stone-400 focus:outline-none"
                          >
                            <option value="">
                              {reasoningOpts.defaultLevel
                                ? tr(
                                    `推理: 默认 (${reasoningOpts.defaultLevel})`,
                                    `Reasoning: Default (${reasoningOpts.defaultLevel})`
                                  )
                                : tr("推理: 默认", "Reasoning: Default")}
                            </option>
                            {reasoningOpts.levels.map((lvl) => (
                              <option key={lvl} value={lvl}>
                                {formatReasoningLabel(lvl, locale)}
                              </option>
                            ))}
                          </select>
                        )}
                        <input
                          value={slot.roleHint ?? ""}
                          onChange={(e) => updateSlotRole(slot.key, e.target.value)}
                          placeholder={tr("角色视角(可选，如红队挑刺)", "Role lens (optional)")}
                          className="w-32 rounded-lg border border-stone-200 bg-white px-2 py-1 text-[11px] text-stone-700 placeholder:text-stone-400 focus:border-stone-400 focus:outline-none"
                        />
                        <label className="flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] text-stone-500 cursor-pointer">
                          <input
                            type="radio"
                            name="synth"
                            checked={synthIdx === idx}
                            onChange={() => setSynthIdx(idx)}
                            className="accent-stone-900"
                          />
                          {tr("设为总结官", "Synthesizer")}
                        </label>
                        <button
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
                <div className="space-y-2">
                  {subs.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="mr-1 text-[11px] font-medium text-stone-400">
                        {tr("本机订阅：", "Local CLIs:")}
                      </span>
                      {subs.map((p) => (
                        <button
                          key={p.id}
                          onClick={() => addParticipant(p)}
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1 text-xs font-medium text-emerald-800 transition hover:bg-emerald-100 cursor-pointer"
                        >
                          <Plus className="h-3 w-3" />
                          {p.name.replace(/\s*\(本机订阅\)/, "")}
                        </button>
                      ))}
                    </div>
                  )}
                  {apis.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="mr-1 text-[11px] font-medium text-stone-400">
                        {tr("API 模型：", "API Models:")}
                      </span>
                      {apis.map((p) => (
                        <button
                          key={p.id}
                          onClick={() => addParticipant(p)}
                          className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 transition hover:bg-stone-100 cursor-pointer"
                        >
                          <Plus className="h-3 w-3" />
                          {p.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 border-t border-stone-100 pt-5 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-stone-600">
              {tr("最大辩论轮数", "Max Rounds")}
            </label>
            <select
              value={maxRounds}
              onChange={(e) => setMaxRounds(Number(e.target.value))}
              className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-sm text-stone-800 focus:border-stone-400 focus:outline-none"
            >
              <option value={2}>{tr("2 轮（盲答 + 质询）", "2 rounds (Blind + Critique)")}</option>
              <option value={3}>{tr("3 轮（推荐）", "3 rounds (Recommended)")}</option>
              <option value={4}>{tr("4 轮（深度辩论）", "4 rounds (Deep)")}</option>
              <option value={5}>{tr("5 轮", "5 rounds")}</option>
              <option value={6}>{tr("6 轮（上限）", "6 rounds (Max)")}</option>
            </select>
          </div>

          <div>
            <label className="mb-1 flex items-center gap-1 text-xs font-medium text-stone-600">
              <Globe className="h-3.5 w-3.5" />
              {tr("联网搜索策略", "Web Search")}
            </label>
            <select
              value={searchMode}
              onChange={(e) => setSearchMode(e.target.value as SearchMode)}
              className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-sm text-stone-800 focus:border-stone-400 focus:outline-none"
            >
              <option value="auto">{tr("原生优先 + 本地回退", "Native first + local fallback")}</option>
              <option value="native">{tr("仅原生搜索", "Native search only")}</option>
              <option value="local">{tr("统一本地搜索工具", "Local search tools only")}</option>
              <option value="off">{tr("关闭联网搜索", "Disabled")}</option>
            </select>
          </div>

          <div className="flex flex-col justify-end">
            <label className="flex items-center gap-2 rounded-lg border border-stone-200 bg-stone-50/70 px-3 py-1.5 text-sm text-stone-700 cursor-pointer">
              <input
                type="checkbox"
                checked={anonymousMode}
                onChange={(e) => setAnonymousMode(e.target.checked)}
                className="h-4 w-4 rounded accent-stone-900"
              />
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
              {tr("匿名互评（防盲从）", "Anonymous Critique")}
            </label>
          </div>
        </div>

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
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-stone-200/80 bg-stone-50/60 px-3.5 py-2.5 text-xs">
              <span className="font-medium text-stone-700">
                {tr("最终总结模型（可指定任意模型，不限于参会者）：", "Synthesizer (any enabled model):")}
              </span>
              <ModelCombobox
                value={customSynthKey}
                allowCustom={false}
                options={[
                  {
                    value: "",
                    label: tr("使用上方单选框指定的参会模型", "Use radio-selected participant above"),
                  },
                  ...allModelOptions.map((o) => {
                    const prov = providers.find((x) => x.id === o.providerId);
                    return {
                      value: o.key,
                      label: `${tr("独立总结官：", "Judge: ")}${o.label}`,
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
                placeholder={tr("搜索总结模型…", "Search synthesizer…")}
                className="min-w-[220px] flex-1"
              />
              {pickedOpt && synthReasoningOpts.levels.length > 0 && (
                <select
                  value={customSynthEffort}
                  onChange={(e) => setCustomSynthEffort(e.target.value as ReasoningEffort | "")}
                  title={tr("总结模型 Reasoning 推理强度", "Synthesizer reasoning effort")}
                  className="rounded-lg border border-stone-200 bg-white px-2 py-1 text-[11px] text-stone-700 focus:border-stone-400 focus:outline-none"
                >
                  <option value="">
                    {synthReasoningOpts.defaultLevel
                      ? tr(
                          `推理: 默认 (${synthReasoningOpts.defaultLevel})`,
                          `Reasoning: Default (${synthReasoningOpts.defaultLevel})`
                        )
                      : tr("推理: 默认", "Reasoning: Default")}
                  </option>
                  {synthReasoningOpts.levels.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {formatReasoningLabel(lvl, locale)}
                    </option>
                  ))}
                </select>
              )}
            </div>
          );
        })()}

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-3 pt-1">
          {selected.length < 2 && enabledProviders.length === 1 && (
            <span className="text-xs text-amber-700">
              {tr(
                "提示：目前只有 1 个可用服务商，你可以点击两次加入不同模型，或在设置中添加其他家模型。",
                "Tip: Only 1 provider is ready. Add it twice with different models, or configure another provider."
              )}
            </span>
          )}
          <button
            onClick={handleSubmit}
            disabled={submitting || selected.length < 2}
            className="inline-flex items-center gap-2 rounded-xl bg-stone-900 px-5 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {tr("正在开庭…", "Starting…")}
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" />
                {tr("开始圆桌辩论", "Start Debate")}
              </>
            )}
          </button>
        </div>
      </div>
      </div>
    </div>
  );
}
