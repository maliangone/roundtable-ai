import { useEffect, useState } from "react";
import { Copy, Download, Folder } from "lucide-react";
import { api, type Citation, type ProjectDetail } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { markdownDocument, type ProjectFile } from "../../shared/markdown.ts";

export function MarkdownActions({ text, title, sources = [], documentText }: {
  text: string; title: string; sources?: Citation[]; documentText?: string;
}) {
  const { tr, locale } = useI18n();
  const [status, setStatus] = useState<"idle" | "ok" | "manual">("idle");
  useEffect(() => {
    if (status !== "ok") return;
    const timer = setTimeout(() => setStatus("idle"), 1800);
    return () => clearTimeout(timer);
  }, [status]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("ok");
    } catch {
      // LAN HTTP on Android may not expose the async Clipboard API.
      const el = document.createElement("textarea");
      el.value = text;
      el.style.cssText = "position:fixed;top:0;left:0;opacity:0";
      el.readOnly = true;
      document.body.appendChild(el);
      try {
        el.select();
        el.setSelectionRange(0, el.value.length);
        setStatus(document.execCommand("copy") ? "ok" : "manual");
      } catch { setStatus("manual"); }
      finally { el.remove(); }
    }
  }
  function download() {
    const body = documentText ?? markdownDocument(title, text, sources, locale === "en");
    const url = URL.createObjectURL(new Blob([body], { type: "text/markdown;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = (Array.from(title.replace(/[^\p{L}\p{N}_-]+/gu, "_")).slice(0, 85).join("") || "discussion") + ".md";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  const style = "inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 text-xs text-stone-700 hover:bg-stone-50";
  return <div className="flex flex-wrap items-center gap-2">
    <button type="button" className={style} onClick={copy}><Copy size={14}/>{status === "ok" ? tr("已复制", "Copied") : tr("复制", "Copy")}</button>
    <button type="button" className={style} onClick={download}><Download size={14}/>{tr("下载 .md", "Download .md")}</button>
    {status === "manual" && <label className="w-full text-xs">{tr("请长按选中并复制", "Select and copy manually")}
      <textarea readOnly autoFocus onFocus={e => e.target.select()} className="mt-1 block w-full rounded border p-2" value={text}/>
    </label>}
  </div>;
}

function FilePreview({ project, file }: { project: string; file: ProjectFile }) {
  const { tr } = useI18n();
  const [body, setBody] = useState("");
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    api.projectFile(project, file.id, file.note).then(r => { if (live) setBody(r.markdown); })
      .catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, [project, file]);
  if (error) return <p role="alert">{tr("文件不可用，请刷新。", "File unavailable. Refresh and retry.")}</p>;
  if (!body) return <p>{tr("加载中…", "Loading…")}</p>;
  return <div className="space-y-2 py-2">
    <MarkdownActions title={file.folder + "-" + file.title} text={body} documentText={body}/>
    <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-stone-50 p-3">{body}</pre>
  </div>;
}

export function ProjectFiles({ project }: { project: ProjectDetail }) {
  const { tr, locale } = useI18n();
  const [files, setFiles] = useState<ProjectFile[]>();
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState("");
  useEffect(() => {
    let live = true;
    api.projectFiles(project.id).then(r => { if (live) setFiles(r.files); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [project.id]);
  const folders = new Map<string, ProjectFile[]>();
  for (const file of files ?? []) {
    if (!folders.has(file.folder)) folders.set(file.folder, []);
    folders.get(file.folder)!.push(file);
  }
  const evidence = markdownDocument(project.name, tr("共享证据池", "Evidence pool"), project.evidence, locale === "en");
  return <div className="space-y-3 text-xs text-stone-700">
    <p>{tr("按模型整理已开启项目记忆的讨论。删除讨论会同时删除对应文件。", "Replies and notes from memory-enabled debates, grouped by model. Deleting a debate removes its files.")}</p>
    {project.evidence.length > 0 && <div className="flex flex-wrap items-center justify-between gap-2">
      <strong>{tr("共享证据池", "Evidence pool")}</strong>
      <MarkdownActions title={project.name + "-sources"} text={evidence} documentText={evidence}/>
    </div>}
    {failed ? <p role="alert">{tr("文件加载失败", "Failed to load files")}</p> : !files ? tr("加载中…", "Loading…") :
      !files.length && tr("暂无模型文件", "No model files yet")}
    {[...folders].map(([name, items]) => <details key={name} className="rounded-xl border border-stone-200 p-3">
      <summary className="cursor-pointer break-words py-1 font-semibold"><Folder size={16} className="mr-1 inline text-emerald-700"/>{name} ({items.length})</summary>
      {items.map(file => {
        const key = file.id + Number(file.note);
        return <div key={key} className="mt-2 border-t border-stone-100">
          <button type="button" aria-expanded={open === key} className="w-full cursor-pointer break-words py-3 text-left" onClick={() => setOpen(open === key ? "" : key)}>
            {file.note && tr("笔记 · ", "Note · ")}{file.title}.md
          </button>
          {open === key && <FilePreview project={project.id} file={file}/>}
        </div>;
      })}
    </details>)}
  </div>;
}
