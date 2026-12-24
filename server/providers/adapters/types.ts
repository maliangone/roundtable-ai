import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AdapterEvent,
  Citation,
  ModelRunResult,
  ProviderProtocol,
  ToolEvent,
  TurnUsage,
} from "../../types.ts";

export function mergeTurnUsage(a: TurnUsage | null | undefined, b: TurnUsage): TurnUsage {
  if (!a) return { ...b };
  const sumOpt = (x?: number, y?: number): number | undefined =>
    x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0);
  const cachedInputTokens = sumOpt(a.cachedInputTokens, b.cachedInputTokens);
  const cacheCreationTokens = sumOpt(a.cacheCreationTokens, b.cacheCreationTokens);
  const reasoningTokens = sumOpt(a.reasoningTokens, b.reasoningTokens);
  const costUsd = sumOpt(a.costUsd, b.costUsd);
  return {
    apiCalls: a.apiCalls + b.apiCalls,
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    totalTokens: a.totalTokens + b.totalTokens,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cacheCreationTokens !== undefined ? { cacheCreationTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

export function getCliSandboxDir(): string {
  const dir = join(tmpdir(), "ai-forum-cli-sandbox");
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function effectiveProviderOrigin(protocol: ProviderProtocol, baseUrl: string): string {
  const trimmed = baseUrl.trim();
  const effective =
    trimmed ||
    (protocol === "anthropic"
      ? "https://api.anthropic.com"
      : protocol === "gemini"
        ? "https://generativelanguage.googleapis.com/v1beta"
        : "");
  if (!effective) return "";
  try {
    return new URL(effective).origin;
  } catch {
    return effective.toLowerCase();
  }
}

export function stripApiEndpointSuffix(baseUrl: string): string {
  return baseUrl
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/(?:chat\/completions|responses|messages)$/, "");
}

export function createCollector(onEvent: (ev: AdapterEvent) => void) {
  let text = "";
  const toolEvents: ToolEvent[] = [];
  const toolMap = new Map<string, ToolEvent>();
  const citations: Citation[] = [];
  const seenUrls = new Set<string>();
  let usage: TurnUsage | null = null;

  function emit(ev: AdapterEvent) {
    if (ev.type === "delta") {
      text += ev.text;
    } else if (ev.type === "tool_start") {
      const item: ToolEvent = {
        id: ev.id,
        name: ev.name,
        input: ev.input,
        isNative: ev.isNative,
        status: "running",
        startedAt: Date.now(),
      };
      const existing = toolMap.get(ev.id);
      if (existing) {
        existing.input = ev.input || existing.input;
        existing.name = ev.name || existing.name;
      } else {
        toolMap.set(ev.id, item);
        toolEvents.push(item);
      }
    } else if (ev.type === "tool_result") {
      let item = toolMap.get(ev.id);
      if (!item) {
        item = {
          id: ev.id,
          name: ev.name,
          input: "",
          isNative: ev.isNative,
          status: ev.error ? "error" : "done",
          startedAt: Date.now(),
          endedAt: Date.now(),
        };
        toolMap.set(ev.id, item);
        toolEvents.push(item);
      }
      item.summary = ev.summary;
      item.status = ev.error ? "error" : "done";
      item.endedAt = Date.now();
      if (ev.urls && ev.urls.length > 0) {
        item.urls = ev.urls;
        for (const c of ev.urls) addCitation(c);
      }
    } else if (ev.type === "citation") {
      addCitation(ev.citation);
    }
    onEvent(ev);
  }

  function addCitation(c: Citation) {
    if (!c.url || seenUrls.has(c.url)) return;
    seenUrls.add(c.url);
    citations.push(c);
  }

  function addUsage(u: TurnUsage) {
    usage = mergeTurnUsage(usage, u);
  }

  function result(): ModelRunResult {
    return { text, toolEvents, citations, ...(usage ? { usage } : {}) };
  }

  function getText(): string {
    return text;
  }

  return { emit, addCitation, addUsage, result, getText };
}

export async function readSseStream(
  body: ReadableStream<Uint8Array>,
  onMessage: (event: string | null, data: string) => void | Promise<void>
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent: string | null = null;
  let dataLines: string[] = [];

  async function flush() {
    if (dataLines.length > 0) {
      const joined = dataLines.join("\n");
      const ev = currentEvent;
      currentEvent = null;
      dataLines = [];
      await onMessage(ev, joined);
    } else {
      currentEvent = null;
    }
  }

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newlineIndex: number;
    while ((newlineIndex = buffer.indexOf("\n")) >= 0) {
      const rawLine = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (line === "") {
        await flush();
      } else if (line.startsWith(":")) {
        // SSE comment
      } else if (line.startsWith("event:")) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
  }
  if (buffer.length > 0) {
    const line = buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer;
    if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
  }
  await flush();
}

export async function readNdjsonStream(
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void | Promise<void>
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) await onLine(line);
    }
  }
  const rest = buffer.trim();
  if (rest) await onLine(rest);
}

export function extractUrlsFromText(text: string, source: "native" | "local"): Citation[] {
  const matches = text.match(/https?:\/\/[^\s)\]>"'`]+/g) ?? [];
  const seen = new Set<string>();
  const out: Citation[] = [];
  for (const raw of matches) {
    const url = raw.replace(/[.,;:!?]+$/, "");
    if (!seen.has(url)) {
      seen.add(url);
      out.push({ url, source });
    }
  }
  return out;
}

export function combinePrompts(systemPrompt: string, userPrompt: string): string {
  if (!systemPrompt.trim()) return userPrompt;
  return `<instructions>\n${systemPrompt.trim()}\n</instructions>\n\n${userPrompt}`;
}

export function resolveOpenAIEndpoint(baseUrl: string, path: "/chat/completions" | "/responses"): string {
  let clean = baseUrl.trim().replace(/\/+$/, "");
  // Strip any explicit endpoint suffix before switching protocols (#18)
  clean = clean.replace(/\/(?:chat\/completions|responses)$/, "");
  if (clean.endsWith("/v1") || /\/v\d+$/.test(clean)) return `${clean}${path}`;
  return `${clean}/v1${path}`;
}

export function resolveAnthropicEndpoint(baseUrl: string): string {
  const clean = (baseUrl.trim() || "https://api.anthropic.com").replace(/\/+$/, "");
  if (clean.endsWith("/v1/messages")) return clean;
  if (clean.endsWith("/v1")) return `${clean}/messages`;
  return `${clean}/v1/messages`;
}

export function createCombinedSignal(parent: AbortSignal, timeoutMs = 5 * 60 * 1000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("请求超时")), timeoutMs);
  const onAbort = () => controller.abort(parent.reason ?? new Error("已取消"));
  if (parent.aborted) {
    onAbort();
  } else {
    parent.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parent.removeEventListener("abort", onAbort);
    },
  };
}
