import { Activity, Cpu, Database, DollarSign, Layers, Zap } from "lucide-react";
import type { Debate, Turn } from "../api.ts";
import { useI18n } from "../i18n.tsx";

export interface ModelUsageRow {
  key: string;
  displayName: string;
  model: string;
  color: string;
  apiCalls: number;
  failedCalls: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheEligibleInput: number;
  cacheHitRate: number | null;
  reasoningTokens: number;
  durationMs: number;
  costUsd: number | null;
  hasUsage: boolean;
}

export interface SessionStats {
  apiCalls: number;
  failedCalls: number;
  roundsRun: number;
  synthesisCount: number;
  turnsWithUsage: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number;
  cacheEligibleInput: number;
  reasoningTokens: number;
  totalTokens: number;
  totalDurationMs: number;
  costUsd: number | null;
  cacheHitRate: number | null;
  byModel: ModelUsageRow[];
}

export function formatCompactNumber(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 1 : 2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(n));
}

export function formatCacheRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return "—";
  return `${(Math.min(1, Math.max(0, rate)) * 100).toFixed(1)}%`;
}

export function computeSessionStats(debate: Debate, turns: Turn[]): SessionStats {
  const modelTurns = turns.filter(
    (t) => t.roundType === "opening" || t.roundType === "debate" || t.roundType === "synthesis"
  );
  const roundSet = new Set<number>();
  let apiCalls = 0;
  let failedCalls = 0;
  let synthesisCount = 0;
  let turnsWithUsage = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let cacheCreationTokens = 0;
  let cacheEligibleInput = 0;
  let reasoningTokens = 0;
  let totalTokens = 0;
  let totalDurationMs = 0;
  let costSum = 0;
  let hasAnyCost = false;

  const colorMap = new Map<string, string>();
  for (const p of debate.participants) {
    colorMap.set(debate.studio?.maskIdentities ? p.id : `${p.providerId}::${p.model}`, p.color);
  }

  const byModelMap = new Map<string, ModelUsageRow>();

  for (const t of modelTurns) {
    if (t.roundType === "synthesis") {
      synthesisCount++;
    } else {
      roundSet.add(t.roundNumber);
    }

    const calls = t.usage?.apiCalls ?? 1;
    apiCalls += calls;
    if (t.status === "error") failedCalls++;
    totalDurationMs += t.durationMs || 0;

    const cleanName = t.displayName.replace(/\s*·\s*(综合官|Synthesizer)$/, "");
    const key = debate.studio?.maskIdentities ? (t.participantId ?? "synthesizer") : `${t.providerId || "unknown"}::${t.model || cleanName}`;
    let row = byModelMap.get(key);
    if (!row) {
      row = {
        key,
        displayName: cleanName,
        model: t.model || "—",
        color: colorMap.get(key) || (t.roundType === "synthesis" ? "#059669" : "#78716c"),
        apiCalls: 0,
        failedCalls: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        cacheEligibleInput: 0,
        cacheHitRate: null,
        reasoningTokens: 0,
        durationMs: 0,
        costUsd: null,
        hasUsage: false,
      };
      byModelMap.set(key, row);
    }

    row.apiCalls += calls;
    if (t.status === "error") row.failedCalls++;
    row.durationMs += t.durationMs || 0;

    if (t.usage) {
      turnsWithUsage++;
      row.hasUsage = true;
      inputTokens += t.usage.inputTokens;
      outputTokens += t.usage.outputTokens;
      totalTokens += t.usage.totalTokens;
      row.inputTokens += t.usage.inputTokens;
      row.outputTokens += t.usage.outputTokens;

      if (t.usage.cachedInputTokens !== undefined) {
        cachedInputTokens += t.usage.cachedInputTokens;
        cacheEligibleInput += t.usage.inputTokens;
        row.cachedInputTokens += t.usage.cachedInputTokens;
        row.cacheEligibleInput += t.usage.inputTokens;
      }
      if (t.usage.cacheCreationTokens !== undefined) {
        cacheCreationTokens += t.usage.cacheCreationTokens;
      }
      if (t.usage.reasoningTokens !== undefined) {
        reasoningTokens += t.usage.reasoningTokens;
        row.reasoningTokens += t.usage.reasoningTokens;
      }
      if (typeof t.usage.costUsd === "number") {
        hasAnyCost = true;
        costSum += t.usage.costUsd;
        row.costUsd = (row.costUsd ?? 0) + t.usage.costUsd;
      }
    }
  }

  const byModel = Array.from(byModelMap.values()).map((r) => ({
    ...r,
    cacheHitRate: r.cacheEligibleInput > 0 ? Math.min(1, r.cachedInputTokens / r.cacheEligibleInput) : null,
  }));

  return {
    apiCalls,
    failedCalls,
    roundsRun: roundSet.size,
    synthesisCount,
    turnsWithUsage,
    inputTokens,
    outputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    cacheEligibleInput,
    reasoningTokens,
    totalTokens,
    totalDurationMs,
    costUsd: hasAnyCost ? costSum : null,
    cacheHitRate: cacheEligibleInput > 0 ? Math.min(1, cachedInputTokens / cacheEligibleInput) : null,
    byModel,
  };
}

export function SessionStatsPanel({ stats, masked }: { stats: SessionStats; masked?: boolean }) {
  const { tr } = useI18n();
  const hasAnyCost = stats.costUsd !== null;
  const hitPct = stats.cacheHitRate !== null ? Math.min(100, stats.cacheHitRate * 100) : 0;

  return (
    <section className="rounded-xl border border-stone-200 bg-white p-4 shadow-xs animate-fade-in">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {/* API calls */}
        <div className="rounded-lg border border-stone-100 bg-stone-50/70 px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-stone-500">
            <Activity className="h-3.5 w-3.5 text-stone-400" />
            {tr("API 调用", "API Calls")}
          </div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-lg font-semibold tabular-nums text-stone-900">{stats.apiCalls}</span>
            {stats.failedCalls > 0 && (
              <span className="text-[11px] text-rose-600">
                {tr(`${stats.failedCalls} 失败`, `${stats.failedCalls} failed`)}
              </span>
            )}
          </div>
          <div className="mt-0.5 text-[10px] text-stone-400 tabular-nums">
            {(stats.totalDurationMs / 1000).toFixed(1)}s {tr("累计耗时", "total")}
          </div>
        </div>

        {/* Rounds */}
        <div className="rounded-lg border border-stone-100 bg-stone-50/70 px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-stone-500">
            <Layers className="h-3.5 w-3.5 text-stone-400" />
            {tr("运行轮数", "Rounds")}
          </div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-lg font-semibold tabular-nums text-stone-900">{stats.roundsRun}</span>
            {stats.synthesisCount > 0 && (
              <span className="text-[11px] text-emerald-700">
                + {stats.synthesisCount} {tr("总结", "synth")}
              </span>
            )}
          </div>
          <div className="mt-0.5 text-[10px] text-stone-400">
            {masked ? tr(`${stats.byModel.length} 个角色`, `${stats.byModel.length} roles`) : tr(`${stats.byModel.length} 个模型`, `${stats.byModel.length} models`)}
          </div>
        </div>

        {/* Input Tokens */}
        <div className="rounded-lg border border-stone-100 bg-stone-50/70 px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-stone-500">
            <Database className="h-3.5 w-3.5 text-stone-400" />
            {tr("输入 Token", "Input Tokens")}
          </div>
          <div className="mt-1 text-lg font-semibold tabular-nums text-stone-900">
            {stats.turnsWithUsage > 0 ? formatCompactNumber(stats.inputTokens) : "—"}
          </div>
          <div className="mt-0.5 text-[10px] text-stone-400 tabular-nums">
            {stats.turnsWithUsage > 0
              ? tr(
                  `缓存读 ${formatCompactNumber(stats.cachedInputTokens)}` +
                    (stats.cacheCreationTokens > 0 ? ` · 写 ${formatCompactNumber(stats.cacheCreationTokens)}` : ""),
                  `read ${formatCompactNumber(stats.cachedInputTokens)}` +
                    (stats.cacheCreationTokens > 0 ? ` · write ${formatCompactNumber(stats.cacheCreationTokens)}` : "")
                )
              : tr("等待用量返回", "No token data yet")}
          </div>
        </div>

        {/* Output Tokens */}
        <div className="rounded-lg border border-stone-100 bg-stone-50/70 px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-stone-500">
            <Cpu className="h-3.5 w-3.5 text-stone-400" />
            {tr("输出 Token", "Output Tokens")}
          </div>
          <div className="mt-1 text-lg font-semibold tabular-nums text-stone-900">
            {stats.turnsWithUsage > 0 ? formatCompactNumber(stats.outputTokens) : "—"}
          </div>
          <div className="mt-0.5 text-[10px] text-stone-400 tabular-nums">
            {stats.reasoningTokens > 0
              ? tr(`含推理 ${formatCompactNumber(stats.reasoningTokens)}`, `incl. ${formatCompactNumber(stats.reasoningTokens)} thinking`)
              : stats.turnsWithUsage > 0
                ? tr(`总计 ${formatCompactNumber(stats.totalTokens)}`, `total ${formatCompactNumber(stats.totalTokens)}`)
                : "—"}
          </div>
        </div>

        {/* Cache Hit Rate & Cost */}
        <div className="col-span-2 rounded-lg border border-stone-100 bg-stone-50/70 px-3 py-2.5 sm:col-span-1">
          <div className="flex items-center justify-between gap-1 text-[11px] font-medium text-stone-500">
            <span className="inline-flex items-center gap-1">
              <Zap className="h-3.5 w-3.5 text-emerald-500" />
              {tr("缓存命中率", "Cache Hit")}
            </span>
            {hasAnyCost && (
              <span className="inline-flex items-center gap-0.5 font-semibold text-amber-800 tabular-nums">
                <DollarSign className="h-3 w-3" />
                {stats.costUsd!.toFixed(4)}
              </span>
            )}
          </div>
          <div className="mt-1 text-lg font-semibold tabular-nums text-stone-900">
            {formatCacheRate(stats.cacheHitRate)}
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-stone-200">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all duration-300"
              style={{ width: `${hitPct}%` }}
            />
          </div>
        </div>
      </div>

      {/* Per-model breakdown */}
      {stats.byModel.length > 0 && (
        <div className="mt-3 overflow-x-auto border-t border-stone-100 pt-2.5">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="text-[10px] font-medium uppercase tracking-wide text-stone-400">
                <th className="py-1 pr-3 text-left">{masked ? tr("角色", "Role") : tr("模型", "Model")}</th>
                <th className="px-2 py-1 text-right">{tr("调用", "Calls")}</th>
                <th className="px-2 py-1 text-right">{tr("输入", "Input")}</th>
                <th className="px-2 py-1 text-right">{tr("输出", "Output")}</th>
                <th className="px-2 py-1 text-right">{tr("缓存命中", "Cached")}</th>
                <th className="px-2 py-1 text-right">{tr("命中率", "Hit %")}</th>
                <th className="px-2 py-1 text-right">{tr("耗时", "Time")}</th>
                {hasAnyCost && <th className="pl-2 py-1 text-right">{tr("费用", "Cost")}</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 tabular-nums">
              {stats.byModel.map((row) => (
                <tr key={row.key}>
                  <td className="py-1.5 pr-3">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: row.color }}
                      />
                      <span className="font-medium text-stone-800">{row.displayName}</span>
                      <span className="font-mono text-[10px] text-stone-400">{row.model}</span>
                    </div>
                  </td>
                  <td className="px-2 py-1.5 text-right text-stone-700">
                    {row.apiCalls}
                    {row.failedCalls > 0 && (
                      <span className="ml-1 text-[10px] text-rose-600">({row.failedCalls}!)</span>
                    )}
                  </td>
                  <td className="px-2 py-1.5 text-right text-stone-700">
                    {row.hasUsage ? formatCompactNumber(row.inputTokens) : "—"}
                  </td>
                  <td className="px-2 py-1.5 text-right text-stone-700">
                    {row.hasUsage ? formatCompactNumber(row.outputTokens) : "—"}
                  </td>
                  <td className="px-2 py-1.5 text-right text-stone-500">
                    {row.cacheEligibleInput > 0 ? formatCompactNumber(row.cachedInputTokens) : "—"}
                  </td>
                  <td className="px-2 py-1.5 text-right font-medium text-emerald-700">
                    {formatCacheRate(row.cacheHitRate)}
                  </td>
                  <td className="px-2 py-1.5 text-right text-stone-500">
                    {(row.durationMs / 1000).toFixed(1)}s
                  </td>
                  {hasAnyCost && (
                    <td className="pl-2 py-1.5 text-right text-amber-800">
                      {row.costUsd !== null ? `$${row.costUsd.toFixed(4)}` : "—"}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {stats.turnsWithUsage === 0 && (
        <div className="mt-2.5 text-[11px] text-stone-400">
          {tr(
            "历史记录暂无 Token 用量快照；新发起的讨论会自动采集各模型的输入、输出、缓存命中率与费用数据。",
            "Legacy turns have no token snapshot. New debates automatically record input, output, cache hit rate, and cost."
          )}
        </div>
      )}
    </section>
  );
}
