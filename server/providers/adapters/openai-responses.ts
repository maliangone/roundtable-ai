import { CHAT } from "../../../shared/chat.ts";
import type { ModelRunInput, ModelRunResult, ReasoningEffort } from "../../types.ts";
import { runOpenAIChat } from "./openai-chat.ts";
import {
  createCollector,
  createCombinedSignal,
  extractUrlsFromText,
  readSseStream,
  resolveOpenAIEndpoint,
} from "./types.ts";

function mapOpenAIReasoningEffort(effort: ReasoningEffort): "low" | "medium" | "high" | "xhigh" {
  if (effort === "max" || effort === "ultra" || effort === "persistent") return "high";
  return effort;
}

export async function runOpenAIResponses(input: ModelRunInput): Promise<ModelRunResult> {
  if (input.searchMode === "local") {
    return runOpenAIChat(input);
  }

  const endpoint = resolveOpenAIEndpoint(input.provider.baseUrl, "/responses");
  const { signal, cleanup } = createCombinedSignal(input.signal);
  const collector = createCollector(input.onEvent);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (input.provider.apiKey.trim()) {
    headers["Authorization"] = `Bearer ${input.provider.apiKey.trim()}`;
  }

  const useNativeSearch = input.searchMode === "auto" || input.searchMode === "native";
  let useReasoning = Boolean(input.reasoningEffort);

  try {
    let res: Response | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const body: Record<string, unknown> = {
        model: input.model,
        instructions: input.systemPrompt || undefined,
        input: input.userPrompt,
        stream: true,
      };
      if (input.quickReply) body.max_output_tokens = CHAT.output + 1024;
      if (useNativeSearch) {
        body.tools = [{ type: "web_search" }];
      }
      if (useReasoning && input.reasoningEffort) {
        body.reasoning = { effort: mapOpenAIReasoningEffort(input.reasoningEffort) };
      }

      res = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal,
      });

      if (res.ok) break;
      const errText = await res.text().catch(() => "");
      if (useReasoning && (res.status === 400 || res.status === 422) && /reasoning|effort/i.test(errText)) {
        useReasoning = false;
        input.onEvent({
          type: "notice",
          message: "该模型不支持 reasoning.effort 参数，已自动移除并重试。",
        });
        continue;
      }
      if (input.searchMode === "auto" && (res.status === 400 || res.status === 404 || res.status === 422)) {
        input.onEvent({
          type: "notice",
          message: "上游不支持 Responses 原生联网，已自动切换为 Chat Completions + 本地搜索工具。",
        });
        cleanup();
        return runOpenAIChat({ ...input, searchMode: "local" });
      }
      throw new Error(`HTTP ${res.status}: ${errText.slice(0, 400)}`);
    }

    if (!res || !res.ok) throw new Error("Responses API 请求失败");
    if (!res.body) throw new Error("响应体为空");

    let sawCompleted = false;

    await readSseStream(res.body, (eventName, data) => {
      if (data === "[DONE]") return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = String(msg.type ?? eventName ?? "");
      if (type === "response.completed") {
        const resp = msg.response as Record<string, unknown> | undefined;
        const respStatus = typeof resp?.status === "string" ? resp.status : undefined;
        if (respStatus && respStatus !== "completed") {
          throw new Error(`Responses 未正常完成 (${respStatus})`);
        }
        const u = resp?.usage as Record<string, unknown> | undefined;
        if (u && typeof u === "object") {
          const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
          const inDetails = u.input_tokens_details as Record<string, unknown> | undefined;
          const outDetails = u.output_tokens_details as Record<string, unknown> | undefined;
          const inputTokens = num(u.input_tokens);
          const outputTokens = num(u.output_tokens);
          const totalTokens = num(u.total_tokens) || inputTokens + outputTokens;
          const rawCached = inDetails?.cached_tokens;
          const rawReasoning = outDetails?.reasoning_tokens;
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
        sawCompleted = true;
      } else if (type === "response.output_text.delta" && typeof msg.delta === "string") {
        collector.emit({ type: "delta", text: msg.delta });
      } else if (type === "response.web_search_call.in_progress" || type === "response.web_search_call.searching") {
        const id = String(msg.item_id ?? msg.id ?? "ws-1");
        collector.emit({
          type: "tool_start",
          id,
          name: "web_search",
          input: "正在使用 OpenAI 原生联网搜索…",
          isNative: true,
        });
      } else if (type === "response.web_search_call.completed") {
        const id = String(msg.item_id ?? msg.id ?? "ws-1");
        collector.emit({
          type: "tool_result",
          id,
          name: "web_search",
          summary: "已完成原生联网检索",
          isNative: true,
        });
      } else if (type === "response.output_item.done") {
        const item = (msg.item ?? {}) as Record<string, unknown>;
        if (item.type === "web_search_call") {
          const action = item.action as { query?: string; sources?: Array<{ url?: string }> } | undefined;
          const id = String(item.id ?? "ws-1");
          if (action?.query) {
            collector.emit({ type: "tool_start", id, name: "web_search", input: action.query, isNative: true });
          }
          const urls = (action?.sources ?? [])
            .filter((s) => s.url)
            .map((s) => ({ url: String(s.url), source: "native" as const }));
          collector.emit({
            type: "tool_result",
            id,
            name: "web_search",
            summary: urls.length > 0 ? `检索到 ${urls.length} 个来源` : "已完成原生联网检索",
            urls,
            isNative: true,
          });
        }
      } else if (type === "response.output_text.annotation.added") {
        const ann = (msg.annotation ?? {}) as { type?: string; url?: string; title?: string };
        if (ann.type === "url_citation" && ann.url) {
          collector.emit({
            type: "citation",
            citation: { url: ann.url, title: ann.title, source: "native" },
          });
        }
      } else if (type === "response.incomplete") {
        const reason = String(
          ((msg.response as { incomplete_details?: { reason?: string } } | undefined)?.incomplete_details
            ?.reason) ?? "unknown"
        );
        throw new Error(`Responses 输出未完成 (${reason})`);
      } else if (type === "response.failed" || type === "error") {
        const err = (msg.error ?? (msg.response as { error?: { message?: string } } | undefined)?.error) as
          | { message?: string }
          | undefined;
        throw new Error(err?.message || "Responses API 返回错误");
      }
    });

    if (!sawCompleted) {
      throw new Error("Responses API 流在 response.completed 之前中断");
    }

    if (!collector.getText().trim()) {
      throw new Error("Responses API 未返回有效文本内容");
    }

    for (const c of extractUrlsFromText(collector.getText(), "native")) {
      collector.addCitation(c);
    }
    return collector.result();
  } finally {
    cleanup();
  }
}
