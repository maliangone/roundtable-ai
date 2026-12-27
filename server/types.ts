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

export type DebateLanguage = "zh" | "en";

export type SearchMode = "auto" | "native" | "local" | "off";

export type SearchBackend = "deepseek" | "ddg" | "tavily" | "brave" | "exa" | "searxng";

export type ReasoningEffort =
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | "ultra"
  | "persistent";

export const REASONING_EFFORT_ORDER: ReasoningEffort[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
];

export function isValidReasoningEffort(val: unknown): val is ReasoningEffort {
  return typeof val === "string" && (REASONING_EFFORT_ORDER as string[]).includes(val);
}

export type DebateStatus =
  | "running"
  | "waiting_user"
  | "consensus"
  | "deadlock"
  | "error"
  | "cancelled";

export type RoundType = "opening" | "debate" | "human" | "synthesis" | "chair_chat";

export type ChairFollowUpMode = "auto" | "chair" | "debate";

export type StanceStatus = "agree" | "conditional_agree" | "disagree" | "unknown";

export interface ProviderRecord {
  id: string;
  name: string;
  kind: ProviderKind;
  protocol: ProviderProtocol;
  presetId: string | null;
  baseUrl: string;
  apiKey: string;
  searchMode: SearchMode;
  enabled: boolean;
  models: string[];
  defaultModel: string;
  extra: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface SanitizedProvider {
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
  createdAt: number;
  updatedAt: number;
}

export interface PresetDefinition {
  id: string;
  name: string;
  shortName: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  supportsNativeSearch: boolean;
  noKey?: boolean;
  defaultKey?: string;
  keysUrl?: string;
  note: string;
  models: string[];
  defaultModel: string;
  protocols?: ProviderProtocol[];
}

export interface SearchSettings {
  deepseekProviderId?: string;
  backend: SearchBackend;
  tavilyApiKey: string;
  braveApiKey: string;
  exaApiKey: string;
  searxngUrl: string;
}

export interface AppSettings {
  helpers?: import("../shared/helpers.ts").HelperSettings;
  search: SearchSettings;
  discussion?: import("../shared/discussion.ts").DiscussionDefaults;
  defaultMaxRounds: number;
  defaultAnonymousMode: boolean;
  defaultSearchMode: SearchMode;
}

export interface SanitizedAppSettings {
  helpers?: AppSettings["helpers"];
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

export interface MagpieGatewayStatus {
  detected: boolean;
  url: string;
  modelCount: number;
  sampleModels: string[];
}

export interface DiscoveryResult {
  subscriptions: DiscoveredSubscription[];
  magpie: MagpieGatewayStatus;
  scannedAt: number;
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

export interface Stance {
  reviews?: import("../shared/credits.ts").Rating[];
  status: StanceStatus;
  agreements: string[];
  disagreements: string[];
  summary: string;
  watchlist?: string[];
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

export interface TurnRecord {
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

export interface DebateRecord {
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
  createdAt: number;
  updatedAt: number;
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

// --- Projects & Memory (Scheme B) ---

export type DecisionStatus = "active" | "superseded" | "open_dispute";

export interface ProjectRecord {
  id: string;
  name: string;
  description: string;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectSummary extends ProjectRecord {
  debateCount: number;
  activeDecisionCount: number;
  openDisputeCount: number;
  evidenceCount: number;
  noteCount: number;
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
  isManual: boolean;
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

export interface MemoryUpdateDecisionInput {
  title: string;
  decision: string;
  rationale: string;
  status: "active" | "open_dispute";
  supersedesTitle?: string;
}

export interface MemorySyncSummary {
  decisionsAdded: number;
  decisionsSuperseded: number;
  evidenceUpserted: number;
  notesUpdated: number;
}

export interface DebateWithTurns extends DebateRecord {
  turns: TurnRecord[];
}

export type AdapterEvent =
  | { type: "delta"; text: string }
  | { type: "tool_start"; id: string; name: string; input: string; isNative: boolean }
  | {
      type: "tool_result";
      id: string;
      name: string;
      summary: string;
      urls?: Citation[];
      isNative: boolean;
      error?: boolean;
    }
  | { type: "citation"; citation: Citation }
  | { type: "notice"; message: string };

export interface ModelRunInput {
  seat?: {
    debateId: string;
    participantId: string;
    turnId: string;
    previous?: string;
    prefix: string;
    original: string;
    continuation?: string;
    recordPrompt?: (prompt: string) => void;
  };
  quickReply?: boolean;
  provider: ProviderRecord;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  searchMode: SearchMode;
  searchSettings: SearchSettings;
  reasoningEffort?: ReasoningEffort;
  signal: AbortSignal;
  onEvent: (event: AdapterEvent) => void;
}

export interface ModelRunResult {
  markdownNote?: { title: string; body: string };
  text: string;
  toolEvents: ToolEvent[];
  citations: Citation[];
  usage?: TurnUsage;
}

export type ModelRunner = (input: ModelRunInput) => Promise<ModelRunResult>;

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

export function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "••••";
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export function sanitizeProvider(p: ProviderRecord): SanitizedProvider {
  const { apiKey, ...rest } = p;
  return {
    ...rest,
    hasKey: Boolean(apiKey && apiKey.trim().length > 0),
    keyPreview: maskSecret(apiKey),
  };
}

export function sanitizeSettings(s: AppSettings): SanitizedAppSettings {
  return {
    search: {
      backend: s.search.backend,
      deepseekProviderId: s.search.deepseekProviderId,
      hasTavilyKey: Boolean(s.search.tavilyApiKey.trim()),
      tavilyKeyPreview: maskSecret(s.search.tavilyApiKey),
      hasBraveKey: Boolean(s.search.braveApiKey.trim()),
      braveKeyPreview: maskSecret(s.search.braveApiKey),
      hasExaKey: Boolean(s.search.exaApiKey.trim()),
      exaKeyPreview: maskSecret(s.search.exaApiKey),
      searxngUrl: s.search.searxngUrl,
    },
    helpers: s.helpers,
    discussion: s.discussion,
    defaultMaxRounds: s.defaultMaxRounds,
    defaultAnonymousMode: s.defaultAnonymousMode,
    defaultSearchMode: s.defaultSearchMode,
  };
}
