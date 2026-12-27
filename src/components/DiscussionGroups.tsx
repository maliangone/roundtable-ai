import { useEffect, useRef, useState } from "react";
import { Bookmark, Check, Star } from "lucide-react";
import { api, type Group } from "../api.ts";
import { GROUP_LIMIT, groupNamePattern, resolveMention, sameSetup, topicAfterPick } from "../../shared/groups.ts";
import { useI18n } from "../i18n.tsx";

type Book = Awaited<ReturnType<typeof api.getGroups>>;
type Setup = Omit<Group, "id" | "name">;

export function useDiscussionGroups(projectId: string, draft: boolean, setTopic: (text: string) => void, apply: (group: Group) => void) {
  const { tr } = useI18n();
  const [book, setBook] = useState<Book>();
  const [active, select] = useState("");
  const [problem, report] = useState("");
  const [busy, setBusy] = useState(false);
  const appliedProject = useRef<string | undefined>(undefined);
  const pendingTopic = useRef<string | null>(null);
  // Manual configuration outranks a default that has not arrived yet.
  function markManual() {
    appliedProject.current = projectId;
    pendingTopic.current = null;
  }
  const groups = book?.groups ?? [];
  const defaultId = book?.defaults.find(d => d.projectId === projectId)?.groupId;
  const current = groups.find(g => g.id === active);

  useEffect(() => {
    let live = true;
    api.getGroups().then(b => { if (live) setBook(b); }).catch(() => {
      if (live) report(tr("讨论组加载失败，可手动配置。", "Groups unavailable. Configure seats manually."));
    });
    return () => { live = false; };
  }, []);

  function choose(group: Group) {
    appliedProject.current = projectId;
    select(group.id);
    apply(group);
    report("");
  }

  useEffect(() => {
    if (!book || busy) return;
    if (pendingTopic.current !== null) {
      const match = resolveMention(pendingTopic.current, book.groups);
      pendingTopic.current = null;
      if (match) {
        choose(match.group);
        setTopic(match.topic);
        return;
      }
    }
    if (appliedProject.current === projectId) return;
    const first = appliedProject.current === undefined;
    appliedProject.current = projectId;
    const group = groups.find(g => g.id === defaultId);
    if (group && !(first && draft)) choose(group);
    else select("");
  }, [book, projectId, draft, busy]);

  async function write(next: Book, id: string) {
    if (busy) return false;
    setBusy(true);
    report("");
    try {
      const saved = await api.saveGroups(next);
      setBook(saved);
      select(id);
      return true;
    } catch (err) {
      if (err instanceof Error && err.message === "GROUP_CONFLICT") {
        const latest = await api.getGroups().catch(() => null);
        if (latest) setBook(latest);
        report(tr("另一台设备已更新讨论组，请核对后再保存。", "Groups changed on another device. Review before saving."));
      } else report(tr("保存失败，请检查配置或网络。", "Save failed. Check the settings or connection."));
      return false;
    } finally { setBusy(false); }
  }

  function editTopic(text: string) {
    pendingTopic.current = !book || busy ? text : null;
    if (!book || busy) return text;
    const match = resolveMention(text, groups);
    if (!match) return text;
    choose(match.group);
    return match.topic;
  }
  return { book, current, defaultId, projectId, problem, busy, choose, write, editTopic, report, markManual };
}

export function DiscussionGroups({ state, setup, invalid, topic, onTopic }: {
  state: ReturnType<typeof useDiscussionGroups>;
  setup: Setup;
  invalid: string;
  topic: string;
  onTopic: (text: string) => void;
}) {
  const { tr } = useI18n();
  const { book, current, projectId, defaultId, problem, busy, choose, write, report } = state;
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState(false);
  useEffect(() => { setName(current?.name ?? ""); setDeleting(false); }, [current, open]);
  if (!book) return problem ? <p role="alert" className="text-xs text-amber-800">{problem}</p> : null;
  const { groups, defaults } = book;
  const pinned = current && defaultId === current.id;
  const modified = current && !sameSetup(setup, current);
  const full = groups.length >= GROUP_LIMIT;
  const action = "min-h-9 cursor-pointer rounded-lg border border-stone-200 bg-white px-3 text-xs font-medium hover:bg-stone-100 disabled:opacity-40";
  async function save(replace: boolean) {
    if (!book) return;
    const label = name.trim();
    if (invalid) return report(invalid);
    if (!groupNamePattern.test(label)) return report(tr("组名限 1–24 个字，可用字母、数字、下划线和短横线，不含空格。", "Use 1–24 letters, digits, _ or - without spaces."));
    if (groups.some(g => g.name.toLowerCase() === label.toLowerCase() && (!replace || g.id !== current?.id)))
      return report(tr("组名已存在，请换名或更新原组。", "Name taken. Rename or update the group."));
    const id = replace && current ? current.id : Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16)).join("-");
    const group = { ...setup, id, name: label };
    if (await write({ ...book, groups: replace ? groups.map(g => g.id === id ? group : g) : [...groups, group] }, id)) setOpen(false);
  }
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      {groups.map(g => <button key={g.id} type="button" aria-pressed={g.id === current?.id}
        disabled={busy} onClick={() => {
          choose(g);
          onTopic(topicAfterPick(topic, groups));
          setOpen(false);
        }}
        className="inline-flex min-h-9 max-w-full items-center gap-1 rounded-full border border-stone-200 px-3 text-xs text-stone-700 hover:bg-stone-50 aria-pressed:border-emerald-700 aria-pressed:bg-emerald-50 aria-pressed:text-emerald-900 cursor-pointer">
        {g.id === defaultId && <Star className="size-3 shrink-0 fill-amber-400 text-amber-500" aria-label={tr("默认组", "Default group")}/>}
        <span className="truncate">@{g.name}</span>
      </button>)}
      <button type="button" aria-expanded={open} className="inline-flex min-h-9 items-center gap-1 px-1 text-xs font-medium text-stone-600 hover:text-stone-950 cursor-pointer"
        onClick={() => { setOpen(!open); report(""); }}>
        <Bookmark className="size-3.5"/>{open ? tr("收起", "Close") : current ? tr("管理组", "Manage") : tr("保存为讨论组", "Save group")}
      </button>
    </div>
    {book.recovery && <p role="alert" className="text-xs text-amber-800">
      {tr("无法读取原讨论组。下次保存时将备份原数据并新建列表。", "Groups could not be read. Saving will back up the original data and start a new list.")}
    </p>}
    {modified && <p className="text-xs text-amber-800">{tr("已临时调整，原组不变。", "Changes apply to this discussion only.")}</p>}
    {open && <fieldset disabled={busy} className="grid min-w-0 gap-3 rounded-xl bg-stone-50 p-3 text-xs text-stone-700">
      <label className="flex items-center gap-2">{tr("组名", "Name")}
        <input className="min-w-0 flex-1 rounded-lg border border-stone-200 bg-white p-2" placeholder={tr("例如 技术评审", "e.g. Review")} value={name} onChange={e => setName(e.target.value)}/>
        {groups.length}/{GROUP_LIMIT}
      </label>
      <p>{tr("保存模型、推理、角色、主持和讨论设置。同一服务器共用，不含议题、背景、项目记忆或审计开关。", "Shared on this server. Saves seats, effort, roles, chair and discussion settings. Excludes topic, context, project memory and audit.")}</p>
      <div className="flex flex-wrap gap-2">
        {current && <button type="button" className={action} onClick={() => save(true)}>{tr("更新此组", "Update group")}</button>}
        <button type="button" className={action} disabled={full} onClick={() => save(false)}>{full ? tr("已满 5 组", "5 groups saved") : current ? tr("另存新组", "Save as new") : tr("保存", "Save")}</button>
        {current && <button type="button" className={action} onClick={() => {
          const rest = defaults.filter(d => d.projectId !== projectId);
          void write({ ...book, defaults: pinned ? rest : [...rest, { projectId, groupId: current.id }] }, current.id);
        }}>{pinned ? <><Check className="mr-1 inline size-3"/>{tr("取消默认", "Unset default")}</> : projectId ? tr("设为项目默认组", "Use for this project") : tr("设为独立讨论默认组", "Default outside projects")}</button>}
        {current && <button type="button" className={action + " text-red-700"} onClick={async () => {
          if (!deleting) return setDeleting(true);
          if (await write({ ...book, groups: groups.filter(g => g.id !== current.id), defaults: defaults.filter(d => d.groupId !== current.id) }, "")) setOpen(false);
        }}>{deleting ? tr("确认删除并解除默认关联", "Confirm deletion and unpin") : tr("删除", "Delete")}</button>}
      </div>
    </fieldset>}
    {problem && <p role="alert" className="text-xs text-red-700">{problem}</p>}
  </div>;
}
