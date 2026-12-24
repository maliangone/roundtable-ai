import type { SearchResultItem } from "../types.ts";
import { decodeHtmlEntities } from "./fetch.ts";

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}

export function decodeDdgUrl(href: string): string {
  const cleaned = decodeHtmlEntities(href.trim());
  try {
    if (cleaned.startsWith("//")) {
      const u = new URL(`https:${cleaned}`);
      const uddg = u.searchParams.get("uddg");
      if (uddg) return uddg;
      return u.toString();
    }
    if (cleaned.includes("duckduckgo.com/l/")) {
      const u = new URL(cleaned.startsWith("http") ? cleaned : `https://duckduckgo.com${cleaned}`);
      const uddg = u.searchParams.get("uddg");
      if (uddg) return uddg;
    }
  } catch {
    // fall through
  }
  return cleaned;
}

export function parseDdgHtml(html: string, maxResults = 6): SearchResultItem[] {
  const results: SearchResultItem[] = [];
  const blocks = html.split(/class="result\s+results_links/i).slice(1);

  for (const block of blocks) {
    if (results.length >= maxResults) break;
    const linkMatch = block.match(/<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const url = decodeDdgUrl(linkMatch[1]);
    if (!url.startsWith("http://") && !url.startsWith("https://")) continue;
    const title = stripTags(linkMatch[2]);
    const snippetMatch = block.match(/<(?:a|div)[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/i);
    const snippet = snippetMatch ? stripTags(snippetMatch[1]) : "";
    results.push({ title: title || url, url, snippet });
  }

  return results;
}

export async function searchDuckDuckGo(
  query: string,
  maxResults = 6,
  signal?: AbortSignal
): Promise<SearchResultItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const body = new URLSearchParams({ q: query, kl: "wt-wt" }).toString();
    const res = await fetch("https://html.duckduckgo.com/html/", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
      },
      body,
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`DuckDuckGo HTTP ${res.status}`);
    }
    const html = await res.text();
    return parseDdgHtml(html, maxResults);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}
