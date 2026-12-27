import { deepSeekAccount } from "./deepseek.ts";
import type { ReasoningEffort } from "../server/types.ts";

export const helperProtocols = ["codex-cli", "claude-cli", "antigravity-cli"] as const;
export type HelperProtocol = typeof helperProtocols[number];

export interface HelperSettings {
  selection: string; // off, auto, or a pinned provider id
  profiles: { providerId: string; model?: string; effort?: ReasoningEffort }[];
}

export function helpers<T extends { id: string; protocol: string; enabled: boolean; kind: string }>(
  providers: T[], selection: string
) {
  if (selection === "off") return [];
  if (selection !== "auto") {
    const pinned = providers.find(p => p.id === selection && deepSeekAccount(p));
    if (pinned) return [pinned];
  }
  return helperProtocols.flatMap(protocol => providers.filter(p =>
    p.kind === "subscription" && p.enabled && p.protocol === protocol &&
    (selection === "auto" || selection === p.id)
  ));
}

// API billing is opt-in. Include DeepSeek in the picker, never in CLI failover.
export function helperOptions<T extends { id: string; protocol: string; enabled: boolean; kind: string }>(providers: T[]) {
  return [...helpers(providers, "auto"), ...providers.filter(deepSeekAccount)];
}
