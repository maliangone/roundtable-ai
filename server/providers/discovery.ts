import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  isValidReasoningEffort,
  REASONING_EFFORT_ORDER,
  type DiscoveredSubscription,
  type DiscoveryResult,
  type MagpieGatewayStatus,
  type ReasoningEffort,
} from "../types.ts";
import { getProviderById, upsertProvider } from "../db.ts";
import { parseAgyModelsOutput } from "./adapters/antigravity-cli.ts";

const CLAUDE_ALIASES = ["opus", "sonnet", "fable", "haiku"];
const CLAUDE_FAMILY_RANK: Record<string, number> = {
  opus: 4,
  sonnet: 3,
  fable: 2,
  mythos: 1,
  haiku: 0,
};
const CLAUDE_DEFAULT_REASONING_LEVELS: ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];
const CODEX_DEFAULT_REASONING_LEVELS: ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];
const LEGACY_CLAUDE_FALLBACK_MODELS = new Set(["claude-opus-4-6", "claude-sonnet-4-6", "claude-haiku-4-5"]);
const LEGACY_CODEX_FALLBACK_MODELS = new Set(["gpt-5.4", "gpt-5.3-codex", "gpt-5.2", "o3", "o4-mini"]);

function findExecutable(name: string, extraCandidates: string[]): string | null {
  try {
    const found = Bun.which(name);
    if (found && existsSync(found)) return found;
  } catch {
    // ignore
  }
  for (const candidate of extraCandidates) {
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function readJsonMetadata(filePath: string): Record<string, unknown> | null {
  try {
    if (!existsSync(filePath)) return null;
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseTomlStringValue(raw: string, key: string): string | null {
  const re = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, "m");
  const match = raw.match(re);
  return match?.[1] ?? null;
}

function parseClaudeVersionAndFamily(model: string): {
  isAlias: boolean;
  major: number;
  minor: number;
  patch: number;
  familyRank: number;
} {
  const lower = model.toLowerCase();
  if (CLAUDE_ALIASES.includes(lower)) {
    return {
      isAlias: true,
      major: -1,
      minor: -1,
      patch: -1,
      familyRank: CLAUDE_FAMILY_RANK[lower] ?? -1,
    };
  }

  // Matches e.g. claude-opus-5-5, claude-fable-5-2, claude-opus-5, claude-opus-4-8, claude-haiku-4-5-20251001
  const match = lower.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-(\d{8}))?/);
  if (!match) {
    return { isAlias: false, major: 0, minor: 0, patch: 0, familyRank: -1 };
  }
  const family = match[1];
  const major = Number(match[2]) || 0;
  const minor = match[3] !== undefined ? Number(match[3]) : 0;
  const patch = match[4] !== undefined ? Number(match[4]) : 0;
  return {
    isAlias: false,
    major,
    minor,
    patch,
    familyRank: CLAUDE_FAMILY_RANK[family] ?? -1,
  };
}

export function sortClaudeModels(models: string[]): string[] {
  const unique = Array.from(new Set(models.map((m) => m.trim()).filter(Boolean)));
  return unique.sort((a, b) => {
    const pa = parseClaudeVersionAndFamily(a);
    const pb = parseClaudeVersionAndFamily(b);
    if (pa.isAlias !== pb.isAlias) return pa.isAlias ? 1 : -1;
    if (pa.isAlias && pb.isAlias) {
      return pb.familyRank - pa.familyRank || a.localeCompare(b);
    }
    if (pa.major !== pb.major) return pb.major - pa.major;
    if (pa.minor !== pb.minor) return pb.minor - pa.minor;
    if (pa.familyRank !== pb.familyRank) return pb.familyRank - pa.familyRank;
    if (pa.patch !== pb.patch) return pb.patch - pa.patch;
    return a.localeCompare(b);
  });
}

export function parseClaudeLocalDiscovery(homeDir: string = homedir()): {
  models: string[];
  defaultModel: string;
  reasoningLevels: ReasoningEffort[];
  defaultReasoningEffort?: ReasoningEffort;
  cacheLoaded: boolean;
} {
  const claudeJson = readJsonMetadata(join(homeDir, ".claude.json"));
  const settingsJson = readJsonMetadata(join(homeDir, ".claude", "settings.json"));

  const discoveredConcrete = new Set<string>();
  const settingsModel = typeof settingsJson?.model === "string" ? settingsJson.model.trim() : "";

  const costsCache = claudeJson?.additionalModelCostsCache;
  if (costsCache && typeof costsCache === "object") {
    for (const key of Object.keys(costsCache as Record<string, unknown>)) {
      const k = key.trim();
      if (!k.startsWith("claude-")) continue;
      if (k.startsWith("claude-3-") && k !== settingsModel) continue;
      discoveredConcrete.add(k);
    }
  }

  const modelSettings = settingsJson?.modelSettings;
  if (modelSettings && typeof modelSettings === "object") {
    for (const key of Object.keys(modelSettings as Record<string, unknown>)) {
      const k = key.trim();
      if (!k.startsWith("claude-")) continue;
      if (k.startsWith("claude-3-") && k !== settingsModel) continue;
      discoveredConcrete.add(k);
    }
  }

  if (settingsModel.startsWith("claude-")) {
    discoveredConcrete.add(settingsModel);
  }

  const cacheLoaded = discoveredConcrete.size > 0;
  if (!cacheLoaded) {
    discoveredConcrete.add("claude-opus-5-5");
    discoveredConcrete.add("claude-sonnet-5-5");
    discoveredConcrete.add("claude-haiku-5-5");
    discoveredConcrete.add("claude-opus-4-6");
    discoveredConcrete.add("claude-sonnet-4-6");
    discoveredConcrete.add("claude-haiku-4-5");
  }

  const models = sortClaudeModels([...discoveredConcrete, ...CLAUDE_ALIASES]);

  let defaultModel = "";
  if (settingsModel.startsWith("claude-")) {
    defaultModel = settingsModel;
  } else if (settingsModel && CLAUDE_ALIASES.includes(settingsModel.toLowerCase())) {
    const familyPrefix = `claude-${settingsModel.toLowerCase()}-`;
    const match = models.find((m) => m.startsWith(familyPrefix));
    defaultModel = match || models.find((m) => m.startsWith("claude-")) || "claude-opus-5-5";
  } else {
    defaultModel = models.find((m) => m.startsWith("claude-")) || "claude-opus-5-5";
  }

  const defaultReasoningEffort = isValidReasoningEffort(settingsJson?.effortLevel)
    ? settingsJson.effortLevel
    : undefined;

  return {
    models,
    defaultModel,
    reasoningLevels: [...CLAUDE_DEFAULT_REASONING_LEVELS],
    ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
    cacheLoaded,
  };
}

export function parseCodexModelsCache(codexHome: string = process.env.CODEX_HOME || join(homedir(), ".codex")): {
  models: string[];
  defaultModel: string;
  reasoningLevels: ReasoningEffort[];
  modelReasoningLevels: Record<string, ReasoningEffort[]>;
  defaultReasoningEffort?: ReasoningEffort;
  cacheLoaded: boolean;
} {
  const configPath = join(codexHome, "config.toml");
  const cachePath = join(codexHome, "models_cache.json");

  let configModel: string | null = null;
  let configEffort: ReasoningEffort | undefined;
  try {
    if (existsSync(configPath)) {
      const rawToml = readFileSync(configPath, "utf8");
      configModel = parseTomlStringValue(rawToml, "model");
      const rawEffort = parseTomlStringValue(rawToml, "model_reasoning_effort");
      if (isValidReasoningEffort(rawEffort)) {
        configEffort = rawEffort;
      }
    }
  } catch {
    // ignore
  }

  const cacheJson = readJsonMetadata(cachePath);
  const rawModels = Array.isArray(cacheJson?.models) ? cacheJson.models : [];

  const modelReasoningLevels: Record<string, ReasoningEffort[]> = {};
  const listedEntries: Array<{ slug: string; priority: number }> = [];
  const unionLevels = new Set<ReasoningEffort>();

  for (const item of rawModels) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    const slug = typeof m.slug === "string" ? m.slug.trim() : "";
    if (!slug) continue;

    const rawLevels = Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : [];
    const parsedLevels: ReasoningEffort[] = [];
    for (const lvl of rawLevels) {
      const effort =
        typeof lvl === "string"
          ? lvl
          : lvl && typeof lvl === "object"
            ? (lvl as { effort?: unknown }).effort
            : undefined;
      if (isValidReasoningEffort(effort) && !parsedLevels.includes(effort)) {
        parsedLevels.push(effort);
      }
    }
    if (parsedLevels.length > 0) {
      parsedLevels.sort(
        (a, b) => REASONING_EFFORT_ORDER.indexOf(a) - REASONING_EFFORT_ORDER.indexOf(b)
      );
      modelReasoningLevels[slug] = parsedLevels;
      for (const l of parsedLevels) unionLevels.add(l);
    }

    if (m.visibility === "list") {
      const priority = typeof m.priority === "number" ? m.priority : 9999;
      listedEntries.push({ slug, priority });
    }
  }

  listedEntries.sort((a, b) => a.priority - b.priority || a.slug.localeCompare(b.slug));
  const cacheLoaded = listedEntries.length > 0;

  let models: string[];
  if (cacheLoaded) {
    const listedSlugs = listedEntries.map((e) => e.slug);
    if (configModel && listedSlugs.includes(configModel)) {
      models = [configModel, ...listedSlugs.filter((s) => s !== configModel)];
    } else if (configModel) {
      models = [configModel, ...listedSlugs];
    } else {
      models = listedSlugs;
    }
  } else {
    const fallback = ["gpt-6.3-astra", "gpt-5.4", "gpt-5.3-codex", "o3", "o4-mini"];
    models = configModel && !fallback.includes(configModel) ? [configModel, ...fallback] : fallback;
  }

  const reasoningLevels =
    unionLevels.size > 0
      ? REASONING_EFFORT_ORDER.filter((lvl) => unionLevels.has(lvl))
      : [...CODEX_DEFAULT_REASONING_LEVELS];

  return {
    models,
    defaultModel: configModel || models[0] || "gpt-6.3-astra",
    reasoningLevels,
    modelReasoningLevels,
    ...(configEffort ? { defaultReasoningEffort: configEffort } : {}),
    cacheLoaded,
  };
}

export function resolveClaudeBinary(): string | null {
  const home = homedir();
  const localAppData = process.env.LOCALAPPDATA || "";
  return findExecutable("claude", [
    join(home, ".local", "bin", "claude.exe"),
    join(home, ".local", "bin", "claude"),
    join(localAppData, "Programs", "claude-code", "claude.exe"),
    join(home, ".claude", "local", "claude"),
  ]);
}

export function resolveCodexBinary(): string | null {
  const home = homedir();
  const localAppData = process.env.LOCALAPPDATA || "";
  return findExecutable("codex", [
    join(localAppData, "Programs", "OpenAI", "Codex", "bin", "codex.exe"),
    join(home, ".local", "bin", "codex.exe"),
    join(home, ".local", "bin", "codex"),
    join(home, ".codex", "bin", "codex"),
  ]);
}

export function resolveAntigravityBinary(): string | null {
  const home = homedir();
  const localAppData = process.env.LOCALAPPDATA || "";
  return findExecutable("agy", [
    join(localAppData, "agy", "bin", "agy.exe"),
    join(home, ".gemini", "antigravity-cli", "bin", "agy.exe"),
    join(home, ".local", "bin", "agy.exe"),
    join(home, ".local", "bin", "agy"),
  ]);
}

export function resolveGeminiBinary(): string | null {
  const home = homedir();
  const appData = process.env.APPDATA || "";
  return findExecutable("gemini", [
    join(appData, "npm", "gemini.cmd"),
    join(home, ".local", "bin", "gemini"),
    join(home, ".npm-global", "bin", "gemini"),
  ]);
}

function discoverClaude(): DiscoveredSubscription & { cacheLoaded: boolean } {
  const home = homedir();
  const cliPath = resolveClaudeBinary();
  const credPath = join(home, ".claude", ".credentials.json");
  const hasCredFile = existsSync(credPath);

  let authFound = false;
  let authDetail = "未检测到登录凭证文件";

  if (hasCredFile) {
    const data = readJsonMetadata(credPath);
    const oauth = (data?.claudeAiOauth ?? null) as Record<string, unknown> | null;
    const hasAccessToken =
      typeof oauth?.accessToken === "string" && oauth.accessToken.trim().length > 0;
    const hasRefreshToken =
      typeof oauth?.refreshToken === "string" && oauth.refreshToken.trim().length > 0;
    if (hasAccessToken || hasRefreshToken) {
      authFound = true;
      const subType =
        typeof oauth?.subscriptionType === "string" && oauth.subscriptionType
          ? ` (${oauth.subscriptionType})`
          : "";
      const expired =
        typeof oauth?.expiresAt === "number" && oauth.expiresAt < Date.now()
          ? " · token 将自动刷新"
          : "";
      authDetail = `已检测到 ~/.claude/.credentials.json${subType}${expired}`;
    } else {
      authDetail = "凭证文件存在，但未找到有效的 claudeAiOauth 登录态";
    }
  } else if (process.env.CLAUDE_CODE_OAUTH_TOKEN) {
    authFound = true;
    authDetail = "检测到环境变量 CLAUDE_CODE_OAUTH_TOKEN";
  }

  const parsed = parseClaudeLocalDiscovery(home);

  return {
    id: "sub-claude-code",
    name: "Claude Code (本机订阅)",
    protocol: "claude-cli",
    cliFound: Boolean(cliPath),
    cliPath,
    authFound,
    authDetail,
    available: Boolean(cliPath) && authFound,
    defaultModel: parsed.defaultModel,
    models: parsed.models,
    reasoningLevels: parsed.reasoningLevels,
    defaultReasoningEffort: parsed.defaultReasoningEffort,
    cacheLoaded: parsed.cacheLoaded,
    note: "复用本机 Claude Code 登录态，支持原生 WebSearch / WebFetch 联网与 --effort 推理强度",
  };
}

function discoverCodex(): DiscoveredSubscription & { cacheLoaded: boolean } {
  const home = homedir();
  const codexHome = process.env.CODEX_HOME || join(home, ".codex");
  const cliPath = resolveCodexBinary();
  const authPath = join(codexHome, "auth.json");

  let authFound = false;
  let authDetail = "未检测到 ~/.codex/auth.json";

  if (existsSync(authPath)) {
    const data = readJsonMetadata(authPath);
    const hasTokens = Boolean(data?.tokens && typeof data.tokens === "object");
    const hasApiKey = typeof data?.OPENAI_API_KEY === "string" && data.OPENAI_API_KEY.trim().length > 0;
    const authMode = typeof data?.auth_mode === "string" ? data.auth_mode : hasTokens ? "chatgpt" : "";
    if (hasTokens || hasApiKey) {
      authFound = true;
      authDetail = `已检测到 ~/.codex/auth.json${authMode ? ` (${authMode})` : ""}`;
    } else {
      authDetail = "auth.json 存在，但未包含有效登录状态";
    }
  }

  const parsed = parseCodexModelsCache(codexHome);

  return {
    id: "sub-codex",
    name: "Codex / ChatGPT (本机订阅)",
    protocol: "codex-cli",
    cliFound: Boolean(cliPath),
    cliPath,
    authFound,
    authDetail,
    available: Boolean(cliPath) && authFound,
    defaultModel: parsed.defaultModel,
    models: parsed.models,
    reasoningLevels: parsed.reasoningLevels,
    modelReasoningLevels: parsed.modelReasoningLevels,
    defaultReasoningEffort: parsed.defaultReasoningEffort,
    cacheLoaded: parsed.cacheLoaded,
    note: "复用本机 Codex 登录态，支持原生 --search 实时联网与 model_reasoning_effort 推理强度",
  };
}

let agyDiscoveryCache: { at: number; cliPath: string; value: DiscoveredSubscription } | null = null;
const AGY_CACHE_TTL_MS = 30_000;

async function discoverAntigravityCli(): Promise<DiscoveredSubscription & { cacheLoaded: boolean }> {
  const cliPath = resolveAntigravityBinary();
  if (!cliPath) {
    return {
      id: "sub-antigravity-cli",
      name: "Antigravity CLI (本机订阅)",
      protocol: "antigravity-cli",
      cliFound: false,
      cliPath: null,
      authFound: false,
      authDetail: "未检测到 agy 可执行文件",
      available: false,
      defaultModel: "gemini-4-neon",
      models: ["gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen"],
      defaultReasoningEffort: "high",
      cacheLoaded: false,
      note: "复用本机 Antigravity CLI (agy) 登录态，支持 Gemini 4 Neon / Carbon / Hydrogen 等原生模型",
    };
  }

  if (
    agyDiscoveryCache &&
    agyDiscoveryCache.cliPath === cliPath &&
    Date.now() - agyDiscoveryCache.at < AGY_CACHE_TTL_MS
  ) {
    return { ...agyDiscoveryCache.value, cacheLoaded: agyDiscoveryCache.value.available };
  }

  let value: DiscoveredSubscription;
  try {
    const proc = Bun.spawn([cliPath, "models"], {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
      env: { ...process.env, NO_COLOR: "1" },
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, 6000);
    const [stdout, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    clearTimeout(timer);

    const parsed = exitCode === 0 ? parseAgyModelsOutput(stdout) : null;
    if (parsed && parsed.models.length > 0) {
      value = {
        id: "sub-antigravity-cli",
        name: "Antigravity CLI (本机订阅)",
        protocol: "antigravity-cli",
        cliFound: true,
        cliPath,
        authFound: true,
        authDetail: "已登录 Antigravity CLI",
        available: true,
        defaultModel: parsed.defaultModel,
        models: parsed.models,
        reasoningLevels: parsed.reasoningLevels,
        modelReasoningLevels: parsed.modelReasoningLevels,
        defaultReasoningEffort: "high",
        note: "复用本机 Antigravity CLI (agy) 登录态，支持 Gemini 4 Neon / Carbon / Hydrogen 与 Reasoning 强度调节",
      };
    } else {
      value = {
        id: "sub-antigravity-cli",
        name: "Antigravity CLI (本机订阅)",
        protocol: "antigravity-cli",
        cliFound: true,
        cliPath,
        authFound: false,
        authDetail: "已安装 agy，请先运行 agy login 登录",
        available: false,
        defaultModel: "gemini-4-neon",
        models: ["gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen"],
        defaultReasoningEffort: "high",
        note: "复用本机 Antigravity CLI (agy) 登录态，支持 Gemini 4 Neon / Carbon / Hydrogen 与 Reasoning 强度调节",
      };
    }
  } catch {
    value = {
      id: "sub-antigravity-cli",
      name: "Antigravity CLI (本机订阅)",
      protocol: "antigravity-cli",
      cliFound: true,
      cliPath,
      authFound: false,
      authDetail: "已安装 agy，但读取模型列表超时或失败（可尝试运行 agy login）",
      available: false,
      defaultModel: "gemini-4-neon",
      models: ["gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen"],
      defaultReasoningEffort: "high",
      note: "复用本机 Antigravity CLI (agy) 登录态，支持 Gemini 4 Neon / Carbon / Hydrogen 与 Reasoning 强度调节",
    };
  }

  agyDiscoveryCache = { at: Date.now(), cliPath, value };
  return { ...value, cacheLoaded: value.available };
}

function discoverGeminiCli(): DiscoveredSubscription & { cacheLoaded: boolean } {
  const home = homedir();
  const cliPath = resolveGeminiBinary();
  const credsPath = join(home, ".gemini", "oauth_creds.json");
  const hasCreds = existsSync(credsPath);

  let authFound = false;
  let authDetail = "未检测到 Gemini CLI 或登录凭证";
  if (hasCreds) {
    const data = readJsonMetadata(credsPath);
    if (data && (typeof data.access_token === "string" || typeof data.refresh_token === "string")) {
      authFound = true;
      authDetail = "已检测到 ~/.gemini/oauth_creds.json";
    } else {
      authDetail = "oauth_creds.json 存在，但未包含有效 token";
    }
  }

  return {
    id: "sub-gemini-cli",
    name: "Gemini CLI (本机订阅)",
    protocol: "gemini-cli",
    cliFound: Boolean(cliPath),
    cliPath,
    authFound,
    authDetail,
    available: Boolean(cliPath) && authFound,
    defaultModel: "gemini-2.5-pro",
    models: ["gemini-2.5-pro", "gemini-2.5-flash"],
    cacheLoaded: false,
    note: "复用本机 Gemini CLI 登录态（需安装 gemini 并完成登录）",
  };
}

async function probeMagpieGateway(): Promise<MagpieGatewayStatus> {
  const url = "http://127.0.0.1:3425/v1";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 800);
  try {
    const res = await fetch(`${url}/models`, {
      headers: { Authorization: "Bearer magpie" },
      signal: controller.signal,
    });
    if (!res.ok) {
      return { detected: false, url, modelCount: 0, sampleModels: [] };
    }
    const data = (await res.json()) as { data?: Array<{ id?: string }> };
    const ids = Array.isArray(data?.data)
      ? data.data.map((m) => String(m?.id ?? "")).filter(Boolean)
      : [];
    return {
      detected: true,
      url,
      modelCount: ids.length,
      sampleModels: ids.slice(0, 6),
    };
  } catch {
    return { detected: false, url, modelCount: 0, sampleModels: [] };
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverLocalSubscriptions(): Promise<DiscoveryResult> {
  const [agy, magpie] = await Promise.all([discoverAntigravityCli(), probeMagpieGateway()]);
  const subscriptions = [discoverClaude(), discoverCodex(), agy].map(
    ({ cacheLoaded: _cacheLoaded, ...sub }) => sub
  );
  return {
    subscriptions,
    magpie,
    scannedAt: Date.now(),
  };
}

export async function seedDiscoveredSubscriptions(): Promise<DiscoveryResult> {
  const [agy, magpie] = await Promise.all([discoverAntigravityCli(), probeMagpieGateway()]);
  const detailed = [discoverClaude(), discoverCodex(), agy];

  for (const sub of detailed) {
    if (!sub.available) continue;
    const reasoningExtra: Record<string, unknown> = {};
    if (sub.reasoningLevels && sub.reasoningLevels.length > 0) {
      reasoningExtra.reasoningLevels = sub.reasoningLevels;
    }
    if (sub.modelReasoningLevels && Object.keys(sub.modelReasoningLevels).length > 0) {
      reasoningExtra.modelReasoningLevels = sub.modelReasoningLevels;
    }
    if (sub.defaultReasoningEffort) {
      reasoningExtra.defaultReasoningEffort = sub.defaultReasoningEffort;
    }

    const existing = getProviderById(sub.id);
    if (!existing) {
      upsertProvider({
        id: sub.id,
        name: sub.name,
        kind: "subscription",
        protocol: sub.protocol,
        presetId: sub.protocol,
        baseUrl: "",
        apiKey: "",
        searchMode: "auto",
        enabled: true,
        models: sub.models,
        defaultModel: sub.defaultModel,
        extra: {
          cliPath: sub.cliPath,
          authDetail: sub.authDetail,
          autoDiscovered: true,
          ...reasoningExtra,
        },
      });
    } else {
      // Refresh live-discovered models first, dropping stale hardcoded fallbacks while keeping custom user models
      let mergedModels: string[];
      if (existing.extra?.autoDiscovered) {
        const freshSet = new Set(sub.models);
        const staleSet =
          sub.protocol === "claude-cli"
            ? LEGACY_CLAUDE_FALLBACK_MODELS
            : sub.protocol === "codex-cli" && sub.cacheLoaded
              ? LEGACY_CODEX_FALLBACK_MODELS
              : new Set<string>();
        const customModels = existing.models.filter((m) => {
          if (freshSet.has(m) || staleSet.has(m)) return false;
          if (sub.protocol === "antigravity-cli") {
            const stripped = m.replace(/-(low|medium|high|xhigh|max)$/, "");
            if (stripped !== m && freshSet.has(stripped)) return false;
          }
          return true;
        });
        mergedModels = Array.from(new Set([...sub.models, ...customModels]));
      } else {
        mergedModels = Array.from(new Set([...sub.models, ...existing.models]));
      }

      const agyDefaultStripped =
        sub.protocol === "antigravity-cli"
          ? existing.defaultModel.replace(/-(low|medium|high|xhigh|max)$/, "")
          : "";
      const nextDefaultModel =
        existing.extra?.autoDiscovered &&
        ((sub.protocol === "claude-cli" && existing.defaultModel === "claude-sonnet-4-6") ||
          (sub.protocol === "codex-cli" && sub.cacheLoaded && existing.defaultModel === "gpt-5.4"))
          ? sub.defaultModel
          : sub.protocol === "antigravity-cli" &&
              agyDefaultStripped !== existing.defaultModel &&
              sub.models.includes(agyDefaultStripped)
            ? agyDefaultStripped
            : existing.defaultModel || sub.defaultModel;

      upsertProvider({
        ...existing,
        models: mergedModels,
        defaultModel: nextDefaultModel,
        extra: {
          ...existing.extra,
          cliPath: sub.cliPath,
          authDetail: sub.authDetail,
          ...reasoningExtra,
        },
      });
    }
  }

  return {
    subscriptions: detailed.map(({ cacheLoaded: _cacheLoaded, ...sub }) => sub),
    magpie,
    scannedAt: Date.now(),
  };
}
