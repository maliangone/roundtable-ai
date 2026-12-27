import { deepSeekAccount } from "../shared/deepseek.ts";
import { listProjectFiles, readProjectFile } from "./debate/files.ts";
import { DEFAULT_LIMIT, GROUP_LIMIT, groupNamePattern, type GroupBook } from "../shared/groups.ts";
import { leaders, scoreTable, type ChairCall } from "../shared/credits.ts";
import { callDetail, listCalls } from "./debate/studio.ts";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  createProject,
  createProjectDecision,
  deleteDebate,
  editDebateHistory,
  deleteProject,
  deleteProjectDecision,
  deleteProjectEvidence,
  deleteProjectModelNote,
  deleteProvider,
  getDb,
  getDebateById,
  getProjectById,
  getProjectSummary,
  getProviderById,
  getSettings,
  listDebates,
  listProjectDecisions,
  listProjectEvidence,
  listProjectModelNotes,
  listProjects,
  listProviders,
  listTurnsByDebate,
  saveSettings,
  updateProject,
  updateProjectDecision,
  updateProviderModels,
  upsertProjectEvidence,
  upsertProjectModelNote,
  upsertProvider,
} from "./db.ts";
import { debateManager } from "./debate/engine.ts";
import { makeModelKey } from "./project/memory.ts";
import { defaultModelRunner } from "./providers/adapters/index.ts";
import { effectiveProviderOrigin } from "./providers/adapters/types.ts";
import { discoverLocalSubscriptions, seedDiscoveredSubscriptions } from "./providers/discovery.ts";
import { fetchProviderModels } from "./providers/models.ts";
import { getPresetById, PROVIDER_PRESETS } from "./providers/presets.ts";
import { runWebSearch } from "./search/providers.ts";
import {
  sanitizeProvider,
  sanitizeSettings,
  type ProviderProtocol,
  type SearchBackend,
  type SearchMode,
} from "./types.ts";

const protocolSchema = z.enum([
  "claude-cli",
  "codex-cli",
  "antigravity-cli",
  "gemini-cli",
  "openai-chat",
  "openai-responses",
  "anthropic",
  "gemini",
]);
const searchModeSchema = z.enum(["auto", "native", "local", "off"]);
const reasoningEffortSchema = z
  .enum(["low", "medium", "high", "xhigh", "max", "ultra", "persistent"])
  .optional();

const createProviderSchema = z.object({
  id: z.string().min(1).max(80).optional(),
  name: z.string().min(1).max(80),
  kind: z.enum(["subscription", "api"]).default("api"),
  protocol: protocolSchema,
  presetId: z.string().nullable().optional(),
  baseUrl: z.string().max(400).default(""),
  apiKey: z.string().max(400).default(""),
  searchMode: searchModeSchema.default("auto"),
  enabled: z.boolean().default(true),
  models: z.array(z.string()).default([]),
  defaultModel: z.string().default(""),
  extra: z.record(z.unknown()).default({}),
});

const updateProviderSchema = createProviderSchema.partial().extend({
  clearApiKey: z.boolean().optional(),
  confirmKeyReuse: z.boolean().optional(),
});

const updateSettingsSchema = z.object({
  discussion: z.object({
    quick: z.boolean(),
    useSeatEffort: z.boolean(),
    host: z.enum(["auto", "on", "off"]),
    scoring: z.boolean(),
    maskIdentities: z.boolean(),
    useProjectMemory: z.boolean(),
  }).optional(),
  helpers: z.object({
    selection: z.string().trim().min(1).max(80),
    profiles: z.array(z.object({
      providerId: z.string().min(1).max(80),
      model: z.string().trim().min(1).max(160).optional(),
      effort: reasoningEffortSchema,
    })).max(32),
  }).optional(),
  search: z
    .object({
      deepseekProviderId: z.string().trim().min(1).max(128).optional(),
      backend: z.enum(["deepseek", "ddg", "tavily", "brave", "exa", "searxng"]).optional(),
      tavilyApiKey: z.string().optional(),
      braveApiKey: z.string().optional(),
      exaApiKey: z.string().optional(),
      searxngUrl: z.string().optional(),
    })
    .optional(),
  defaultMaxRounds: z.number().int().min(2).max(6).optional(),
  defaultAnonymousMode: z.boolean().optional(),
  defaultSearchMode: searchModeSchema.optional(),
});

const createDebateSchema = z.object({
  topic: z.string().min(2, "请输入讨论议题").max(4000),
  context: z.string().max(16000).optional(),
  studio: z.object({
    maskIdentities: z.boolean().optional(),
    quick: z.boolean().optional(),
    useSeatEffort: z.boolean().optional(),
    scoring: z.boolean().optional(),
    host: z.boolean().optional(),
    workerId: z.string().min(1).optional(),
    workerModel: z.string().trim().min(1).max(160).optional(),
    audit: z.boolean().optional(),
  }).optional(),
  maxRounds: z.number().int().min(2).max(6).default(3),
  anonymousMode: z.boolean().default(true),
  searchMode: searchModeSchema.default("auto"),
  language: z.enum(["zh", "en"]).default("zh"),
  projectId: z.string().nullable().optional(),
  useProjectMemory: z.boolean().default(true),
  participants: z
    .array(
      z.object({
        providerId: z.string().min(1),
        model: z.string().min(1),
        roleHint: z.string().max(120).optional(),
        reasoningEffort: reasoningEffortSchema,
      })
    )
    .min(2, "至少选择 2 个模型")
    .max(10, "最多支持 10 个模型"),
  synthesizer: z
    .object({
      providerId: z.string().min(1),
      model: z.string().min(1),
      reasoningEffort: reasoningEffortSchema,
    })
    .nullable()
    .optional(),
});

// Store only reusable choices, never credentials, prompts, audit consent or memory.
const groupSchema = createDebateSchema.pick({
  maxRounds: true, anonymousMode: true, searchMode: true,
  participants: true, synthesizer: true,
}).extend({
  id: z.string().regex(/^[a-z0-9-]{1,64}$/i),
  name: z.string().trim().regex(groupNamePattern),
  quick: z.boolean(), useSeatEffort: z.boolean().optional(), host: z.boolean(), scoring: z.boolean(),
  maskIdentities: z.boolean(), workerId: z.string().min(1).max(128),
});
const groupBook = z.object({
  revision: z.number().int().nonnegative(),
  groups: z.array(groupSchema).max(GROUP_LIMIT),
  defaults: z.array(z.object({ projectId: z.string().max(128), groupId: z.string().max(64) })).max(DEFAULT_LIMIT),
}).refine(({ groups, defaults }) => {
  const ids = new Set(groups.map(g => g.id));
  return ids.size === groups.length && new Set(groups.map(g => g.name.toLowerCase())).size === groups.length &&
    new Set(defaults.map(d => d.projectId)).size === defaults.length && defaults.every(d => ids.has(d.groupId));
});


function readGroups(): GroupBook {
  const row = getDb().query("SELECT value_json FROM app_settings WHERE key='groups'").get() as { value_json: string } | null;
  if (!row) return { revision: 0, groups: [], defaults: [] };
  try {
    return groupBook.parse(JSON.parse(row.value_json));
  } catch {
    // Leave the original intact until an explicit save. Never log role text.
    return { revision: 0, groups: [], defaults: [], recovery: true };
  }
}

const projectSchema = z.object({
  name: z.string().min(1, "请输入项目名称").max(100),
  description: z.string().max(1000).default(""),
});

const decisionSchema = z.object({
  title: z.string().min(1, "请输入结论标题").max(160),
  decision: z.string().min(1, "请输入结论内容").max(1000),
  rationale: z.string().max(1000).default(""),
  status: z.enum(["active", "superseded", "open_dispute"]).default("active"),
});

const evidenceSchema = z.object({
  url: z.string().url("请输入有效的 URL").max(1000),
  title: z.string().max(240).default(""),
  snippet: z.string().max(600).default(""),
  foundBy: z.string().max(120).default("手动添加"),
});

const modelNoteSchema = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1),
  displayName: z.string().min(1).max(120),
  roleFocus: z.string().max(240).default(""),
  watchlist: z.array(z.string().max(160)).max(5).default([]),
});

const interjectSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  extraRounds: z.number().int().min(1).max(4).default(1),
});

const chairChatSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  mode: z.enum(["auto", "chair", "debate"]).default("auto"),
  extraRounds: z.number().int().min(1).max(4).default(1),
});

function buildAllowedOrigins(): Set<string> {
  const port = String(process.env.PORT || 3847);
  return new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `http://127.0.0.1:5173`,
    `http://localhost:5173`,
  ]);
}

function isAllowedLocalHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  const hostname = hostHeader.replace(/:\d+$/, "").toLowerCase();
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]" || hostname === "::1";
}

function isAllowedLocalOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  try {
    return buildAllowedOrigins().has(new URL(originHeader).origin);
  } catch {
    return false;
  }
}

export function createApp(opts?: {
  skipStartupDiscovery?: boolean;
  serveStatic?: boolean;
  shutdownToken?: string;
}) {
  const app = new Hono();

  // Local origin / CSRF / Host protection middleware (#3)
  app.use("/api/*", async (c, next) => {
    const host = c.req.header("host");
    if (!isAllowedLocalHostHeader(host)) {
      return c.json({ error: "拒绝非本地 Host 访问" }, 403);
    }
    const method = c.req.method.toUpperCase();
    if (method === "POST" || method === "PUT" || method === "DELETE" || method === "PATCH") {
      const fetchSite = c.req.header("sec-fetch-site");
      if (fetchSite === "cross-site") {
        return c.json({ error: "拒绝跨站请求" }, 403);
      }
      const origin = c.req.header("origin");
      if (origin && !isAllowedLocalOrigin(origin)) {
        return c.json({ error: "拒绝非本地 Origin 请求" }, 403);
      }
    }
    await next();
  });

  const startupDiscoveryPromise = opts?.skipStartupDiscovery
    ? Promise.resolve(null)
    : seedDiscoveredSubscriptions().catch(() => null);

  // --- Health & System ---

  app.get("/api/health", (c) => {
    return c.json({ ok: true, name: "ai-forum", time: Date.now() });
  });

  app.post("/api/system/shutdown", (c) => {
    if (opts?.shutdownToken) {
      const provided = c.req.header("x-ai-forum-token") || "";
      const origin = c.req.header("origin");
      const tokenOk = provided.length > 0 && provided === opts.shutdownToken;
      const localOriginOk = Boolean(origin && isAllowedLocalOrigin(origin));
      if (!tokenOk && !localOriginOk) {
        return c.json({ error: "未授权的关闭请求" }, 403);
      }
    }
    debateManager.cancelAllDebates();
    setTimeout(() => {
      process.exit(0);
    }, 150);
    return c.json({ ok: true });
  });

  app.get("/api/presets", (c) => {
    return c.json({ presets: PROVIDER_PRESETS });
  });

  app.get("/api/discovery", async (c) => {
    await startupDiscoveryPromise;
    const discovery = await discoverLocalSubscriptions();
    return c.json(discovery);
  });

  app.post("/api/discovery/rescan", async (c) => {
    const discovery = await seedDiscoveredSubscriptions();
    const providers = listProviders().map(sanitizeProvider);
    return c.json({ discovery, providers });
  });

  // --- Providers ---

  app.get("/api/providers", async (c) => {
    await startupDiscoveryPromise;
    return c.json({ providers: listProviders().map(sanitizeProvider) });
  });

  app.post("/api/providers", async (c) => {
    const parsed = createProviderSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || "参数无效" }, 400);
    }
    const d = parsed.data;
    const preset = getPresetById(d.presetId);
    const id = d.id || `${d.presetId || "custom"}-${randomUUID().slice(0, 8)}`;
    const models = d.models.length > 0 ? d.models : preset?.models ?? [];
    const defaultModel = d.defaultModel || preset?.defaultModel || models[0] || "";

    const saved = upsertProvider({
      id,
      name: d.name,
      kind: d.kind,
      protocol: d.protocol as ProviderProtocol,
      presetId: d.presetId ?? null,
      baseUrl: d.baseUrl || preset?.baseUrl || "",
      apiKey: d.apiKey || preset?.defaultKey || "",
      searchMode: d.searchMode as SearchMode,
      enabled: d.enabled,
      models,
      defaultModel,
      extra: d.extra,
    });
    return c.json({ provider: sanitizeProvider(saved) }, 201);
  });

  app.put("/api/providers/:id", async (c) => {
    const id = c.req.param("id");
    const existing = getProviderById(id);
    if (!existing) return c.json({ error: "未找到该服务商" }, 404);

    const parsed = updateProviderSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || "参数无效" }, 400);
    }
    const d = parsed.data;
    const nextProtocol = (d.protocol as ProviderProtocol | undefined) ?? existing.protocol;
    const nextBaseUrl = d.baseUrl ?? existing.baseUrl;
    const oldEffectiveOrigin = effectiveProviderOrigin(existing.protocol, existing.baseUrl);
    const newEffectiveOrigin = effectiveProviderOrigin(nextProtocol, nextBaseUrl);
    const originChanged = existing.kind === "api" && oldEffectiveOrigin !== newEffectiveOrigin;

    let nextApiKey = existing.apiKey;
    if (d.clearApiKey) {
      nextApiKey = "";
    } else if (d.apiKey !== undefined && d.apiKey !== "") {
      nextApiKey = d.apiKey;
    } else if (originChanged && !d.confirmKeyReuse) {
      // Security: never transfer an existing API key when effective origin changes (including clearing baseUrl) (High #6)
      nextApiKey = "";
    }

    const updated = upsertProvider({
      ...existing,
      name: d.name ?? existing.name,
      protocol: nextProtocol,
      baseUrl: nextBaseUrl,
      apiKey: nextApiKey,
      searchMode: (d.searchMode as SearchMode | undefined) ?? existing.searchMode,
      enabled: d.enabled ?? existing.enabled,
      models: d.models ?? existing.models,
      defaultModel: d.defaultModel ?? existing.defaultModel,
      extra: d.extra ? { ...existing.extra, ...d.extra } : existing.extra,
    });
    return c.json({
      provider: sanitizeProvider(updated),
      keyClearedForOriginChange:
        originChanged && !d.apiKey && !d.confirmKeyReuse && Boolean(existing.apiKey),
    });
  });

  app.delete("/api/providers/:id", (c) => {
    const ok = deleteProvider(c.req.param("id"));
    if (!ok) return c.json({ error: "未找到该服务商" }, 404);
    return c.json({ ok: true });
  });

  app.post("/api/providers/:id/models", async (c) => {
    const id = c.req.param("id");
    const existing = getProviderById(id);
    if (!existing) return c.json({ error: "未找到该服务商" }, 404);
    const initiatingUpdatedAt = existing.updatedAt;
    try {
      const models = await fetchProviderModels(existing);
      // Only update if row still exists and was not modified concurrently (Medium #13)
      const updated = updateProviderModels(id, models, initiatingUpdatedAt);
      if (!updated) {
        return c.json({ error: "服务商已被修改或删除，请重试" }, 409);
      }
      return c.json({ models, provider: sanitizeProvider(updated) });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ error: message }, 502);
    }
  });

  app.post("/api/providers/:id/test", async (c) => {
    const existing = getProviderById(c.req.param("id"));
    if (!existing) return c.json({ error: "未找到该服务商" }, 404);
    const rawText = await c.req.text();
    let rawBody: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        rawBody = JSON.parse(rawText);
      } catch {
        return c.json({ error: "请求体 JSON 格式无效" }, 400);
      }
    }
    const parsed = z
      .object({ model: z.string().optional(), reasoningEffort: reasoningEffortSchema })
      .safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "请求参数无效" }, 400);
    }
    const model = parsed.data.model || existing.defaultModel || existing.models[0] || "";
    if (!model) return c.json({ error: "请先配置默认模型" }, 400);

    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("测试超时 (30s)")), 30000);
    try {
      const res = await defaultModelRunner({
        provider: existing,
        model,
        systemPrompt: "You are a connectivity test.",
        userPrompt: "Reply with exactly: OK",
        searchMode: "off",
        searchSettings: getSettings().search,
        reasoningEffort: parsed.data.reasoningEffort,
        signal: controller.signal,
        onEvent: () => {},
      });
      return c.json({
        ok: true,
        model,
        latencyMs: Date.now() - started,
        reply: res.text.trim().slice(0, 120),
      });
    } catch (err) {
      return c.json(
        {
          ok: false,
          model,
          latencyMs: Date.now() - started,
          error: err instanceof Error ? err.message : String(err),
        },
        502
      );
    } finally {
      clearTimeout(timer);
    }
  });

  app.get("/api/groups", c => c.json(readGroups()));

  app.put("/api/groups", async c => {
    const parsed = groupBook.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid discussion groups" }, 400);
    const next = getDb().transaction(() => {
      const current = readGroups();
      if (parsed.data.revision !== current.revision) return null;
      if (current.recovery) {
        getDb().query("INSERT INTO app_settings (key, value_json) SELECT ?, value_json FROM app_settings WHERE key='groups'")
          .run("groups-backup-" + randomUUID());
      }
      const book = { ...parsed.data, revision: current.revision + 1 };
      book.defaults = book.defaults.filter(d => !d.projectId || getProjectById(d.projectId));
      getDb().query("INSERT INTO app_settings (key, value_json) VALUES ('groups', ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json")
        .run(JSON.stringify(book));
      return book;
    }).immediate();
    return next ? c.json(next) : c.json({ error: "GROUP_CONFLICT" }, 409);
  });

  // --- Settings ---

  app.get("/api/settings", (c) => {
    return c.json({ settings: sanitizeSettings(getSettings()) });
  });

  app.put("/api/settings", async (c) => {
    const parsed = updateSettingsSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || "参数无效" }, 400);
    }
    const current = getSettings();
    const d = parsed.data;
    if (d.search?.backend === "deepseek" || d.search?.deepseekProviderId) {
      const id = d.search.deepseekProviderId ?? current.search.deepseekProviderId;
      const account = id && getProviderById(id);
      if (!account || !deepSeekAccount(account)) return c.json({ error: "请选择已启用并配置密钥的 DeepSeek 官方账户" }, 400);
    }
    const next = {
      search: {
        backend: (d.search?.backend as SearchBackend | undefined) ?? current.search.backend,
        deepseekProviderId: d.search?.deepseekProviderId ?? current.search.deepseekProviderId,
        tavilyApiKey:
          d.search?.tavilyApiKey !== undefined && d.search.tavilyApiKey !== ""
            ? d.search.tavilyApiKey
            : current.search.tavilyApiKey,
        braveApiKey:
          d.search?.braveApiKey !== undefined && d.search.braveApiKey !== ""
            ? d.search.braveApiKey
            : current.search.braveApiKey,
        exaApiKey:
          d.search?.exaApiKey !== undefined && d.search.exaApiKey !== ""
            ? d.search.exaApiKey
            : current.search.exaApiKey,
        searxngUrl: d.search?.searxngUrl ?? current.search.searxngUrl,
      },
      helpers: d.helpers ?? current.helpers,
      discussion: d.discussion ?? current.discussion,
      defaultMaxRounds: d.defaultMaxRounds ?? current.defaultMaxRounds,
      defaultAnonymousMode: d.defaultAnonymousMode ?? current.defaultAnonymousMode,
      defaultSearchMode: (d.defaultSearchMode as SearchMode | undefined) ?? current.defaultSearchMode,
    };
    saveSettings(next);
    return c.json({ settings: sanitizeSettings(next) });
  });

  app.post("/api/search/test", async (c) => {
    const rawText = await c.req.text();
    let rawBody: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        rawBody = JSON.parse(rawText);
      } catch {
        return c.json({ error: "请求体 JSON 格式无效" }, 400);
      }
    }
    const parsed = z.object({ query: z.string().max(400).optional() }).safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "请求参数无效" }, 400);
    }
    const query = (parsed.data.query || "Bun 1.4 release notes").trim();
    const settings = getSettings().search;
    const started = Date.now();
    try {
      const res = await runWebSearch(query, settings, 4);
      return c.json({
        ok: true,
        backendUsed: res.backendUsed,
        latencyMs: Date.now() - started,
        results: res.results,
      });
    } catch (err) {
      return c.json(
        {
          ok: false,
          latencyMs: Date.now() - started,
          error: err instanceof Error ? err.message : String(err),
        },
        502
      );
    }
  });

  // --- Projects & Shared/Personal Memory ---

  app.get("/api/projects", (c) => {
    return c.json({ projects: listProjects() });
  });

  app.post("/api/projects", async (c) => {
    const parsed = projectSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || "参数无效" }, 400);
    }
    const project = createProject({
      id: `proj-${randomUUID().slice(0, 8)}`,
      name: parsed.data.name,
      description: parsed.data.description,
    });
    return c.json({ project: getProjectSummary(project.id) }, 201);
  });

  app.get("/api/projects/:id", (c) => {
    const id = c.req.param("id");
    const summary = getProjectSummary(id);
    if (!summary) return c.json({ error: "未找到该项目" }, 404);
    return c.json({
      project: {
        ...summary,
        decisions: listProjectDecisions(id),
        evidence: listProjectEvidence(id),
        notes: listProjectModelNotes(id),
      },
    });
  });

  app.put("/api/projects/:id", async (c) => {
    const id = c.req.param("id");
    const parsed = projectSchema.partial().safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || "参数无效" }, 400);
    }
    const updated = updateProject(id, parsed.data);
    if (!updated) return c.json({ error: "未找到该项目" }, 404);
    return c.json({ project: getProjectSummary(id) });
  });

  app.delete("/api/projects/:id", (c) => {
    const ok = deleteProject(c.req.param("id"));
    if (!ok) return c.json({ error: "未找到该项目" }, 404);
    return c.json({ ok: true });
  });

  app.post("/api/projects/:id/decisions", async (c) => {
    const projectId = c.req.param("id");
    if (!getProjectById(projectId)) return c.json({ error: "未找到该项目" }, 404);
    const parsed = decisionSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || "参数无效" }, 400);
    }
    const decision = createProjectDecision({
      id: `dec-${randomUUID().slice(0, 8)}`,
      projectId,
      isManual: true,
      ...parsed.data,
    });
    return c.json({ decision }, 201);
  });

  app.put("/api/projects/:id/decisions/:decisionId", async (c) => {
    const projectId = c.req.param("id");
    const decisionId = c.req.param("decisionId");
    const parsed = decisionSchema.partial().safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || "参数无效" }, 400);
    }
    const decision = updateProjectDecision(decisionId, projectId, {
      ...parsed.data,
      // Keep source_debate_id intact while explicitly marking as manually overridden
      isManual: true,
    });
    if (!decision) return c.json({ error: "未找到该结论" }, 404);
    return c.json({ decision });
  });

  app.delete("/api/projects/:id/decisions/:decisionId", (c) => {
    const ok = deleteProjectDecision(c.req.param("decisionId"), c.req.param("id"));
    if (!ok) return c.json({ error: "未找到该结论" }, 404);
    return c.json({ ok: true });
  });

  app.post("/api/projects/:id/evidence", async (c) => {
    const projectId = c.req.param("id");
    if (!getProjectById(projectId)) return c.json({ error: "未找到该项目" }, 404);
    const parsed = evidenceSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || "参数无效" }, 400);
    }
    const evidence = upsertProjectEvidence({
      id: `ev-${randomUUID().slice(0, 8)}`,
      projectId,
      ...parsed.data,
    });
    return c.json({ evidence }, 201);
  });

  app.delete("/api/projects/:id/evidence/:evidenceId", (c) => {
    const ok = deleteProjectEvidence(c.req.param("evidenceId"), c.req.param("id"));
    if (!ok) return c.json({ error: "未找到该证据" }, 404);
    return c.json({ ok: true });
  });

  app.put("/api/projects/:id/notes", async (c) => {
    const projectId = c.req.param("id");
    if (!getProjectById(projectId)) return c.json({ error: "未找到该项目" }, 404);
    const parsed = modelNoteSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || "参数无效" }, 400);
    }
    const note = upsertProjectModelNote({
      id: `note-${randomUUID().slice(0, 8)}`,
      projectId,
      modelKey: makeModelKey(parsed.data.providerId, parsed.data.model),
      ...parsed.data,
      // Explicitly clear debate provenance on manual edit so regeneration never overwrites user edits (High #3)
      updatedFromDebateId: null,
    });
    return c.json({ note });
  });

  app.delete("/api/projects/:id/notes/:noteId", (c) => {
    const ok = deleteProjectModelNote(c.req.param("noteId"), c.req.param("id"));
    if (!ok) return c.json({ error: "未找到该关注卡" }, 404);
    return c.json({ ok: true });
  });

  // --- Debates ---

  app.get("/api/projects/:id/files", c => {
    const id = c.req.param("id");
    if (!getProjectById(id)) return c.json({ error: "未找到该项目" }, 404);
    c.header("Cache-Control", "no-store");
    return c.json({ files: listProjectFiles(id) });
  });

  app.get("/api/projects/:id/files/:turn", c => {
    const markdown = readProjectFile(c.req.param("id"), c.req.param("turn"), c.req.query("note") === "1");
    if (!markdown) return c.json({ error: "文件不存在" }, 404);
    c.header("Cache-Control", "no-store");
    return c.json({ markdown });
  });

  app.get("/api/debates", (c) => {
    const projectId = c.req.query("projectId") || null;
    return c.json({ debates: listDebates(projectId) });
  });

  app.post("/api/debates", async (c) => {
    const parsed = createDebateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || "参数无效" }, 400);
    }
    try {
      const debate = debateManager.createAndStartDebate(parsed.data);
      return c.json({ debate }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.get("/api/debates/:id/calls", (c) => {
    c.header("Cache-Control", "no-store");
    const debate = getDebateById(c.req.param("id"));
    if (!debate) return c.json({ error: "未找到该讨论" }, 404);
    const rows = listCalls(debate.id, true) as Array<Record<string, unknown>>;
    return c.json(
      debate.studio?.maskIdentities ? rows.map((r) => ({ ...r, model: "" })) : rows
    );
  });

  app.get("/api/debates/:id/calls/:callId", (c) => {
    c.header("Cache-Control", "no-store");
    const debate = getDebateById(c.req.param("id"));
    if (!debate) return c.json({ error: "未找到该讨论" }, 404);
    if (debate.studio?.maskIdentities) {
      return c.json({ error: "匿名展示已隐藏调用详情" }, 403);
    }
    const callId = Number(c.req.param("callId"));
    if (!Number.isSafeInteger(callId) || callId <= 0) {
      return c.json({ error: "无效的调用 ID" }, 400);
    }
    const row = callDetail(debate.id, callId);
    return row ? c.json(row) : c.json({ error: "Call not found" }, 404);
  });

  app.get("/api/debates/:id", (c) => {
    const debate = getDebateById(c.req.param("id"));
    if (!debate) return c.json({ error: "未找到该讨论" }, 404);
    const turns = debateManager.getTurnsSnapshot(debate.id);
    return c.json({ debate: { ...debate, turns }, running: debateManager.isRunning(debate.id) });
  });

  const historyPatch = z.object({
    title: z.string().trim().min(1).max(120).regex(/^[^\r\n]+$/).optional(),
    pinned: z.boolean().optional(),
  }).strict().refine(p => p.title !== undefined || p.pinned !== undefined);
  app.patch("/api/debates/:id", async (c) => {
    const parsed = historyPatch.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "请检查讨论标题或置顶设置" }, 400);
    if (!editDebateHistory(c.req.param("id"), parsed.data)) return c.json({ error: "未找到该讨论" }, 404);
    return c.json({ ok: true });
  });

  app.delete("/api/debates/:id", (c) => {
    const id = c.req.param("id");
    debateManager.cancelDebate(id);
    const ok = deleteDebate(id);
    if (!ok) return c.json({ error: "未找到该讨论" }, 404);
    return c.json({ ok: true });
  });

  app.get("/api/debates/:id/stream", (c) => {
    const id = c.req.param("id");
    const debate = getDebateById(id);
    if (!debate) return c.json({ error: "未找到该讨论" }, 404);

    const res = streamSSE(c, async (stream) => {
      let closed = false;
      let snapshotSent = false;
      const pending: Array<{ type: string; data: unknown }> = [];
      let resolveAbort!: () => void;
      const abortedPromise = new Promise<void>((r) => {
        resolveAbort = r;
      });

      // Register abort handler immediately before any async work (Medium #8)
      stream.onAbort(() => {
        closed = true;
        resolveAbort();
      });

      const unsubscribe = debateManager.subscribe(id, (ev) => {
        if (closed) return;
        if (!snapshotSent) {
          pending.push({ type: ev.type, data: ev });
          return;
        }
        void stream.writeSSE({
          event: ev.type,
          data: JSON.stringify(ev),
        });
      });

      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let checkDone: ReturnType<typeof setInterval> | null = null;
      try {
        const snapshotDebate = getDebateById(id) ?? debate;
        const snapshotRunning = debateManager.isRunning(id);

        await stream.writeSSE({
          event: "snapshot",
          data: JSON.stringify({
            debate: snapshotDebate,
            turns: debateManager.getTurnsSnapshot(id),
            running: snapshotRunning,
          }),
        });

        // Drain pending FIFO BEFORE flipping snapshotSent so order is strictly preserved (Medium #7)
        while (!closed && pending.length > 0) {
          const item = pending.shift()!;
          await stream.writeSSE({
            event: item.type,
            data: JSON.stringify(item.data),
          });
        }
        snapshotSent = true;

        if (closed || (!snapshotRunning && !debateManager.isRunning(id) && snapshotDebate.status !== "running")) {
          return;
        }

        heartbeat = setInterval(() => {
          if (!closed) {
            void stream.writeSSE({ event: "ping", data: "{}" });
          }
        }, 15000);

        checkDone = setInterval(() => {
          if (closed || !debateManager.isRunning(id)) {
            if (checkDone) clearInterval(checkDone);
            setTimeout(() => resolveAbort(), 100);
          }
        }, 500);

        await abortedPromise;
      } finally {
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        if (checkDone) clearInterval(checkDone);
        unsubscribe();
      }
    });
    res.headers.set("Cache-Control", "no-cache, no-transform");
    res.headers.set("X-Accel-Buffering", "no");
    res.headers.set("Content-Encoding", "identity");
    return res;
  });

  app.post("/api/debates/:id/resume", (c) => {
    try {
      debateManager.resumeChat(c.req.param("id"));
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/api/debates/:id/interject", async (c) => {
    const id = c.req.param("id");
    const parsed = interjectSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || "参数无效" }, 400);
    }
    try {
      const turn = debateManager.interjectAndContinue(id, parsed.data.message, parsed.data.extraRounds);
      return c.json({ ok: true, turn });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/api/debates/:id/chair-chat", async (c) => {
    const id = c.req.param("id");
    const parsed = chairChatSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || "参数无效" }, 400);
    }
    if (!getDebateById(id)) {
      return c.json({ error: "未找到该讨论" }, 404);
    }
    try {
      const turn = debateManager.chairFollowUp(
        id,
        parsed.data.message,
        parsed.data.mode,
        parsed.data.extraRounds
      );
      return c.json({ ok: true, turn, mode: parsed.data.mode });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/api/debates/:id/turns/:turnId/retry", (c) => {
    const id = c.req.param("id");
    const turnId = c.req.param("turnId");
    try {
      const turn = debateManager.retryTurn(id, turnId);
      return c.json({ ok: true, turn });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/api/debates/:id/synthesize", async (c) => {
    const id = c.req.param("id");
    const rawText = await c.req.text();
    let rawBody: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        rawBody = JSON.parse(rawText);
      } catch {
        return c.json({ error: "请求体 JSON 格式无效" }, 400);
      }
    }
    const parsed = z
      .object({
        synthesizer: z
          .object({
            providerId: z.string().min(1),
            model: z.string().min(1),
            reasoningEffort: reasoningEffortSchema,
          })
          .nullable()
          .optional(),
      })
      .safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || "参数无效" }, 400);
    }
    try {
      debateManager.forceSynthesize(id, parsed.data.synthesizer);
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/api/debates/:id/cancel", (c) => {
    debateManager.cancelDebate(c.req.param("id"));
    return c.json({ ok: true });
  });

  app.get("/api/debates/:id/export", (c) => {
    const debate = getDebateById(c.req.param("id"));
    if (!debate) return c.json({ error: "未找到该讨论" }, 404);
    const turns = listTurnsByDebate(debate.id);

    const isEn = debate.language === "en";
    const hidden = debate.studio?.maskIdentities;
    const lines: string[] = [];
    lines.push(`# ${debate.title}`);
    lines.push("");
    lines.push(`- **${isEn ? "Status" : "状态"}**: ${debate.status}`);
    lines.push(`- **${isEn ? "Rounds" : "轮数"}**: ${debate.currentRound} / ${debate.maxRounds}`);
    lines.push(
      `- **${isEn ? "Participants" : "参会模型"}**: ${debate.participants
        .map(
          (p) =>
            hidden ? p.anonymousLabel : `${p.displayName} (${p.model})${
              p.reasoningEffort ? ` [${isEn ? "Reasoning" : "推理"}: ${p.reasoningEffort}]` : ""
            }${p.roleHint ? ` [${p.roleHint}]` : ""}`
        )
        .join(isEn ? ", " : "、")}`
    );
    lines.push(
      `- **${isEn ? "Anonymous Debate" : "匿名辩论"}**: ${
        debate.anonymousMode ? (isEn ? "On" : "开启") : isEn ? "Off" : "关闭"
      }`
    );
    lines.push(
      `- **${isEn ? "Created At" : "创建时间"}**: ${new Date(debate.createdAt).toLocaleString(
        isEn ? "en-US" : "zh-CN"
      )}`
    );
    if (debate.studio?.scoring && ["consensus", "deadlock"].includes(debate.status)) {
      const rows = scoreTable(debate, turns, listCalls(debate.id, true) as ChairCall[]);
      const best = leaders(rows);
      lines.push("", isEn ? "## Best debater" : "## 最佳辩手",
        best.length ? best.map(r => (hidden ? r.p.anonymousLabel : r.seat + " · " + r.p.displayName) + " · " + r.average + "%").join(" / ")
          : isEn ? "Insufficient ratings" : "评分未齐，暂不评选", "");
      for (const r of rows) {
        lines.push(`- ${hidden ? r.p.anonymousLabel : r.seat + " · " + r.p.displayName} · ${r.average === null ? "—" : r.average + "%"} (${r.count}/${r.entries.length})`);
      }
      lines.push("");
    }
    const modelTurns = turns.filter(
      (t) =>
        t.roundType === "opening" ||
        t.roundType === "debate" ||
        t.roundType === "synthesis" ||
        t.roundType === "chair_chat"
    );
    if (modelTurns.length > 0) {
      let apiCalls = 0;
      let inputTokens = 0;
      let outputTokens = 0;
      let cachedInputTokens = 0;
      let cacheEligibleInput = 0;
      let turnsWithUsage = 0;
      let costUsd = 0;
      let hasCost = false;
      for (const t of modelTurns) {
        apiCalls += t.usage?.apiCalls ?? 1;
        if (t.usage) {
          turnsWithUsage++;
          inputTokens += t.usage.inputTokens;
          outputTokens += t.usage.outputTokens;
          if (t.usage.cachedInputTokens !== undefined) {
            cachedInputTokens += t.usage.cachedInputTokens;
            cacheEligibleInput += t.usage.inputTokens;
          }
          if (typeof t.usage.costUsd === "number") {
            hasCost = true;
            costUsd += t.usage.costUsd;
          }
        }
      }
      const parts: string[] = [
        isEn ? `${apiCalls} calls` : `${apiCalls} 次调用`,
      ];
      if (turnsWithUsage > 0) {
        const hitStr =
          cacheEligibleInput > 0
            ? `${Math.min(100, (cachedInputTokens / cacheEligibleInput) * 100).toFixed(1)}%`
            : "—";
        parts.push(
          isEn
            ? `in ${inputTokens.toLocaleString()} / out ${outputTokens.toLocaleString()} tokens`
            : `输入 ${inputTokens.toLocaleString()} / 输出 ${outputTokens.toLocaleString()} tokens`
        );
        parts.push(
          isEn
            ? `cache hit ${hitStr}`
            : `缓存命中率 ${hitStr}`
        );
        if (hasCost) {
          parts.push(`$${costUsd.toFixed(4)}`);
        }
      }
      lines.push(`- **${isEn ? "Usage" : "用量统计"}**: ${parts.join(" · ")}`);
    }
    lines.push("");
    lines.push(`## ${isEn ? "Discussion Topic" : "讨论议题"}`);
    lines.push("");
    lines.push(debate.topic);
    if (debate.context) {
      lines.push("");
      lines.push(`### ${isEn ? "Context & Constraints" : "背景与约束"}`);
      lines.push("");
      lines.push(debate.context);
    }
    lines.push("");

    if (debate.synthesisContent) {
      lines.push("---");
      lines.push("");
      lines.push(`## ${isEn ? "Final Consensus Report" : "最终综合方案"}`);
      lines.push("");
      lines.push(debate.synthesisContent);
      lines.push("");
    }

    if (debate.synthesisSources.length > 0) {
      lines.push(`### ${isEn ? "Reference Sources" : "参考来源汇总"}`);
      lines.push("");
      for (const s of debate.synthesisSources) {
        lines.push(`- [${s.title || s.url}](${s.url})`);
      }
      lines.push("");
    }

    lines.push("---");
    lines.push("");
    lines.push(`## ${isEn ? "Debate Trajectory" : "辩论演进轨迹"}`);
    lines.push("");

    const modelRounds = Array.from(
      new Set(turns.filter((t) => t.roundType === "opening" || t.roundType === "debate").map((t) => t.roundNumber))
    ).sort((a, b) => a - b);
    if (modelRounds.length > 0) {
      const headerCols = [
        isEn ? "Participant" : "参与者",
        ...modelRounds.map((r) =>
          debate.studio?.quick ? `R${r}` : r === 1
            ? isEn
              ? "Round 1 (Blind)"
              : "第 1 轮 (盲答)"
            : isEn
              ? `Round ${r} (Critique)`
              : `第 ${r} 轮 (质询)`
        ),
      ];
      lines.push(`| ${headerCols.join(" | ")} |`);
      lines.push(`| ${headerCols.map(() => "---").join(" | ")} |`);
      const stanceLabel = (s?: string) =>
        isEn
          ? s === "agree"
            ? "Agree"
            : s === "conditional_agree"
              ? "Conditional"
              : s === "disagree"
                ? "Disagree"
                : "—"
          : s === "agree"
            ? "同意"
            : s === "conditional_agree"
              ? "有条件同意"
              : s === "disagree"
                ? "异议"
                : "—";
      for (const p of debate.participants) {
        const cells = modelRounds.map((r) => {
          const turn = turns.find((t) => t.roundNumber === r && t.participantId === p.id);
          if (!turn) return "—";
          if (turn.status === "error") return isEn ? "Failed" : "失败";
          const searchTag =
            turn.toolEvents.length > 0
              ? isEn
                ? ` (${turn.toolEvents.length} searches)`
                : ` (检索${turn.toolEvents.length}次)`
              : "";
          return r === 1
            ? `${isEn ? "Proposal" : "独立提案"}${searchTag}`
            : `${stanceLabel(turn.stance?.status)}${searchTag}`;
        });
        lines.push(`| ${hidden ? p.anonymousLabel : p.displayName + " (" + p.model + ")"} | ${cells.join(" | ")} |`);
      }
      lines.push("");
    }

    lines.push("---");
    lines.push("");
    lines.push(`## ${isEn ? "Full Debate Transcript" : "完整辩论过程"}`);
    lines.push("");

    let currentRound = -1;
    for (const t of turns) {
      if (t.roundType === "synthesis" || t.roundType === "chair_chat") continue;
      if (t.roundType === "human" && t.anonymousLabel === "to_chair") continue;
      if (t.roundNumber !== currentRound) {
        currentRound = t.roundNumber;
        lines.push(
          debate.studio?.quick ? `### R${currentRound}` : currentRound === 1
            ? isEn
              ? `### Round 1 · Blind Opening`
              : `### 第 1 轮 · 独立盲答`
            : isEn
              ? `### Round ${currentRound} · Cross-Examination`
              : `### 第 ${currentRound} 轮 · 交叉质询`
        );
        lines.push("");
      }
      if (t.roundType === "human") {
        lines.push(
          `> **${isEn ? "Human Moderator" : "人类主持人插话"}**: ${t.content}`
        );
        lines.push("");
        continue;
      }
      const label = hidden ? t.anonymousLabel ?? "—" : t.anonymousLabel
        ? `${t.displayName} (${t.model}) · ${t.anonymousLabel}`
        : `${t.displayName} (${t.model})`;
      lines.push(`#### ${label}`);
      lines.push("");
      if (t.status === "error") {
        lines.push(`*${isEn ? "Error" : "错误"}: ${(!hidden && t.errorMessage) || (isEn ? "Unknown error" : "未知错误")}*`);
      } else {
        lines.push(t.content);
      }
      if (t.stance && t.stance.status !== "unknown") {
        lines.push("");
        lines.push(`- **${isEn ? "Stance" : "立场"}**: \`${t.stance.status}\``);
        if (t.stance.disagreements.length > 0) {
          lines.push(
            `- **${isEn ? "Open Disagreements" : "未决分歧"}**: ${t.stance.disagreements.join(isEn ? "; " : "；")}`
          );
        }
      }
      lines.push("");
    }

    const chairQaTurns = turns.filter(
      (t) =>
        t.roundType === "chair_chat" ||
        (t.roundType === "human" && t.anonymousLabel === "to_chair")
    );
    if (chairQaTurns.length > 0) {
      lines.push("---");
      lines.push("");
      lines.push(`## ${isEn ? "Chair Follow-Up Q&A" : "与主持人对话"}`);
      lines.push("");
      for (const t of chairQaTurns) {
        if (t.roundType === "human") {
          lines.push(`> **${isEn ? "User" : "用户"}**: ${t.content}`);
          lines.push("");
        } else {
          const lbl = hidden
            ? isEn ? "Chair" : "主持人"
            : t.model
              ? `${t.displayName} (${t.model})`
              : t.displayName;
          lines.push(`### ${lbl}`);
          lines.push("");
          lines.push(t.status === "error" ? `*${(!hidden && t.errorMessage) || (isEn ? "Error" : "错误")}*` : t.content);
          lines.push("");
        }
      }
    }

    const md = lines.join("\n");
    const safeName = debate.title.replace(/[^\w\u4e00-\u9fa5-]+/g, "_").slice(0, 40) || "debate";
    return new Response(md, {
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(safeName)}.md`,
      },
    });
  });

  // --- Static serving (production / built dist) ---
  if (opts?.serveStatic !== false) {
    const DIST_DIR = resolve(process.cwd(), "dist");
    const MIME_TYPES: Record<string, string> = {
      ".html": "text/html; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".ico": "image/x-icon",
      ".json": "application/json; charset=utf-8",
      ".woff2": "font/woff2",
    };

    if (existsSync(join(DIST_DIR, "index.html"))) {
      app.get("*", (c) => {
        const reqPath = c.req.path === "/" ? "/index.html" : c.req.path;
        const candidate = resolve(DIST_DIR, "." + reqPath);
        if (candidate.startsWith(DIST_DIR) && existsSync(candidate) && statSync(candidate).isFile()) {
          const ext = extname(candidate).toLowerCase();
          return new Response(readFileSync(candidate), {
            headers: { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" },
          });
        }
        return new Response(readFileSync(join(DIST_DIR, "index.html")), {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      });
    }
  }

  return app;
}
