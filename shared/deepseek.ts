export const deepSeekFlash = "deepseek-flash";

type Candidate = {
  kind: string; protocol: string; baseUrl?: string; presetId?: string | null;
  enabled: boolean; hasKey?: boolean; apiKey?: string;
};

// A compatible gateway can have a different account and an unrelated key.
export function officialDeepSeek(p: Candidate) {
  return p.kind === "api" && p.protocol === "openai-chat" && p.presetId === "deepseek" &&
    /^https:\/\/api\.deepseek\.com(?:\/v1)?(?:\/chat\/completions)?\/?$/i.test(p.baseUrl?.trim() ?? "");
}

export function deepSeekAccount(p: Candidate) {
  return officialDeepSeek(p) && p.enabled && Boolean(p.hasKey ?? p.apiKey?.trim());
}
