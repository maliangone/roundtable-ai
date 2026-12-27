import { ProjectFiles } from "./MarkdownActions.tsx";
import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  History,
  Link2,
  Loader2,
  Plus,
  Trash2,
  UserCheck,
  X,
} from "lucide-react";
import {
  api,
  type DecisionStatus,
  type ProjectDetail,
  type ProjectModelNote,
  type Provider,
} from "../api.ts";
import { useI18n } from "../i18n.tsx";

interface ProjectMemoryModalProps {
  projectId: string;
  providers: Provider[];
  onClose: () => void;
  onChanged: () => Promise<void>;
  onDeleted?: (projectId: string) => Promise<void>;
}

function DecisionBadge({ status }: { status: DecisionStatus }) {
  const { tr } = useI18n();
  if (status === "active") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
        <CheckCircle2 className="h-3 w-3" />
        {tr("生效中", "Active")}
      </span>
    );
  }
  if (status === "open_dispute") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
        <AlertTriangle className="h-3 w-3" />
        {tr("悬而未决", "Open Dispute")}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-500">
      <History className="h-3 w-3" />
      {tr("已推翻", "Superseded")}
    </span>
  );
}

export function ProjectMemoryModal({
  projectId,
  providers,
  onClose,
  onChanged,
  onDeleted,
}: ProjectMemoryModalProps) {
  const { tr } = useI18n();
  const [tab, setTab] = useState<"decisions" | "evidence" | "notes" | "files">("decisions");
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [editingMeta, setEditingMeta] = useState(false);
  const [metaName, setMetaName] = useState("");
  const [metaDesc, setMetaDesc] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Add decision form
  const [dTitle, setDTitle] = useState("");
  const [dBody, setDBody] = useState("");
  const [dRationale, setDRationale] = useState("");
  const [dStatus, setDStatus] = useState<DecisionStatus>("active");

  // Add evidence form
  const [eUrl, setEUrl] = useState("");
  const [eTitle, setETitle] = useState("");
  const [eSnippet, setESnippet] = useState("");

  // Add/edit model note form
  const [selectedProviderId, setSelectedProviderId] = useState(providers[0]?.id ?? "");
  const [noteModel, setNoteModel] = useState(providers[0]?.defaultModel ?? "");
  const [noteRoleFocus, setNoteRoleFocus] = useState("");
  const [noteWatchlistText, setNoteWatchlistText] = useState("");

  const loadDetail = useCallback(async () => {
    setLoading(true);
    try {
      const { project } = await api.getProject(projectId);
      setDetail(project);
      setMetaName(project.name);
      setMetaDesc(project.description);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  async function handleAddDecision() {
    if (!dTitle.trim() || !dBody.trim()) return;
    await api.createDecision(projectId, {
      title: dTitle.trim(),
      decision: dBody.trim(),
      rationale: dRationale.trim(),
      status: dStatus,
    });
    setDTitle("");
    setDBody("");
    setDRationale("");
    setMsg(tr("已新增共享共识条目", "Added shared decision"));
    await Promise.all([loadDetail(), onChanged()]);
  }

  async function handleAddEvidence() {
    if (!eUrl.trim()) return;
    try {
      await api.addEvidence(projectId, {
        url: eUrl.trim(),
        title: eTitle.trim(),
        snippet: eSnippet.trim(),
        foundBy: tr("手动添加", "Manual"),
      });
      setEUrl("");
      setETitle("");
      setESnippet("");
      setMsg(tr("已加入共享证据池（按 URL 自动去重）", "Added to shared evidence pool (deduplicated by URL)"));
      await Promise.all([loadDetail(), onChanged()]);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleSaveNote() {
    const prov = providers.find((p) => p.id === selectedProviderId);
    if (!prov || !noteModel.trim()) return;
    const watchlist = noteWatchlistText
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 5);
    await api.saveModelNote(projectId, {
      providerId: prov.id,
      model: noteModel.trim(),
      displayName: prov.name.replace(/\s*\(本机订阅\)/, ""),
      roleFocus: noteRoleFocus.trim(),
      watchlist,
    });
    setMsg(tr("已保存/覆写该模型的角色与关注卡（上限 5 条）", "Saved model watchlist (max 5 items)"));
    await Promise.all([loadDetail(), onChanged()]);
  }

  function editExistingNote(n: ProjectModelNote) {
    setSelectedProviderId(n.providerId);
    setNoteModel(n.model);
    setNoteRoleFocus(n.roleFocus);
    setNoteWatchlistText(n.watchlist.join("\n"));
  }

  return (
    <div className="settings-overlay fixed inset-0 z-50 flex items-center justify-center bg-stone-900/40 sm:p-4 backdrop-blur-[2px]">
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-6 py-4">
          <div className="min-w-0 flex-1">
            {editingMeta ? (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={metaName}
                  onChange={(e) => setMetaName(e.target.value)}
                  className="rounded-lg border border-stone-300 px-2.5 py-1 text-sm font-semibold text-stone-900"
                  placeholder="项目名称"
                />
                <input
                  value={metaDesc}
                  onChange={(e) => setMetaDesc(e.target.value)}
                  className="min-w-[200px] flex-1 rounded-lg border border-stone-200 px-2.5 py-1 text-xs text-stone-700"
                  placeholder="项目简介（可选）"
                />
                <button
                  onClick={async () => {
                    if (!metaName.trim()) return;
                    await api.updateProject(projectId, { name: metaName.trim(), description: metaDesc.trim() });
                    setEditingMeta(false);
                    setMsg("已更新项目信息");
                    await Promise.all([loadDetail(), onChanged()]);
                  }}
                  className="rounded-lg bg-stone-900 px-2.5 py-1 text-xs font-medium text-white cursor-pointer"
                >
                  保存
                </button>
                <button
                  onClick={() => setEditingMeta(false)}
                  className="rounded-lg px-2 py-1 text-xs text-stone-500 hover:bg-stone-100 cursor-pointer"
                >
                  取消
                </button>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold text-stone-900">
                    {detail?.name ?? tr("项目知识库", "Project Knowledge Base")}
                  </h2>
                  <button
                    onClick={() => setEditingMeta(true)}
                    className="rounded px-1.5 py-0.5 text-[11px] text-stone-500 hover:bg-stone-100 hover:text-stone-800 cursor-pointer"
                  >
                    {tr("重命名 / 简介", "Rename")}
                  </button>
                </div>
                <p className="text-xs text-stone-500">
                  {detail?.description
                    ? `${detail.description} · `
                    : ""}
                  {tr(
                    "项目文件、证据与共识 · 每个模型最多 5 条关注点",
                    "Files, evidence and decisions · Up to 5 watch items per model"
                  )}
                </p>
              </>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              onClick={async () => {
                if (!confirmDelete) {
                  setConfirmDelete(true);
                  setTimeout(() => setConfirmDelete(false), 3500);
                  return;
                }
                await api.deleteProject(projectId);
                if (onDeleted) await onDeleted(projectId);
                else await onChanged();
                onClose();
              }}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium cursor-pointer ${
                confirmDelete
                  ? "border-rose-300 bg-rose-600 text-white"
                  : "border-stone-200 text-stone-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
              }`}
              title={tr("删除项目（原有讨论会保留为未归属）", "Delete project (debates stay unassigned)")}
            >
              <Trash2 className="h-3.5 w-3.5" />
              {confirmDelete ? tr("确认删除", "Confirm") : tr("删除项目", "Delete")}
            </button>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700 cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1 border-b border-stone-200 bg-stone-50 px-2 pt-2 sm:flex sm:flex-wrap">
          <button onClick={() => setTab("files")} className={`rounded-t-lg px-3 py-2 text-xs font-medium cursor-pointer ${tab === "files" ? "bg-white text-emerald-800" : "text-stone-500"}`}>
            {tr("Markdown 文件", "Markdown files")}
          </button>
          <button
            onClick={() => setTab("decisions")}
            className={`inline-flex items-center gap-1.5 rounded-t-lg px-4 py-2 text-xs font-medium cursor-pointer ${
              tab === "decisions"
                ? "border border-b-white border-stone-200 bg-white text-stone-900 -mb-px"
                : "text-stone-500 hover:text-stone-800"
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" />
            {tr("共享共识账本", "Consensus Ledger")} ({detail?.decisions.length ?? 0})
          </button>
          <button
            onClick={() => setTab("evidence")}
            className={`inline-flex items-center gap-1.5 rounded-t-lg px-4 py-2 text-xs font-medium cursor-pointer ${
              tab === "evidence"
                ? "border border-b-white border-stone-200 bg-white text-stone-900 -mb-px"
                : "text-stone-500 hover:text-stone-800"
            }`}
          >
            <Link2 className="h-3.5 w-3.5" />
            {tr("共享证据池", "Evidence Pool")} ({detail?.evidence.length ?? 0})
          </button>
          <button
            onClick={() => setTab("notes")}
            className={`inline-flex items-center gap-1.5 rounded-t-lg px-4 py-2 text-xs font-medium cursor-pointer ${
              tab === "notes"
                ? "border border-b-white border-stone-200 bg-white text-stone-900 -mb-px"
                : "text-stone-500 hover:text-stone-800"
            }`}
          >
            <UserCheck className="h-3.5 w-3.5" />
            {tr("模型角色与关注卡", "Model Watchlists")} ({detail?.notes.length ?? 0})
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          {msg && (
            <div className="mb-4 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800">
              {msg}
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center py-12 text-xs text-stone-400">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              {tr("加载项目知识库…", "Loading knowledge base…")}
            </div>
          ) : tab === "files" && detail ? <ProjectFiles key={detail.id} project={detail}/> : tab === "decisions" ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5 space-y-2">
                <div className="text-xs font-semibold text-stone-700">
                  {tr("手动新增共识/结论", "Add Decision")}
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <input
                    value={dTitle}
                    onChange={(e) => setDTitle(e.target.value)}
                    placeholder={tr("结论标题（如：本地向量库选型）", "Title (e.g., Local Vector DB Choice)")}
                    className="sm:col-span-2 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs"
                  />
                  <select
                    value={dStatus}
                    onChange={(e) => setDStatus(e.target.value as DecisionStatus)}
                    className="rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="active">{tr("生效中", "Active")}</option>
                    <option value="open_dispute">{tr("悬而未决", "Open Dispute")}</option>
                    <option value="superseded">{tr("已推翻", "Superseded")}</option>
                  </select>
                </div>
                <textarea
                  value={dBody}
                  onChange={(e) => setDBody(e.target.value)}
                  rows={2}
                  placeholder={tr("明确结论…", "Decision summary…")}
                  className="w-full rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs"
                />
                <div className="flex items-center gap-2">
                  <input
                    value={dRationale}
                    onChange={(e) => setDRationale(e.target.value)}
                    placeholder={tr("核心依据（可选）", "Rationale (optional)")}
                    className="flex-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs"
                  />
                  <button
                    onClick={handleAddDecision}
                    disabled={!dTitle.trim() || !dBody.trim()}
                    className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-800 disabled:opacity-40 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {tr("写入账本", "Add")}
                  </button>
                </div>
              </div>

              {detail?.decisions.length === 0 ? (
                <div className="rounded-xl border border-dashed border-stone-200 p-8 text-center text-xs text-stone-400">
                  {tr(
                    "暂无共识结论。在此项目下完成一场讨论后，综合官会自动提炼并写入这里。",
                    "No decisions yet. Completed debates in this project will automatically record key decisions here."
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {detail?.decisions.map((d) => (
                    <div
                      key={d.id}
                      className={`rounded-xl border p-3.5 ${
                        d.status === "superseded"
                          ? "border-stone-200 bg-stone-50/70 opacity-75"
                          : "border-stone-200 bg-white"
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`text-sm font-semibold ${
                              d.status === "superseded" ? "line-through text-stone-500" : "text-stone-900"
                            }`}
                          >
                            {d.title}
                          </span>
                          <DecisionBadge status={d.status} />
                        </div>
                        <div className="flex items-center gap-1.5">
                          <select
                            value={d.status}
                            onChange={async (e) => {
                              await api.updateDecision(projectId, d.id, {
                                status: e.target.value as DecisionStatus,
                              });
                              await Promise.all([loadDetail(), onChanged()]);
                            }}
                            className="rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[11px]"
                          >
                            <option value="active">{tr("生效中", "Active")}</option>
                            <option value="open_dispute">{tr("悬而未决", "Open Dispute")}</option>
                            <option value="superseded">{tr("已推翻", "Superseded")}</option>
                          </select>
                          <button
                            onClick={async () => {
                              await api.deleteDecision(projectId, d.id);
                              await Promise.all([loadDetail(), onChanged()]);
                            }}
                            className="rounded p-1 text-stone-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-stone-700">{d.decision}</p>
                      {d.rationale && (
                        <p className="mt-1 text-[11px] text-stone-500">
                          {tr("依据：", "Rationale: ")}
                          {d.rationale}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : tab === "evidence" ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5 space-y-2">
                <div className="text-xs font-semibold text-stone-700">
                  {tr(
                    "添加共享证据（自动按 URL 去重，所有模型共用一份）",
                    "Add Shared Evidence (deduplicated by URL)"
                  )}
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    value={eUrl}
                    onChange={(e) => setEUrl(e.target.value)}
                    placeholder="https://..."
                    className="rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                  <input
                    value={eTitle}
                    onChange={(e) => setETitle(e.target.value)}
                    placeholder={tr("标题（可选）", "Title (optional)")}
                    className="rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <input
                    value={eSnippet}
                    onChange={(e) => setESnippet(e.target.value)}
                    placeholder={tr("摘要或备注（可选）", "Snippet or note (optional)")}
                    className="flex-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs"
                  />
                  <button
                    onClick={handleAddEvidence}
                    disabled={!eUrl.trim()}
                    className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-800 disabled:opacity-40 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {tr("加入证据池", "Add")}
                  </button>
                </div>
              </div>

              {detail?.evidence.length === 0 ? (
                <div className="rounded-xl border border-dashed border-stone-200 p-8 text-center text-xs text-stone-400">
                  {tr(
                    "暂无去重证据。模型在讨论中联网查到的来源会自动汇总到这里，仅存一份。",
                    "No evidence URLs yet. Citations discovered during debates are deduplicated here."
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  {detail?.evidence.map((ev) => (
                    <div
                      key={ev.id}
                      className="flex items-start justify-between gap-3 rounded-xl border border-stone-200 bg-white px-3.5 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <a
                          href={ev.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
                        >
                          <ExternalLink className="h-3 w-3 shrink-0" />
                          <span className="truncate">{ev.title || ev.url}</span>
                        </a>
                        <div className="mt-0.5 truncate font-mono text-[10px] text-stone-400">
                          {ev.url}
                        </div>
                        {ev.snippet && (
                          <div className="mt-1 line-clamp-2 text-[11px] text-stone-600">{ev.snippet}</div>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {ev.foundBy && (
                          <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] text-stone-600">
                            {ev.foundBy}
                          </span>
                        )}
                        <button
                          onClick={async () => {
                            await api.deleteEvidence(projectId, ev.id);
                            await Promise.all([loadDetail(), onChanged()]);
                          }}
                          className="rounded p-1 text-stone-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl border border-amber-200/80 bg-amber-50/50 px-3.5 py-2.5 text-xs text-amber-900">
                {tr(
                  "每个模型只保留最多 5 条覆写制疑点/视角（不存事实副本）。新讨论结束后会自动覆写更新；若发现某个模型固执己见，可在这里直接编辑或清空。",
                  "Each model keeps up to 5 overwrite-only watchlist items (no duplicated facts). Edit or clear them anytime if a model gets stuck."
                )}
              </div>

              <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5 space-y-2.5">
                <div className="text-xs font-semibold text-stone-700">
                  {tr("创建 / 编辑模型角色关注卡", "Create / Edit Model Watchlist")}
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <select
                    value={selectedProviderId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setSelectedProviderId(id);
                      const p = providers.find((x) => x.id === id);
                      if (p) setNoteModel(p.defaultModel || p.models[0] || "");
                    }}
                    className="rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs"
                  >
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <input
                    value={noteModel}
                    onChange={(e) => setNoteModel(e.target.value)}
                    placeholder={tr("模型名（如 claude-opus-5-5）", "Model ID (e.g. claude-opus-5-5)")}
                    className="rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <input
                  value={noteRoleFocus}
                  onChange={(e) => setNoteRoleFocus(e.target.value)}
                  placeholder={tr(
                    "角色关注点（可选，如：重点盯长期维护成本与 Windows 兼容性）",
                    "Role focus (optional, e.g. watch maintenance cost & Windows support)"
                  )}
                  className="w-full rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs"
                />
                <textarea
                  value={noteWatchlistText}
                  onChange={(e) => setNoteWatchlistText(e.target.value)}
                  rows={3}
                  placeholder={tr("待盯紧的疑点清单（每行一条，最多 5 条）…", "Open doubts / checks (one per line, max 5)…")}
                  className="w-full rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs"
                />
                <div className="flex justify-end">
                  <button
                    onClick={handleSaveNote}
                    className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-800 cursor-pointer"
                  >
                    {tr("保存关注卡", "Save Watchlist")}
                  </button>
                </div>
              </div>

              {detail?.notes.length === 0 ? (
                <div className="rounded-xl border border-dashed border-stone-200 p-8 text-center text-xs text-stone-400">
                  {tr(
                    "暂无模型关注卡。模型在项目辩论的 `stance.watchlist` 中会自动更新。",
                    "No watchlists yet. Models update them via `stance.watchlist` during project debates."
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {detail?.notes.map((n) => (
                    <div key={n.id} className="rounded-xl border border-stone-200 bg-white p-3.5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-semibold text-stone-900">{n.displayName}</div>
                          <div className="font-mono text-[10px] text-stone-400">{n.model}</div>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => editExistingNote(n)}
                            className="rounded px-2 py-0.5 text-[11px] text-blue-600 hover:bg-blue-50 cursor-pointer"
                          >
                            {tr("编辑", "Edit")}
                          </button>
                          <button
                            onClick={async () => {
                              await api.deleteModelNote(projectId, n.id);
                              await Promise.all([loadDetail(), onChanged()]);
                            }}
                            className="rounded p-1 text-stone-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      {n.roleFocus && (
                        <div className="mt-2 rounded bg-stone-50 px-2 py-1 text-[11px] text-stone-700">
                          <span className="font-medium">{tr("视角：", "Lens: ")}</span>
                          {n.roleFocus}
                        </div>
                      )}
                      {n.watchlist.length > 0 ? (
                        <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-stone-700">
                          {n.watchlist.map((item, i) => (
                            <li key={i}>{item}</li>
                          ))}
                        </ul>
                      ) : (
                        <div className="mt-2 text-[11px] text-stone-400">
                          {tr("当前无待盯紧疑点", "No active watchlist items")}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
