import { CHAT } from "../../../shared/chat.ts";
import type { Citation, ModelRunInput, ModelRunResult, ReasoningEffort } from "../../types.ts";
import { executeLocalTool, GEMINI_LOCAL_TOOLS } from "../../search/index.ts";
import {
  createCollector,
  createCombinedSignal,
  extractUrlsFromText,
  readSseStream,
} from "./types.ts";

const MAX_TOOL_ROUNDS = 5;

function resolveGeminiEndpoint(baseUrl: string, model: string, apiKey: string): string {
  const clean = (baseUrl.trim() || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
  const withVer = clean.includes("/v1") ? clean : `${clean}/v1beta`;
  const modelPath = model.startsWith("models/") ? model : `models/${model}`;
  const keyParam = apiKey.trim() ? `&key=${encodeURIComponent(apiKey.trim())}` : "";
  return `${withVer}/${modelPath}:streamGenerateContent?alt=sse${keyParam}`;
}

function mapGeminiThinkingBudget(effort: ReasoningEffort): number {
  switch (effort) {
    case "low":
      return 1024;
    case "medium":
      return 4096;
    case "high":
      return 12288;
    case "xhigh":
    case "max":
    case "ultra":
    case "persistent":
      return 24576;
  }
}

export async function runGemini(input: ModelRunInput): Promise<ModelRunResult> {
  const endpoint = resolveGeminiEndpoint(input.provider.baseUrl, input.model, input.provider.apiKey);
  const { signal, cleanup } = createCombinedSignal(input.signal);
  const collector = createCollector(input.onEvent);

  let mode: "native" | "local" | "off" =
    input.searchMode === "off" ? "off" : input.searchMode === "local" ? "local" : "native";
  let useThinking = Boolean(input.reasoningEffort);

  const contents: Array<Record<string, unknown>> = [
    { role: "user", parts: [{ text: input.userPrompt }] },
  ];

  try {
    const limit = input.quickReply ? 1 : MAX_TOOL_ROUNDS;
    for (let step = 0; step <= limit; step++) {
      const body: Record<string, unknown> = { contents };
      if (input.systemPrompt.trim()) {
        body.systemInstruction = { parts: [{ text: input.systemPrompt }] };
      }
      if (useThinking && input.reasoningEffort) {
        body.generationConfig = {
          thinkingConfig: { thinkingBudget: mapGeminiThinkingBudget(input.reasoningEffort) },
        };
      }
      if (input.quickReply) {
        const budget = useThinking && input.reasoningEffort ? mapGeminiThinkingBudget(input.reasoningEffort) : 0;
        body.generationConfig = { ...(body.generationConfig as object), maxOutputTokens: CHAT.output + budget };
      }
      if (mode === "native") {
        body.tools = [{ google_search: {} }];
      } else if (mode === "local" && step < limit) {
        body.tools = GEMINI_LOCAL_TOOLS;
      }

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        if (useThinking && (res.status === 400 || res.status === 422) && /thinking/i.test(errText)) {
          useThinking = false;
          collector.emit({
            type: "notice",
            message: "该 Gemini 模型不支持 thinkingConfig，已自动关闭并重试。",
          });
          step--;
          continue;
        }
        if (mode === "native" && input.searchMode === "auto" && (res.status === 400 || res.status === 422)) {
          mode = "local";
          collector.emit({
            type: "notice",
            message: "当前 Gemini 模型不支持原生 Google Search，已自动切换为本地搜索工具。",
          });
          step--;
          continue;
        }
        throw new Error(`HTTP ${res.status}: ${errText.slice(0, 400)}`);
      }
      if (!res.body) throw new Error("响应体为空");

      const rawModelParts: Array<Record<string, unknown>> = [];
      const functionCalls: Array<{ id?: string; name: string; args: Record<string, unknown> }> = [];
      let assistantText = "";
      let finishReason = "";
      let lastUsageMetadata: Record<string, unknown> | null = null;
      let searchQueriesSeen = new Set<string>();
      let groundingUrls: Citation[] = [];

      await readSseStream(res.body, (_, data) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(data) as Record<string, unknown>;
        } catch {
          return;
        }

        const err = msg.error as { message?: string } | undefined;
        if (err?.message) throw new Error(err.message);

        const promptFeedback = msg.promptFeedback as { blockReason?: string } | undefined;
        if (promptFeedback?.blockReason) {
          throw new Error(`Gemini 拦截了请求: ${promptFeedback.blockReason}`);
        }

        if (msg.usageMetadata && typeof msg.usageMetadata === "object") {
          lastUsageMetadata = msg.usageMetadata as Record<string, unknown>;
        }

        const candidates = msg.candidates as Array<Record<string, unknown>> | undefined;
        const cand = candidates?.[0];
        if (!cand) return;

        if (typeof cand.finishReason === "string" && cand.finishReason) {
          finishReason = cand.finishReason;
        }

        const content = cand.content as { parts?: Array<Record<string, unknown>> } | undefined;
        if (Array.isArray(content?.parts)) {
          for (const part of content.parts) {
            // Preserve raw part metadata (including thought, thoughtSignature, functionCall.id) (#16)
            rawModelParts.push(part);
            if (typeof part.text === "string" && part.text.length > 0 && part.thought !== true) {
              assistantText += part.text;
              collector.emit({ type: "delta", text: part.text });
            }
            if (part.functionCall && typeof part.functionCall === "object") {
              const fc = part.functionCall as { id?: string; name?: string; args?: Record<string, unknown> };
              if (fc.name) {
                functionCalls.push({ id: fc.id, name: fc.name, args: fc.args ?? {} });
              }
            }
          }
        }

        const grounding = cand.groundingMetadata as
          | {
              webSearchQueries?: string[];
              groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
            }
          | undefined;
        if (grounding?.webSearchQueries) {
          for (const q of grounding.webSearchQueries) {
            if (q && !searchQueriesSeen.has(q)) {
              searchQueriesSeen.add(q);
              collector.emit({
                type: "tool_start",
                id: `gs-${searchQueriesSeen.size}`,
                name: "google_search",
                input: q,
                isNative: true,
              });
            }
          }
        }
        if (Array.isArray(grounding?.groundingChunks)) {
          for (const ch of grounding.groundingChunks) {
            if (ch.web?.uri) {
              const cit: Citation = {
                url: ch.web.uri,
                title: ch.web.title,
                source: "native",
              };
              groundingUrls.push(cit);
              collector.emit({ type: "citation", citation: cit });
            }
          }
        }
      });

      if (lastUsageMetadata) {
        const u = lastUsageMetadata as Record<string, unknown>;
        const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
        const prompt = num(u.promptTokenCount);
        const cached = num(u.cachedContentTokenCount);
        const candidates = num(u.candidatesTokenCount);
        const thoughts = num(u.thoughtsTokenCount);
        const inputTokens = Math.max(prompt, cached);
        const outputTokens = candidates + thoughts;
        const totalTokens = num(u.totalTokenCount) || inputTokens + outputTokens;
        collector.addUsage({
          apiCalls: 1,
          inputTokens,
          outputTokens,
          totalTokens,
          ...(typeof u.cachedContentTokenCount === "number"
            ? { cachedInputTokens: cached }
            : {}),
          ...(typeof u.thoughtsTokenCount === "number" && thoughts > 0
            ? { reasoningTokens: thoughts }
            : {}),
        });
      }

      // Complete EVERY started Google search query ID so none remain stuck in "running" (#22)
      if (searchQueriesSeen.size > 0) {
        const summary =
          groundingUrls.length > 0 ? `引用 ${groundingUrls.length} 个来源` : "已完成 Google 搜索";
        for (let idx = 1; idx <= searchQueriesSeen.size; idx++) {
          collector.emit({
            type: "tool_result",
            id: `gs-${idx}`,
            name: "google_search",
            summary,
            urls: idx === searchQueriesSeen.size ? groundingUrls.slice(0, 8) : undefined,
            isNative: true,
          });
        }
      }

      if (["SAFETY", "RECITATION", "PROHIBITED_CONTENT", "BLOCKLIST", "MAX_TOKENS"].includes(finishReason)) {
        throw new Error(`Gemini 回答异常终止: ${finishReason}`);
      }

      if (mode !== "local" || functionCalls.length === 0 || step >= limit) {
        if (finishReason !== "STOP") {
          throw new Error(`Gemini 流未正常完成 (${finishReason || "missing finishReason"})`);
        }
        if (!assistantText.trim()) {
          throw new Error("Gemini 在最终回合未返回有效文本内容");
        }
        break;
      }

      if (finishReason !== "STOP") {
        throw new Error(`Gemini 工具调用流未正常结束 (${finishReason || "missing finishReason"})`);
      }

      contents.push({ role: "model", parts: rawModelParts });

      const responseParts: Array<Record<string, unknown>> = [];
      for (let i = 0; i < functionCalls.length; i++) {
        if (signal.aborted) {
          throw signal.reason instanceof Error ? signal.reason : new Error("已取消");
        }
        const fc = functionCalls[i];
        const callId = fc.id || `gtool-${step}-${i}`;
        const displayInput =
          typeof fc.args.query === "string"
            ? fc.args.query
            : typeof fc.args.url === "string"
              ? fc.args.url
              : JSON.stringify(fc.args).slice(0, 140);
        collector.emit({ type: "tool_start", id: callId, name: fc.name, input: displayInput, isNative: false });

        const toolRes = await executeLocalTool(fc.name, fc.args, input.searchSettings, signal);
        collector.emit({
          type: "tool_result",
          id: callId,
          name: fc.name,
          summary: toolRes.summary,
          urls: toolRes.citations,
          isNative: false,
          error: toolRes.error,
        });
        const fnResp: Record<string, unknown> = {
          name: fc.name,
          response: { content: toolRes.resultText },
        };
        if (fc.id) fnResp.id = fc.id;
        responseParts.push({ functionResponse: fnResp });
      }
      contents.push({ role: "user", parts: responseParts });
    }

    if (!collector.getText().trim()) {
      throw new Error("Gemini 未返回有效文本内容");
    }

    for (const c of extractUrlsFromText(collector.getText(), mode === "native" ? "native" : "local")) {
      collector.addCitation(c);
    }
    return collector.result();
  } finally {
    cleanup();
  }
}
