import { SessionLost, turnCounters, type CliSession } from "./cli-sessions.ts";
import {
  isValidReasoningEffort,
  REASONING_EFFORT_ORDER,
  type ModelRunInput,
  type ModelRunResult,
  type ReasoningEffort,
} from "../../types.ts";
import { resolveCodexBinary } from "../discovery.ts";
import {
  combinePrompts,
  createCollector,
  createCombinedSignal,
  extractUrlsFromText,
  getCliSandboxDir,
  readNdjsonStream,
} from "./types.ts";

export function mapCodexEffort(
  effort: ReasoningEffort,
  supportedLevels?: ReasoningEffort[]
): ReasoningEffort {
  if (!supportedLevels || supportedLevels.length === 0) {
    return effort;
  }
  const ordered = REASONING_EFFORT_ORDER.filter((lvl) => supportedLevels.includes(lvl));
  if (ordered.length === 0) return effort;
  if (ordered.includes(effort)) return effort;

  const targetIdx = REASONING_EFFORT_ORDER.indexOf(effort);
  let chosen: ReasoningEffort | null = null;
  for (const lvl of ordered) {
    if (REASONING_EFFORT_ORDER.indexOf(lvl) <= targetIdx) {
      chosen = lvl;
    }
  }
  return chosen ?? ordered[0];
}

export function buildCodexCliArgs(
  input: Pick<ModelRunInput, "provider" | "model" | "searchMode" | "reasoningEffort">,
  session?: Pick<CliSession, "threadId">
): string[] {
  const searchEnabled = input.searchMode === "auto" || input.searchMode === "native";
  // IMPORTANT: --search MUST precede `exec` in Codex CLI
  const args: string[] = [];
  if (searchEnabled) {
    args.push("--search");
  }
  args.push("exec", "--json");
  if (!session) args.push("--ephemeral");
  args.push("--skip-git-repo-check", "-s", "read-only");
  if (input.model) {
    args.push("-m", input.model);
  }
  if (input.reasoningEffort) {
    const modelMap = input.provider.extra?.modelReasoningLevels as Record<string, unknown> | undefined;
    const rawLevels = input.model && modelMap ? modelMap[input.model] : undefined;
    const supportedLevels = Array.isArray(rawLevels)
      ? rawLevels.filter(isValidReasoningEffort)
      : undefined;
    const mapped = mapCodexEffort(input.reasoningEffort, supportedLevels);
    args.push("-c", `model_reasoning_effort="${mapped}"`);
  }
  // Keep model, effort and sandbox options before the resume subcommand.
  if (session?.threadId) args.push("resume", session.threadId);
  args.push("-");
  return args;
}

export async function runCodexCli(input: ModelRunInput, session?: CliSession): Promise<ModelRunResult> {
  const configuredPath = typeof input.provider.extra?.cliPath === "string" ? input.provider.extra.cliPath : null;
  const binary = resolveCodexBinary() || configuredPath;
  if (!binary) {
    throw new Error("未找到本机 codex 可执行文件，请先安装并登录 Codex CLI。");
  }

  if (input.searchMode === "local") {
    input.onEvent({
      type: "notice",
      message: "Codex CLI 仅支持原生搜索，已按「仅本地工具」要求关闭原生联网。",
    });
  }
  return runCodexExec([binary], input, session);
}

export async function runCodexExec(command: string[], input: ModelRunInput, session?: CliSession): Promise<ModelRunResult> {
  const args = buildCodexCliArgs(input, session);
  const previous = session?.threadId;
  let threadId: string | undefined;
  if (session) session.threadId = undefined;

  const prompt = combinePrompts(input.systemPrompt, input.userPrompt);
  const { signal, cleanup } = createCombinedSignal(input.signal);
  const collector = createCollector(input.onEvent);

  const itemTextMap = new Map<string, string>();
  let sawTurnCompleted = false;
  let fatalError: string | null = null;

  const proc = Bun.spawn([...command, ...args], {
    cwd: getCliSandboxDir(),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
    env: {
      ...process.env,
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

  try {
    proc.stdin.write(prompt);
    proc.stdin.end();
  } catch {
    // ignore
  }

  let stderrBuf = "";
  const stderrPromise = (async () => {
    try {
      stderrBuf = await new Response(proc.stderr).text();
    } catch {
      // ignore
    }
  })();

  function handleAgentText(itemId: string, fullText: string) {
    const prev = itemTextMap.get(itemId) ?? "";
    if (!fullText) return;
    if (fullText.startsWith(prev)) {
      const delta = fullText.slice(prev.length);
      if (delta) {
        itemTextMap.set(itemId, fullText);
        collector.emit({ type: "delta", text: delta });
      }
    } else if (prev.length === 0) {
      itemTextMap.set(itemId, fullText);
      collector.emit({ type: "delta", text: fullText });
    }
  }

  try {
    await readNdjsonStream(proc.stdout, (line) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = String(msg.type ?? "");
      if (type === "thread.started" && typeof msg.thread_id === "string") {
        threadId = msg.thread_id;
        if (previous && threadId !== previous) throw new SessionLost("Codex thread changed");
      } else if (type === "item.started" || type === "item.updated" || type === "item.completed") {
        const item = (msg.item ?? {}) as Record<string, unknown>;
        const itemType = String(item.type ?? "");
        const itemId = String(item.id ?? `codex-${Date.now()}`);

        if (itemType === "agent_message" || itemType === "message") {
          const text =
            typeof item.text === "string"
              ? item.text
              : Array.isArray(item.content)
                ? item.content
                    .map((c) => {
                      const part = c as { text?: string };
                      return typeof part?.text === "string" ? part.text : "";
                    })
                    .join("")
                : "";
          if (text) handleAgentText(itemId, text);
        } else if (itemType === "web_search" || itemType === "web_search_call") {
          const query =
            typeof item.query === "string"
              ? item.query
              : typeof (item.action as { query?: string } | undefined)?.query === "string"
                ? String((item.action as { query?: string }).query)
                : "网页搜索";
          if (type === "item.started" || type === "item.updated") {
            collector.emit({ type: "tool_start", id: itemId, name: "web_search", input: query, isNative: true });
          } else {
            const raw = JSON.stringify(item);
            const urls = extractUrlsFromText(raw, "native").slice(0, 8);
            collector.emit({
              type: "tool_result",
              id: itemId,
              name: "web_search",
              summary: urls.length > 0 ? `检索到 ${urls.length} 个链接` : "已完成联网检索",
              urls,
              isNative: true,
            });
          }
        } else if (itemType === "mcp_tool_call") {
          const toolName = String(item.tool ?? item.name ?? "tool");
          const inp = item.arguments ? JSON.stringify(item.arguments).slice(0, 160) : toolName;
          if (type === "item.started") {
            collector.emit({ type: "tool_start", id: itemId, name: toolName, input: inp, isNative: true });
          } else if (type === "item.completed") {
            const urls = extractUrlsFromText(JSON.stringify(item.result ?? ""), "native").slice(0, 6);
            collector.emit({
              type: "tool_result",
              id: itemId,
              name: toolName,
              summary: item.error ? "调用失败" : "已完成调用",
              urls,
              isNative: true,
              error: Boolean(item.error),
            });
          }
        }
      } else if (type === "turn.completed") {
        sawTurnCompleted = true;
        const u = msg.usage as Record<string, unknown> | undefined;
        if (u && typeof u === "object") {
          const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
          // exec resume reports cumulative thread usage.
          const delta = turnCounters(session, {
            input: num(u.input_tokens), cached: num(u.cached_input_tokens), written: num(u.cache_write_input_tokens),
            output: num(u.output_tokens), reasoning: num(u.reasoning_output_tokens),
          });
          if (session) session.threadId = threadId;
          const cacheRead = delta.cached;
          const cacheWrite = delta.written;
          const inputTokens = Math.max(delta.input, cacheRead + cacheWrite);
          const outputTokens = delta.output;
          const reasoningTokens = typeof u.reasoning_output_tokens === "number" ? delta.reasoning : undefined;
          collector.addUsage({
            apiCalls: 1,
            inputTokens,
            outputTokens,
            totalTokens: inputTokens + outputTokens,
            ...(typeof u.cached_input_tokens === "number" ? { cachedInputTokens: cacheRead } : {}),
            ...(typeof u.cache_write_input_tokens === "number" && cacheWrite > 0
              ? { cacheCreationTokens: cacheWrite }
              : {}),
            ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
          });
        }
      } else if (type === "turn.failed") {
        const err = (msg.error ?? {}) as { message?: string };
        fatalError = err.message || "Codex 回合执行失败";
      } else if (type === "error") {
        fatalError = String(msg.message ?? msg.error ?? "Codex 报错");
      }
    });

    await stderrPromise;
    const exitCode = await proc.exited;

    if (signal.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new Error("已取消");
    }
    // A provider can reject a request before thread.started. Only a missing
    // transcript warrants another invocation with the full snapshot.
    if (previous && !threadId && !sawTurnCompleted) {
      const reason = fatalError || stderrBuf.trim();
      if (/\b(?:thread|session|rollout) (?:not found|does not exist)\b|no (?:saved )?(?:thread|session|rollout) found/i.test(reason)) {
        throw new SessionLost("Codex resume failed");
      }
    }
    if (fatalError) {
      throw new Error(fatalError);
    }
    if (exitCode !== 0) {
      throw new Error(
        `Codex CLI 退出异常 (code ${exitCode})${stderrBuf.trim() ? `: ${stderrBuf.trim().slice(0, 400)}` : ""}`
      );
    }
    if (!sawTurnCompleted) {
      throw new Error("Codex CLI 未返回 turn.completed 完成事件（输出可能被截断）");
    }
    if (!collector.getText().trim()) {
      throw new Error("Codex CLI 未返回有效文本内容");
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
