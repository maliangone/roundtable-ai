import {
  isValidReasoningEffort,
  REASONING_EFFORT_ORDER,
  type ModelRunInput,
  type ModelRunResult,
  type ReasoningEffort,
} from "../../types.ts";
import { resolveAntigravityBinary } from "../discovery.ts";
import {
  combinePrompts,
  createCollector,
  createCombinedSignal,
  extractUrlsFromText,
  getCliSandboxDir,
  readNdjsonStream,
} from "./types.ts";

const AGY_EFFORT_SUFFIX_RE = /^(.+)-(low|medium|high|xhigh|max)$/;
const AGY_FALLBACK_LEVELS: ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];

export interface ParsedAgyModels {
  models: string[];
  defaultModel: string;
  reasoningLevels: ReasoningEffort[];
  modelReasoningLevels: Record<string, ReasoningEffort[]>;
}

export function parseAgyModelsOutput(raw: string): ParsedAgyModels {
  const familyOrder: string[] = [];
  const families = new Map<
    string,
    { slugs: string[]; levels: Set<ReasoningEffort>; fixed: boolean }
  >();
  const unionLevels = new Set<ReasoningEffort>();

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.includes("\t")) continue;
    const slug = line.split("\t")[0]?.trim();
    if (!slug || /\s/.test(slug)) continue;

    const match = slug.match(AGY_EFFORT_SUFFIX_RE);
    if (match) {
      const base = match[1];
      const level = match[2] as ReasoningEffort;
      let fam = families.get(base);
      if (!fam) {
        fam = { slugs: [], levels: new Set<ReasoningEffort>(), fixed: false };
        families.set(base, fam);
        familyOrder.push(base);
      }
      if (!fam.slugs.includes(slug)) fam.slugs.push(slug);
      fam.levels.add(level);
      unionLevels.add(level);
    } else {
      if (!families.has(slug)) {
        families.set(slug, { slugs: [slug], levels: new Set<ReasoningEffort>(), fixed: true });
        familyOrder.push(slug);
      }
    }
  }

  const models: string[] = [];
  const modelReasoningLevels: Record<string, ReasoningEffort[]> = {};

  for (const base of familyOrder) {
    const fam = families.get(base)!;
    if (fam.fixed) {
      models.push(base);
      modelReasoningLevels[base] = [];
      continue;
    }
    models.push(base);
    modelReasoningLevels[base] = REASONING_EFFORT_ORDER.filter((lvl) => fam.levels.has(lvl));
  }

  const defaultModel = models.includes("gemini-4-neon")
    ? "gemini-4-neon"
    : models[0] ?? "gemini-4-neon";
  const reasoningLevels =
    unionLevels.size > 0
      ? REASONING_EFFORT_ORDER.filter((lvl) => unionLevels.has(lvl))
      : [...AGY_FALLBACK_LEVELS];

  return {
    models,
    defaultModel,
    reasoningLevels,
    modelReasoningLevels,
  };
}

export function resolveAntigravityModelSlug(
  model: string,
  reasoningEffort?: ReasoningEffort,
  supportedLevels?: ReasoningEffort[]
): { slug: string; passEffortFlag: ReasoningEffort | null } {
  if (!model) return { slug: model, passEffortFlag: null };

  // Fixed-budget model (e.g., Orchestrator): keep exact slug, omit --effort
  if (supportedLevels !== undefined && supportedLevels.length === 0) {
    return { slug: model, passEffortFlag: null };
  }

  const suffixMatch = model.match(AGY_EFFORT_SUFFIX_RE);
  if (suffixMatch) {
    const base = suffixMatch[1];
    if (reasoningEffort) {
      const mapped = mapAntigravityEffort(reasoningEffort, supportedLevels);
      if (mapped) {
        return { slug: `${base}-${mapped}`, passEffortFlag: null };
      }
    }
    return { slug: model, passEffortFlag: null };
  }

  if (supportedLevels && supportedLevels.length > 0) {
    const mapped = reasoningEffort
      ? mapAntigravityEffort(reasoningEffort, supportedLevels)
      : supportedLevels.includes("high")
        ? "high"
        : supportedLevels[0];
    if (mapped) {
      return { slug: `${model}-${mapped}`, passEffortFlag: null };
    }
  }

  // Unknown/custom non-suffixed model: keep slug and pass --effort if requested
  return {
    slug: model,
    passEffortFlag: reasoningEffort ? mapAntigravityEffort(reasoningEffort) : null,
  };
}

export function mapAntigravityEffort(
  effort: ReasoningEffort,
  supportedLevels?: ReasoningEffort[]
): ReasoningEffort | null {
  if (supportedLevels !== undefined && supportedLevels.length === 0) {
    // Fixed-budget model (e.g., Orchestrator): omit --effort
    return null;
  }
  const pool =
    supportedLevels && supportedLevels.length > 0 ? supportedLevels : AGY_FALLBACK_LEVELS;
  const ordered = REASONING_EFFORT_ORDER.filter((lvl) => pool.includes(lvl));
  if (ordered.length === 0) return null;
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

export function buildAntigravityCliArgs(
  input: Pick<ModelRunInput, "provider" | "model" | "reasoningEffort">
): string[] {
  const args = [
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--disable-slash-commands",
  ];
  if (input.model) {
    const modelMap = input.provider.extra?.modelReasoningLevels as
      | Record<string, unknown>
      | undefined;
    const rawLevels = modelMap ? modelMap[input.model] : undefined;
    const supportedLevels = Array.isArray(rawLevels)
      ? rawLevels.filter(isValidReasoningEffort)
      : undefined;
    const { slug, passEffortFlag } = resolveAntigravityModelSlug(
      input.model,
      input.reasoningEffort,
      supportedLevels
    );
    args.push("--model", slug);
    if (passEffortFlag) {
      args.push("--effort", passEffortFlag);
    }
  }
  return args;
}

export async function runAntigravityCli(input: ModelRunInput): Promise<ModelRunResult> {
  const configuredPath =
    typeof input.provider.extra?.cliPath === "string" ? input.provider.extra.cliPath : null;
  const binary = resolveAntigravityBinary() || configuredPath;
  if (!binary) {
    throw new Error(
      "未找到本机 agy 可执行文件，请先安装 Antigravity CLI 并运行 agy login 登录。"
    );
  }

  if (input.searchMode === "local") {
    input.onEvent({
      type: "notice",
      message: "Antigravity CLI 仅支持其原生工具配置，当前无法切换为本地搜索引擎。",
    });
  } else if (input.searchMode === "off") {
    input.onEvent({
      type: "notice",
      message: "Antigravity CLI 由本地 CLI 配置控制联网，已提示模型不要联网检索。",
    });
  }

  const args = buildAntigravityCliArgs(input);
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

  // Send prompt as stream-json user message so arbitrary-length / multiline prompts work cleanly on Windows
  try {
    const payload = JSON.stringify({ event: "user", message: { content: prompt } }) + "\n";
    proc.stdin.write(payload);
    proc.stdin.end();
  } catch {
    // process may have exited early
  }

  let stderrBuf = "";
  const stderrPromise = (async () => {
    try {
      stderrBuf = await new Response(proc.stderr).text();
    } catch {
      // ignore
    }
  })();

  let streamedAnyDelta = false;
  let resultFallbackText = "";
  let sawResultSuccess = false;
  let fatalError: string | null = null;

  try {
    await readNdjsonStream(proc.stdout, (line) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }

      const eventType = String(msg.event ?? "");
      if (eventType === "step_update") {
        const su = (msg.step_update ?? {}) as Record<string, unknown>;
        const stepType = String(su.step_type ?? "");
        const state = String(su.state ?? "");
        const stepIdx = typeof su.step_index === "number" ? su.step_index : Date.now();
        const convId = typeof su.conversation_id === "string" ? su.conversation_id : "agy";

        if (stepType === "agent_response") {
          if (typeof su.text_delta === "string" && su.text_delta.length > 0) {
            streamedAnyDelta = true;
            collector.emit({ type: "delta", text: su.text_delta });
          }
        } else if (stepType === "tool") {
          const id = `agy-tool-${convId}-${stepIdx}`;
          const info = (su.tool_info ?? {}) as Record<string, unknown>;
          const toolName = String(su.tool_name ?? info.name ?? "tool");
          if (state === "ACTIVE") {
            const params = info.parameters as Record<string, unknown> | undefined;
            const summaryInput =
              typeof params?.query === "string"
                ? params.query
                : typeof params?.url === "string"
                  ? params.url
                  : params
                    ? JSON.stringify(params).slice(0, 160)
                    : toolName;
            collector.emit({
              type: "tool_start",
              id,
              name: toolName,
              input: summaryInput,
              isNative: true,
            });
          } else if (state === "DONE") {
            const outText =
              typeof info.output === "string"
                ? info.output
                : JSON.stringify(info.output ?? "");
            const urls = extractUrlsFromText(outText, "native").slice(0, 8);
            const hasErr = Boolean(info.error);
            collector.emit({
              type: "tool_result",
              id,
              name: toolName,
              summary: hasErr
                ? "调用失败"
                : urls.length > 0
                  ? `获取到 ${urls.length} 个相关来源`
                  : "已完成调用",
              urls,
              isNative: true,
              error: hasErr,
            });
          }
        }
      } else if (eventType === "result") {
        const res = (msg.result ?? {}) as Record<string, unknown>;
        const status = String(res.status ?? "");
        if (status === "SUCCESS") {
          sawResultSuccess = true;
          if (!streamedAnyDelta && typeof res.response === "string" && res.response.length > 0) {
            resultFallbackText = res.response;
          }
          const u = res.usage as Record<string, unknown> | undefined;
          if (u && typeof u === "object") {
            const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
            const cacheRead = num(u.cache_read_tokens);
            const inputTokens = Math.max(num(u.input_tokens), cacheRead);
            const outputTokens = num(u.output_tokens);
            const reasoningTokens =
              typeof u.thinking_tokens === "number" && Number.isFinite(u.thinking_tokens)
                ? u.thinking_tokens
                : undefined;
            const totalTokens = num(u.total_tokens) || inputTokens + outputTokens;
            const apiCalls = Math.max(1, num(res.num_turns) || 1);
            collector.addUsage({
              apiCalls,
              inputTokens,
              outputTokens,
              totalTokens,
              ...(typeof u.cache_read_tokens === "number" ? { cachedInputTokens: cacheRead } : {}),
              ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
            });
          }
        } else {
          fatalError = String(res.error ?? `Antigravity CLI 执行失败 (${status || "unknown"})`);
        }
      } else if (eventType === "error") {
        fatalError = String(msg.error ?? msg.message ?? "Antigravity CLI 报错");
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
        `Antigravity CLI 退出异常 (code ${exitCode})${
          stderrBuf.trim() ? `: ${stderrBuf.trim().slice(0, 400)}` : ""
        }`
      );
    }

    if (!sawResultSuccess) {
      throw new Error("Antigravity CLI 未返回完成 result 事件（输出可能被截断）");
    }

    if (!collector.getText().trim()) {
      throw new Error("Antigravity CLI 未返回有效文本内容");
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
