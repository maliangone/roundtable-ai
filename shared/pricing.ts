export interface PricingRate {
  input: number;       // USD per 1M input tokens (non-cached)
  cachedInput: number; // USD per 1M cache-read tokens
  cacheCreate: number; // USD per 1M cache-write tokens
  output: number;      // USD per 1M output tokens
}

// Reference public API rates ($ / 1M tokens) matched by normalized model substring.
// Ordered from most-specific to most-general.
const MODEL_RATES: Array<[RegExp, PricingRate]> = [
  // Anthropic Claude
  [/claude-opus|opus-[45]/, { input: 15, cachedInput: 1.5, cacheCreate: 18.75, output: 75 }],
  [/claude-haiku|haiku/, { input: 0.8, cachedInput: 0.08, cacheCreate: 1, output: 4 }],
  [/claude-fable|fable/, { input: 3, cachedInput: 0.3, cacheCreate: 3.75, output: 15 }],
  [/claude-sonnet|sonnet/, { input: 3, cachedInput: 0.3, cacheCreate: 3.75, output: 15 }],

  // OpenAI / Codex
  [/luna|gpt-.*mini|gpt-.*nano/, { input: 0.4, cachedInput: 0.04, cacheCreate: 0.4, output: 1.6 }],
  [/gpt-4o/, { input: 2.5, cachedInput: 1.25, cacheCreate: 2.5, output: 10 }],
  [/gpt-6\.3|gpt-6|gpt-5|gpt-4\.1|\bo3\b|\bo4\b/, { input: 2.5, cachedInput: 0.25, cacheCreate: 2.5, output: 10 }],

  // Google Gemini / Antigravity
  [/helium|hydrogen|flash/, { input: 0.15, cachedInput: 0.0375, cacheCreate: 0.15, output: 0.6 }],
  [/gemini-4-neon|gemini-4-carbon|gemini-2\.5-pro|gemini.*pro/, { input: 1.25, cachedInput: 0.31, cacheCreate: 1.25, output: 10 }],

  // DeepSeek
  [/deepseek-reasoner|deepseek-r1/, { input: 0.55, cachedInput: 0.14, cacheCreate: 0.55, output: 2.19 }],
  [/deepseek/, { input: 0.27, cachedInput: 0.07, cacheCreate: 0.27, output: 1.1 }],
];

export function matchModelRate(model: string | null | undefined): PricingRate | null {
  if (!model) return null;
  const norm = model.toLowerCase().trim();
  if (!norm) return null;
  for (const [pattern, rate] of MODEL_RATES) {
    if (pattern.test(norm)) return rate;
  }
  return null;
}

export function estimateCostUsd(
  model: string | null | undefined,
  usage: {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens?: number;
    cacheCreationTokens?: number;
  } | null | undefined
): number | null {
  if (!usage) return null;
  const totalIn = Math.max(0, usage.inputTokens || 0);
  const totalOut = Math.max(0, usage.outputTokens || 0);
  if (totalIn + totalOut === 0) return null;

  const rate = matchModelRate(model);
  if (!rate) return null;

  const cacheRead = Math.min(totalIn, Math.max(0, usage.cachedInputTokens || 0));
  const cacheCreate = Math.min(totalIn - cacheRead, Math.max(0, usage.cacheCreationTokens || 0));
  const regularInput = Math.max(0, totalIn - cacheRead - cacheCreate);

  const cost =
    (regularInput * rate.input +
      cacheRead * rate.cachedInput +
      cacheCreate * rate.cacheCreate +
      totalOut * rate.output) /
    1_000_000;

  return Number.isFinite(cost) ? cost : null;
}
