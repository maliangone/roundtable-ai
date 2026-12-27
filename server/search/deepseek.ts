import { deepSeekAccount } from "../../shared/deepseek.ts";
import { getProviderById } from "../db.ts";
import type { SearchResultItem, SearchSettings } from "../types.ts";

// The engine owns the scope and abort signal for a single discussion round.
// Never share queries or results across rounds, accounts or discussions.
type Cache = Map<string, Promise<SearchResultItem[]>>;
const rounds = new WeakMap<object, Cache>();
export function roundSearch(settings: SearchSettings, scope?: object): SearchSettings {
  if (!scope || settings.backend !== "deepseek") return settings;
  const copy = { ...settings };
  const cache = rounds.get(scope) ?? new Map();
  rounds.set(scope, cache);
  rounds.set(copy, cache);
  return copy;
}

export async function searchDeepSeek(query: string, settings: SearchSettings, limit: number, signal?: AbortSignal) {
  const provider = settings.deepseekProviderId && getProviderById(settings.deepseekProviderId);
  if (!provider || !deepSeekAccount(provider)) {
    throw new Error("请在搜索设置选择已启用且有 API Key 的 DeepSeek 官方账户");
  }
  signal?.throwIfAborted();
  const count = Math.min(50, Math.max(1, Math.trunc(limit) || 6));
  const cache = rounds.get(settings);
  const key = JSON.stringify([provider.id, provider.updatedAt, query, count]);
  const existing = cache?.get(key);
  if (existing) return existing;
  const pending = request(query, count, provider.apiKey.trim(), signal);
  cache?.set(key, pending);
  try {
    return await pending;
  } catch (error) {
    cache?.delete(key);
    throw error;
  }
}

async function request(query: string, count: number, apiKey: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(20000);
  const res = await fetch("https://api.deepseek.com/v1/tools/search", {
    method: "POST", redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ query, count, need_content: false }),
  });
  if (!res.ok) throw new Error("DeepSeek Search HTTP " + res.status);
  const data = await res.json() as { results?: Partial<SearchResultItem>[] };
  if (!Array.isArray(data.results)) throw new Error("Invalid DeepSeek Search response");
  const results: SearchResultItem[] = [];
  for (const r of data.results) {
    if (typeof r?.url !== "string" || !/^https?:\/\/[^\s<>]+$/i.test(r.url)) continue;
    results.push({ url: r.url, title: typeof r.title === "string" && r.title || r.url,
      snippet: typeof r.snippet === "string" ? r.snippet.slice(0, 1000) : "" });
    if (results.length === count) break;
  }
  return results;
}
