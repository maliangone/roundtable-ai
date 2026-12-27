import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Plus,
  Power,
  Search,
  Settings,
  Trash2, MoreHorizontal, Download, Pencil, Pin, PinOff, X,
  XCircle,
  MessageSquareText,
  BookOpen,
  Sun,
  Moon,
  Monitor,
} from "lucide-react";
import type { DebateStatus, DebateSummary, DiscoveryResult, ProjectSummary, Provider } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useTheme, type ThemeMode } from "../theme.tsx";

interface SidebarProps {
  debates: DebateSummary[];
  projects: ProjectSummary[];
  activeProjectId: string | null;
  activeId: string | null;
  discovery: DiscoveryResult | null;
  providers: Provider[];
  onSelectProject: (id: string | null) => void;
  onCreateProject: (name: string) => Promise<void>;
  onOpenProjectKb: (projectId: string) => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => Promise<void>;
  onEditHistory: (id: string, patch: Partial<Pick<DebateSummary, "title" | "pinned">>) => Promise<void>;
  onOpenSettings: (tab?: "discussion" | "subscriptions" | "api" | "search") => void;
  onShutdown: () => Promise<void>;
}

function StatusBadge({ status }: { status: DebateStatus }) {
  const { tr } = useI18n();
  switch (status) {
    case "waiting_user":
      return <span className="rounded-full bg-sky-50 px-1.5 py-0.5 text-[10px] text-sky-800">{tr("已暂停", "Paused")}</span>;
    case "consensus":
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
          <CheckCircle2 className="h-3 w-3" />
          {tr("共识", "Consensus")}
        </span>
      );
    case "running":
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700">
          <Loader2 className="h-3 w-3 animate-spin" />
          {tr("进行中", "Running")}
        </span>
      );
    case "deadlock":
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
          <AlertTriangle className="h-3 w-3" />
          {tr("有分歧", "Dispute")}
        </span>
      );
    case "error":
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-medium text-rose-700">
          <XCircle className="h-3 w-3" />
          {tr("出错", "Error")}
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center rounded-full bg-stone-100 px-1.5 py-0.5 text-[10px] font-medium text-stone-600">
          {tr("已取消", "Cancelled")}
        </span>
      );
  }
}

export function Sidebar({
  debates,
  projects,
  activeProjectId,
  activeId,
  discovery,
  providers,
  onSelectProject,
  onCreateProject,
  onOpenProjectKb,
  onSelect,
  onNew,
  onDelete,
  onEditHistory,
  onOpenSettings,
  onShutdown,
}: SidebarProps) {
  const { locale, setLocale, tr } = useI18n();
  const { theme, setTheme } = useTheme();
  const [creatingProj, setCreatingProj] = useState(false);
  const [newProjName, setNewProjName] = useState("");
  const [managing, setManaging] = useState<string | null>(null);
  const target = debates.find(d => d.id === managing);
  const [searchTerm, setSearchTerm] = useState("");
  const [confirmShutdown, setConfirmShutdown] = useState(false);

  const normalizedQuery = searchTerm.trim().toLowerCase();
  const filteredDebates = normalizedQuery
    ? debates.filter(
        (d) =>
          d.title.toLowerCase().includes(normalizedQuery) ||
          d.participants.some(
            (p) =>
              p.displayName.toLowerCase().includes(normalizedQuery) ||
              p.model.toLowerCase().includes(normalizedQuery)
          )
      )
    : debates;

  const readySubs = discovery?.subscriptions.filter((s) => s.available) ?? [];
  const apiCount = providers.filter((p) => p.kind === "api" && p.enabled).length;
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  async function submitNewProject() {
    if (!newProjName.trim()) return;
    await onCreateProject(newProjName.trim());
    setNewProjName("");
    setCreatingProj(false);
  }

  return (
    <aside className="flex h-full w-[264px] shrink-0 flex-col border-r border-[#e8e5de] bg-[#fbfaf7]">
      <div className="border-b border-stone-100 px-3.5 py-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-stone-900 text-white shadow-sm">
              <MessageSquareText className="h-4 w-4" />
            </div>
            <h1 className="truncate text-sm font-semibold tracking-tight text-stone-900">
              Roundtable AI
            </h1>
          </div>
          <div
            className="inline-flex shrink-0 items-center rounded-lg border border-stone-200 bg-stone-100/80 p-0.5 text-[10px] font-semibold"
            role="group"
            aria-label="Language"
          >
            <button
              type="button"
              onClick={() => setLocale("zh")}
              className={`rounded-md px-1.5 py-0.5 transition cursor-pointer ${
                locale === "zh"
                  ? "bg-white text-stone-900 shadow-xs"
                  : "text-stone-500 hover:text-stone-800"
              }`}
            >
              中
            </button>
            <button
              type="button"
              onClick={() => setLocale("en")}
              className={`rounded-md px-1.5 py-0.5 transition cursor-pointer ${
                locale === "en"
                  ? "bg-white text-stone-900 shadow-xs"
                  : "text-stone-500 hover:text-stone-800"
              }`}
            >
              EN
            </button>
          </div>
        </div>
        <button
          onClick={onNew}
          className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg bg-stone-900 px-3 py-2 text-xs font-medium text-white transition hover:bg-stone-800 active:scale-[0.99] cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          {tr("新讨论", "New Debate")}
        </button>
      </div>

      {/* Compact Project Switcher */}
      <div className="border-b border-stone-100 bg-stone-50/60 px-3 py-2 space-y-1.5">
        <div className="flex items-center gap-1.5">
          <select
            value={activeProjectId ?? ""}
            onChange={(e) => onSelectProject(e.target.value || null)}
            className="min-w-0 flex-1 rounded-lg border border-stone-200 bg-white px-2 py-1 text-xs text-stone-800 focus:border-stone-400 focus:outline-none"
          >
            <option value="">{tr("全部项目", "All Projects")}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.debateCount})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setCreatingProj((v) => !v)}
            title={tr("新建项目", "New project")}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-stone-200 bg-white text-stone-600 hover:bg-stone-100 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          {activeProject && (
            <button
              type="button"
              onClick={() => onOpenProjectKb(activeProject.id)}
              title={tr("项目知识库", "Project knowledge base")}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50/80 text-emerald-700 hover:bg-emerald-100 cursor-pointer"
            >
              <BookOpen className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {creatingProj && (
          <div className="flex gap-1.5">
            <input
              value={newProjName}
              onChange={(e) => setNewProjName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submitNewProject();
              }}
              placeholder={tr("项目名…", "Project name…")}
              autoFocus
              className="min-w-0 flex-1 rounded-md border border-stone-200 bg-white px-2 py-1 text-xs focus:border-stone-400 focus:outline-none"
            />
            <button
              onClick={() => void submitNewProject()}
              className="shrink-0 rounded-md bg-stone-900 px-2.5 py-1 text-xs font-medium text-white cursor-pointer"
            >
              {tr("建", "Add")}
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-2">
        <div className="mb-1.5 px-1">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" />
            <input
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder={tr("搜索…", "Search…")}
              className="w-full rounded-md border border-stone-200 bg-stone-50/70 py-1 pl-7 pr-2 text-xs text-stone-800 placeholder:text-stone-400 focus:border-stone-400 focus:bg-white focus:outline-none"
            />
          </div>
        </div>
        {filteredDebates.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-stone-400">
            {normalizedQuery ? tr("无匹配记录", "No matches") : tr("暂无讨论", "No debates yet")}
          </div>
        ) : (
          <div className="space-y-1">
            {filteredDebates.map((d) => {
              const active = d.id === activeId;
              return (
                <div
                  key={d.id}
                  className={`flex items-center rounded-lg border transition ${
                    active ? "border-stone-300 bg-stone-100/90" : "border-transparent hover:border-stone-200 hover:bg-stone-50"
                  }`}
                >
                  <button type="button" onClick={() => onSelect(d.id)} aria-current={active ? "page" : undefined}
                    className="min-w-0 flex-1 cursor-pointer py-2 pl-2.5 text-left">
                    <span className="line-clamp-2 break-words text-[12.5px] font-medium leading-snug text-stone-800">
                      {d.pinned && <Pin aria-label={tr("已置顶", "Pinned")} className="mr-1 inline size-3 text-emerald-700"/>}
                      {d.title}
                    </span>
                    <span className="mt-1.5 flex items-center justify-between gap-2">
                      <StatusBadge status={d.status} />
                      <span className="text-[10px] text-stone-400 tabular-nums">
                        {d.participantCount}M · R{Math.max(d.currentRound, 1)}
                      </span>
                    </span>
                  </button>
                  <button type="button" aria-haspopup="dialog" aria-label={tr("管理讨论", "Manage discussion") + " · " + d.title}
                    onClick={() => setManaging(d.id)}
                    className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-lg text-stone-500 hover:bg-stone-200">
                    <MoreHorizontal className="size-5"/>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="border-t border-stone-200 bg-stone-50/70 p-2.5 space-y-2">
        {(readySubs.length > 0 || discovery?.magpie.detected || apiCount > 0) && (
          <div className="flex flex-wrap gap-1">
            {readySubs.map((sub) => (
              <button
                key={sub.id}
                onClick={() => onOpenSettings("subscriptions")}
                className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50/80 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 hover:bg-emerald-100 cursor-pointer"
                title={sub.authDetail}
              >
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                {sub.name.replace(/\s*\(本机订阅\)/, "")}
              </button>
            ))}
            {discovery?.magpie.detected && (
              <button
                onClick={() => onOpenSettings("subscriptions")}
                className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-800 cursor-pointer"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" />
                Magpie
              </button>
            )}
            {apiCount > 0 && (
              <button
                onClick={() => onOpenSettings("api")}
                className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-stone-700 cursor-pointer"
              >
                API ({apiCount})
              </button>
            )}
          </div>
        )}

        <div className="flex items-center gap-0.5 rounded-lg border border-stone-200 bg-stone-100/80 p-0.5 text-[10px] font-medium">
          {(
            [
              { value: "light" as ThemeMode, label: tr("浅色", "Light"), icon: Sun },
              { value: "system" as ThemeMode, label: tr("系统", "Auto"), icon: Monitor },
              { value: "dark" as ThemeMode, label: tr("深色", "Dark"), icon: Moon },
            ] as const
          ).map(({ value, label, icon: Icon }) => {
            const active = theme === value;
            return (
              <button
                key={value}
                type="button"
                onClick={() => setTheme(value)}
                title={label}
                className={`flex flex-1 items-center justify-center gap-1 rounded-md px-1.5 py-1 transition cursor-pointer ${
                  active
                    ? "bg-white text-stone-900 shadow-xs"
                    : "text-stone-500 hover:text-stone-800"
                }`}
              >
                <Icon className="h-3 w-3 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => onOpenSettings("discussion")}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700 transition hover:bg-stone-100 cursor-pointer"
          >
            <Settings className="h-3.5 w-3.5" />
            {tr("设置", "Settings")}
          </button>
          <button
            onClick={async () => {
              if (!confirmShutdown) {
                setConfirmShutdown(true);
                setTimeout(() => setConfirmShutdown(false), 3500);
                return;
              }
              await onShutdown();
            }}
            title={
              confirmShutdown
                ? tr("再次点击确认关闭本地服务", "Click again to stop server")
                : tr("关闭本地服务", "Stop local server")
            }
            className={`inline-flex shrink-0 items-center justify-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition cursor-pointer ${
              confirmShutdown
                ? "border-rose-300 bg-rose-600 text-white hover:bg-rose-700"
                : "border-stone-200 bg-white text-stone-500 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200"
            }`}
          >
            <Power className="h-3.5 w-3.5" />
            {confirmShutdown ? tr("确认", "Confirm") : tr("退出", "Quit")}
          </button>
        </div>
      </div>
      {target && <HistoryActions key={target.id} debate={target} onClose={() => setManaging(null)}
        onEditHistory={onEditHistory} onDelete={onDelete}/>}
    </aside>
  );
}

function HistoryActions({ debate, onClose, onEditHistory, onDelete }: Pick<SidebarProps, "onEditHistory" | "onDelete"> & {
  debate: DebateSummary;
  onClose: () => void;
}) {
  const { tr } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<"menu" | "rename" | "delete">("menu");
  const [title, setTitle] = useState(debate.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  async function save(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }
  const row = "flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-lg px-3 text-sm hover:bg-stone-100";
  const pinLabel = debate.pinned ? tr("取消置顶", "Unpin") : tr("置顶", "Pin");
  const action = mode === "delete" ? tr("确认删除", "Confirm deletion") : tr("保存", "Save");
  return <dialog ref={dialog} aria-labelledby="history-heading"
    className="m-auto w-[min(92vw,23rem)] rounded-2xl bg-white p-4 text-stone-900 shadow-xl backdrop:bg-black/40"
    onKeyDown={e => e.stopPropagation()}
    onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <div className="mb-2 flex items-center justify-between gap-2">
      <h2 id="history-heading" className="line-clamp-2 break-words text-sm font-semibold">
        {mode === "rename" ? tr("重命名讨论", "Rename discussion") : debate.title}
      </h2>
      <button type="button" className="grid size-10 shrink-0 cursor-pointer place-items-center rounded-full hover:bg-stone-100"
        aria-label={tr("关闭", "Close")} disabled={busy} onClick={onClose}><X size={18}/></button>
    </div>
    <fieldset disabled={busy} className="min-w-0 disabled:opacity-60">
      {mode === "menu" ? <>
        <button className={row} onClick={() => { setError(""); setMode("rename"); }}>
          <Pencil size={17}/>{tr("重命名", "Rename")}
        </button>
        <button className={row} onClick={() => save(() => onEditHistory(debate.id, { pinned: !debate.pinned }))}>
          {debate.pinned ? <PinOff size={17}/> : <Pin size={17}/>}{pinLabel}
        </button>
        <a className={row} href={`/api/debates/${encodeURIComponent(debate.id)}/export`} onClick={onClose}>
          <Download size={17}/>{tr("导出 Markdown", "Export Markdown")}
        </a>
        <button className={row + " text-rose-700"} onClick={() => { setError(""); setMode("delete"); }}>
          <Trash2 size={17}/>{tr("删除", "Delete")}
        </button>
      </> : <form onSubmit={e => {
        e.preventDefault();
        if (mode === "delete") void save(() => onDelete(debate.id));
        else if (title.trim()) void save(() => onEditHistory(debate.id, { title: title.trim() }));
      }}>
        {mode === "rename" ? <input autoFocus aria-label={tr("讨论标题", "Discussion title")} maxLength={120}
          className="w-full rounded-lg border border-stone-300 bg-white p-2" value={title}
          onFocus={e => e.target.select()} onChange={e => setTitle(e.target.value)}/> :
          <p className="text-sm leading-relaxed text-stone-600">
            {debate.status === "running" && tr("这会停止正在进行的讨论。", "This stops the running discussion. ")}
            {tr("将永久删除这场讨论的发言、总结和审计记录，无法恢复。", "All turns, summaries and audit records for this discussion will be permanently deleted.")}
          </p>}
        <div className="mt-5 flex justify-end gap-2 text-sm">
          <button type="button" className="min-h-11 cursor-pointer px-4" onClick={onClose}>{tr("取消", "Cancel")}</button>
          <button type="submit" disabled={mode === "rename" && !title.trim()}
            className={`min-h-11 cursor-pointer rounded-lg px-4 text-white disabled:opacity-40 ${mode === "delete" ? "bg-rose-700" : "bg-stone-900"}`}>
            {action}
          </button>
        </div>
      </form>}
    </fieldset>
    {error && <p role="alert" className="mt-2 text-xs text-rose-700">{error}</p>}
  </dialog>;
}
