import type { ModelRunInput, ModelRunResult, ReasoningEffort } from "../../types.ts";
import { resolveClaudeBinary } from "../discovery.ts";
import {
  combinePrompts,
  createCollector,
  createCombinedSignal,
  extractUrlsFromText,
  getCliSandboxDir,
  readNdjsonStream,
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

export function buildClaudeCliArgs(input: Pick<ModelRunInput, "model" | "searchMode" | "reasoningEffort">): string[] {
  const searchEnabled = input.searchMode === "auto" || input.searchMode === "native";
  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--no-session-persistence",
  ];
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

export async function runClaudeCli(input: ModelRunInput): Promise<ModelRunResult> {
  const configuredPath = typeof input.provider.extra?.cliPath === "string" ? input.provider.extra.cliPath : null;
  const binary = resolveClaudeBinary() || configuredPath;
  if (!binary) {
    throw new Error("未找到本机 claude 可执行文件，请先安装并登录 Claude Code。");
  }

  const searchEnabled = input.searchMode === "auto" || input.searchMode === "native";
  const args = buildClaudeCliArgs(input);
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

  const proc = Bun.spawn([binary, ...args], {
    cwd: getCliSandboxDir(),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
    env: {
      ...process.env,
      DISABLE_AUTOUPDATER: "1",
      NO_COLOR: "1",
    },
  });

  const onAbort = () => {
    try {
      proc.kill();
    } catch {
      // ignore
    }
  };
  signal.addEventListener("abort", onAbort, { once: true });

  // Write prompt to stdin cleanly to avoid Windows command-line limits
  try {
    proc.stdin.write(prompt);
    proc.stdin.end();
  } catch {
    // process might have exited early
  }

  let stderrBuf = "";
  const stderrPromise = (async () => {
    try {
      stderrBuf = await new Response(proc.stderr).text();
    } catch {
      // ignore
    }
  })();

  try {
    await readNdjsonStream(proc.stdout, (line) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = msg.type;
      if (type === "stream_event") {
        const ev = msg.event as Record<string, unknown> | undefined;
        if (!ev) return;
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
          if (!delta) return;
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
            const costUsd =
              typeof msg.total_cost_usd === "number" && Number.isFinite(msg.total_cost_usd)
                ? msg.total_cost_usd
                : undefined;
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
    });

    await stderrPromise;
    const exitCode = await proc.exited;

    if (signal.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new Error("已取消");
    }

    if (!streamedAnyDelta && resultFallbackText) {
      collector.emit({ type: "delta", text: resultFallbackText });
    }

    if (fatalError) {
      throw new Error(fatalError);
    }

    if (exitCode !== 0) {
      throw new Error(
        `Claude Code 退出异常 (code ${exitCode})${stderrBuf.trim() ? `: ${stderrBuf.trim().slice(0, 400)}` : ""}`
      );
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
    signal.removeEventListener("abort", onAbort);
    cleanup();
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }
}
