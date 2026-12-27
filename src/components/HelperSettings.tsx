import { Brand } from "./Identity.tsx";
import { useState } from "react";
import { helperOptions, helpers, type HelperSettings } from "../../shared/helpers.ts";
import { api, type Provider, type ReasoningEffort } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { formatReasoningLabel, getReasoningOptionsFor } from "../reasoning.ts";
import { ModelCombobox } from "./ModelCombobox.tsx";

type Props = { providers: Provider[]; value?: HelperSettings; refresh: () => Promise<void> };
export function HelperPanel({ providers, value, refresh }: Props) {
  const { locale, tr } = useI18n();
  const [draft, setDraft] = useState<HelperSettings>(value ?? { selection: "off", profiles: [] });
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const available = helperOptions(providers);
  const rows = helpers(providers, draft.selection);
  function edit(next: HelperSettings) {
    setMessage("");
    setDraft(next);
  }
  async function save() {
    setSaving(true);
    try {
      await api.updateSettings({ helpers: draft });
      await refresh();
      setMessage(tr("已保存", "Saved"));
    } catch (e) {
      setMessage(String(e));
    } finally { setSaving(false); }
  }
  return <section className="mb-4 space-y-3 rounded-xl border border-stone-200 bg-stone-50 p-4 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">{tr("共享小兵", "Shared subagent")}</h3>
      <select aria-label={tr("小兵选择", "Helper selection")} className="w-full sm:w-auto rounded-lg border border-stone-200 bg-white p-2"
        value={draft.selection} onChange={e => edit({ ...draft, selection: e.target.value })}>
        <option value="off">{tr("关闭", "Off")}</option>
        <option value="auto">{tr("自动选择", "Automatic")}</option>
        {available.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        {!rows.length && !["off", "auto"].includes(draft.selection) &&
          <option value={draft.selection}>{tr("所选工具不可用", "Selected helper unavailable")}</option>}
      </select>
    </div>
    <p className="leading-relaxed text-stone-600">{tr(
      "所有席位可委派搜索、计算或独立复核。自动模式按 Codex → Claude Code → Agy 尝试，失败会将子任务转交下一家，可能额外计费。固定选择只发给一家。手动选 DeepSeek 时使用 API 余额，搜索请选 deepseek-flash。",
      "All seats can delegate search, calculation and review. Auto tries Codex → Claude Code → Agy, sharing the task with the next provider on failure. Extra charges may apply. Pin one to prevent fallback. DeepSeek uses API credit. Choose deepseek-flash for search."
    )}</p>
    {draft.selection !== "off" && !rows.length && <p>{tr("请启用可用的 CLI 或手动选择 DeepSeek。", "Enable a CLI or select DeepSeek manually.")}</p>}
    {rows.map(p => {
      const profile = draft.profiles.find(x => x.providerId === p.id);
      const model = profile?.model || (p.presetId === "deepseek" ? "deepseek-flash" : p.defaultModel);
      const levels = getReasoningOptionsFor(p, model).levels;
      const update = (model: string, effort?: ReasoningEffort) => edit({
        ...draft, profiles: [...draft.profiles.filter(x => x.providerId !== p.id), { providerId: p.id, model, effort }],
      });
      return <div key={p.id} className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[1fr_2fr_1fr]">
        <span className="font-medium"><Brand source={p} /> {p.name}</span>
        <ModelCombobox className="min-w-0" options={p.models} value={model} allowCustom
          defaultValue={p.defaultModel} onChange={m => update(m)} title={tr("小兵模型", "Helper model")} />
        <select className="min-w-0 rounded-lg border border-stone-200 bg-white p-2"
          aria-label={p.name + tr("思考深度", " effort")} disabled={!levels.length}
          value={profile?.effort && levels.includes(profile.effort) ? profile.effort : ""}
          onChange={e => update(model, (e.target.value || undefined) as ReasoningEffort | undefined)}>
          <option value="">{levels.length ? tr("默认深度", "Default effort") : tr("固定深度", "Fixed effort")}</option>
          {levels.map(l => <option key={l} value={l}>{formatReasoningLabel(l, locale)}</option>)}
        </select>
      </div>;
    })}
    <div className="flex flex-wrap items-center gap-2">
      <button disabled={saving} onClick={save} type="button" className="w-full sm:w-auto rounded-lg bg-stone-900 px-3 py-2 text-white cursor-pointer">
        {tr("保存小兵设置", "Save helper settings")}
      </button>
      <span role="status">{message}</span>
    </div>
  </section>;
}
