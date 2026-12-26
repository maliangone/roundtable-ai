import { SessionLost, startStream, type CliSession } from "./cli-sessions.ts";
import type { ModelRunInput, ModelRunResult, ReasoningEffort } from "../../types.ts";
import { resolveClaudeBinary } from "../discovery.ts";
import {
  combinePrompts,
  createCollector,
  createCombinedSignal,
  extractUrlsFromText,
} from "./types.ts";

function summarizeToolInput(name: string, inputObj: Record<string, unknown>): string {
  if (typeof inputObj.query === "string") return inputObj.query;
  if (typeof inputObj.url === "string") return inputObj.url;
  const serialized = JSON.stringify(inputObj);
  return serialized === "{}" ? name : serialized.slice(0, 160);
}

export function mapClaudeEffort(effort: ReasoningEffort): "low" | "medium" | "high" | "xhigh" | "max" {
  if (effort === "ultra" || effort === "persistent") return "max";
  return effort;
}

export function buildClaudeCliArgs(
  input: Pick<ModelRunInput, "model" | "searchMode" | "reasoningEffort">,
  conversation?: { id: string; resume: boolean }
): string[] {
  const searchEnabled = input.searchMode === "auto" || input.searchMode === "native";
  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
  ];
  // --continue selects the latest conversation in the shared sandbox, across seats.
  if (conversation) args.push(conversation.resume ? "--resume" : "--session-id", conversation.id);
  else args.push("--no-session-persistence");
  if (input.model) {
    args.push("--model", input.model);
  }
  if (input.reasoningEffort) {
    args.push("--effort", mapClaudeEffort(input.reasoningEffort));
  }
  if (searchEnabled) {
    args.push("--tools", "WebSearch,WebFetch", "--allowedTools", "WebSearch,WebFetch");
  } else {
    args.push("--tools", "");
  }
  return args;
}

export async function runClaudeCli(input: ModelRunInput, session?: CliSession): Promise<ModelRunResult> {
  const configuredPath = typeof input.provider.extra?.cliPath === "string" ? input.provider.extra.cliPath : null;
  const binary = resolveClaudeBinary() || configuredPath;
  if (!binary) {
    throw new Error("未找到本机 claude 可执行文件，请先安装并登录 Claude Code。");
  }

  return runClaudePrint([binary], input, session);
}

export async function runClaudePrint(command: string[], input: ModelRunInput, session?: CliSession): Promise<ModelRunResult> {
  const searchEnabled = input.searchMode === "auto" || input.searchMode === "native";
  const conversation = session
    ? { id: session.threadId ?? crypto.randomUUID(), resume: !!session.threadId }
    : undefined;
  const args = buildClaudeCliArgs(input, conversation);
  if (!searchEnabled && input.searchMode === "local") {
    input.onEvent({
      type: "notice",
      message: "Claude Code CLI 仅支持原生搜索，已按「仅本地工具」要求关闭原生联网。",
    });
  }

  const prompt = combinePrompts(input.systemPrompt, input.userPrompt);
  const { signal, cleanup } = createCombinedSignal(input.signal);
  const collector = createCollector(input.onEvent);

  let streamedAnyDelta = false;
  let resultFallbackText = "";
  let sawResultSuccess = false;
  let fatalError: string | null = null;
  const activeBlocks = new Map<number, { id: string; name: string; jsonBuf: string }>();

  function printError(message: string) {
    if (conversation?.resume && /no conversation found|session (?:not found|does not exist)/i.test(message)) {
      return new SessionLost(message);
    }
    return new Error(message);
  }

  // A print invocation consumes plain text through EOF and emits NDJSON.
  const stream = startStream([...command, ...args]);
  try {
    await stream.send(prompt, (line) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return false;
      }

      const type = msg.type;
      if (conversation && msg.session_id && msg.session_id !== conversation.id && !msg.is_error) {
        throw new SessionLost("Claude Code session changed");
      }
      if (type === "stream_event") {
        const ev = msg.event as Record<string, unknown> | undefined;
        if (!ev) return false;
        const evType = ev.type;
        if (evType === "content_block_start") {
          const idx = typeof ev.index === "number" ? ev.index : -1;
          const block = ev.content_block as Record<string, unknown> | undefined;
          if (block?.type === "tool_use" || block?.type === "server_tool_use") {
            const id = String(block.id ?? `claude-tool-${Date.now()}-${idx}`);
            const name = String(block.name ?? "WebSearch");
            activeBlocks.set(idx, { id, name, jsonBuf: "" });
            collector.emit({ type: "tool_start", id, name, input: "正在构建查询…", isNative: true });
          }
        } else if (evType === "content_block_delta") {
          const idx = typeof ev.index === "number" ? ev.index : -1;
          const delta = ev.delta as Record<string, unknown> | undefined;
          if (!delta) return false;
          if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text.length > 0) {
            streamedAnyDelta = true;
            collector.emit({ type: "delta", text: delta.text });
          } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
            const block = activeBlocks.get(idx);
            if (block) {
              block.jsonBuf += delta.partial_json;
              try {
                const parsed = JSON.parse(block.jsonBuf) as Record<string, unknown>;
                collector.emit({
                  type: "tool_start",
                  id: block.id,
                  name: block.name,
                  input: summarizeToolInput(block.name, parsed),
                  isNative: true,
                });
              } catch {
                // incomplete json chunk
              }
            }
          }
        } else if (evType === "content_block_stop") {
          const idx = typeof ev.index === "number" ? ev.index : -1;
          const block = activeBlocks.get(idx);
          if (block && block.jsonBuf) {
            try {
              const parsed = JSON.parse(block.jsonBuf) as Record<string, unknown>;
              collector.emit({
                type: "tool_start",
                id: block.id,
                name: block.name,
                input: summarizeToolInput(block.name, parsed),
                isNative: true,
              });
            } catch {
              // ignore
            }
          }
          activeBlocks.delete(idx);
        }
      } else if (type === "assistant") {
        const message = msg.message as { content?: Array<Record<string, unknown>> } | undefined;
        if (Array.isArray(message?.content)) {
          for (const block of message.content) {
            if (block.type === "tool_use" || block.type === "server_tool_use") {
              const id = String(block.id ?? `claude-tool-${Date.now()}`);
              const name = String(block.name ?? "WebSearch");
              const inp = (block.input ?? {}) as Record<string, unknown>;
              collector.emit({
                type: "tool_start",
                id,
                name,
                input: summarizeToolInput(name, inp),
                isNative: true,
              });
            } else if (!streamedAnyDelta && block.type === "text" && typeof block.text === "string") {
              resultFallbackText += block.text;
            }
          }
        }
      } else if (type === "user") {
        const message = msg.message as { content?: Array<Record<string, unknown>> } | undefined;
        if (Array.isArray(message?.content)) {
          for (const block of message.content) {
            if (block.type === "tool_result") {
              const toolUseId = String(block.tool_use_id ?? `claude-res-${Date.now()}`);
              const rawContent =
                typeof block.content === "string"
                  ? block.content
                  : JSON.stringify(block.content ?? "");
              const urls = extractUrlsFromText(rawContent, "native").slice(0, 8);
              const isErr = block.is_error === true;
              collector.emit({
                type: "tool_result",
                id: toolUseId,
                name: "WebSearch",
                summary: isErr
                  ? `搜索返回错误`
                  : urls.length > 0
                    ? `获取到 ${urls.length} 个相关来源`
                    : "已完成查询",
                urls,
                isNative: true,
                error: isErr,
              });
            }
          }
        }
      } else if (type === "result") {
        if (msg.is_error === true) {
          fatalError = String(msg.result ?? msg.error ?? "Claude Code 执行失败");
        } else {
          if (session && conversation) {
            if (msg.session_id !== conversation.id) throw new SessionLost("Missing Claude Code session ID");
            session.threadId = conversation.id;
          }
          sawResultSuccess = true;
          if (!streamedAnyDelta && typeof msg.result === "string" && msg.result.length > 0) {
            resultFallbackText = msg.result;
          }
          const u = msg.usage as Record<string, unknown> | undefined;
          if (u && typeof u === "object") {
            const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
            const cacheRead = num(u.cache_read_input_tokens);
            const cacheCreate = num(u.cache_creation_input_tokens);
            // Anthropic input_tokens excludes cache read/creation tokens
            const inputTokens = num(u.input_tokens) + cacheRead + cacheCreate;
            const outputTokens = num(u.output_tokens);
            const apiCalls = Math.max(1, num(msg.num_turns) || 1);
            // usage is per turn. Claude Code >= 2.1.277 restores total_cost_usd on resume.
            let costUsd: number | undefined;
            if (typeof msg.total_cost_usd === "number" && Number.isFinite(msg.total_cost_usd)) {
              const previous = session?.claudeCost ?? 0;
              costUsd = msg.total_cost_usd >= previous ? msg.total_cost_usd - previous : msg.total_cost_usd;
              if (session) session.claudeCost = msg.total_cost_usd;
            }
            collector.addUsage({
              apiCalls,
              inputTokens,
              outputTokens,
              totalTokens: inputTokens + outputTokens,
              ...(typeof u.cache_read_input_tokens === "number"
                ? { cachedInputTokens: cacheRead }
                : {}),
              ...(typeof u.cache_creation_input_tokens === "number" && cacheCreate > 0
                ? { cacheCreationTokens: cacheCreate }
                : {}),
              ...(costUsd !== undefined ? { costUsd } : {}),
            });
          }
        }
      }
      return sawResultSuccess || fatalError !== null;
    }, signal, true).catch(error => {
      // A nonzero exit can accompany a structured error. Preserve quota and
      // authentication failures instead of retrying them as missing sessions.
      if (signal.aborted) throw signal.reason;
      if (fatalError) throw printError(fatalError);
      if (error instanceof SessionLost && error.message.startsWith("CLI stream ended:") &&
          error.message.slice("CLI stream ended:".length).trim()) {
        throw printError(error.message);
      }
      throw error;
    });

    if (signal.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new Error("已取消");
    }

    if (!streamedAnyDelta && resultFallbackText) {
      collector.emit({ type: "delta", text: resultFallbackText });
    }

    if (fatalError) {
      throw printError(fatalError);
    }

    if (!sawResultSuccess) {
      throw new Error("Claude Code 未返回完成 result 事件（输出可能被截断）");
    }

    if (!collector.getText().trim()) {
      throw new Error("Claude Code 未返回有效文本内容");
    }

    for (const c of extractUrlsFromText(collector.getText(), "native")) {
      collector.addCitation(c);
    }

    return collector.result();
  } finally {
    cleanup();
    stream.close();
  }
}
