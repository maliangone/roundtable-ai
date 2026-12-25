import { CHAT } from "../../../shared/chat.ts";
import type { Citation, ModelRunInput, ModelRunResult, ReasoningEffort } from "../../types.ts";
import { ANTHROPIC_LOCAL_TOOLS, executeLocalTool } from "../../search/index.ts";
import { protocolSupportsNativeSearch } from "../presets.ts";
import {
  createCollector,
  createCombinedSignal,
  extractUrlsFromText,
  readSseStream,
  resolveAnthropicEndpoint,
} from "./types.ts";

const MAX_TOOL_ROUNDS = 5;

function mapAnthropicThinkingBudget(effort: ReasoningEffort): number {
  switch (effort) {
    case "low":
      return 2048;
    case "medium":
      return 6000;
    case "high":
      return 12000;
    case "xhigh":
      return 20000;
    case "max":
    case "ultra":
    case "persistent":
      return 32000;
  }
}

export async function runAnthropic(input: ModelRunInput): Promise<ModelRunResult> {
  const endpoint = resolveAnthropicEndpoint(input.provider.baseUrl);
  const { signal, cleanup } = createCombinedSignal(input.signal);
  const collector = createCollector(input.onEvent);

  const supportsNative = protocolSupportsNativeSearch("anthropic", input.provider.presetId);
  let mode: "native" | "local" | "off" =
    input.searchMode === "off"
      ? "off"
      : input.searchMode === "local"
        ? "local"
        : supportsNative
          ? "native"
          : "local";
  let useThinking = Boolean(input.reasoningEffort);

  const messages: Array<Record<string, unknown>> = [{ role: "user", content: input.userPrompt }];

  try {
    const limit = input.quickReply ? 1 : MAX_TOOL_ROUNDS;
    for (let step = 0; step <= limit; step++) {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "anthropic-version": "2023-06-01",
      };
      if (input.provider.apiKey.trim()) {
        headers["x-api-key"] = input.provider.apiKey.trim();
      }

      const body: Record<string, unknown> = {
        model: input.model,
        max_tokens: input.quickReply ? CHAT.output : 4096,
        stream: true,
        messages,
      };
      if (useThinking && input.reasoningEffort) {
        const budget = mapAnthropicThinkingBudget(input.reasoningEffort);
        body.thinking = { type: "enabled", budget_tokens: budget };
        body.max_tokens = input.quickReply ? budget + CHAT.output : Math.max(8192, budget + 4096);
      }
      if (input.systemPrompt.trim()) {
        body.system = input.systemPrompt;
      }
      if (mode === "native") {
        body.tools = [{ type: "web_search_20250305", name: "web_search", max_uses: limit }];
      } else if (mode === "local" && step < limit) {
        body.tools = ANTHROPIC_LOCAL_TOOLS;
      }

      const res = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        if (useThinking && (res.status === 400 || res.status === 422) && /thinking|budget/i.test(errText)) {
          useThinking = false;
          collector.emit({
            type: "notice",
            message: "该 Anthropic 模型不支持 extended thinking，已自动关闭并重试。",
          });
          step--;
          continue;
        }
        if (mode === "native" && input.searchMode === "auto" && (res.status === 400 || res.status === 422)) {
          mode = "local";
          collector.emit({
            type: "notice",
            message: "当前 Anthropic 端点不支持原生 web_search，已自动切换为本地搜索工具。",
          });
          step--;
          continue;
        }
        throw new Error(`HTTP ${res.status}: ${errText.slice(0, 400)}`);
      }
      if (!res.body) throw new Error("响应体为空");

      let assistantText = "";
      let stopReason = "";
      let sawMessageStop = false;
      let sawStepUsage = false;
      let stepInput = 0;
      let stepCacheRead = 0;
      let stepCacheCreate = 0;
      let stepOutput = 0;
      let hasCacheReadField = false;
      let hasCacheCreateField = false;
      const rawAssistantBlocks: Array<Record<string, unknown>> = [];
      const activeTextBlocks = new Map<number, string>();
      const activeThinkingBlocks = new Map<number, { thinking: string; signature: string }>();
      const activeRawBlocks = new Map<number, Record<string, unknown>>();
      const activeToolBlocks = new Map<
        number,
        { id: string; name: string; jsonBuf: string; isNative: boolean }
      >();
      const localToolCalls: Array<{ id: string; name: string; input: Record<string, unknown> }> = [];

      await readSseStream(res.body, (eventName, data) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(data) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = String(msg.type ?? eventName ?? "");
        if (type === "message_start") {
          const messageObj = msg.message as { usage?: Record<string, unknown> } | undefined;
          const u = messageObj?.usage;
          if (u && typeof u === "object") {
            sawStepUsage = true;
            if (typeof u.input_tokens === "number" && Number.isFinite(u.input_tokens)) {
              stepInput = u.input_tokens;
            }
            if (
              typeof u.cache_read_input_tokens === "number" &&
              Number.isFinite(u.cache_read_input_tokens)
            ) {
              hasCacheReadField = true;
              stepCacheRead = u.cache_read_input_tokens;
            }
            if (
              typeof u.cache_creation_input_tokens === "number" &&
              Number.isFinite(u.cache_creation_input_tokens)
            ) {
              hasCacheCreateField = true;
              stepCacheCreate = u.cache_creation_input_tokens;
            }
            if (typeof u.output_tokens === "number" && Number.isFinite(u.output_tokens)) {
              stepOutput = u.output_tokens;
            }
          }
        } else if (type === "content_block_start") {
          const idx = typeof msg.index === "number" ? msg.index : -1;
          const block = (msg.content_block ?? {}) as Record<string, unknown>;
          activeRawBlocks.set(idx, structuredClone(block));
          if (block.type === "text") {
            activeTextBlocks.set(idx, typeof block.text === "string" ? block.text : "");
          } else if (block.type === "thinking") {
            activeThinkingBlocks.set(idx, {
              thinking: typeof block.thinking === "string" ? block.thinking : "",
              signature: typeof block.signature === "string" ? block.signature : "",
            });
          } else if (block.type === "server_tool_use") {
            const id = String(block.id ?? `srv-${idx}`);
            const name = String(block.name ?? "web_search");
            activeToolBlocks.set(idx, { id, name, jsonBuf: "", isNative: true });
            collector.emit({ type: "tool_start", id, name, input: "正在检索…", isNative: true });
          } else if (block.type === "tool_use") {
            const id = String(block.id ?? `tool-${idx}`);
            const name = String(block.name ?? "");
            activeToolBlocks.set(idx, { id, name, jsonBuf: "", isNative: false });
          } else if (block.type === "web_search_tool_result") {
            const toolUseId = String(block.tool_use_id ?? `srv-${idx}`);
            const results = Array.isArray(block.content) ? block.content : [];
            const urls: Citation[] = [];
            for (const r of results) {
              const item = r as { url?: string; title?: string };
              if (item.url) {
                urls.push({ url: item.url, title: item.title, source: "native" });
              }
            }
            collector.emit({
              type: "tool_result",
              id: toolUseId,
              name: "web_search",
              summary: urls.length > 0 ? `检索到 ${urls.length} 个来源` : "已完成原生搜索",
              urls,
              isNative: true,
            });
          }
        } else if (type === "content_block_delta") {
          const idx = typeof msg.index === "number" ? msg.index : -1;
          const delta = (msg.delta ?? {}) as Record<string, unknown>;
          if (delta.type === "text_delta" && typeof delta.text === "string") {
            assistantText += delta.text;
            activeTextBlocks.set(idx, (activeTextBlocks.get(idx) ?? "") + delta.text);
            collector.emit({ type: "delta", text: delta.text });
          } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
            const tb = activeThinkingBlocks.get(idx) ?? { thinking: "", signature: "" };
            tb.thinking += delta.thinking;
            activeThinkingBlocks.set(idx, tb);
          } else if (delta.type === "signature_delta" && typeof delta.signature === "string") {
            const tb = activeThinkingBlocks.get(idx) ?? { thinking: "", signature: "" };
            tb.signature += delta.signature;
            activeThinkingBlocks.set(idx, tb);
          } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
            const tb = activeToolBlocks.get(idx);
            if (tb) tb.jsonBuf += delta.partial_json;
          }
        } else if (type === "content_block_stop") {
          const idx = typeof msg.index === "number" ? msg.index : -1;
          const rawBlock = activeRawBlocks.get(idx);
          const tb = activeToolBlocks.get(idx);
          if (tb) {
            let parsed: Record<string, unknown> = {};
            try {
              parsed = JSON.parse(tb.jsonBuf || "{}") as Record<string, unknown>;
            } catch {
              parsed = {};
            }
            if (rawBlock) {
              rawBlock.input = parsed;
              rawAssistantBlocks.push(rawBlock);
            }
            const displayInput =
              typeof parsed.query === "string"
                ? parsed.query
                : typeof parsed.url === "string"
                  ? parsed.url
                  : JSON.stringify(parsed).slice(0, 140);
            collector.emit({
              type: "tool_start",
              id: tb.id,
              name: tb.name,
              input: displayInput,
              isNative: tb.isNative,
            });
            if (!tb.isNative) {
              localToolCalls.push({ id: tb.id, name: tb.name, input: parsed });
            }
            activeToolBlocks.delete(idx);
          } else if (rawBlock) {
            if (rawBlock.type === "text") {
              rawBlock.text = activeTextBlocks.get(idx) ?? "";
              activeTextBlocks.delete(idx);
            } else if (rawBlock.type === "thinking") {
              const tb = activeThinkingBlocks.get(idx);
              if (tb) {
                rawBlock.thinking = tb.thinking;
                if (tb.signature) rawBlock.signature = tb.signature;
              }
              activeThinkingBlocks.delete(idx);
            }
            rawAssistantBlocks.push(rawBlock);
          }
          activeRawBlocks.delete(idx);
        } else if (type === "message_delta") {
          const delta = (msg.delta ?? {}) as { stop_reason?: string };
          if (typeof delta.stop_reason === "string" && delta.stop_reason) {
            stopReason = delta.stop_reason;
          }
          const u = msg.usage as Record<string, unknown> | undefined;
          if (u && typeof u === "object") {
            sawStepUsage = true;
            if (typeof u.input_tokens === "number" && Number.isFinite(u.input_tokens)) {
              stepInput = u.input_tokens;
            }
            if (
              typeof u.cache_read_input_tokens === "number" &&
              Number.isFinite(u.cache_read_input_tokens)
            ) {
              hasCacheReadField = true;
              stepCacheRead = u.cache_read_input_tokens;
            }
            if (
              typeof u.cache_creation_input_tokens === "number" &&
              Number.isFinite(u.cache_creation_input_tokens)
            ) {
              hasCacheCreateField = true;
              stepCacheCreate = u.cache_creation_input_tokens;
            }
            if (typeof u.output_tokens === "number" && Number.isFinite(u.output_tokens)) {
              stepOutput = u.output_tokens;
            }
          }
        } else if (type === "message_stop") {
          sawMessageStop = true;
        } else if (type === "error") {
          const err = (msg.error ?? {}) as { message?: string };
          throw new Error(err.message || "Anthropic 流返回错误");
        }
      });

      if (sawStepUsage) {
        // Anthropic input_tokens excludes cache read & creation tokens
        const inputTokens = stepInput + stepCacheRead + stepCacheCreate;
        collector.addUsage({
          apiCalls: 1,
          inputTokens,
          outputTokens: stepOutput,
          totalTokens: inputTokens + stepOutput,
          ...(hasCacheReadField ? { cachedInputTokens: stepCacheRead } : {}),
          ...(hasCacheCreateField && stepCacheCreate > 0
            ? { cacheCreationTokens: stepCacheCreate }
            : {}),
        });
      }

      if (!sawMessageStop) {
        throw new Error("Anthropic 流在 message_stop 之前中断");
      }
      if (stopReason === "max_tokens") {
        throw new Error("Anthropic 输出因达到 max_tokens 上限而被截断");
      }
      if (stopReason === "refusal") {
        throw new Error("Anthropic 模型拒绝回答此请求");
      }
      if (stopReason === "pause_turn") {
        if (step >= limit) {
          throw new Error("Anthropic pause_turn 续传次数已达上限");
        }
        // Replay ALL ordered assistant content blocks (including server_tool_use / web_search_tool_result)
        messages.push({ role: "assistant", content: rawAssistantBlocks });
        continue;
      }

      if (mode !== "local" || localToolCalls.length === 0 || step >= limit) {
        if (stopReason !== "end_turn" && stopReason !== "stop_sequence") {
          throw new Error(`Anthropic 未正常结束 (${stopReason || "missing stop_reason"})`);
        }
        if (!assistantText.trim()) {
          throw new Error("Anthropic 在最终回合未返回有效文本内容");
        }
        break;
      }

      if (stopReason !== "tool_use") {
        throw new Error(`Anthropic 工具调用未正常结束 (${stopReason || "missing stop_reason"})`);
      }

      messages.push({ role: "assistant", content: rawAssistantBlocks });

      const toolResults: Array<Record<string, unknown>> = [];
      for (const tc of localToolCalls) {
        if (signal.aborted) {
          throw signal.reason instanceof Error ? signal.reason : new Error("已取消");
        }
        const resTool = await executeLocalTool(tc.name, tc.input, input.searchSettings, signal);
        collector.emit({
          type: "tool_result",
          id: tc.id,
          name: tc.name,
          summary: resTool.summary,
          urls: resTool.citations,
          isNative: false,
          error: resTool.error,
        });
        toolResults.push({
          type: "tool_result",
          tool_use_id: tc.id,
          content: resTool.resultText,
        });
      }
      messages.push({ role: "user", content: toolResults });
    }

    if (!collector.getText().trim()) {
      throw new Error("Anthropic 未返回有效文本内容");
    }

    for (const c of extractUrlsFromText(collector.getText(), mode === "native" ? "native" : "local")) {
      collector.addCitation(c);
    }
    return collector.result();
  } finally {
    cleanup();
  }
}
