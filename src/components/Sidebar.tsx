import { useState } from "react";
import {
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Plus,
  Power,
  Search,
  Settings,
  Trash2,
  XCircle,
  MessageSquareText,
  FolderKanban,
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
  onDelete: (id: string) => void;
  onOpenSettings: (tab?: "subscriptions" | "api" | "search") => void;
  onShutdown: () => Promise<void>;
}

function StatusBadge({ status }: { status: DebateStatus }) {
  const { tr } = useI18n();
  switch (status) {
    case "consensus":
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700">
          <CheckCircle2 className="h-3 w-3" />
          {tr("已达共识", "Consensus")}
        </span>
      );
    case "running":
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-blue-700">
          <Loader2 className="h-3 w-3 animate-spin" />
          {tr("辩论中", "Running")}
        </span>
      );
    case "deadlock":
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700">
          <AlertTriangle className="h-3 w-3" />
          {tr("存在分歧", "Disagreement")}
        </span>
      );
    case "error":
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-1.5 py-0.5 text-[11px] font-medium text-rose-700">
          <XCircle className="h-3 w-3" />
          {tr("出错", "Error")}
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center rounded-full bg-stone-100 px-1.5 py-0.5 text-[11px] font-medium text-stone-600">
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
  onOpenSettings,
  onShutdown,
}: SidebarProps) {
  const { locale, setLocale, tr } = useI18n();
  const { theme, setTheme } = useTheme();
  const [creatingProj, setCreatingProj] = useState(false);
  const [newProjName, setNewProjName] = useState("");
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
    <aside className="flex h-full w-[280px] shrink-0 flex-col border-r border-[#e8e5de] bg-[#fbfaf7]">
      <div className="border-b border-stone-100 px-4 py-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-stone-900 text-white shadow-sm">
              <MessageSquareText className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold tracking-tight text-stone-900">AI Forum</h1>
              <p className="truncate text-[11px] text-stone-500">
                {tr("多模型圆桌辩论与共识", "Multi-Model Debate & Consensus")}
              </p>
            </div>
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
          className="mt-3.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-stone-900 px-3 py-2 text-sm font-medium text-white transition hover:bg-stone-800 active:scale-[0.99] cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          {tr("发起新讨论", "New Debate")}
        </button>
      </div>

      {/* Project Switcher */}
      <div className="border-b border-stone-100 bg-stone-50/60 px-3 py-2.5 space-y-2">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-stone-500">
            <FolderKanban className="h-3.5 w-3.5" />
            {tr("所属项目", "Project")}
          </span>
          <button
            onClick={() => setCreatingProj((v) => !v)}
            className="text-[11px] font-medium text-blue-600 hover:text-blue-700 cursor-pointer"
          >
            {creatingProj ? tr("取消", "Cancel") : tr("+ 新建", "+ New")}
          </button>
        </div>

        {creatingProj && (
          <div className="flex gap-1.5">
            <input
              value={newProjName}
              onChange={(e) => setNewProjName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submitNewProject();
              }}
              placeholder={tr("输入项目名…", "Project name…")}
              autoFocus
              className="min-w-0 flex-1 rounded-md border border-stone-200 bg-white px-2 py-1 text-xs focus:border-stone-400 focus:outline-none"
            />
            <button
              onClick={() => void submitNewProject()}
              className="shrink-0 rounded-md bg-stone-900 px-2.5 py-1 text-xs font-medium text-white cursor-pointer"
            >
              {tr("创建", "Create")}
            </button>
          </div>
        )}

        <select
          value={activeProjectId ?? ""}
          onChange={(e) => onSelectProject(e.target.value || null)}
          className="w-full rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs text-stone-800 focus:border-stone-400 focus:outline-none"
        >
          <option value="">{tr("全部讨论（不筛选项目）", "All Debates (No Filter)")}</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({p.debateCount})
            </option>
          ))}
        </select>

        {activeProject && (
          <button
            onClick={() => onOpenProjectKb(activeProject.id)}
            className="flex w-full items-center justify-between rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-stone-700 hover:bg-stone-100 cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5">
              <BookOpen className="h-3.5 w-3.5 text-emerald-600" />
              {tr("项目知识库", "Knowledge Base")}
            </span>
            <span className="text-[10px] text-stone-500">
              {tr(
                `${activeProject.activeDecisionCount} 共识 · ${activeProject.evidenceCount} 证据 · ${activeProject.noteCount} 关注卡`,
                `${activeProject.activeDecisionCount}D · ${activeProject.evidenceCount}E · ${activeProject.noteCount}N`
              )}
            </span>
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-2">
        <div className="mb-1.5 px-1">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" />
            <input
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder={tr("筛选标题或模型…", "Filter by title or model…")}
              className="w-full rounded-md border border-stone-200 bg-stone-50/70 py-1 pl-7 pr-2 text-xs text-stone-800 placeholder:text-stone-400 focus:border-stone-400 focus:bg-white focus:outline-none"
            />
          </div>
        </div>
        <div className="px-2 pb-1.5 pt-1 text-[11px] font-medium tracking-wider text-stone-400">
          {activeProject
            ? tr(`${activeProject.name} 的讨论`, `${activeProject.name} Debates`)
            : tr("历史讨论", "History")}{" "}
          ({filteredDebates.length})
        </div>
        {filteredDebates.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-stone-400">
            {normalizedQuery ? (
              tr("没有匹配的讨论记录", "No matching debates")
            ) : (
              <>
                {tr("还没有讨论记录", "No debates yet")}
                <br />
                {tr("点击上方按钮发起第一场圆桌", "Click above to start your first roundtable")}
              </>
            )}
          </div>
        ) : (
          <div className="space-y-1">
            {filteredDebates.map((d) => {
              const active = d.id === activeId;
              return (
                <div
                  key={d.id}
                  onClick={() => onSelect(d.id)}
                  className={`group relative cursor-pointer rounded-lg border px-3 py-2.5 transition ${
                    active
                      ? "border-stone-300 bg-stone-100/90"
                      : "border-transparent hover:border-stone-200 hover:bg-stone-50"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="line-clamp-2 text-[13px] font-medium leading-snug text-stone-800">
                      {d.title}
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onDelete(d.id);
                      }}
                      title={tr("删除记录", "Delete debate")}
                      className="rounded p-1 text-stone-400 opacity-0 transition hover:bg-stone-200 hover:text-rose-600 group-hover:opacity-100 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <StatusBadge status={d.status} />
                    <div className="flex items-center gap-1.5 text-[11px] text-stone-500">
                      <span>{tr(`${d.participantCount} 模型`, `${d.participantCount} models`)}</span>
                      <span>·</span>
                      <span>R{Math.max(d.currentRound, 1)}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="border-t border-stone-200 bg-stone-50/70 p-3">
        <div className="mb-2 flex flex-wrap gap-1.5">
          {readySubs.map((sub) => (
            <button
              key={sub.id}
              onClick={() => onOpenSettings("subscriptions")}
              className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50/80 px-2 py-0.5 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 cursor-pointer"
              title={sub.authDetail}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              {sub.name.replace(/\s*\(本机订阅\)/, "")}
            </button>
          ))}
          {discovery?.magpie.detected && (
            <button
              onClick={() => onOpenSettings("subscriptions")}
              className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-800 cursor-pointer"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" />
              Magpie ({discovery.magpie.modelCount})
            </button>
          )}
          {apiCount > 0 && (
            <button
              onClick={() => onOpenSettings("api")}
              className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2 py-0.5 text-[11px] font-medium text-stone-700 cursor-pointer"
            >
              API ({apiCount})
            </button>
          )}
        </div>
        <div className="mb-2 flex items-center gap-0.5 rounded-lg border border-stone-200 bg-stone-100/80 p-0.5 text-[11px] font-medium">
          {(
            [
              { value: "light" as ThemeMode, label: tr("浅色", "Light"), icon: Sun },
              { value: "system" as ThemeMode, label: tr("系统", "System"), icon: Monitor },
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
            onClick={() => onOpenSettings("subscriptions")}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700 transition hover:bg-stone-100 cursor-pointer"
          >
            <Settings className="h-3.5 w-3.5" />
            {tr("模型与搜索配置", "Models & Search")}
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
                ? tr("再次点击确认关闭本地服务", "Click again to stop local server")
                : tr("关闭本地服务", "Stop local server")
            }
            className={`inline-flex shrink-0 items-center justify-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition cursor-pointer ${
              confirmShutdown
                ? "border-rose-300 bg-rose-600 text-white hover:bg-rose-700"
                : "border-stone-200 bg-white text-stone-500 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200"
            }`}
          >
            <Power className="h-3.5 w-3.5" />
            {confirmShutdown ? tr("确认关闭", "Confirm") : tr("退出", "Quit")}
          </button>
        </div>
      </div>
    </aside>
  );
}
