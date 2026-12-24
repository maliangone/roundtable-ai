import type { Citation, SearchSettings } from "../types.ts";
import { fetchWebpage } from "./fetch.ts";
import { runWebSearch } from "./providers.ts";

export const LOCAL_TOOL_SPECS = [
  {
    name: "web_search",
    description:
      "Search the live web to verify facts, check current documentation, benchmarks, pricing, or latest developments.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Concise, specific search query.",
        },
        max_results: {
          type: "number",
          description: "Number of results to return (1-8, default 5).",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "fetch_webpage",
    description: "Fetch and read the main text content of a public HTTP/HTTPS webpage URL.",
    parameters: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "The full http:// or https:// URL to fetch.",
        },
      },
      required: ["url"],
    },
  },
] as const;

export const OPENAI_CHAT_TOOLS = LOCAL_TOOL_SPECS.map((t) => ({
  type: "function" as const,
  function: {
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  },
}));

export const ANTHROPIC_LOCAL_TOOLS = LOCAL_TOOL_SPECS.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: t.parameters,
}));

export const GEMINI_LOCAL_TOOLS = [
  {
    functionDeclarations: LOCAL_TOOL_SPECS.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    })),
  },
];

export interface LocalToolExecutionResult {
  resultText: string;
  summary: string;
  citations: Citation[];
  error?: boolean;
}

export async function executeLocalTool(
  name: string,
  args: Record<string, unknown>,
  settings: SearchSettings,
  signal?: AbortSignal
): Promise<LocalToolExecutionResult> {
  try {
    if (name === "web_search") {
      const query = String(args.query ?? "").trim();
      const maxResults = Math.min(Math.max(Number(args.max_results) || 5, 1), 8);
      if (!query) {
        return {
          resultText: "Error: query is required",
          summary: "搜索词为空",
          citations: [],
          error: true,
        };
      }
      const { backendUsed, results } = await runWebSearch(query, settings, maxResults, signal);
      if (results.length === 0) {
        return {
          resultText: `No search results found for "${query}" (engine: ${backendUsed}).`,
          summary: `未找到结果 (${backendUsed})`,
          citations: [],
        };
      }
      const citations: Citation[] = results.map((r) => ({
        title: r.title,
        url: r.url,
        snippet: r.snippet,
        source: "local",
      }));
      const formatted = results
        .map(
          (r, i) =>
            `[${i + 1}] ${r.title}\nURL: ${r.url}\n${r.snippet ? `Snippet: ${r.snippet}` : ""}`.trim()
        )
        .join("\n\n");
      return {
        resultText: `Search results (${backendUsed}) for "${query}":\n\n${formatted}`,
        summary: `找到 ${results.length} 条结果 (${backendUsed})`,
        citations,
      };
    }

    if (name === "fetch_webpage") {
      const url = String(args.url ?? "").trim();
      const page = await fetchWebpage(url, signal);
      return {
        resultText: `Page: ${page.title}\nURL: ${page.url}\n\n${page.text}`,
        summary: `已读取网页 (${page.text.length} 字符)`,
        citations: [{ title: page.title, url: page.url, source: "local" }],
      };
    }

    return {
      resultText: `Unknown tool: ${name}`,
      summary: `未知工具: ${name}`,
      citations: [],
      error: true,
    };
  } catch (err) {
    // Propagate cancellation instead of swallowing it as a normal tool failure (Medium #21)
    if (signal?.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new Error("已取消");
    }
    const message = err instanceof Error ? err.message : String(err);
    return {
      resultText: `Tool ${name} failed: ${message}. Proceed using existing knowledge or try another query.`,
      summary: `调用失败: ${message}`,
      citations: [],
      error: true,
    };
  }
}
