// Group names double as a leading @mention in the topic.
export const GROUP_LIMIT = 5;
export const groupNamePattern = /^[\p{L}\p{N}\p{M}_-]{1,24}$/u;

export function mention(text: string) {
  const match = /^[@＠]([\p{L}\p{N}\p{M}_-]+)(?:\s+|[：:]\s*)/u.exec(text);
  return match && { name: match[1].toLowerCase(), topic: text.slice(match[0].length) };
}
