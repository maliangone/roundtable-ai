import { deepSeekFlash, officialDeepSeek } from "../../../shared/deepseek.ts";
import { deepSeekEvents } from "./deepseek.ts";
import { CHAT } from "../../../shared/chat.ts";
import type { ModelRunInput, ModelRunResult, ReasoningEffort } from "../../types.ts";
import { executeLocalTool, OPENAI_CHAT_TOOLS } from "../../search/index.ts";
import {
  createCollector,
  createCombinedSignal,
  extractUrlsFromText,
  readSseStream,
  resolveOpenAIEndpoint,
} from "./types.ts";

interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  reasoning_content?: string;
}

const MAX_TOOL_ROUNDS = 5;

function mapChatReasoningEffort(effort: ReasoningEffort): "low" | "medium" | "high" | "xhigh" {
  if (effort === "max" || effort === "ultra" || effort === "persistent") return "high";
  return effort;
}

export async function runOpenAIChat(input: ModelRunInput): Promise<ModelRunResult> {
  const deepSeek = officialDeepSeek(input.provider);
  const flash = deepSeek && input.model === deepSeekFlash;
  const native = flash && (input.searchMode === "auto" || input.searchMode === "native");
  if (deepSeek && !flash && input.searchMode === "native") {
    throw new Error("DeepSeek 原生搜索请使用 deepseek-flash 或切换到自动模式");
  }
  const endpoint = deepSeek ? "https://api.deepseek.com/chat/completions" : resolveOpenAIEndpoint(input.provider.baseUrl, "/chat/completions");
  const { signal, cleanup } = createCombinedSignal(input.signal);
  const collector = createCollector(input.onEvent);

  const messages: ChatMessage[] = [];
  if (input.systemPrompt.trim()) {
    messages.push({ role: "system", content: input.systemPrompt });
  }
  messages.push({ role: "user", content: input.userPrompt });

  const handleNative = deepSeekEvents(collector);
  let useTools = !native && (input.searchMode === "auto" || input.searchMode === "local");
  let useReasoning = Boolean(input.reasoningEffort);
  let useStreamOptions = true;
  if (input.searchMode === "native" && !native) {
    collector.emit({
      type: "notice",
      message: "Chat Completions 接口不支持官方原生联网搜索，未注入本地搜索工具。",
    });
  }

  try {
    const limit = input.quickReply ? 1 : MAX_TOOL_ROUNDS;
    for (let step = 0; step <= limit; step++) {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (input.provider.apiKey.trim()) {
        headers["Authorization"] = `Bearer ${input.provider.apiKey.trim()}`;
      }

      const body: Record<string, unknown> = {
        model: input.model,
        messages,
        stream: true,
      };
      if (input.quickReply) {
        const key = input.provider.presetId === "openai" ? "max_completion_tokens" : "max_tokens";
        body[key] = CHAT.output + (input.reasoningEffort ? 1024 : 0);
      }
      if (useStreamOptions) {
        body.stream_options = { include_usage: true };
      }
      if (useReasoning && input.reasoningEffort) {
        body.reasoning_effort = deepSeek
          ? (input.reasoningEffort === "low" ? "low" : ["max", "xhigh", "ultra"].includes(input.reasoningEffort) ? "max" : "high")
          : mapChatReasoningEffort(input.reasoningEffort);
      }
      if (flash && input.quickReply && !input.reasoningEffort) body.thinking = { type: "disabled" };
      if (native) {
        body.tools = [{ type: "deepseek_web_search" }, { type: "deepseek_read_url" }];
      } else if (useTools && step < limit) {
        body.tools = OPENAI_CHAT_TOOLS;
        body.tool_choice = "auto";
      }

      const res = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        if (useStreamOptions && (res.status === 400 || res.status === 422) && /stream_options/i.test(errText)) {
          useStreamOptions = false;
          step--;
          continue;
        }
        if (useReasoning && (res.status === 400 || res.status === 422) && /reasoning|effort/i.test(errText)) {
          useReasoning = false;
          collector.emit({
            type: "notice",
            message: "该模型不支持 reasoning_effort 参数，已自动移除并重试。",
          });
          step--;
          continue;
        }
        // Some older/local OpenAI-compatible models reject `tools` with 400
        if (useTools && (res.status === 400 || res.status === 422) && /tool|function/i.test(errText)) {
          useTools = false;
          collector.emit({
            type: "notice",
            message: "该模型不支持 Function Calling，已自动降级为纯文本推理。",
          });
          step--;
          continue;
        }
        throw new Error(`HTTP ${res.status}: ${errText.slice(0, 400)}`);
      }

      if (!res.body) throw new Error("响应体为空");

      let assistantText = "";
      // Required on DeepSeek client-tool continuations, never emitted or saved.
      let toolContext = "";
      let finishReason = "";
      let sawDone = false;
      let stepUsage: Record<string, unknown> | null = null;
      const toolCalls = new Map<number, { id: string; name: string; arguments: string }>();

      await readSseStream(res.body, (_, data) => {
        if (data === "[DONE]") {
          sawDone = true;
          return;
        }
        let chunk: Record<string, unknown>;
        try {
          chunk = JSON.parse(data) as Record<string, unknown>;
        } catch {
          return;
        }
        const err = chunk.error as { message?: string } | undefined;
        if (err?.message) {
          throw new Error(err.message);
        }
        if (chunk.usage && typeof chunk.usage === "object") {
          stepUsage = chunk.usage as Record<string, unknown>;
        }
        const choices = chunk.choices as Array<Record<string, unknown>> | undefined;
        const firstChoice = choices?.[0];
        if (typeof firstChoice?.finish_reason === "string" && firstChoice.finish_reason) {
          finishReason = firstChoice.finish_reason;
        }
        if (native && firstChoice) handleNative(firstChoice);
        const delta = firstChoice?.delta as Record<string, unknown> | undefined;
        if (!delta) return;
        if (deepSeek && useTools && typeof delta.reasoning_content === "string") toolContext += delta.reasoning_content;

        if (typeof delta.content === "string" && delta.content.length > 0) {
          assistantText += delta.content;
          collector.emit({ type: "delta", text: delta.content });
        }

        if (Array.isArray(delta.tool_calls)) {
          for (const rawTc of delta.tool_calls) {
            const tc = rawTc as {
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            };
            const idx = tc.index ?? 0;
            let entry = toolCalls.get(idx);
            if (!entry) {
              entry = {
                id: tc.id || `call_${step}_${idx}`,
                name: tc.function?.name || "",
                arguments: tc.function?.arguments || "",
              };
              toolCalls.set(idx, entry);
            } else {
              if (tc.id) entry.id = tc.id;
              if (tc.function?.name) entry.name += tc.function.name;
              if (tc.function?.arguments) entry.arguments += tc.function.arguments;
            }
          }
        }
      });

      if (stepUsage) {
        const u = stepUsage as Record<string, unknown>;
        const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
        const promptDetails = u.prompt_tokens_details as Record<string, unknown> | undefined;
        const completionDetails = u.completion_tokens_details as Record<string, unknown> | undefined;
        const rawCached = promptDetails?.cached_tokens ?? u.prompt_cache_hit_tokens;
        const rawReasoning = completionDetails?.reasoning_tokens;
        const inputTokens = num(u.prompt_tokens);
        const outputTokens = num(u.completion_tokens);
        const totalTokens = num(u.total_tokens) || inputTokens + outputTokens;
        collector.addUsage({
          apiCalls: 1,
          inputTokens,
          outputTokens,
          totalTokens,
          ...(typeof rawCached === "number" && Number.isFinite(rawCached)
            ? { cachedInputTokens: rawCached }
            : {}),
          ...(typeof rawReasoning === "number" && Number.isFinite(rawReasoning)
            ? { reasoningTokens: rawReasoning }
            : {}),
        });
      }

      const pendingCalls = Array.from(toolCalls.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([, v]) => v)
        .filter((v) => v.name);

      if (finishReason === "length" || finishReason === "content_filter") {
        throw new Error(`模型输出异常终止 (${finishReason})`);
      }

      if (!finishReason && !sawDone) {
        throw new Error("模型流在返回结束标记前中断（响应可能不完整）");
      }

      if (pendingCalls.length === 0 || !useTools || step >= limit) {
        // On final answer, require stop (never accept tool_calls with zero executable calls as a finished answer)
        if (finishReason !== "stop") {
          throw new Error(`模型未正常结束 (${finishReason || "missing finish_reason"})`);
        }
        if (!assistantText.trim()) {
          throw new Error("模型在最终回合未返回有效文本内容");
        }
        break;
      }

      if (finishReason !== "tool_calls" && finishReason !== "function_call") {
        throw new Error(`工具调用未正常结束 (${finishReason || "missing finish_reason"})`);
      }

      messages.push({
        role: "assistant",
        content: assistantText || null,
        ...(deepSeek ? { reasoning_content: toolContext } : {}),
        tool_calls: pendingCalls.map((c) => ({
          id: c.id,
          type: "function",
          function: { name: c.name, arguments: c.arguments || "{}" },
        })),
      });

      for (const call of pendingCalls) {
        if (signal.aborted) {
          throw signal.reason instanceof Error ? signal.reason : new Error("已取消");
        }
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = JSON.parse(call.arguments || "{}") as Record<string, unknown>;
        } catch {
          parsedArgs = {};
        }
        const displayInput =
          typeof parsedArgs.query === "string"
            ? parsedArgs.query
            : typeof parsedArgs.url === "string"
              ? parsedArgs.url
              : call.arguments.slice(0, 140);
        collector.emit({
          type: "tool_start",
          id: call.id,
          name: call.name,
          input: displayInput,
          isNative: false,
        });

        const toolRes = await executeLocalTool(call.name, parsedArgs, input.searchSettings, signal);
        collector.emit({
          type: "tool_result",
          id: call.id,
          name: call.name,
          summary: toolRes.summary,
          urls: toolRes.citations,
          isNative: false,
          error: toolRes.error,
        });

        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: toolRes.resultText,
        });
      }
    }

    if (!collector.getText().trim()) {
      throw new Error("模型未返回有效文本内容");
    }

    for (const c of extractUrlsFromText(collector.getText(), native ? "native" : "local")) {
      collector.addCitation(c);
    }
    return collector.result();
  } finally {
    cleanup();
  }
}
