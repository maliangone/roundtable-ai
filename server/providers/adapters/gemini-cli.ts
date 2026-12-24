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
