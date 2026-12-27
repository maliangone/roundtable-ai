// Group names double as a leading @mention in the topic.
export const GROUP_LIMIT = 5;
export const groupNamePattern = /^[\p{L}\p{N}\p{M}_-]{1,24}$/u;

export function mention(text: string) {
  const match = /^[@＠]([\p{L}\p{N}\p{M}_-]+)(?:\s+|[：:]\s*)/u.exec(text);
  return match && { name: match[1].toLowerCase(), topic: text.slice(match[0].length) };
}

export const DEFAULT_LIMIT = 512;
type GroupModel = {
  providerId: string;
  model: string;
  reasoningEffort?: "low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "persistent";
};
export interface Group {
  id: string;
  name: string;
  participants: (GroupModel & { roleHint?: string })[];
  synthesizer?: GroupModel | null;
  quick: boolean;
  useSeatEffort?: boolean;
  scoring: boolean;
  host: boolean;
  maskIdentities: boolean;
  workerId: string;
  maxRounds: number;
  anonymousMode: boolean;
  searchMode: "auto" | "native" | "local" | "off";
}
export interface GroupBook {
  revision: number;
  groups: Group[];
  defaults: { projectId: string; groupId: string }[];
  recovery?: boolean;
}

type Setup = Omit<Group, "id" | "name">;

function sameModel(a?: GroupModel | null, b?: GroupModel | null) {
  return a?.providerId === b?.providerId && a?.model === b?.model && a?.reasoningEffort === b?.reasoningEffort;
}

export function sameSetup(a: Setup, b: Setup) {
  return a.quick === b.quick && !!a.useSeatEffort === !!b.useSeatEffort &&
    a.host === b.host && a.scoring === b.scoring && a.workerId === b.workerId &&
    a.maxRounds === b.maxRounds && a.anonymousMode === b.anonymousMode &&
    a.maskIdentities === b.maskIdentities && a.searchMode === b.searchMode &&
    sameModel(a.synthesizer, b.synthesizer) && a.participants.length === b.participants.length &&
    a.participants.every((p, i) => sameModel(p, b.participants[i]) &&
      (p.roleHint?.trim() ?? "") === (b.participants[i].roleHint?.trim() ?? ""));
}

export function resolveMention<T extends { name: string }>(text: string, groups: T[]) {
  const tag = mention(text);
  const group = tag && groups.find(g => g.name.toLowerCase() === tag.name);
  return tag && group ? { group, topic: tag.topic } : null;
}

export function topicAfterPick(text: string, groups: { name: string }[]) {
  const partial = /^[@＠]([\p{L}\p{N}\p{M}_-]*)$/u.exec(text);
  if (partial && groups.some(g => g.name.toLowerCase().startsWith(partial[1].toLowerCase()))) return "";
  return resolveMention(text, groups)?.topic ?? text;
}
