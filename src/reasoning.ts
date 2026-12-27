import type { Provider, ReasoningEffort } from "./api.ts";
import type { Locale } from "./i18n.tsx";

const ALL_LEVELS: ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"];

const PROTOCOL_DEFAULT_LEVELS: Record<string, ReasoningEffort[]> = {
  "claude-cli": ["low", "medium", "high", "xhigh", "max"],
  "codex-cli": ["low", "medium", "high", "xhigh", "max"],
  "antigravity-cli": ["low", "medium", "high", "xhigh"],
  anthropic: ["low", "medium", "high", "xhigh", "max"],
  "openai-responses": ["low", "medium", "high", "xhigh"],
  "openai-chat": ["low", "medium", "high", "xhigh"],
  gemini: ["low", "medium", "high", "xhigh"],
};

const LEVEL_LABELS_ZH: Record<ReasoningEffort, string> = {
  low: "Low · 快速",
  medium: "Medium · 均衡",
  high: "High · 深入",
  xhigh: "XHigh · 极深",
  max: "Max · 最大",
  ultra: "Ultra · 超强",
  persistent: "Persistent · 持续",
};

const LEVEL_LABELS_EN: Record<ReasoningEffort, string> = {
  low: "Low · Fast",
  medium: "Medium · Balanced",
  high: "High · Deep",
  xhigh: "XHigh · Extra High",
  max: "Max · Maximum",
  ultra: "Ultra",
  persistent: "Persistent",
};

function filterValidLevels(raw: unknown): ReasoningEffort[] {
  if (!Array.isArray(raw)) return [];
  const set = new Set<ReasoningEffort>();
  for (const item of raw) {
    if (typeof item === "string" && (ALL_LEVELS as string[]).includes(item)) {
      set.add(item as ReasoningEffort);
    }
  }
  return ALL_LEVELS.filter((lvl) => set.has(lvl));
}

function asValidLevel(raw: unknown): ReasoningEffort | undefined {
  return typeof raw === "string" && (ALL_LEVELS as string[]).includes(raw)
    ? (raw as ReasoningEffort)
    : undefined;
}

export function getReasoningOptionsFor(
  provider: Provider | undefined,
  model: string
): {
  levels: ReasoningEffort[];
  defaultLevel?: ReasoningEffort;
  userDefaultLevel?: ReasoningEffort;
  cliDefaultLevel?: ReasoningEffort;
} {
  if (!provider) return { levels: [] };

  const extra = provider.extra ?? {};
  const modelMap = extra.modelReasoningLevels as Record<string, unknown> | undefined;
  const hasExplicitModelEntry = Boolean(
    model &&
      modelMap &&
      Object.prototype.hasOwnProperty.call(modelMap, model) &&
      Array.isArray(modelMap[model])
  );

  let levels: ReasoningEffort[];
  if (hasExplicitModelEntry) {
    const explicitLevels = filterValidLevels(modelMap![model]);
    // Explicit empty array [] means fixed-budget model (e.g. Orchestrator) -> hide reasoning picker
    if (explicitLevels.length === 0) {
      return { levels: [] };
    }
    levels = explicitLevels;
  } else {
    const providerLevels = filterValidLevels(extra.reasoningLevels);
    levels =
      providerLevels.length > 0
        ? providerLevels
        : PROTOCOL_DEFAULT_LEVELS[provider.protocol] ?? [];
  }

  if (provider.presetId === "deepseek" && model === "deepseek-flash") levels = ["low", "high", "max"];
  const cliDefaultLevel = asValidLevel(extra.defaultReasoningEffort);
  const rawUserDefault = asValidLevel(extra.userDefaultReasoningEffort);
  const userDefaultLevel =
    rawUserDefault && levels.includes(rawUserDefault) ? rawUserDefault : undefined;
  const defaultLevel = userDefaultLevel ?? cliDefaultLevel;

  return {
    levels,
    ...(defaultLevel ? { defaultLevel } : {}),
    ...(userDefaultLevel ? { userDefaultLevel } : {}),
    ...(cliDefaultLevel ? { cliDefaultLevel } : {}),
  };
}

export function formatReasoningLabel(level: ReasoningEffort, locale: Locale = "zh"): string {
  return (locale === "en" ? LEVEL_LABELS_EN : LEVEL_LABELS_ZH)[level] ?? level;
}
