import type { ProviderRecord } from "../types.ts";
import { discoverLocalSubscriptions } from "./discovery.ts";
import { getPresetById } from "./presets.ts";
import { stripApiEndpointSuffix } from "./adapters/types.ts";

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export async function fetchProviderModels(provider: ProviderRecord): Promise<string[]> {
  const preset = getPresetById(provider.presetId);
  const fallback = provider.models.length > 0 ? provider.models : preset?.models ?? [];

  if (
    provider.protocol === "claude-cli" ||
    provider.protocol === "codex-cli" ||
    provider.protocol === "antigravity-cli" ||
    provider.protocol === "gemini-cli"
  ) {
    const discovery = await discoverLocalSubscriptions();
    const matched = discovery.subscriptions.find((s) => s.protocol === provider.protocol);
    if (matched && matched.models.length > 0) {
      return matched.models;
    }
    return fallback;
  }

  const base = normalizeBaseUrl(provider.baseUrl);
  if (!base) return fallback;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);

  try {
    let url = "";
    const headers: Record<string, string> = {};

    if (provider.protocol === "gemini") {
      const apiBase = base.includes("/v1") ? base : `${base}/v1beta`;
      url = `${apiBase}/models${provider.apiKey ? `?key=${encodeURIComponent(provider.apiKey)}` : ""}`;
    } else if (provider.protocol === "anthropic") {
      const root = stripApiEndpointSuffix(base).replace(/\/v1$/, "");
      url = `${root}/v1/models`;
      if (provider.apiKey) headers["x-api-key"] = provider.apiKey;
      headers["anthropic-version"] = "2023-06-01";
    } else {
      // openai-chat / openai-responses
      const clean = stripApiEndpointSuffix(base);
      url = clean.endsWith("/v1") || /\/v\d+$/.test(clean) ? `${clean}/models` : `${clean}/v1/models`;
      if (provider.apiKey) headers["Authorization"] = `Bearer ${provider.apiKey}`;
    }

    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok) {
      throw new Error(`拉取模型失败 (HTTP ${res.status}): ${await res.text().catch(() => "")}`);
    }

    const json = (await res.json()) as Record<string, unknown>;
    let fetched: string[] = [];

    if (provider.protocol === "gemini" && Array.isArray(json.models)) {
      fetched = json.models
        .map((m) => {
          const item = m as { name?: string; supportedGenerationMethods?: string[] };
          const methods = item.supportedGenerationMethods;
          if (Array.isArray(methods) && !methods.includes("generateContent")) return "";
          return String(item.name ?? "").replace(/^models\//, "");
        })
        .filter(Boolean);
    } else if (Array.isArray(json.data)) {
      fetched = json.data
        .map((m) => String((m as { id?: string; name?: string })?.id ?? (m as { name?: string })?.name ?? ""))
        .filter(Boolean);
    } else if (Array.isArray(json.models)) {
      fetched = json.models
        .map((m) => String((m as { id?: string; name?: string })?.id ?? (m as { name?: string })?.name ?? ""))
        .filter(Boolean);
    }

    if (fetched.length === 0) return fallback;
    const unique = Array.from(new Set(fetched));
    unique.sort((a, b) => a.localeCompare(b));
    return unique;
  } finally {
    clearTimeout(timer);
  }
}
