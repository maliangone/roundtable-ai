import { useState } from "react";
import { discussionDefaults, type DiscussionDefaults } from "../../shared/discussion.ts";
import { api, type AppSettings, type SearchMode } from "../api.ts";
import { useI18n } from "../i18n.tsx";

export type Options = DiscussionDefaults & { maxRounds: number; searchMode: SearchMode; anonymousMode: boolean };

export function optionsFrom(settings: AppSettings | null): Options {
  return {
    ...discussionDefaults, ...settings?.discussion,
    maxRounds: settings?.defaultMaxRounds ?? 3,
    searchMode: settings?.defaultSearchMode ?? "auto",
    anonymousMode: settings?.defaultAnonymousMode ?? true,
  };
}

export function DiscussionOptions({ value: v, edit, global = false }: {
  value: Options;
  edit: (patch: Partial<Options>) => void;
  global?: boolean;
}) {
  const { tr } = useI18n();
  const select = "mt-1.5 block w-full min-w-0 rounded-lg border border-stone-200 bg-white p-2 text-sm";
  const scoringDisabled = !global && v.quick && v.host === "off";
  const check = "flex cursor-pointer items-center gap-2 py-1.5 text-sm";
  return <div className="space-y-3 text-xs text-stone-700">
    <div className="grid gap-3 sm:grid-cols-2">
      {global && <label>{tr("默认模式", "Default mode")}
        <select className={select} value={v.quick ? "chat" : "debate"} onChange={e => edit({ quick: e.target.value === "chat" })}>
          <option value="debate">{tr("辩论", "Debate")}</option>
          <option value="chat">{tr("快聊", "Chat")}</option>
        </select>
      </label>}
      {(global || !v.quick) && <label>{tr("辩论最多轮数", "Maximum debate rounds")}
        <select className={select} value={v.maxRounds} onChange={e => edit({ maxRounds: Number(e.target.value) })}>
          {[2,3,4,5,6].map(n => <option value={n} key={n}>{tr(n + " 轮", n + " rounds")}</option>)}
        </select>
      </label>}
      <label>{tr("联网搜索", "Web search")}
        <select className={select} value={v.searchMode} onChange={e => edit({ searchMode: e.target.value as SearchMode })}>
          <option value="auto">{tr("原生优先，本地回退", "Native, then local")}</option>
          <option value="native">{tr("仅原生", "Native only")}</option>
          <option value="local">{tr("仅本地工具", "Local only")}</option>
          <option value="off">{tr("关闭", "Off")}</option>
        </select>
      </label>
      <label>{tr("总结模型兼任主持", "Judge acts as chair")}
        <select className={select} value={v.host} onChange={e => edit({ host: e.target.value as Options["host"] })}>
          <option value="auto">{tr("仅快聊开启", "Chat only")}</option>
          <option value="on">{tr("开启", "On")}</option>
          <option value="off">{tr("关闭", "Off")}</option>
        </select>
      </label>
    </div>
    <div className="border-t border-stone-200 pt-2">
      <label className={check}><input type="checkbox" disabled={scoringDisabled} checked={!scoringDisabled && v.scoring} onChange={e => edit({ scoring: e.target.checked })}/>
        {tr("发言评分", "Score replies")}</label>
      <p className="pl-5 text-stone-500">{tr("快聊评分需要主持。辩论开启主持后，每轮多调用一次总结模型。", "Chat ratings need a chair. A debate chair adds one call per round.")}</p>
      <label className={check}><input type="checkbox" disabled={v.maskIdentities} checked={v.anonymousMode || v.maskIdentities} onChange={e => edit({ anonymousMode: e.target.checked })}/>
        {tr("匿名互评", "Anonymous reviews")}</label>
      <label className={check}><input type="checkbox" checked={v.maskIdentities} onChange={e => edit({ maskIdentities: e.target.checked })}/>
        {tr("讨论页和导出隐藏模型名称", "Hide model names in discussions and exports")}</label>
      {v.maskIdentities && <p className="pl-5 text-stone-500">{tr("正文、设置和本地记录仍可能透露身份。", "Text, settings and local records can reveal identities.")}</p>}
      {(global || v.quick) && <label className={check}><input type="checkbox" checked={v.useSeatEffort} onChange={e => edit({ useSeatEffort: e.target.checked })}/>
        {tr("快聊沿用各席位的推理强度", "Use seat effort in chat")}</label>}
      {global && <label className={check}><input type="checkbox" checked={v.useProjectMemory} onChange={e => edit({ useProjectMemory: e.target.checked })}/>
        {tr("项目讨论默认使用项目记忆", "Use project memory by default")}</label>}
    </div>
  </div>;
}

export function DiscussionSettings({ settings, refresh }: { settings: AppSettings; refresh: () => Promise<void> }) {
  const { tr } = useI18n();
  const [value, setValue] = useState(() => optionsFrom(settings));
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function save() {
    const { maxRounds, anonymousMode, searchMode, ...discussion } = value;
    setSaving(true);
    setError("");
    setStatus("");
    try {
      await api.updateSettings({ defaultMaxRounds: maxRounds, defaultAnonymousMode: anonymousMode, defaultSearchMode: searchMode, discussion });
      await refresh();
      setStatus(tr("默认设置已保存", "Defaults saved"));
    } catch (err) { setError(String(err)); }
    finally { setSaving(false); }
  }
  return <section className="mb-5 space-y-4">
    <p className="text-xs leading-5 text-stone-500">{tr("同一服务器共用。新讨论采用这些默认值，已选讨论组和本场修改优先。", "Shared on this server. Selected groups and one-time edits override these defaults.")}</p>
    <fieldset disabled={saving} className="min-w-0">
      <DiscussionOptions global value={value} edit={patch => { setStatus(""); setError(""); setValue(prev => ({ ...prev, ...patch })); }}/>
    </fieldset>
    <div className="flex items-center gap-3">
      <button type="button" disabled={saving} className="cursor-pointer rounded-lg bg-stone-900 px-4 py-2 text-sm text-white disabled:opacity-50" onClick={save}>
        {tr("保存讨论默认值", "Save discussion defaults")}
      </button>
      {error && <span role="alert" className="text-xs text-red-700">{error}</span>}
      <span role="status" className="text-xs text-emerald-700">{status}</span>
    </div>
  </section>;
}
