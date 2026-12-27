import { deepSeekAccount } from "../../shared/deepseek.ts";
import { DiscussionSettings } from "./DiscussionSettings.tsx";
import { Brand } from "./Identity.tsx";
import { HelperPanel } from "./HelperSettings.tsx";
import { useState } from "react";
import {
  CheckCircle2,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import {
  api,
  type AppSettings,
  type DiscoveryResult,
  type Preset,
  type Provider,
  type ProviderProtocol,
  type ReasoningEffort,
  type SearchBackend,
  type SearchMode,
} from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { formatReasoningLabel, getReasoningOptionsFor } from "../reasoning.ts";
import { ModelCombobox } from "./ModelCombobox.tsx";

interface ProviderSettingsProps {
  initialTab: "discussion" | "subscriptions" | "api" | "search";
  providers: Provider[];
  presets: Preset[];
  discovery: DiscoveryResult | null;
  settings: AppSettings | null;
  onClose: () => void;
  onRefresh: () => Promise<void>;
}

export function ProviderSettings({
  initialTab,
  providers,
  presets,
  discovery,
  settings,
  onClose,
  onRefresh,
}: ProviderSettingsProps) {
  const { locale, tr } = useI18n();
  const [loadFailed, setLoadFailed] = useState(false);
  const [tab, setTab] = useState<"discussion" | "subscriptions" | "api" | "search">(initialTab);
  const [scanning, setScanning] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [fetchingId, setFetchingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [msg, setMsg] = useState<string | null>(null);

  // Add / Edit API provider form state
  const [selectedPreset, setSelectedPreset] = useState<Preset | null>(null);
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [clearKeyFlag, setClearKeyFlag] = useState(false);
  const [formName, setFormName] = useState("");
  const [formProtocol, setFormProtocol] = useState<ProviderProtocol>("openai-chat");
  const [formBaseUrl, setFormBaseUrl] = useState("");
  const [formKey, setFormKey] = useState("");
  const [formModel, setFormModel] = useState("");
  const [formDefaultEffort, setFormDefaultEffort] = useState<ReasoningEffort | "">("");
  const [formSearchMode, setFormSearchMode] = useState<SearchMode>("auto");
  const [savingApi, setSavingApi] = useState(false);

  // Search settings state
  const [searchBackend, setSearchBackend] = useState<SearchBackend>(settings?.search.backend ?? "ddg");
  const accounts = providers.filter(deepSeekAccount);
  const [account, setAccount] = useState(settings?.search.deepseekProviderId ?? "");
  const selectedAccount = account || (accounts.length === 1 ? accounts[0].id : "");
  const accountValid = accounts.some(p => p.id === selectedAccount);
  const [tavilyKey, setTavilyKey] = useState("");
  const [braveKey, setBraveKey] = useState("");
  const [exaKey, setExaKey] = useState("");
  const [searxngUrl, setSearxngUrl] = useState(settings?.search.searxngUrl ?? "");
  const [savingSearch, setSavingSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState("Bun 1.4 release");
  const [searchTesting, setSearchTesting] = useState(false);
  const [searchPreview, setSearchPreview] = useState<string | null>(null);

  function pickPreset(preset: Preset) {
    setEditingProviderId(null);
    setClearKeyFlag(false);
    setSelectedPreset(preset);
    setFormName(preset.name);
    setFormProtocol(preset.protocol);
    setFormBaseUrl(preset.baseUrl);
    setFormKey(preset.defaultKey ?? "");
    setFormModel(preset.defaultModel);
    setFormDefaultEffort("");
    setFormSearchMode("auto");
    setMsg(null);
  }

  function startEditProvider(p: Provider) {
    const preset = presets.find((x) => x.id === p.presetId) ?? presets.find((x) => x.id === "custom") ?? null;
    setEditingProviderId(p.id);
    setClearKeyFlag(false);
    setSelectedPreset(preset);
    setFormName(p.name);
    setFormProtocol(p.protocol);
    setFormBaseUrl(p.baseUrl);
    setFormKey("");
    setFormModel(p.defaultModel || p.models[0] || "");
    const existingUserEffort = getReasoningOptionsFor(p, p.defaultModel || p.models[0] || "").userDefaultLevel;
    setFormDefaultEffort(existingUserEffort ?? "");
    setFormSearchMode(p.searchMode);
    setMsg(null);
  }

  async function handleRescan() {
    setScanning(true);
    setMsg(null);
    try {
      await api.rescanDiscovery();
      await onRefresh();
      setMsg(tr("已重新扫描本机订阅与 Magpie 网关", "Rescanned local CLI subscriptions & Magpie gateway"));
    } finally {
      setScanning(false);
    }
  }

  async function handleQuickAddMagpie() {
    if (!discovery?.magpie.detected) return;
    await api.createProvider({
      id: "magpie-local",
      name: "Magpie 本地网关",
      kind: "api",
      protocol: "openai-chat",
      presetId: "magpie",
      baseUrl: discovery.magpie.url,
      apiKey: "magpie",
      models: discovery.magpie.sampleModels,
      defaultModel: discovery.magpie.sampleModels[0] || "",
      searchMode: "auto",
    });
    await api.fetchModels("magpie-local").catch(() => {});
    await onRefresh();
    setMsg("已添加本机 Magpie 网关并拉取模型列表");
  }

  async function handleSaveApiProvider() {
    if (!formName.trim() || !formBaseUrl.trim()) {
      setMsg("请填写名称和 Base URL");
      return;
    }
    setSavingApi(true);
    setMsg(null);
    try {
      if (editingProviderId) {
        const { provider, keyClearedForOriginChange } = await api.updateProvider(editingProviderId, {
          name: formName.trim(),
          protocol: formProtocol,
          baseUrl: formBaseUrl.trim(),
          ...(formKey.trim() ? { apiKey: formKey.trim() } : {}),
          ...(clearKeyFlag ? { clearApiKey: true } : {}),
          searchMode: formSearchMode,
          defaultModel: formModel.trim(),
          extra: { userDefaultReasoningEffort: formDefaultEffort || null },
        });
        await onRefresh();
        setSelectedPreset(null);
        setEditingProviderId(null);
        setClearKeyFlag(false);
        setFormKey("");
        setFormDefaultEffort("");
        setMsg(
          keyClearedForOriginChange
            ? `已更新「${provider.name}」· 出于安全考虑，因更换了接口域名，原有 API Key 已被自动清空，请重新填写。`
            : `已更新「${provider.name}」`
        );
      } else {
        const { provider } = await api.createProvider({
          name: formName.trim(),
          kind: "api",
          protocol: formProtocol,
          presetId: selectedPreset?.id ?? "custom",
          baseUrl: formBaseUrl.trim(),
          apiKey: formKey.trim(),
          searchMode: formSearchMode,
          models: formModel.trim()
            ? Array.from(new Set([formModel.trim(), ...(selectedPreset?.models ?? [])]))
            : selectedPreset?.models ?? [],
          defaultModel: formModel.trim() || selectedPreset?.defaultModel || "",
          extra: formDefaultEffort ? { userDefaultReasoningEffort: formDefaultEffort } : {},
        });
        await api.fetchModels(provider.id).catch(() => {});
        await onRefresh();
        setSelectedPreset(null);
        setFormKey("");
        setFormDefaultEffort("");
        setMsg(`已保存「${provider.name}」`);
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingApi(false);
    }
  }

  async function handleTestProvider(p: Provider) {
    setTestingId(p.id);
    try {
      const targetModel = p.defaultModel || p.models[0];
      const effort = getReasoningOptionsFor(p, targetModel).userDefaultLevel;
      const res = await api.testProvider(p.id, targetModel, effort);
      setTestResults((prev) => ({
        ...prev,
        [p.id]: res.ok
          ? { ok: true, text: `连通正常 · ${res.latencyMs}ms (${res.reply || "OK"})` }
          : { ok: false, text: res.error || "连接失败" },
      }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [p.id]: { ok: false, text: err instanceof Error ? err.message : String(err) },
      }));
    } finally {
      setTestingId(null);
    }
  }

  async function handleFetchModels(p: Provider) {
    setFetchingId(p.id);
    try {
      const res = await api.fetchModels(p.id);
      await onRefresh();
      setTestResults((prev) => ({
        ...prev,
        [p.id]: { ok: true, text: `已同步 ${res.models.length} 个模型` },
      }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [p.id]: { ok: false, text: err instanceof Error ? err.message : String(err) },
      }));
    } finally {
      setFetchingId(null);
    }
  }

  async function handleSaveSearch() {
    setSavingSearch(true);
    setMsg(null);
    try {
      await api.updateSettings({
        search: {
          backend: searchBackend,
          ...(searchBackend === "deepseek" ? { deepseekProviderId: selectedAccount } : {}),
          ...(tavilyKey.trim() ? { tavilyApiKey: tavilyKey.trim() } : {}),
          ...(braveKey.trim() ? { braveApiKey: braveKey.trim() } : {}),
          ...(exaKey.trim() ? { exaApiKey: exaKey.trim() } : {}),
          searxngUrl: searxngUrl.trim(),
        },
      });
      await onRefresh();
      setTavilyKey("");
      setBraveKey("");
      setExaKey("");
      setMsg(tr("已保存联网搜索配置", "Search settings saved"));
    } catch (e) {
      setMsg(String(e));
    } finally {
      setSavingSearch(false);
    }
  }

  async function handleTestSearch() {
    setSearchTesting(true);
    setSearchPreview(null);
    try {
      const res = await api.testSearch(searchQuery);
      if (res.ok) {
        setSearchPreview(
          `✅ 引擎: ${res.backendUsed} (${res.latencyMs}ms)，返回 ${res.results?.length ?? 0} 条：\n` +
            (res.results ?? []).map((r, i) => `${i + 1}. ${r.title} — ${r.url}`).join("\n")
        );
      } else {
        setSearchPreview(`❌ ${res.error}`);
      }
    } catch (err) {
      setSearchPreview(`❌ ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSearchTesting(false);
    }
  }

  const subProviders = providers.filter((p) => p.kind === "subscription");
  const apiProviders = providers.filter((p) => p.kind === "api");

  return (
    <div className="settings-overlay fixed inset-0 z-50 flex items-center justify-center bg-stone-900/40 sm:p-4 backdrop-blur-[2px]">
      <div
        role="dialog"
        aria-modal="true"
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-stone-200 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-stone-900">
              {tr("设置", "Settings")}
            </h2>
            {tab !== "discussion" && (
            <p className="text-xs text-stone-500">
              {tr(
                "密钥与登录态仅保存在本地（~/.claude / ~/.codex / ~/.gemini / data/ai-forum.db），不会外传给前端。",
                "Credentials stay local (~/.claude, ~/.codex, ~/.gemini, data/ai-forum.db) and are never sent to the browser."
              )}
            </p>
            )}
          </div>
          <button
            aria-label={tr("关闭设置", "Close settings")}
            onClick={onClose}
            className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="grid shrink-0 grid-cols-4 gap-1 border-b border-stone-200 bg-stone-50 px-3 pt-2">
          {(["discussion", "subscriptions", "api", "search"] as const).map(key => (
            <button key={key} type="button" aria-pressed={tab === key}
              onClick={() => { setTab(key); setMsg(null); }}
              className="cursor-pointer rounded-t-lg py-2 text-xs font-medium text-stone-500 aria-pressed:bg-white aria-pressed:text-emerald-800 aria-pressed:shadow-sm">
              {({ discussion: tr("讨论", "Discussion"), subscriptions: tr("本机订阅", "CLIs"),
                api: "API", search: tr("联网搜索", "Search") })[key]}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-6 pb-[max(2rem,env(safe-area-inset-bottom))]">
          {msg && (
            <div className="mb-4 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800">
              {msg}
            </div>
          )}

          {tab === "discussion" && !settings && <div role="status" className="space-y-3 text-sm text-stone-600">
            <p>{loadFailed ? tr("加载失败，请重试。", "Loading failed. Please retry.") : tr("尚未载入讨论设置。如果等待过久，请重试。", "Waiting for discussion settings. Retry if loading takes too long.")}</p>
            <button type="button" className="underline" onClick={() => { setLoadFailed(false); void onRefresh().catch(() => setLoadFailed(true)); }}>
              {tr("重新加载", "Retry")}
            </button>
          </div>}
          {tab === "discussion" && settings && <>
            <DiscussionSettings settings={settings} refresh={onRefresh}/>
            <details className="border-t border-stone-200 pt-4">
              <summary className="mb-3 cursor-pointer text-sm font-medium">{tr("共享小兵与推理强度", "Shared helpers and effort")}</summary>
              <HelperPanel providers={providers} value={settings.helpers} refresh={onRefresh}/>
            </details>
          </>}
          {tab !== "discussion" && tab !== "search" && providers.some((p) => p.enabled) && (
            <div className="mb-5 rounded-xl border border-emerald-200/80 bg-emerald-50/40 px-4 py-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-emerald-900">
                  {tr("当前默认模型总览", "Current Default Models")}
                </span>
                <span className="text-[11px] text-emerald-700/80">
                  {tr("新建辩论时自动选用以下模型", "Auto-selected when creating a new debate")}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {providers
                  .filter((p) => p.enabled)
                  .map((p) => {
                    const rOpts = getReasoningOptionsFor(p, p.defaultModel);
                    const effort = rOpts.userDefaultLevel ?? rOpts.cliDefaultLevel;
                    return (
                      <div
                        key={p.id}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-white px-2.5 py-1 text-[11px] shadow-xs"
                      >
                        <Brand source={p} />
                        <span className="font-medium text-stone-700">
                          {p.name.replace(/\s*\(本机订阅\)/, "")}:
                        </span>
                        <span className="font-mono font-semibold text-emerald-800">
                          {p.defaultModel || tr("未设置", "unset")}
                        </span>
                        {effort && (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                              rOpts.userDefaultLevel
                                ? "bg-violet-100 text-violet-800"
                                : "bg-stone-100 text-stone-600"
                            }`}
                            title={
                              rOpts.userDefaultLevel
                                ? tr("已设为默认 Reasoning", "Pinned default reasoning")
                                : tr("跟随 CLI 默认", "Following CLI default")
                            }
                          >
                            {effort}
                          </span>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>
          )}

          {tab === "subscriptions" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <p className="text-xs text-stone-600">
                  {tr(
                    "自动检测本机已安装的 Claude Code、Codex、Antigravity CLI (agy) 登录态，以及 Magpie 本地网关。",
                    "Auto-detects installed Claude Code, Codex, and Antigravity CLI (agy) auth states, plus the local Magpie gateway."
                  )}
                </p>
                <button
                  onClick={handleRescan}
                  disabled={scanning}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
                  {tr("重新扫描", "Rescan")}
                </button>
              </div>

              {discovery?.subscriptions.map((sub) => {
                const prov = subProviders.find((p) => p.id === sub.id);
                const trRes = prov ? testResults[prov.id] : undefined;
                return (
                  <div
                    key={sub.id}
                    className={`rounded-xl border p-4 ${
                      sub.available ? "border-emerald-200 bg-emerald-50/30" : "border-stone-200 bg-stone-50/60"
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-stone-900">{sub.name}</span>
                          {sub.available ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                              <CheckCircle2 className="h-3 w-3" />
                              {tr("就绪", "Ready")}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-stone-200 px-2 py-0.5 text-[11px] font-medium text-stone-600">
                              {tr("未就绪", "Not Ready")}
                            </span>
                          )}
                        </div>
                        <div className="mt-1 text-xs text-stone-600">{sub.note}</div>
                        <div className="mt-1.5 font-mono text-[11px] text-stone-500">
                          CLI: {sub.cliFound ? sub.cliPath : tr("未安装", "Not found")} · {tr("登录态", "Auth")}: {sub.authDetail}
                          {sub.models.length > 0 ? tr(` · 已发现 ${sub.models.length} 个模型`, ` · ${sub.models.length} models`) : ""}
                          {sub.defaultReasoningEffort ? tr(` · 默认推理: ${sub.defaultReasoningEffort}`, ` · Default effort: ${sub.defaultReasoningEffort}`) : ""}
                        </div>
                      </div>
                      {prov && (() => {
                        const rOpts = getReasoningOptionsFor(prov, prov.defaultModel);
                        return (
                          <div className="flex flex-wrap items-end gap-2">
                            <div className="flex flex-col gap-0.5">
                              <span className="text-[10px] font-medium text-stone-500">
                                {tr("当前默认模型", "Default Model")}
                              </span>
                              <ModelCombobox
                                value={prov.defaultModel}
                                options={prov.models}
                                defaultValue={prov.defaultModel}
                                allowCustom
                                onChange={async (nextModel) => {
                                  if (!nextModel.trim()) return;
                                  const trimmed = nextModel.trim();
                                  const nextModels = Array.from(new Set([trimmed, ...prov.models]));
                                  const nextOpts = getReasoningOptionsFor(prov, trimmed);
                                  const curUser = rOpts.userDefaultLevel;
                                  const patchExtra =
                                    curUser && !nextOpts.levels.includes(curUser)
                                      ? { extra: { userDefaultReasoningEffort: null } }
                                      : {};
                                  await api.updateProvider(prov.id, {
                                    defaultModel: trimmed,
                                    models: nextModels,
                                    ...patchExtra,
                                  });
                                  await onRefresh();
                                }}
                                placeholder={tr("搜索默认模型…", "Search default model…")}
                                className="w-full sm:w-[205px]"
                              />
                            </div>
                            {rOpts.levels.length > 0 && (
                              <div className="flex w-full sm:w-auto flex-col gap-0.5">
                                <span className="text-[10px] font-medium text-stone-500">
                                  {tr("默认 Reasoning", "Default Reasoning")}
                                </span>
                                <select
                                  value={rOpts.userDefaultLevel ?? ""}
                                  onChange={async (e) => {
                                    const next = e.target.value as ReasoningEffort | "";
                                    await api.updateProvider(prov.id, {
                                      extra: { userDefaultReasoningEffort: next || null },
                                    });
                                    await onRefresh();
                                  }}
                                  className="min-h-[36px] sm:min-h-0 sm:h-[26px] w-full sm:w-auto rounded-lg border border-stone-200 bg-white px-2 text-[11px] font-medium text-stone-700 focus:border-stone-400 focus:outline-none"
                                >
                                  <option value="">
                                    {rOpts.cliDefaultLevel
                                      ? tr(
                                          `跟随 CLI 默认 (${rOpts.cliDefaultLevel})`,
                                          `CLI Default (${rOpts.cliDefaultLevel})`
                                        )
                                      : tr("模型默认", "Model default")}
                                  </option>
                                  {rOpts.levels.map((lvl) => (
                                    <option key={lvl} value={lvl}>
                                      {formatReasoningLabel(lvl, locale)}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )}
                            <button
                              onClick={() => handleTestProvider(prov)}
                              disabled={testingId === prov.id}
                              className="inline-flex min-h-[36px] sm:min-h-0 sm:h-[26px] items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 text-xs font-medium text-stone-700 hover:bg-stone-50 cursor-pointer"
                            >
                              {testingId === prov.id && <Loader2 className="h-3 w-3 animate-spin" />}
                              {tr("测试连通性", "Test")}
                            </button>
                          </div>
                        );
                      })()}
                    </div>
                    {trRes && (
                      <div
                        className={`mt-2 flex items-center gap-1.5 text-xs ${
                          trRes.ok ? "text-emerald-700" : "text-rose-700"
                        }`}
                      >
                        {trRes.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
                        {trRes.text}
                      </div>
                    )}
                  </div>
                );
              })}

              <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-stone-900">
                      {tr("Magpie 本地网关 (127.0.0.1:3425)", "Magpie Local Gateway (127.0.0.1:3425)")}
                    </div>
                    <div className="mt-1 text-xs text-stone-600">
                      {discovery?.magpie.detected
                        ? tr(
                            `检测到运行中的 Magpie，共 ${discovery.magpie.modelCount} 个模型可用`,
                            `Magpie detected with ${discovery.magpie.modelCount} available models`
                          )
                        : tr(
                            "未检测到正在运行的 Magpie 网关（如果你使用 Magpie，打开后点击一键接入即可复用其订阅池）",
                            "Magpie gateway not detected. Start Magpie and click Connect to reuse its model pool."
                          )}
                    </div>
                  </div>
                  {discovery?.magpie.detected && (
                    <button
                      onClick={handleQuickAddMagpie}
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 cursor-pointer"
                    >
                      {tr("一键接入", "Connect")}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === "api" && (
            <div className="space-y-6">
              <div>
                <div className="mb-2 text-xs font-semibold text-stone-600">
                  {tr("快速添加预设（参考 Magpie 接入方式）", "Quick Add Preset")}
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {presets.map((preset) => (
                    <button
                      key={preset.id}
                      onClick={() => pickPreset(preset)}
                      className={`flex flex-col items-start rounded-xl border p-2.5 text-left transition cursor-pointer ${
                        selectedPreset?.id === preset.id
                          ? "border-stone-900 bg-stone-900 text-white"
                          : "border-stone-200 bg-white text-stone-800 hover:border-stone-300 hover:bg-stone-50"
                      }`}
                    >
                      <span className="text-xs font-semibold">{preset.shortName}</span>
                      <span
                        className={`mt-0.5 text-[10px] ${
                          selectedPreset?.id === preset.id ? "text-stone-300" : "text-stone-400"
                        }`}
                      >
                        {preset.supportsNativeSearch ? tr("原生联网", "Native search") : tr("本地工具联网", "Local search")}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              {selectedPreset && (
                <div className="space-y-3 rounded-xl border border-stone-300 bg-stone-50/70 p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-stone-900">
                      {editingProviderId ? tr(`编辑 ${formName}`, `Edit ${formName}`) : tr(`添加 ${selectedPreset.name}`, `Add ${selectedPreset.name}`)}
                    </span>
                    <button
                      onClick={() => {
                        setSelectedPreset(null);
                        setEditingProviderId(null);
                        setClearKeyFlag(false);
                      }}
                      className="text-xs text-stone-500 hover:text-stone-800 cursor-pointer"
                    >
                      {tr("取消", "Cancel")}
                    </button>
                  </div>
                  {selectedPreset.id === "deepseek" && <p className="text-xs leading-relaxed text-stone-600">
                    {tr("官方 deepseek-flash 在自动模式下按需搜索和阅读链接，返回内容按模型 Token 计费。其他模型请选择自动或本地搜索。",
                      "On the official endpoint, deepseek-flash can search and read links in Auto. Results count toward token usage. Use Auto or Local for other models.")}
                  </p>}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs text-stone-600">{tr("显示名称", "Display Name")}</label>
                      <input
                        value={formName}
                        onChange={(e) => setFormName(e.target.value)}
                        className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-stone-600">{tr("协议类型", "Protocol")}</label>
                      <select
                        value={formProtocol}
                        onChange={(e) => setFormProtocol(e.target.value as ProviderProtocol)}
                        className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs"
                      >
                        <option value="openai-chat">OpenAI Chat Completions</option>
                        <option value="openai-responses">{tr("OpenAI Responses (支持原生搜索)", "OpenAI Responses (native search)")}</option>
                        <option value="anthropic">{tr("Anthropic Messages (支持原生搜索)", "Anthropic Messages (native search)")}</option>
                        <option value="gemini">{tr("Google Gemini (支持原生搜索)", "Google Gemini (native search)")}</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-stone-600">Base URL</label>
                      <input
                        value={formBaseUrl}
                        onChange={(e) => setFormBaseUrl(e.target.value)}
                        placeholder="https://api.example.com/v1"
                        className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 font-mono text-xs"
                      />
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between">
                        <label className="text-xs text-stone-600">
                          API Key {selectedPreset.noKey ? tr("（本地可留空）", "(optional locally)") : editingProviderId ? tr("（留空保留原 Key）", "(blank keeps current)") : ""}
                        </label>
                        {editingProviderId && (
                          <label className="flex items-center gap-1 text-[10px] text-rose-600 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={clearKeyFlag}
                              onChange={(e) => setClearKeyFlag(e.target.checked)}
                              className="h-3 w-3 accent-rose-600"
                            />
                            {tr("清空 Key", "Clear Key")}
                          </label>
                        )}
                      </div>
                      <input
                        type="password"
                        value={formKey}
                        disabled={clearKeyFlag}
                        onChange={(e) => setFormKey(e.target.value)}
                        placeholder={editingProviderId ? tr("不修改请留空（改域名将自动清空防泄露）", "Leave blank to keep (changing host clears key)") : "sk-..."}
                        className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 font-mono text-xs disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-stone-600">{tr("默认模型", "Default Model")}</label>
                      {editingProviderId ? (
                        <ModelCombobox
                          value={formModel}
                          options={
                            Array.from(new Set([...(providers.find((x) => x.id === editingProviderId)?.models ?? []), ...selectedPreset.models]))
                          }
                          defaultValue={
                            providers.find((x) => x.id === editingProviderId)?.defaultModel
                          }
                          allowCustom
                          onChange={setFormModel}
                          placeholder={tr("搜索或输入默认模型…", "Search or enter default model…")}
                        />
                      ) : selectedPreset.models.length > 0 ? (
                        <ModelCombobox
                          value={formModel}
                          options={selectedPreset.models}
                          defaultValue={selectedPreset.defaultModel}
                          allowCustom
                          onChange={setFormModel}
                          placeholder={tr("例如 deepseek-flash", "e.g. deepseek-flash")}
                        />
                      ) : (
                        <input
                          value={formModel}
                          onChange={(e) => setFormModel(e.target.value)}
                          placeholder={tr("例如 deepseek-flash", "e.g. deepseek-flash")}
                          className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 font-mono text-xs"
                        />
                      )}
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-stone-600">{tr("搜索策略", "Search Mode")}</label>
                      <select
                        value={formSearchMode}
                        onChange={(e) => setFormSearchMode(e.target.value as SearchMode)}
                        className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs"
                      >
                        <option value="auto">{tr("原生优先 + 本地回退", "Native first + local fallback")}</option>
                        <option value="local">{tr("仅本地搜索工具", "Local tools only")}</option>
                        <option value="native">{tr("仅原生搜索", "Native only")}</option>
                        <option value="off">{tr("关闭搜索", "Off")}</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-stone-600">
                        {tr("默认 Reasoning 强度", "Default Reasoning")}
                      </label>
                      <select
                        value={formDefaultEffort}
                        onChange={(e) => setFormDefaultEffort(e.target.value as ReasoningEffort | "")}
                        className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs"
                      >
                        <option value="">{tr("模型默认", "Model default")}</option>
                        {((selectedPreset.id === "deepseek" ? ["low", "high", "max"] : ["low", "medium", "high", "xhigh", "max"]) as ReasoningEffort[]).map((lvl) => (
                          <option key={lvl} value={lvl}>
                            {formatReasoningLabel(lvl, locale)}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <button
                      onClick={handleSaveApiProvider}
                      disabled={savingApi}
                      className="inline-flex w-full sm:w-auto items-center justify-center gap-1.5 rounded-lg bg-stone-900 px-4 py-2 sm:py-1.5 text-xs font-medium text-white hover:bg-stone-800 cursor-pointer"
                    >
                      {savingApi ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                      {editingProviderId ? tr("保存修改", "Save Changes") : tr("保存并拉取模型", "Save & Fetch Models")}
                    </button>
                  </div>
                </div>
              )}

              <div>
                <div className="mb-2 text-xs font-semibold text-stone-600">
                  {tr(`已配置的服务商 (${apiProviders.length})`, `Configured Providers (${apiProviders.length})`)}
                </div>
                {apiProviders.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-stone-200 p-6 text-center text-xs text-stone-400">
                    {tr("暂无 API 服务商，点击上方预设快速添加", "No API providers yet. Pick a preset above to get started.")}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {apiProviders.map((p) => {
                      const trRes = testResults[p.id];
                      return (
                        <div key={p.id} className="rounded-xl border border-stone-200 bg-white p-3.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-medium text-stone-900"><Brand source={p} /> {p.name}</span>
                                <span className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[10px] text-stone-600">
                                  {p.protocol}
                                </span>
                                {p.hasKey && (
                                  <span className="font-mono text-[10px] text-stone-400">
                                    {p.keyPreview}
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-stone-400">
                                <span>{p.baseUrl}</span>
                                <span>·</span>
                                <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 border border-emerald-200/70">
                                  {tr("默认模型", "Default")}: {p.defaultModel || tr("未设置", "unset")}
                                </span>
                                <span>({p.models.length})</span>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {p.models.length > 0 && (
                                <ModelCombobox
                                  value={p.defaultModel}
                                  options={p.models}
                                  defaultValue={p.defaultModel}
                                  allowCustom
                                  compact
                                  title={tr("快速切换此服务商的默认模型", "Switch default model")}
                                  onChange={async (nextModel) => {
                                    if (!nextModel.trim()) return;
                                    const nextModels = Array.from(
                                      new Set([nextModel.trim(), ...p.models])
                                    );
                                    await api.updateProvider(p.id, {
                                      defaultModel: nextModel.trim(),
                                      models: nextModels,
                                    });
                                    await onRefresh();
                                  }}
                                  className="w-full sm:w-[165px]"
                                />
                              )}
                              {(() => {
                                const apiOpts = getReasoningOptionsFor(p, p.defaultModel || p.models[0] || "");
                                if (apiOpts.levels.length === 0) return null;
                                return (
                                  <select
                                    value={apiOpts.userDefaultLevel ?? ""}
                                    title={tr("设置此服务商的默认 Reasoning", "Set default reasoning effort")}
                                    onChange={async (e) => {
                                      const next = e.target.value as ReasoningEffort | "";
                                      await api.updateProvider(p.id, {
                                        extra: { userDefaultReasoningEffort: next || null },
                                      });
                                      await onRefresh();
                                    }}
                                    className="rounded-lg border border-stone-200 bg-white px-2 py-1 text-[11px] text-stone-700 focus:border-stone-400 focus:outline-none"
                                  >
                                    <option value="">{tr("推理: 默认", "Effort: Default")}</option>
                                    {apiOpts.levels.map((lvl) => (
                                      <option key={lvl} value={lvl}>
                                        {formatReasoningLabel(lvl, locale)}
                                      </option>
                                    ))}
                                  </select>
                                );
                              })()}
                              <button
                                onClick={() => startEditProvider(p)}
                                className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1 text-xs text-stone-700 hover:bg-stone-50 cursor-pointer"
                              >
                                <Pencil className="h-3 w-3" />
                                {tr("编辑", "Edit")}
                              </button>
                              <button
                                onClick={() => handleFetchModels(p)}
                                disabled={fetchingId === p.id}
                                className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1 text-xs text-stone-700 hover:bg-stone-50 cursor-pointer"
                              >
                                {fetchingId === p.id && <Loader2 className="h-3 w-3 animate-spin" />}
                                {tr("拉取模型", "Fetch Models")}
                              </button>
                              <button
                                onClick={() => handleTestProvider(p)}
                                disabled={testingId === p.id}
                                className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1 text-xs text-stone-700 hover:bg-stone-50 cursor-pointer"
                              >
                                {testingId === p.id && <Loader2 className="h-3 w-3 animate-spin" />}
                                {tr("测试", "Test")}
                              </button>
                              <button
                                onClick={async () => {
                                  await api.deleteProvider(p.id);
                                  await onRefresh();
                                }}
                                className="rounded-lg p-1.5 text-stone-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                                title={tr("删除", "Delete")}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                          {trRes && (
                            <div
                              className={`mt-2 text-xs ${trRes.ok ? "text-emerald-700" : "text-rose-700"}`}
                            >
                              {trRes.text}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "search" && (
            <div className="space-y-4">
              <p className="text-xs text-stone-600">
                {tr(
                  "支持原生联网的模型（Claude Code、Codex、Antigravity CLI、OpenAI Responses、Anthropic、Gemini、DeepSeek Flash）会优先使用官方原生联网；不支持原生联网的模型会自动回退到这里配置的本地搜索引擎。",
                  "Models with native web search (Claude Code, Codex, Antigravity CLI, OpenAI Responses, Anthropic, Gemini, DeepSeek Flash) use native search first. Other models fall back to the local search engine below."
                )}
              </p>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-stone-700">
                    {tr("回退搜索引擎", "Fallback Search Engine")}
                  </label>
                  <select
                    value={searchBackend}
                    onChange={(e) => setSearchBackend(e.target.value as SearchBackend)}
                    className="w-full rounded-lg border border-stone-200 bg-white px-3 py-2 text-sm"
                  >
                    <option value="ddg">{tr("DuckDuckGo（免 Key，开箱即用）", "DuckDuckGo (no API key)")}</option>
                    <option value="deepseek">DeepSeek Search</option>
                    <option value="tavily">{tr("Tavily（推荐，质量高）", "Tavily (recommended)")}</option>
                    <option value="brave">Brave Search</option>
                    <option value="exa">Exa AI Search</option>
                    <option value="searxng">{tr("自建 SearXNG", "Self-hosted SearXNG")}</option>
                  </select>
                </div>

                {searchBackend === "deepseek" && <div className="space-y-1 text-xs">
                  <label>{tr("复用 DeepSeek API 账户", "Use DeepSeek API account")}
                    <select value={accountValid ? selectedAccount : ""} onChange={e => setAccount(e.target.value)}
                      className="mt-1 block w-full rounded-lg border border-stone-200 bg-white p-2">
                      <option value="" disabled>{tr("请选择已启用的官方账户", "Select an enabled official account")}</option>
                      {accounts.map(p => <option key={p.id} value={p.id}>{p.name} · {p.keyPreview}</option>)}
                    </select>
                  </label>
                  {!accounts.length && <button className="underline" onClick={() => setTab("api")}>{tr("先在 API 页添加 DeepSeek", "Add DeepSeek in API first")}</button>}
                  <p>{tr("本地工具会把搜索词发给 DeepSeek。每千次有结果的成功请求 ¥5，测试也会计费。请先保存再测试。",
                    "Local tools send queries to DeepSeek. CNY 5 per 1,000 successful nonempty searches, including tests. Save before testing.")}</p>
                </div>}
                {searchBackend === "tavily" && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-stone-700">
                      Tavily API Key{" "}
                      {settings?.search.hasTavilyKey && (
                        <span className="font-mono text-stone-400">({settings.search.tavilyKeyPreview})</span>
                      )}
                    </label>
                    <input
                      type="password"
                      value={tavilyKey}
                      onChange={(e) => setTavilyKey(e.target.value)}
                      placeholder="tvly-..."
                      className="w-full rounded-lg border border-stone-200 px-3 py-2 font-mono text-xs"
                    />
                  </div>
                )}

                {searchBackend === "brave" && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-stone-700">
                      Brave API Key{" "}
                      {settings?.search.hasBraveKey && (
                        <span className="font-mono text-stone-400">({settings.search.braveKeyPreview})</span>
                      )}
                    </label>
                    <input
                      type="password"
                      value={braveKey}
                      onChange={(e) => setBraveKey(e.target.value)}
                      placeholder="BSA..."
                      className="w-full rounded-lg border border-stone-200 px-3 py-2 font-mono text-xs"
                    />
                  </div>
                )}

                {searchBackend === "exa" && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-stone-700">
                      Exa API Key{" "}
                      {settings?.search.hasExaKey && (
                        <span className="font-mono text-stone-400">({settings.search.exaKeyPreview})</span>
                      )}
                    </label>
                    <input
                      type="password"
                      value={exaKey}
                      onChange={(e) => setExaKey(e.target.value)}
                      placeholder="exa-..."
                      className="w-full rounded-lg border border-stone-200 px-3 py-2 font-mono text-xs"
                    />
                  </div>
                )}

                {searchBackend === "searxng" && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-stone-700">SearXNG 地址</label>
                    <input
                      value={searxngUrl}
                      onChange={(e) => setSearxngUrl(e.target.value)}
                      placeholder="http://127.0.0.1:8080"
                      className="w-full rounded-lg border border-stone-200 px-3 py-2 font-mono text-xs"
                    />
                  </div>
                )}
              </div>

              <div className="flex justify-end">
                <button
                  onClick={handleSaveSearch}
                  disabled={savingSearch || (searchBackend === "deepseek" && !accountValid)}
                  className="inline-flex w-full sm:w-auto items-center justify-center gap-1.5 rounded-lg bg-stone-900 px-4 py-2 text-xs font-medium text-white hover:bg-stone-800 cursor-pointer"
                >
                  {savingSearch && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {tr("保存搜索配置", "Save Search Settings")}
                </button>
              </div>

              <div className="rounded-xl border border-stone-200 bg-stone-50 p-4">
                <div className="mb-2 text-xs font-semibold text-stone-700">
                  {tr("实时测试本地搜索", "Test Local Search")}
                </div>
                <div className="flex gap-2">
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="flex-1 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs"
                    placeholder={tr("输入测试查询词...", "Enter a test query...")}
                  />
                  <button
                    onClick={handleTestSearch}
                    disabled={searchTesting || searchBackend !== settings?.search.backend || (searchBackend === "deepseek" && (!accountValid || selectedAccount !== settings?.search.deepseekProviderId))}
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100 cursor-pointer"
                  >
                    {searchTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                    {tr("测试搜索", "Run Search")}
                  </button>
                </div>
                {searchPreview && (
                  <pre className="mt-2.5 whitespace-pre-wrap rounded-lg bg-white p-2.5 text-[11px] leading-relaxed text-stone-700 border border-stone-200">
                    {searchPreview}
                  </pre>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
