import type { Citation } from "../../types.ts";
import type { createCollector } from "./types.ts";

type Source = { title?: string; url?: string; snippet?: string };
type Call = {
  id?: string; type?: string; status?: string;
  action?: { queries?: string[]; url?: string };
  sources?: Source[]; page?: Source;
};

function citation(source?: Source): Citation[] {
  if (typeof source?.url !== "string" || !/^https?:\/\/[^\s<>]+$/i.test(source.url)) return [];
  return [{ url: source.url, source: "native",
    title: typeof source.title === "string" ? source.title : undefined,
    snippet: typeof source.snippet === "string" ? source.snippet.slice(0, 1000) : undefined }];
}

// DeepSeek streams events and repeats full calls in the final delta.
// Keep only public tool data. Never forward step reasoning or page signatures.
export function deepSeekEvents(collector: ReturnType<typeof createCollector>) {
  const started = new Set<string>();
  const finished = new Set<string>();
  function record(call: Call, complete: boolean) {
    const id = call?.id;
    if (!id || finished.has(id)) return;
    const name = call.type === "deepseek_read_url" ? "deepseek_read_url" : "deepseek_web_search";
    if (!started.has(id)) {
      started.add(id);
      const action = call.action;
      const input = Array.isArray(action?.queries) ? action.queries.join(" · ") : action?.url ?? "";
      collector.emit({ type: "tool_start", id, name, input, isNative: true });
    }
    if (!complete) return;
    finished.add(id);
    const error = call.status !== "completed";
    const urls = error ? [] : [...(call.sources ?? []).flatMap(citation), ...citation(call.page)];
    collector.emit({ type: "tool_result", id, name, urls, error, isNative: true,
      summary: error ? "DeepSeek 联网失败" : `DeepSeek · ${urls.length} 个来源` });
  }
  return (choice: Record<string, unknown>) => {
    const event = choice.server_tool_event as { type?: string; call?: Call } | undefined;
    if (event?.call) record(event.call, event.type === "call_completed");
    const delta = choice.delta as { server_tool_calls?: { calls?: Call[] }[];
      annotations?: { url_citation?: Source }[] } | undefined;
    for (const step of delta?.server_tool_calls ?? []) {
      for (const call of step.calls ?? []) record(call, true);
    }
    for (const annotation of delta?.annotations ?? []) {
      for (const c of citation(annotation.url_citation)) collector.addCitation(c);
    }
  };
}
