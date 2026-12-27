import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  AppSettings,
  Citation,
  DebateLanguage,
  DebateRecord,
  DebateStatus,
  DebateSummary,
  DecisionStatus,
  ParticipantConfig,
  ProjectDecision,
  ProjectEvidence,
  ProjectModelNote,
  ProjectRecord,
  ProjectSummary,
  ProviderKind,
  ProviderProtocol,
  ProviderRecord,
  RoundType,
  SearchMode,
  Stance,
  ToolEvent,
  TurnRecord,
  TurnUsage,
} from "./types.ts";

export const DEFAULT_SETTINGS: AppSettings = {
  search: {
    backend: "ddg",
    tavilyApiKey: "",
    braveApiKey: "",
    exaApiKey: "",
    searxngUrl: "",
  },
  defaultMaxRounds: 3,
  defaultAnonymousMode: true,
  defaultSearchMode: "auto",
};

const DB_PATH = process.env.AI_FORUM_DB_PATH || join(process.cwd(), "data", "ai-forum.db");

let dbInstance: Database | null = null;

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function getDb(customPath?: string): Database {
  if (customPath) {
    if (customPath !== ":memory:") {
      mkdirSync(dirname(customPath), { recursive: true });
    }
    const db = new Database(customPath, { create: true });
    initSchema(db);
    return db;
  }
  if (!dbInstance) {
    mkdirSync(dirname(DB_PATH), { recursive: true });
    dbInstance = new Database(DB_PATH, { create: true });
    dbInstance.exec("PRAGMA journal_mode = WAL;");
    dbInstance.exec("PRAGMA foreign_keys = ON;");
    initSchema(dbInstance);
  }
  return dbInstance;
}

export function setDbForTesting(db: Database | null) {
  dbInstance = db;
  if (db) {
    db.exec("PRAGMA foreign_keys = ON;");
    initSchema(db);
  }
}

function initSchema(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      protocol TEXT NOT NULL,
      preset_id TEXT,
      base_url TEXT NOT NULL DEFAULT '',
      api_key TEXT NOT NULL DEFAULT '',
      search_mode TEXT NOT NULL DEFAULT 'auto',
      enabled INTEGER NOT NULL DEFAULT 1,
      models_json TEXT NOT NULL DEFAULT '[]',
      default_model TEXT NOT NULL DEFAULT '',
      extra_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS debates (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      topic TEXT NOT NULL,
      context TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      max_rounds INTEGER NOT NULL DEFAULT 3,
      current_round INTEGER NOT NULL DEFAULT 0,
      anonymous_mode INTEGER NOT NULL DEFAULT 1,
      search_mode TEXT NOT NULL DEFAULT 'auto',
      synthesizer_json TEXT,
      participants_json TEXT NOT NULL,
      synthesis_content TEXT NOT NULL DEFAULT '',
      synthesis_sources_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS turns (
      id TEXT PRIMARY KEY,
      debate_id TEXT NOT NULL,
      round_number INTEGER NOT NULL,
      round_type TEXT NOT NULL,
      participant_id TEXT,
      provider_id TEXT,
      model TEXT,
      display_name TEXT NOT NULL,
      anonymous_label TEXT,
      content TEXT NOT NULL DEFAULT '',
      raw_content TEXT NOT NULL DEFAULT '',
      stance_json TEXT,
      tool_events_json TEXT NOT NULL DEFAULT '[]',
      citations_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL,
      error_message TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      usage_json TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (debate_id) REFERENCES debates(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_turns_debate_round ON turns(debate_id, round_number, created_at);

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_decisions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      source_debate_id TEXT,
      title TEXT NOT NULL,
      decision TEXT NOT NULL,
      rationale TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      superseded_by TEXT,
      is_manual INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_project_decisions_project ON project_decisions(project_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS project_evidence (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      url TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      snippet TEXT NOT NULL DEFAULT '',
      found_by TEXT NOT NULL DEFAULT '',
      source_debate_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(project_id, url),
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_project_evidence_project ON project_evidence(project_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS project_model_notes (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      model_key TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      model TEXT NOT NULL,
      display_name TEXT NOT NULL,
      role_focus TEXT NOT NULL DEFAULT '',
      watchlist_json TEXT NOT NULL DEFAULT '[]',
      updated_from_debate_id TEXT,
      updated_at INTEGER NOT NULL,
      UNIQUE(project_id, model_key),
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_project_model_notes_project ON project_model_notes(project_id, updated_at DESC);
  `);

  // Safe migration for existing debates tables created before Project memory existed
  const cols = db.query("PRAGMA table_info(debates)").all() as Array<{ name: string }>;
  const colNames = new Set(cols.map((c) => c.name));
  if (!colNames.has("pinned")) {
    db.exec("ALTER TABLE debates ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;");
  }
  if (!colNames.has("project_id")) {
    db.exec("ALTER TABLE debates ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;");
  }
  if (!colNames.has("use_project_memory")) {
    db.exec("ALTER TABLE debates ADD COLUMN use_project_memory INTEGER NOT NULL DEFAULT 1;");
  }
  if (!colNames.has("language")) {
    db.exec("ALTER TABLE debates ADD COLUMN language TEXT NOT NULL DEFAULT 'zh';");
  }
  if (!colNames.has("studio_json")) {
    db.exec("ALTER TABLE debates ADD COLUMN studio_json TEXT;");
  }
  db.exec(`CREATE TABLE IF NOT EXISTS studio_calls (
    id INTEGER PRIMARY KEY, debate_id TEXT NOT NULL REFERENCES debates(id) ON DELETE CASCADE,
    round_number INTEGER NOT NULL, turn_id TEXT, kind TEXT NOT NULL, model TEXT NOT NULL,
    prompts TEXT, result TEXT, usage TEXT, created_at INTEGER NOT NULL
  )`);
  const decCols = db.query("PRAGMA table_info(project_decisions)").all() as Array<{ name: string }>;
  const decColNames = new Set(decCols.map((c) => c.name));
  if (!decColNames.has("is_manual")) {
    db.exec("ALTER TABLE project_decisions ADD COLUMN is_manual INTEGER NOT NULL DEFAULT 0;");
    // Backfill legacy manual decisions that had no source debate provenance (M1)
    db.exec("UPDATE project_decisions SET is_manual = 1 WHERE source_debate_id IS NULL;");
  }
  const turnCols = db.query("PRAGMA table_info(turns)").all() as Array<{ name: string }>;
  const turnColNames = new Set(turnCols.map((c) => c.name));
  if (!turnColNames.has("markdown_json")) {
    db.exec("ALTER TABLE turns ADD COLUMN markdown_json TEXT;");
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_markdown_notes ON turns(provider_id, model, created_at DESC) WHERE markdown_json IS NOT NULL;");
  if (!turnColNames.has("usage_json")) {
    db.exec("ALTER TABLE turns ADD COLUMN usage_json TEXT;");
  }
}

// --- Providers ---

interface ProviderRow {
  id: string;
  name: string;
  kind: string;
  protocol: string;
  preset_id: string | null;
  base_url: string;
  api_key: string;
  search_mode: string;
  enabled: number;
  models_json: string;
  default_model: string;
  extra_json: string;
  created_at: number;
  updated_at: number;
}

function rowToProvider(row: ProviderRow): ProviderRecord {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind as ProviderKind,
    protocol: row.protocol as ProviderProtocol,
    presetId: row.preset_id,
    baseUrl: row.base_url,
    apiKey: row.api_key,
    searchMode: row.search_mode as SearchMode,
    enabled: row.enabled === 1,
    models: parseJson<string[]>(row.models_json, []),
    defaultModel: row.default_model,
    extra: parseJson<Record<string, unknown>>(row.extra_json, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listProviders(): ProviderRecord[] {
  const rows = getDb()
    .query("SELECT * FROM providers ORDER BY CASE kind WHEN 'subscription' THEN 0 ELSE 1 END, created_at ASC")
    .all() as ProviderRow[];
  return rows.map(rowToProvider);
}

export function getProviderById(id: string): ProviderRecord | null {
  const row = getDb().query("SELECT * FROM providers WHERE id = ?").get(id) as ProviderRow | null;
  return row ? rowToProvider(row) : null;
}

export function upsertProvider(p: Omit<ProviderRecord, "createdAt" | "updatedAt"> & { createdAt?: number; updatedAt?: number }): ProviderRecord {
  const now = Date.now();
  const existing = getProviderById(p.id);
  const createdAt = existing?.createdAt ?? p.createdAt ?? now;
  const updatedAt = Math.max(now, (existing?.updatedAt ?? 0) + 1);

  getDb()
    .query(
      `INSERT INTO providers (
        id, name, kind, protocol, preset_id, base_url, api_key, search_mode,
        enabled, models_json, default_model, extra_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        kind = excluded.kind,
        protocol = excluded.protocol,
        preset_id = excluded.preset_id,
        base_url = excluded.base_url,
        api_key = excluded.api_key,
        search_mode = excluded.search_mode,
        enabled = excluded.enabled,
        models_json = excluded.models_json,
        default_model = excluded.default_model,
        extra_json = excluded.extra_json,
        updated_at = excluded.updated_at`
    )
    .run(
      p.id,
      p.name,
      p.kind,
      p.protocol,
      p.presetId,
      p.baseUrl,
      p.apiKey,
      p.searchMode,
      p.enabled ? 1 : 0,
      JSON.stringify(p.models),
      p.defaultModel,
      JSON.stringify(p.extra ?? {}),
      createdAt,
      updatedAt
    );

  return getProviderById(p.id)!;
}

export function deleteProvider(id: string): boolean {
  const result = getDb().query("DELETE FROM providers WHERE id = ?").run(id);
  return result.changes > 0;
}

export function updateProviderModels(
  id: string,
  models: string[],
  expectedUpdatedAt?: number
): ProviderRecord | null {
  const existing = getProviderById(id);
  if (!existing) return null;
  if (expectedUpdatedAt !== undefined && existing.updatedAt !== expectedUpdatedAt) {
    return null;
  }
  const nextDefault =
    existing.defaultModel && models.includes(existing.defaultModel)
      ? existing.defaultModel
      : models[0] || existing.defaultModel;
  const nextUpdatedAt = Math.max(Date.now(), existing.updatedAt + 1);
  const res =
    expectedUpdatedAt !== undefined
      ? getDb()
          .query(
            "UPDATE providers SET models_json = ?, default_model = ?, updated_at = ? WHERE id = ? AND updated_at = ?"
          )
          .run(JSON.stringify(models), nextDefault, nextUpdatedAt, id, expectedUpdatedAt)
      : getDb()
          .query("UPDATE providers SET models_json = ?, default_model = ?, updated_at = ? WHERE id = ?")
          .run(JSON.stringify(models), nextDefault, nextUpdatedAt, id);
  if (res.changes === 0) return null;
  return getProviderById(id);
}

export function runInTransaction<T>(fn: () => T): T {
  const tx = getDb().transaction(fn);
  return tx();
}

// --- Settings ---

export function getSettings(): AppSettings {
  const row = getDb()
    .query("SELECT value_json FROM app_settings WHERE key = 'main'")
    .get() as { value_json: string } | null;
  if (!row) return structuredClone(DEFAULT_SETTINGS);
  const parsed = parseJson<Partial<AppSettings>>(row.value_json, {});
  return {
    search: {
      ...DEFAULT_SETTINGS.search,
      ...(parsed.search ?? {}),
    },
    helpers: parsed.helpers,
    discussion: parsed.discussion,
    defaultMaxRounds: parsed.defaultMaxRounds ?? DEFAULT_SETTINGS.defaultMaxRounds,
    defaultAnonymousMode: parsed.defaultAnonymousMode ?? DEFAULT_SETTINGS.defaultAnonymousMode,
    defaultSearchMode: parsed.defaultSearchMode ?? DEFAULT_SETTINGS.defaultSearchMode,
  };
}

export function saveSettings(next: AppSettings): AppSettings {
  getDb()
    .query(
      `INSERT INTO app_settings (key, value_json) VALUES ('main', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`
    )
    .run(JSON.stringify(next));
  return next;
}

// --- Debates ---

interface DebateRow {
  pinned: number;
  id: string;
  title: string;
  topic: string;
  context: string;
  status: string;
  max_rounds: number;
  current_round: number;
  anonymous_mode: number;
  search_mode: string;
  language: string | null;
  project_id: string | null;
  use_project_memory: number | null;
  studio_json: string | null;
  synthesizer_json: string | null;
  participants_json: string;
  synthesis_content: string;
  synthesis_sources_json: string;
  created_at: number;
  updated_at: number;
}

function rowToDebate(row: DebateRow): DebateRecord {
  return {
    id: row.id,
    title: row.title,
    topic: row.topic,
    context: row.context,
    status: row.status as DebateStatus,
    studio: parseJson<DebateRecord["studio"]>(row.studio_json, undefined),
    maxRounds: row.max_rounds,
    currentRound: row.current_round,
    anonymousMode: row.anonymous_mode === 1,
    searchMode: row.search_mode as SearchMode,
    language: row.language === "en" ? "en" : "zh",
    projectId: row.project_id ?? null,
    useProjectMemory: (row.use_project_memory ?? 1) === 1,
    synthesizer: parseJson<ParticipantConfig | null>(row.synthesizer_json, null),
    participants: parseJson<ParticipantConfig[]>(row.participants_json, []),
    synthesisContent: row.synthesis_content,
    synthesisSources: parseJson<Citation[]>(row.synthesis_sources_json, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createDebate(d: Omit<DebateRecord, "createdAt" | "updatedAt">): DebateRecord {
  const now = Date.now();
  getDb()
    .query(
      `INSERT INTO debates (
        id, title, topic, context, status, max_rounds, current_round,
        anonymous_mode, search_mode, language, project_id, use_project_memory,
        synthesizer_json, participants_json, synthesis_content,
        synthesis_sources_json, studio_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      d.id,
      d.title,
      d.topic,
      d.context,
      d.status,
      d.maxRounds,
      d.currentRound,
      d.anonymousMode ? 1 : 0,
      d.searchMode,
      (d.language ?? "zh") as DebateLanguage,
      d.projectId ?? null,
      d.useProjectMemory ? 1 : 0,
      d.synthesizer ? JSON.stringify(d.synthesizer) : null,
      JSON.stringify(d.participants),
      d.synthesisContent,
      JSON.stringify(d.synthesisSources),
      d.studio ? JSON.stringify(d.studio) : null,
      now,
      now
    );
  return getDebateById(d.id)!;
}

export function getDebateById(id: string): DebateRecord | null {
  const row = getDb().query("SELECT * FROM debates WHERE id = ?").get(id) as DebateRow | null;
  return row ? rowToDebate(row) : null;
}

export function listDebates(projectId?: string | null): DebateSummary[] {
  const rows = (
    projectId
      ? getDb()
          .query("SELECT * FROM debates WHERE project_id = ? ORDER BY pinned DESC, updated_at DESC")
          .all(projectId)
      : getDb().query("SELECT * FROM debates ORDER BY pinned DESC, updated_at DESC").all()
  ) as DebateRow[];
  return rows.map((row) => {
    const participants = parseJson<ParticipantConfig[]>(row.participants_json, []);
    const hidden = parseJson<DebateRecord["studio"]>(row.studio_json, undefined)?.maskIdentities;
    return {
      id: row.id,
      title: row.title,
      pinned: Boolean(row.pinned),
      status: row.status as DebateStatus,
      maxRounds: row.max_rounds,
      currentRound: row.current_round,
      projectId: row.project_id ?? null,
      useProjectMemory: (row.use_project_memory ?? 1) === 1,
      participantCount: participants.length,
      participants: participants.map((p) => ({
        displayName: hidden ? p.anonymousLabel : p.displayName,
        model: hidden ? "" : p.model,
        color: p.color,
      })),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });
}

export function updateDebate(
  id: string,
  patch: Partial<{
    title: string;
    status: DebateStatus;
    maxRounds: number;
    currentRound: number;
    synthesizer: ParticipantConfig | null;
    synthesisContent: string;
    synthesisSources: Citation[];
  }>
): void {
  const sets: string[] = ["updated_at = ?"];
  const params: (string | number | null)[] = [Date.now()];
  if (patch.title !== undefined) {
    sets.push("title = ?");
    params.push(patch.title);
  }
  if (patch.status !== undefined) {
    sets.push("status = ?");
    params.push(patch.status);
  }
  if (patch.maxRounds !== undefined) {
    sets.push("max_rounds = ?");
    params.push(patch.maxRounds);
  }
  if (patch.currentRound !== undefined) {
    sets.push("current_round = ?");
    params.push(patch.currentRound);
  }
  if (patch.synthesizer !== undefined) {
    sets.push("synthesizer_json = ?");
    params.push(patch.synthesizer ? JSON.stringify(patch.synthesizer) : null);
  }
  if (patch.synthesisContent !== undefined) {
    sets.push("synthesis_content = ?");
    params.push(patch.synthesisContent);
  }
  if (patch.synthesisSources !== undefined) {
    sets.push("synthesis_sources_json = ?");
    params.push(JSON.stringify(patch.synthesisSources));
  }
  params.push(id);
  getDb()
    .query(`UPDATE debates SET ${sets.join(", ")} WHERE id = ?`)
    .run(...params);
}

// Managing history must not change the last activity time or the original topic.
export function editDebateHistory(id: string, patch: { title?: string; pinned?: boolean }): boolean {
  const result = getDb().query(
    "UPDATE debates SET title = COALESCE(?, title), pinned = COALESCE(?, pinned) WHERE id = ?"
  ).run(patch.title ?? null, patch.pinned === undefined ? null : Number(patch.pinned), id);
  return result.changes > 0;
}

export function deleteDebate(id: string): boolean {
  const result = getDb().query("DELETE FROM debates WHERE id = ?").run(id);
  return result.changes > 0;
}

// --- Turns ---

interface TurnRow {
  id: string;
  debate_id: string;
  round_number: number;
  round_type: string;
  participant_id: string | null;
  provider_id: string | null;
  model: string | null;
  display_name: string;
  anonymous_label: string | null;
  content: string;
  raw_content: string;
  stance_json: string | null;
  tool_events_json: string;
  citations_json: string;
  status: string;
  error_message: string | null;
  duration_ms: number;
  usage_json: string | null;
  created_at: number;
}

function rowToTurn(row: TurnRow): TurnRecord {
  return {
    id: row.id,
    debateId: row.debate_id,
    roundNumber: row.round_number,
    roundType: row.round_type as RoundType,
    participantId: row.participant_id,
    providerId: row.provider_id,
    model: row.model,
    displayName: row.display_name,
    anonymousLabel: row.anonymous_label,
    content: row.content,
    rawContent: row.raw_content,
    stance: parseJson<Stance | null>(row.stance_json, null),
    toolEvents: parseJson<ToolEvent[]>(row.tool_events_json, []),
    citations: parseJson<Citation[]>(row.citations_json, []),
    status: row.status as "streaming" | "done" | "error",
    errorMessage: row.error_message,
    durationMs: row.duration_ms,
    usage: parseJson<TurnUsage | null>(row.usage_json, null),
    createdAt: row.created_at,
  };
}

export function insertTurn(t: Omit<TurnRecord, "createdAt"> & { createdAt?: number }): TurnRecord {
  const createdAt = t.createdAt ?? Date.now();
  getDb()
    .query(
      `INSERT INTO turns (
        id, debate_id, round_number, round_type, participant_id, provider_id,
        model, display_name, anonymous_label, content, raw_content, stance_json,
        tool_events_json, citations_json, status, error_message, duration_ms, usage_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      t.id,
      t.debateId,
      t.roundNumber,
      t.roundType,
      t.participantId,
      t.providerId,
      t.model,
      t.displayName,
      t.anonymousLabel,
      t.content,
      t.rawContent,
      t.stance ? JSON.stringify(t.stance) : null,
      JSON.stringify(t.toolEvents),
      JSON.stringify(t.citations),
      t.status,
      t.errorMessage,
      t.durationMs,
      t.usage ? JSON.stringify(t.usage) : null,
      createdAt
    );
  const row = getDb().query("SELECT * FROM turns WHERE id = ?").get(t.id) as TurnRow;
  return rowToTurn(row);
}

export function updateTurn(
  id: string,
  patch: Partial<{
    markdownNote: { title: string; body: string } | null;
    content: string;
    rawContent: string;
    stance: Stance | null;
    toolEvents: ToolEvent[];
    citations: Citation[];
    status: "streaming" | "done" | "error";
    errorMessage: string | null;
    durationMs: number;
    usage: TurnUsage | null;
  }>
): void {
  const sets: string[] = [];
  const params: (string | number | null)[] = [];
  if (patch.markdownNote !== undefined || patch.status === "streaming") {
    sets.push("markdown_json = ?");
    params.push(patch.markdownNote ? JSON.stringify(patch.markdownNote) : null);
  }
  if (patch.content !== undefined) {
    sets.push("content = ?");
    params.push(patch.content);
  }
  if (patch.rawContent !== undefined) {
    sets.push("raw_content = ?");
    params.push(patch.rawContent);
  }
  if (patch.stance !== undefined) {
    sets.push("stance_json = ?");
    params.push(patch.stance ? JSON.stringify(patch.stance) : null);
  }
  if (patch.toolEvents !== undefined) {
    sets.push("tool_events_json = ?");
    params.push(JSON.stringify(patch.toolEvents));
  }
  if (patch.citations !== undefined) {
    sets.push("citations_json = ?");
    params.push(JSON.stringify(patch.citations));
  }
  if (patch.status !== undefined) {
    sets.push("status = ?");
    params.push(patch.status);
  }
  if (patch.errorMessage !== undefined) {
    sets.push("error_message = ?");
    params.push(patch.errorMessage);
  }
  if (patch.durationMs !== undefined) {
    sets.push("duration_ms = ?");
    params.push(patch.durationMs);
  }
  if (patch.usage !== undefined) {
    sets.push("usage_json = ?");
    params.push(patch.usage ? JSON.stringify(patch.usage) : null);
  }
  if (sets.length === 0) return;
  params.push(id);
  getDb()
    .query(`UPDATE turns SET ${sets.join(", ")} WHERE id = ?`)
    .run(...params);
}

export function listTurnsByDebate(debateId: string): TurnRecord[] {
  const rows = getDb()
    .query("SELECT * FROM turns WHERE debate_id = ? ORDER BY round_number ASC, created_at ASC, rowid ASC")
    .all(debateId) as TurnRow[];
  return rows.map(rowToTurn);
}

export function getTurnById(turnId: string): TurnRecord | null {
  const row = getDb().query("SELECT * FROM turns WHERE id = ?").get(turnId) as TurnRow | null;
  return row ? rowToTurn(row) : null;
}

export function recoverStaleRunningDebates(): { debatesRecovered: number; turnsRecovered: number } {
  const db = getDb();
  const now = Date.now();
  const dRes = db
    .query("UPDATE debates SET status = 'cancelled', updated_at = ? WHERE status = 'running'")
    .run(now);
  const tRes = db
    .query(
      "UPDATE turns SET status = 'error', error_message = '本地服务已重启，该回合中断' WHERE status = 'streaming'"
    )
    .run();
  return {
    debatesRecovered: dRes.changes,
    turnsRecovered: tRes.changes,
  };
}

// --- Projects & Shared/Personal Memory ---

interface ProjectRow {
  id: string;
  name: string;
  description: string;
  created_at: number;
  updated_at: number;
}

function rowToProject(row: ProjectRow): ProjectRecord {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createProject(input: { id: string; name: string; description?: string }): ProjectRecord {
  const now = Date.now();
  getDb()
    .query(
      "INSERT INTO projects (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
    .run(input.id, input.name.trim(), (input.description ?? "").trim(), now, now);
  return getProjectById(input.id)!;
}

export function getProjectById(id: string): ProjectRecord | null {
  const row = getDb().query("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow | null;
  return row ? rowToProject(row) : null;
}

export function getProjectSummary(id: string): ProjectSummary | null {
  const p = getProjectById(id);
  if (!p) return null;
  const db = getDb();
  const debateCount = (
    db.query("SELECT COUNT(*) as c FROM debates WHERE project_id = ?").get(id) as { c: number }
  ).c;
  const activeDecisionCount = (
    db
      .query("SELECT COUNT(*) as c FROM project_decisions WHERE project_id = ? AND status = 'active'")
      .get(id) as { c: number }
  ).c;
  const openDisputeCount = (
    db
      .query("SELECT COUNT(*) as c FROM project_decisions WHERE project_id = ? AND status = 'open_dispute'")
      .get(id) as { c: number }
  ).c;
  const evidenceCount = (
    db.query("SELECT COUNT(*) as c FROM project_evidence WHERE project_id = ?").get(id) as { c: number }
  ).c;
  const noteCount = (
    db.query("SELECT COUNT(*) as c FROM project_model_notes WHERE project_id = ?").get(id) as { c: number }
  ).c;
  return {
    ...p,
    debateCount,
    activeDecisionCount,
    openDisputeCount,
    evidenceCount,
    noteCount,
  };
}

export function listProjects(): ProjectSummary[] {
  const rows = getDb()
    .query("SELECT * FROM projects ORDER BY updated_at DESC")
    .all() as ProjectRow[];
  return rows.map((r) => getProjectSummary(r.id)!).filter(Boolean);
}

export function updateProject(id: string, patch: { name?: string; description?: string }): ProjectRecord | null {
  const existing = getProjectById(id);
  if (!existing) return null;
  getDb()
    .query("UPDATE projects SET name = ?, description = ?, updated_at = ? WHERE id = ?")
    .run(
      patch.name !== undefined ? patch.name.trim() : existing.name,
      patch.description !== undefined ? patch.description.trim() : existing.description,
      Date.now(),
      id
    );
  return getProjectById(id);
}

export function deleteProject(id: string): boolean {
  const result = getDb().query("DELETE FROM projects WHERE id = ?").run(id);
  return result.changes > 0;
}

export function touchProject(id: string) {
  getDb().query("UPDATE projects SET updated_at = ? WHERE id = ?").run(Date.now(), id);
}

// Decisions

interface DecisionRow {
  id: string;
  project_id: string;
  source_debate_id: string | null;
  title: string;
  decision: string;
  rationale: string;
  status: string;
  superseded_by: string | null;
  is_manual: number | null;
  created_at: number;
  updated_at: number;
}

function rowToDecision(row: DecisionRow): ProjectDecision {
  return {
    id: row.id,
    projectId: row.project_id,
    sourceDebateId: row.source_debate_id,
    title: row.title,
    decision: row.decision,
    rationale: row.rationale,
    status: row.status as DecisionStatus,
    supersededBy: row.superseded_by,
    isManual: (row.is_manual ?? 0) === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listProjectDecisions(projectId: string): ProjectDecision[] {
  const rows = getDb()
    .query(
      `SELECT * FROM project_decisions WHERE project_id = ?
       ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'open_dispute' THEN 1 ELSE 2 END, updated_at DESC`
    )
    .all(projectId) as DecisionRow[];
  return rows.map(rowToDecision);
}

export function createProjectDecision(input: {
  id: string;
  projectId: string;
  sourceDebateId?: string | null;
  title: string;
  decision: string;
  rationale?: string;
  status?: DecisionStatus;
  isManual?: boolean;
}): ProjectDecision {
  const now = Date.now();
  getDb()
    .query(
      `INSERT INTO project_decisions (
        id, project_id, source_debate_id, title, decision, rationale, status, superseded_by, is_manual, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
    )
    .run(
      input.id,
      input.projectId,
      input.sourceDebateId ?? null,
      input.title.trim(),
      input.decision.trim(),
      (input.rationale ?? "").trim(),
      input.status ?? "active",
      input.isManual ? 1 : 0,
      now,
      now
    );
  touchProject(input.projectId);
  const row = getDb()
    .query("SELECT * FROM project_decisions WHERE id = ?")
    .get(input.id) as DecisionRow;
  return rowToDecision(row);
}

export function updateProjectDecision(
  id: string,
  projectId: string,
  patch: Partial<{
    title: string;
    decision: string;
    rationale: string;
    status: DecisionStatus;
    supersededBy: string | null;
    sourceDebateId: string | null;
    isManual: boolean;
  }>
): ProjectDecision | null {
  const existing = getDb()
    .query("SELECT * FROM project_decisions WHERE id = ? AND project_id = ?")
    .get(id, projectId) as DecisionRow | null;
  if (!existing) return null;
  const now = Date.now();
  const nextStatus = patch.status ?? (existing.status as DecisionStatus);
  const nextSupersededBy =
    nextStatus === "superseded"
      ? patch.supersededBy !== undefined
        ? patch.supersededBy
        : existing.superseded_by
      : null;
  const nextSourceDebateId =
    patch.sourceDebateId !== undefined ? patch.sourceDebateId : existing.source_debate_id;
  const nextIsManual =
    patch.isManual !== undefined ? (patch.isManual ? 1 : 0) : (existing.is_manual ?? 0);
  getDb()
    .query(
      `UPDATE project_decisions SET
        title = ?, decision = ?, rationale = ?, status = ?, superseded_by = ?, source_debate_id = ?, is_manual = ?, updated_at = ?
       WHERE id = ? AND project_id = ?`
    )
    .run(
      patch.title !== undefined ? patch.title.trim() : existing.title,
      patch.decision !== undefined ? patch.decision.trim() : existing.decision,
      patch.rationale !== undefined ? patch.rationale.trim() : existing.rationale,
      nextStatus,
      nextSupersededBy,
      nextSourceDebateId,
      nextIsManual,
      now,
      id,
      projectId
    );
  touchProject(projectId);
  const row = getDb()
    .query("SELECT * FROM project_decisions WHERE id = ?")
    .get(id) as DecisionRow;
  return rowToDecision(row);
}

export function supersedeDecisionByTitle(
  projectId: string,
  ref: string,
  newDecisionId: string,
  maxCreatedAt?: number
): number {
  const normalizedRef = ref.trim().toLowerCase().replace(/\s+/g, " ");
  if (!normalizedRef) return 0;

  const db = getDb();
  const now = Date.now();

  // 1. Prefer exact immutable ID match (never automatically supersede manually protected decisions)
  const byId = db
    .query(
      "SELECT id, created_at FROM project_decisions WHERE project_id = ? AND id = ? AND status IN ('active', 'open_dispute') AND is_manual = 0 AND id != ?"
    )
    .get(projectId, ref.trim(), newDecisionId) as { id: string; created_at: number } | null;
  if (byId) {
    if (maxCreatedAt !== undefined && byId.created_at > maxCreatedAt) return 0;
    db.query(
      "UPDATE project_decisions SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?"
    ).run(newDecisionId, now, byId.id);
    return 1;
  }

  // 2. Fallback: unique normalized exact title match ONLY (never fuzzy substring, never manual rows)
  const rows = db
    .query(
      "SELECT id, title, created_at FROM project_decisions WHERE project_id = ? AND status IN ('active', 'open_dispute') AND is_manual = 0 AND id != ?"
    )
    .all(projectId, newDecisionId) as Array<{ id: string; title: string; created_at: number }>;
  const matches = rows.filter(
    (r) =>
      r.title.trim().toLowerCase().replace(/\s+/g, " ") === normalizedRef &&
      (maxCreatedAt === undefined || r.created_at <= maxCreatedAt)
  );
  if (matches.length !== 1) return 0;

  db.query(
    "UPDATE project_decisions SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?"
  ).run(newDecisionId, now, matches[0].id);
  return 1;
}

export function deleteProjectDecision(id: string, projectId: string): boolean {
  const res = getDb()
    .query("DELETE FROM project_decisions WHERE id = ? AND project_id = ?")
    .run(id, projectId);
  if (res.changes > 0) touchProject(projectId);
  return res.changes > 0;
}

// Evidence Pool (Strictly deduplicated by project_id + url)

interface EvidenceRow {
  id: string;
  project_id: string;
  url: string;
  title: string;
  snippet: string;
  found_by: string;
  source_debate_id: string | null;
  created_at: number;
  updated_at: number;
}

function rowToEvidence(row: EvidenceRow): ProjectEvidence {
  return {
    id: row.id,
    projectId: row.project_id,
    url: row.url,
    title: row.title,
    snippet: row.snippet,
    foundBy: row.found_by,
    sourceDebateId: row.source_debate_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listProjectEvidence(projectId: string): ProjectEvidence[] {
  const rows = getDb()
    .query("SELECT * FROM project_evidence WHERE project_id = ? ORDER BY updated_at DESC")
    .all(projectId) as EvidenceRow[];
  return rows.map(rowToEvidence);
}

export function upsertProjectEvidence(input: {
  id: string;
  projectId: string;
  url: string;
  title?: string;
  snippet?: string;
  foundBy?: string;
  sourceDebateId?: string | null;
}): ProjectEvidence {
  const now = Date.now();
  const cleanUrl = input.url.trim();
  getDb()
    .query(
      `INSERT INTO project_evidence (
        id, project_id, url, title, snippet, found_by, source_debate_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id, url) DO UPDATE SET
        title = CASE WHEN excluded.title != '' AND project_evidence.title = '' THEN excluded.title ELSE project_evidence.title END,
        snippet = CASE WHEN excluded.snippet != '' AND project_evidence.snippet = '' THEN excluded.snippet ELSE project_evidence.snippet END,
        updated_at = excluded.updated_at`
    )
    .run(
      input.id,
      input.projectId,
      cleanUrl,
      (input.title ?? "").trim(),
      (input.snippet ?? "").trim().slice(0, 320),
      (input.foundBy ?? "").trim(),
      input.sourceDebateId ?? null,
      now,
      now
    );
  touchProject(input.projectId);
  const row = getDb()
    .query("SELECT * FROM project_evidence WHERE project_id = ? AND url = ?")
    .get(input.projectId, cleanUrl) as EvidenceRow;
  return rowToEvidence(row);
}

export function deleteProjectEvidence(id: string, projectId: string): boolean {
  const res = getDb()
    .query("DELETE FROM project_evidence WHERE id = ? AND project_id = ?")
    .run(id, projectId);
  if (res.changes > 0) touchProject(projectId);
  return res.changes > 0;
}

// Per-Model Compact Watchlist Cards (Overwrite-only, max 5 items)

interface ModelNoteRow {
  id: string;
  project_id: string;
  model_key: string;
  provider_id: string;
  model: string;
  display_name: string;
  role_focus: string;
  watchlist_json: string;
  updated_from_debate_id: string | null;
  updated_at: number;
}

function rowToModelNote(row: ModelNoteRow): ProjectModelNote {
  return {
    id: row.id,
    projectId: row.project_id,
    modelKey: row.model_key,
    providerId: row.provider_id,
    model: row.model,
    displayName: row.display_name,
    roleFocus: row.role_focus,
    watchlist: parseJson<string[]>(row.watchlist_json, []),
    updatedFromDebateId: row.updated_from_debate_id,
    updatedAt: row.updated_at,
  };
}

export function sanitizeWatchlistItems(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = raw.replace(/\s+/g, " ").trim().slice(0, 160);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 5) break;
  }
  return out;
}

export function listProjectModelNotes(projectId: string): ProjectModelNote[] {
  const rows = getDb()
    .query("SELECT * FROM project_model_notes WHERE project_id = ? ORDER BY updated_at DESC")
    .all(projectId) as ModelNoteRow[];
  return rows.map(rowToModelNote);
}

export function getProjectModelNote(projectId: string, modelKey: string): ProjectModelNote | null {
  const row = getDb()
    .query("SELECT * FROM project_model_notes WHERE project_id = ? AND model_key = ?")
    .get(projectId, modelKey) as ModelNoteRow | null;
  return row ? rowToModelNote(row) : null;
}

export function upsertProjectModelNote(input: {
  id: string;
  projectId: string;
  modelKey: string;
  providerId: string;
  model: string;
  displayName: string;
  roleFocus?: string;
  watchlist: string[];
  updatedFromDebateId?: string | null;
}): ProjectModelNote {
  const now = Date.now();
  const capped = sanitizeWatchlistItems(input.watchlist);
  const existing = getProjectModelNote(input.projectId, input.modelKey);
  const roleFocus = input.roleFocus !== undefined ? input.roleFocus.trim().slice(0, 240) : existing?.roleFocus ?? "";
  // Distinguish explicit null (manual edit clears debate provenance) from undefined (preserve existing) (High #3)
  const updatedFromDebateId =
    input.updatedFromDebateId !== undefined
      ? input.updatedFromDebateId
      : existing?.updatedFromDebateId ?? null;

  getDb()
    .query(
      `INSERT INTO project_model_notes (
        id, project_id, model_key, provider_id, model, display_name, role_focus, watchlist_json, updated_from_debate_id, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id, model_key) DO UPDATE SET
        display_name = excluded.display_name,
        role_focus = excluded.role_focus,
        watchlist_json = excluded.watchlist_json,
        updated_from_debate_id = excluded.updated_from_debate_id,
        updated_at = excluded.updated_at`
    )
    .run(
      existing?.id ?? input.id,
      input.projectId,
      input.modelKey,
      input.providerId,
      input.model,
      input.displayName,
      roleFocus,
      JSON.stringify(capped),
      updatedFromDebateId,
      now
    );
  touchProject(input.projectId);
  return getProjectModelNote(input.projectId, input.modelKey)!;
}

export function deleteProjectModelNote(id: string, projectId: string): boolean {
  const res = getDb()
    .query("DELETE FROM project_model_notes WHERE id = ? AND project_id = ?")
    .run(id, projectId);
  if (res.changes > 0) touchProject(projectId);
  return res.changes > 0;
}
