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
