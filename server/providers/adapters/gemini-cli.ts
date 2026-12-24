import type { ModelRunInput, ModelRunResult } from "../../types.ts";
import { resolveGeminiBinary } from "../discovery.ts";
import {
  combinePrompts,
  createCollector,
  createCombinedSignal,
  extractUrlsFromText,
  getCliSandboxDir,
  readNdjsonStream,
} from "./types.ts";

export async function runGeminiCli(input: ModelRunInput): Promise<ModelRunResult> {
  const configuredPath = typeof input.provider.extra?.cliPath === "string" ? input.provider.extra.cliPath : null;
  const binary = resolveGeminiBinary() || configuredPath;
  if (!binary) {
    throw new Error("未找到本机 gemini CLI 可执行文件，请先安装并登录 Gemini CLI。");
  }

  if (input.searchMode === "local") {
    input.onEvent({
      type: "notice",
      message: "Gemini CLI 仅支持其自带工具配置，当前无法切换为本地搜索引擎。",
    });
  } else if (input.searchMode === "off") {
    input.onEvent({
      type: "notice",
      message: "Gemini CLI 由本地 CLI 配置控制联网，已提示模型不要联网检索。",
    });
  }
  const args = ["-m", input.model || "gemini-2.5-pro", "--output-format", "stream-json"];
  const prompt = combinePrompts(input.systemPrompt, input.userPrompt);
  const { signal, cleanup } = createCombinedSignal(input.signal);
  const collector = createCollector(input.onEvent);

  const proc = Bun.spawn([binary, ...args], {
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

  let fatalError: string | null = null;
  let sawResultSuccess = false;

  try {
    await readNdjsonStream(proc.stdout, (line) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        // Ignore non-JSON diagnostic lines instead of polluting assistant output
        return;
      }

      const type = String(msg.type ?? "");
      if (type === "message" && msg.role === "assistant" && typeof msg.content === "string") {
        collector.emit({ type: "delta", text: msg.content });
      } else if (type === "tool_use") {
        collector.emit({
          type: "tool_start",
          id: String(msg.tool_id ?? `gem-${Date.now()}`),
          name: String(msg.tool_name ?? "google_web_search"),
          input: JSON.stringify(msg.parameters ?? {}).slice(0, 160),
          isNative: true,
        });
      } else if (type === "tool_result") {
        const urls = extractUrlsFromText(String(msg.output ?? ""), "native").slice(0, 8);
        collector.emit({
          type: "tool_result",
          id: String(msg.tool_id ?? `gem-${Date.now()}`),
          name: "google_web_search",
          summary: urls.length > 0 ? `获取到 ${urls.length} 个链接` : "已完成查询",
          urls,
          isNative: true,
          error: msg.status === "error",
        });
      } else if (type === "result") {
        if (msg.status === "success") {
          sawResultSuccess = true;
          const stats = msg.stats as Record<string, unknown> | undefined;
          if (stats && typeof stats === "object") {
            const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
            const modelsObj = stats.models as Record<string, Record<string, unknown>> | undefined;
            if (modelsObj && typeof modelsObj === "object" && Object.keys(modelsObj).length > 0) {
              let inputTokens = 0;
              let outputTokens = 0;
              let cachedInputTokens = 0;
              let totalTokens = 0;
              let sawCached = false;
              let apiCalls = 0;
              for (const m of Object.values(modelsObj)) {
                const tok = (m?.tokens ?? m) as Record<string, unknown>;
                inputTokens += num(tok.prompt ?? tok.input_tokens);
                outputTokens += num(tok.candidates ?? tok.output_tokens);
                if (typeof (tok.cached ?? tok.cached_input_tokens) === "number") {
                  sawCached = true;
                  cachedInputTokens += num(tok.cached ?? tok.cached_input_tokens);
                }
                totalTokens += num(tok.total ?? tok.total_tokens);
                const api = m?.api as { totalRequests?: number } | undefined;
                apiCalls += num(api?.totalRequests);
              }
              if (inputTokens > 0 || outputTokens > 0 || totalTokens > 0) {
                collector.addUsage({
                  apiCalls: Math.max(1, apiCalls || 1),
                  inputTokens: Math.max(inputTokens, cachedInputTokens),
                  outputTokens,
                  totalTokens: totalTokens || Math.max(inputTokens, cachedInputTokens) + outputTokens,
                  ...(sawCached ? { cachedInputTokens } : {}),
                });
              }
            } else {
              const inputTokens = num(stats.input_tokens);
              const outputTokens = num(stats.output_tokens);
              const cached = stats.cached;
              const totalTokens = num(stats.total_tokens);
              if (inputTokens > 0 || outputTokens > 0 || totalTokens > 0) {
                const cacheRead = typeof cached === "number" && Number.isFinite(cached) ? cached : 0;
                const normInput = Math.max(inputTokens, cacheRead);
                collector.addUsage({
                  apiCalls: 1,
                  inputTokens: normInput,
                  outputTokens,
                  totalTokens: totalTokens || normInput + outputTokens,
                  ...(typeof cached === "number" ? { cachedInputTokens: cacheRead } : {}),
                });
              }
            }
          }
        } else {
          const errObj = msg.error as { message?: string } | string | undefined;
          fatalError =
            typeof errObj === "string"
              ? errObj
              : errObj?.message || `Gemini CLI 返回非成功状态 (${String(msg.status ?? "missing")})`;
        }
      } else if (type === "error") {
        fatalError = String(msg.message ?? msg.error ?? "Gemini CLI 报错");
      }
    });

    await stderrPromise;
    const exitCode = await proc.exited;

    if (signal.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new Error("已取消");
    }
    if (fatalError) {
      throw new Error(fatalError);
    }
    if (exitCode !== 0) {
      throw new Error(
        `Gemini CLI 退出异常 (code ${exitCode})${stderrBuf.trim() ? `: ${stderrBuf.trim().slice(0, 400)}` : ""}`
      );
    }
    if (!sawResultSuccess) {
      throw new Error("Gemini CLI 未返回完成 result 事件（输出可能被截断）");
    }
    if (!collector.getText().trim()) {
      throw new Error("Gemini CLI 未返回有效文本内容");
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
