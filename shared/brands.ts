// Only allow bundled filenames. Prefer the model over the gateway.
const marks = [
  ["codex", /codex/], ["claude", /claude|anthropic/], ["antigravity", /antigravity|\bagy\b/],
  ["gemini", /gemini/], ["deepseek", /deepseek|深度求索/], ["kimi", /kimi|moonshot/],
  ["zhipu", /glm|zhipu|智谱/], ["qwen", /qwen|通义千问/], ["doubao", /doubao|豆包/],
  ["mistral", /mistral|mixtral/], ["grok", /\bgrok/], ["openai", /openai|\bgpt|\bo[134]\b/],
  ["volcengine", /volcengine|火山/], ["openrouter", /openrouter/], ["ollama", /ollama/],
  ["lmstudio", /lm\s?studio/], ["magpie", /magpie/],
] as const;

export function brandFor(model?: string | null, preset?: string | null, protocol?: string, name?: string) {
  for (const key of [model, preset, protocol?.endsWith("-cli") ? protocol : "", name]) {
    if (!key) continue;
    const match = marks.find(([, pattern]) => pattern.test(key.toLowerCase()));
    if (match) return match[0];
  }
}

type Identity = {
  name?: string; displayName?: string; model?: string | null; presetId?: string | null;
  protocol?: string; baseUrl?: string; kind?: string;
};

export function iconFor(source: Identity, hidden = false) {
  if (hidden) return "anonymous";
  const { model, presetId, protocol, baseUrl, kind } = source;
  const name = source.displayName ?? source.name;
  if ([name, model].some(s => s && /^(anonymous|匿名)(?:$|[\s_-])/i.test(s.trim()))) return "anonymous";
  const known = brandFor(model, presetId, protocol, name);
  if (known) return known;
  if (baseUrl) {
    try {
      const host = new URL(baseUrl).hostname;
      if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(host) || host.endsWith(".local")) return "local";
    } catch { /* An incomplete endpoint is still a custom API. */ }
  }
  if (presetId === "local" || kind === "local") return "local";
  return presetId === "custom" || kind === "api" ? "custom" : "unknown";
}
