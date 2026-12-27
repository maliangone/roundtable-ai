import type { GroupBook } from "../shared/groups.ts";
export type { Group } from "../shared/groups.ts";
export type ProviderKind = "subscription" | "api";
export type ProviderProtocol =
  | "claude-cli"
  | "codex-cli"
  | "antigravity-cli"
  | "gemini-cli"
  | "openai-chat"
  | "openai-responses"
  | "anthropic"
  | "gemini";
export type SearchMode = "auto" | "native" | "local" | "off";
export type DebateLanguage = "zh" | "en";
export type SearchBackend = "deepseek" | "ddg" | "tavily" | "brave" | "exa" | "searxng";
export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "persistent";
export type DebateStatus = "running" | "waiting_user" | "consensus" | "deadlock" | "error" | "cancelled";
export type RoundType = "opening" | "debate" | "human" | "synthesis" | "chair_chat";
export type ChairFollowUpMode = "auto" | "chair" | "debate";

export interface Provider {
  id: string;
  name: string;
  kind: ProviderKind;
  protocol: ProviderProtocol;
  presetId: string | null;
  baseUrl: string;
  hasKey: boolean;
  keyPreview: string;
  searchMode: SearchMode;
  enabled: boolean;
  models: string[];
  defaultModel: string;
  extra: Record<string, unknown>;
}

export interface Preset {
  id: string;
  name: string;
  shortName: string;
  protocol: ProviderProtocol;
  protocols?: ProviderProtocol[];
  baseUrl: string;
  supportsNativeSearch: boolean;
  noKey?: boolean;
  defaultKey?: string;
  keysUrl?: string;
  note: string;
  models: string[];
  defaultModel: string;
}

export interface DiscoveredSubscription {
  id: string;
  name: string;
  protocol: "claude-cli" | "codex-cli" | "antigravity-cli" | "gemini-cli";
  cliFound: boolean;
  cliPath: string | null;
  authFound: boolean;
  authDetail: string;
  available: boolean;
  defaultModel: string;
  models: string[];
  reasoningLevels?: ReasoningEffort[];
  modelReasoningLevels?: Record<string, ReasoningEffort[]>;
  defaultReasoningEffort?: ReasoningEffort;
  note: string;
}

export interface DiscoveryResult {
  subscriptions: DiscoveredSubscription[];
  magpie: {
    detected: boolean;
    url: string;
    modelCount: number;
    sampleModels: string[];
  };
  scannedAt: number;
}

export interface AppSettings {
  helpers?: import("../shared/helpers.ts").HelperSettings;
  search: {
    backend: SearchBackend;
    deepseekProviderId?: string;
    hasTavilyKey: boolean;
    tavilyKeyPreview: string;
    hasBraveKey: boolean;
    braveKeyPreview: string;
    hasExaKey: boolean;
    exaKeyPreview: string;
    searxngUrl: string;
  };
  discussion?: import("../shared/discussion.ts").DiscussionDefaults;
  defaultMaxRounds: number;
  defaultAnonymousMode: boolean;
  defaultSearchMode: SearchMode;
}

export interface Citation {
  title?: string;
  url: string;
  snippet?: string;
  source?: "native" | "local";
}

export interface TurnUsage {
  apiCalls: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  cacheCreationTokens?: number;
  reasoningTokens?: number;
  totalTokens: number;
  costUsd?: number;
}

export interface ToolEvent {
  id: string;
  name: string;
  input: string;
  summary?: string;
  urls?: Citation[];
  isNative: boolean;
  status: "running" | "done" | "error";
  startedAt: number;
  endedAt?: number;
}

export interface Stance {
  reviews?: import("../shared/credits.ts").Rating[];
  status: "agree" | "conditional_agree" | "disagree" | "unknown";
  agreements: string[];
  disagreements: string[];
  summary: string;
  watchlist?: string[];
}

export type DecisionStatus = "active" | "superseded" | "open_dispute";

export interface ProjectSummary {
  id: string;
  name: string;
  description: string;
  debateCount: number;
  activeDecisionCount: number;
  openDisputeCount: number;
  evidenceCount: number;
  noteCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectDecision {
  id: string;
  projectId: string;
  sourceDebateId: string | null;
  title: string;
  decision: string;
  rationale: string;
  status: DecisionStatus;
  supersededBy: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectEvidence {
  id: string;
  projectId: string;
  url: string;
  title: string;
  snippet: string;
  foundBy: string;
  sourceDebateId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectModelNote {
  id: string;
  projectId: string;
  modelKey: string;
  providerId: string;
  model: string;
  displayName: string;
  roleFocus: string;
  watchlist: string[];
  updatedFromDebateId: string | null;
  updatedAt: number;
}

export interface ProjectDetail extends ProjectSummary {
  decisions: ProjectDecision[];
  evidence: ProjectEvidence[];
  notes: ProjectModelNote[];
}

export interface ParticipantConfig {
  id: string;
  providerId: string;
  model: string;
  displayName: string;
  anonymousLabel: string;
  color: string;
  roleHint?: string;
  reasoningEffort?: ReasoningEffort;
}

export interface Turn {
  id: string;
  debateId: string;
  roundNumber: number;
  roundType: RoundType;
  participantId: string | null;
  providerId: string | null;
  model: string | null;
  displayName: string;
  anonymousLabel: string | null;
  content: string;
  rawContent: string;
  stance: Stance | null;
  toolEvents: ToolEvent[];
  citations: Citation[];
  status: "streaming" | "done" | "error";
  errorMessage: string | null;
  durationMs: number;
  usage?: TurnUsage | null;
  createdAt: number;
}

export interface DebateSummary {
  pinned: boolean;
  id: string;
  title: string;
  status: DebateStatus;
  maxRounds: number;
  currentRound: number;
  projectId: string | null;
  useProjectMemory: boolean;
  participantCount: number;
  participants: Array<{ displayName: string; model: string; color: string }>;
  createdAt: number;
  updatedAt: number;
}

export interface Debate {
  studio?: { maskIdentities?: boolean; quick?: boolean; useSeatEffort?: boolean; host?: boolean; scoring?: boolean; workerId?: string; workerModel?: string; audit?: boolean };
  id: string;
  title: string;
  topic: string;
  context: string;
  status: DebateStatus;
  maxRounds: number;
  currentRound: number;
  anonymousMode: boolean;
  searchMode: SearchMode;
  language?: DebateLanguage;
  projectId: string | null;
  useProjectMemory: boolean;
  synthesizer: ParticipantConfig | null;
  participants: ParticipantConfig[];
  synthesisContent: string;
  synthesisSources: Citation[];
  turns?: Turn[];
  createdAt: number;
  updatedAt: number;
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `请求失败 (HTTP ${res.status})`);
  }
  return data as T;
}

export const api = {
  projectFiles: (id: string) => req<{ files: import("../shared/markdown.ts").ProjectFile[] }>(`/api/projects/${encodeURIComponent(id)}/files`),
  projectFile: (id: string, turn: string, note: boolean) =>
    req<{ markdown: string }>(`/api/projects/${encodeURIComponent(id)}/files/${encodeURIComponent(turn)}?note=${Number(note)}`),
  getGroups: () => req<GroupBook>("/api/groups"),
  saveGroups: (book: GroupBook) => req<GroupBook>("/api/groups", { method: "PUT", body: JSON.stringify(book) }),
  getPresets: () => req<{ presets: Preset[] }>("/api/presets"),
  getDiscovery: () => req<DiscoveryResult>("/api/discovery"),
  rescanDiscovery: () =>
    req<{ discovery: DiscoveryResult; providers: Provider[] }>("/api/discovery/rescan", {
      method: "POST",
    }),
  getProviders: () => req<{ providers: Provider[] }>("/api/providers"),
  createProvider: (body: Record<string, unknown>) =>
    req<{ provider: Provider }>("/api/providers", { method: "POST", body: JSON.stringify(body) }),
  updateProvider: (id: string, body: Record<string, unknown>) =>
    req<{ provider: Provider; keyClearedForOriginChange?: boolean }>(
      `/api/providers/${encodeURIComponent(id)}`,
      { method: "PUT", body: JSON.stringify(body) }
    ),
  deleteProvider: (id: string) =>
    req<{ ok: boolean }>(`/api/providers/${encodeURIComponent(id)}`, { method: "DELETE" }),
  fetchModels: (id: string) =>
    req<{ models: string[]; provider: Provider }>(`/api/providers/${encodeURIComponent(id)}/models`, {
      method: "POST",
    }),
  testProvider: (id: string, model?: string, reasoningEffort?: ReasoningEffort) =>
    req<{ ok: boolean; latencyMs: number; reply?: string; error?: string; model: string }>(
      `/api/providers/${encodeURIComponent(id)}/test`,
      { method: "POST", body: JSON.stringify({ model, ...(reasoningEffort ? { reasoningEffort } : {}) }) }
    ),
  getSettings: () => req<{ settings: AppSettings }>("/api/settings"),
  updateSettings: (body: Record<string, unknown>) =>
    req<{ settings: AppSettings }>("/api/settings", { method: "PUT", body: JSON.stringify(body) }),
  testSearch: (query: string) =>
    req<{
      ok: boolean;
      backendUsed?: string;
      latencyMs: number;
      results?: Array<{ title: string; url: string; snippet: string }>;
      error?: string;
    }>("/api/search/test", { method: "POST", body: JSON.stringify({ query }) }),
  listProjects: () => req<{ projects: ProjectSummary[] }>("/api/projects"),
  getProject: (id: string) => req<{ project: ProjectDetail }>(`/api/projects/${encodeURIComponent(id)}`),
  createProject: (body: { name: string; description?: string }) =>
    req<{ project: ProjectSummary }>("/api/projects", { method: "POST", body: JSON.stringify(body) }),
  updateProject: (id: string, body: { name?: string; description?: string }) =>
    req<{ project: ProjectSummary }>(`/api/projects/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  deleteProject: (id: string) =>
    req<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE" }),
  createDecision: (
    projectId: string,
    body: { title: string; decision: string; rationale?: string; status?: DecisionStatus }
  ) =>
    req<{ decision: ProjectDecision }>(`/api/projects/${encodeURIComponent(projectId)}/decisions`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateDecision: (
    projectId: string,
    decisionId: string,
    body: Partial<{ title: string; decision: string; rationale: string; status: DecisionStatus }>
  ) =>
    req<{ decision: ProjectDecision }>(
      `/api/projects/${encodeURIComponent(projectId)}/decisions/${encodeURIComponent(decisionId)}`,
      { method: "PUT", body: JSON.stringify(body) }
    ),
  deleteDecision: (projectId: string, decisionId: string) =>
    req<{ ok: boolean }>(
      `/api/projects/${encodeURIComponent(projectId)}/decisions/${encodeURIComponent(decisionId)}`,
      { method: "DELETE" }
    ),
  addEvidence: (
    projectId: string,
    body: { url: string; title?: string; snippet?: string; foundBy?: string }
  ) =>
    req<{ evidence: ProjectEvidence }>(`/api/projects/${encodeURIComponent(projectId)}/evidence`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  deleteEvidence: (projectId: string, evidenceId: string) =>
    req<{ ok: boolean }>(
      `/api/projects/${encodeURIComponent(projectId)}/evidence/${encodeURIComponent(evidenceId)}`,
      { method: "DELETE" }
    ),
  saveModelNote: (
    projectId: string,
    body: { providerId: string; model: string; displayName: string; roleFocus: string; watchlist: string[] }
  ) =>
    req<{ note: ProjectModelNote }>(`/api/projects/${encodeURIComponent(projectId)}/notes`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  deleteModelNote: (projectId: string, noteId: string) =>
    req<{ ok: boolean }>(
      `/api/projects/${encodeURIComponent(projectId)}/notes/${encodeURIComponent(noteId)}`,
      { method: "DELETE" }
    ),
  listDebates: (projectId?: string | null) =>
    req<{ debates: DebateSummary[] }>(
      projectId ? `/api/debates?projectId=${encodeURIComponent(projectId)}` : "/api/debates"
    ),
  callDetail: (id: string, callId: number) =>
    req<{ prompts: string | null; result: string | null }>(`/api/debates/${encodeURIComponent(id)}/calls/${callId}`),
  calls: (id: string) =>
    req<Array<{ id: number; roundNumber: number; turnId: string | null; kind: string; model: string;
      prompts: string | null; result: string | null; usage: string | null }>>(`/api/debates/${encodeURIComponent(id)}/calls`),
  getDebate: (id: string) =>
    req<{ debate: Debate & { turns: Turn[] }; running: boolean }>(`/api/debates/${encodeURIComponent(id)}`),
  createDebate: (body: {
    topic: string;
    context?: string;
    maxRounds: number;
    studio?: { maskIdentities?: boolean; quick?: boolean; useSeatEffort?: boolean; host?: boolean; scoring?: boolean; workerId?: string; workerModel?: string; audit?: boolean };
    anonymousMode: boolean;
    searchMode: SearchMode;
    language?: DebateLanguage;
    projectId?: string | null;
    useProjectMemory?: boolean;
    participants: Array<{
      providerId: string;
      model: string;
      roleHint?: string;
      reasoningEffort?: ReasoningEffort;
    }>;
    synthesizer?: { providerId: string; model: string; reasoningEffort?: ReasoningEffort } | null;
  }) => req<{ debate: Debate }>("/api/debates", { method: "POST", body: JSON.stringify(body) }),
  editDebateHistory: (id: string, patch: Partial<Pick<DebateSummary, "title" | "pinned">>) =>
    req<{ ok: boolean }>(`/api/debates/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteDebate: (id: string) =>
    req<{ ok: boolean }>(`/api/debates/${encodeURIComponent(id)}`, { method: "DELETE" }),
  resume: (id: string) =>
    req<{ ok: boolean }>(`/api/debates/${encodeURIComponent(id)}/resume`, { method: "POST" }),
  interject: (id: string, message: string, extraRounds = 1) =>
    req<{ ok: boolean; turn: Turn }>(`/api/debates/${encodeURIComponent(id)}/interject`, {
      method: "POST",
      body: JSON.stringify({ message, extraRounds }),
    }),
  chairChat: (id: string, body: { message: string; mode: ChairFollowUpMode; extraRounds?: number }) =>
    req<{ ok: boolean; turn: Turn; mode: ChairFollowUpMode }>(
      `/api/debates/${encodeURIComponent(id)}/chair-chat`,
      { method: "POST", body: JSON.stringify(body) }
    ),
  retryTurn: (debateId: string, turnId: string) =>
    req<{ ok: boolean; turn: Turn }>(
      `/api/debates/${encodeURIComponent(debateId)}/turns/${encodeURIComponent(turnId)}/retry`,
      { method: "POST" }
    ),
  synthesize: (id: string, synthesizer?: { providerId: string; model: string; reasoningEffort?: ReasoningEffort }) =>
    req<{ ok: boolean }>(`/api/debates/${encodeURIComponent(id)}/synthesize`, {
      method: "POST",
      body: JSON.stringify(synthesizer ? { synthesizer } : {}),
    }),
  cancel: (id: string) =>
    req<{ ok: boolean }>(`/api/debates/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
  shutdown: () => req<{ ok: boolean }>("/api/system/shutdown", { method: "POST" }),
};
