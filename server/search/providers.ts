import { searchDeepSeek } from "./deepseek.ts";
import type { SearchResultItem, SearchSettings } from "../types.ts";
import { searchDuckDuckGo } from "./ddg.ts";

async function searchTavily(
  query: string,
  apiKey: string,
  maxResults: number,
  signal?: AbortSignal
): Promise<SearchResultItem[]> {
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      max_results: maxResults,
      include_answer: false,
    }),
    signal,
  });
  if (!res.ok) throw new Error(`Tavily HTTP ${res.status}: ${await res.text().catch(() => "")}`);
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return (data.results ?? [])
    .filter((r) => r.url)
    .map((r) => ({
      title: r.title || r.url || "",
      url: r.url || "",
      snippet: r.content || "",
    }));
}

async function searchBrave(
  query: string,
  apiKey: string,
  maxResults: number,
  signal?: AbortSignal
): Promise<SearchResultItem[]> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}`;
  const res = await fetch(url, {
    headers: {
      Accept: "application/json",
      "X-Subscription-Token": apiKey,
    },
    signal,
  });
  if (!res.ok) throw new Error(`Brave Search HTTP ${res.status}: ${await res.text().catch(() => "")}`);
  const data = (await res.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
  };
  return (data.web?.results ?? [])
    .filter((r) => r.url)
    .map((r) => ({
      title: r.title || r.url || "",
      url: r.url || "",
      snippet: r.description || "",
    }));
}

async function searchExa(
  query: string,
  apiKey: string,
  maxResults: number,
  signal?: AbortSignal
): Promise<SearchResultItem[]> {
  const res = await fetch("https://api.exa.ai/search", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
    },
    body: JSON.stringify({
      query,
      numResults: maxResults,
      contents: { text: { maxCharacters: 400 } },
    }),
    signal,
  });
  if (!res.ok) throw new Error(`Exa HTTP ${res.status}: ${await res.text().catch(() => "")}`);
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; text?: string }>;
  };
  return (data.results ?? [])
    .filter((r) => r.url)
    .map((r) => ({
      title: r.title || r.url || "",
      url: r.url || "",
      snippet: r.text || "",
    }));
}

async function searchSearxng(
  query: string,
  baseUrl: string,
  maxResults: number,
  signal?: AbortSignal
): Promise<SearchResultItem[]> {
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  if (!cleanBase) throw new Error("未配置 SearXNG 地址");
  const url = `${cleanBase}/search?format=json&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`SearXNG HTTP ${res.status}: ${await res.text().catch(() => "")}`);
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return (data.results ?? [])
    .filter((r) => r.url)
    .slice(0, maxResults)
    .map((r) => ({
      title: r.title || r.url || "",
      url: r.url || "",
      snippet: r.content || "",
    }));
}

export async function runWebSearch(
  query: string,
  settings: SearchSettings,
  maxResults = 6,
  signal?: AbortSignal
): Promise<{ backendUsed: string; results: SearchResultItem[] }> {
  const q = query.trim();
  if (!q) return { backendUsed: settings.backend, results: [] };

  switch (settings.backend) {
    case "deepseek":
      return { backendUsed: "deepseek", results: await searchDeepSeek(q, settings, maxResults, signal) };
    case "tavily":
      if (settings.tavilyApiKey.trim()) {
        return {
          backendUsed: "tavily",
          results: await searchTavily(q, settings.tavilyApiKey.trim(), maxResults, signal),
        };
      }
      break;
    case "brave":
      if (settings.braveApiKey.trim()) {
        return {
          backendUsed: "brave",
          results: await searchBrave(q, settings.braveApiKey.trim(), maxResults, signal),
        };
      }
      break;
    case "exa":
      if (settings.exaApiKey.trim()) {
        return {
          backendUsed: "exa",
          results: await searchExa(q, settings.exaApiKey.trim(), maxResults, signal),
        };
      }
      break;
    case "searxng":
      if (settings.searxngUrl.trim()) {
        return {
          backendUsed: "searxng",
          results: await searchSearxng(q, settings.searxngUrl.trim(), maxResults, signal),
        };
      }
      break;
    default:
      break;
  }

  return {
    backendUsed: "ddg",
    results: await searchDuckDuckGo(q, maxResults, signal),
  };
}
