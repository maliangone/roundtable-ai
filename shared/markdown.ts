export interface ProjectFile {
  id: string;
  folder: string;
  title: string;
  note: boolean;
}

export function markdownDocument(title: string, content: string, sources: { url: string; title?: string; snippet?: string }[], en = false) {
  const seen = new Set<string>();
  const lines = [`# ${title.replace(/[\r\n]+/g, " ")}`, content.trim()];
  const refs: string[] = [];
  for (const source of sources) {
    const url = source.url?.trim();
    if (!/^https?:\/\/[^\s<>]+$/i.test(url) || seen.has(url)) continue;
    seen.add(url);
    refs.push(`- ${source.title ? source.title.replace(/[\r\n]+/g, " ") + " " : ""}<${url}>` +
      (source.snippet ? "\n  " + source.snippet.replace(/[\r\n]+/g, " ") : ""));
  }
  if (refs.length) lines.push(en ? "## Sources" : "## 参考来源", refs.join("\n"));
  return lines.join("\n\n") + "\n";
}
