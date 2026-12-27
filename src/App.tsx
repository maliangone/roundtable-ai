import { Menu, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  type AppSettings,
  type ChairFollowUpMode,
  type Citation,
  type Debate,
  type DebateStatus,
  type DebateSummary,
  type DiscoveryResult,
  type Preset,
  type ProjectSummary,
  type Provider,
  type ReasoningEffort,
  type SearchMode,
  type ToolEvent,
  type Turn,
} from "./api.ts";
import { DebateView } from "./components/DebateView.tsx";
import { NewDebateComposer, type DebateDraft } from "./components/NewDebateModal.tsx";
import { ProjectMemoryModal } from "./components/ProjectMemoryModal.tsx";
import { ProviderSettings } from "./components/ProviderSettings.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { useI18n } from "./i18n.tsx";

const ACTIVE_DEBATE_KEY = "roundtable-active-debate";

function readInitialDebateId(): string | null {
  try {
    const hash = window.location.hash;
    const m = hash.match(/#debate=([^&]+)/);
    if (m?.[1]) return decodeURIComponent(m[1]);
    return sessionStorage.getItem(ACTIVE_DEBATE_KEY) || null;
  } catch {
    return null;
  }
}

export default function App() {
  const { locale, tr } = useI18n();
  const [menu, setMenu] = useState(false);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [discovery, setDiscovery] = useState<DiscoveryResult | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [debates, setDebates] = useState<DebateSummary[]>([]);

  const [activeDebateId, setActiveDebateId] = useState<string | null>(readInitialDebateId);
  const [activeDebate, setActiveDebate] = useState<Debate | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [running, setRunning] = useState(false);
  const [synthesisStale, setSynthesisStale] = useState(false);
  const [notices, setNotices] = useState<Record<string, string[]>>({});
  const [mapVersion, setMapVersion] = useState(0);
  const [streamKey, setStreamKey] = useState(0);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<"discussion" | "subscriptions" | "api" | "search">("subscriptions");
  const [kbProjectId, setKbProjectId] = useState<string | null>(null);
  const [composerDraft, setComposerDraft] = useState<DebateDraft | null>(null);
  const [shutdownDone, setShutdownDone] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);
  const activeDebateIdRef = useRef<string | null>(null);
  const debateCacheRef = useRef<Map<string, { debate: Debate; turns: Turn[] }>>(new Map());
  // Ignore late HTTP snapshots after a newer snapshot request or stream event.
  const snapshotVersion = useRef(0);
  const lastSseEventAtRef = useRef<number>(0);
  const runningRef = useRef<boolean>(false);
  activeDebateIdRef.current = activeDebateId;
  runningRef.current = running;

  // Keep debate cache warm & persist active debate ID across mobile tab reloads
  useEffect(() => {
    try {
      if (activeDebateId) {
        sessionStorage.setItem(ACTIVE_DEBATE_KEY, activeDebateId);
        const nextHash = `#debate=${encodeURIComponent(activeDebateId)}`;
        if (window.location.hash !== nextHash) {
          window.history.replaceState(null, "", nextHash);
        }
      } else {
        sessionStorage.removeItem(ACTIVE_DEBATE_KEY);
        if (window.location.hash.startsWith("#debate=")) {
          window.history.replaceState(null, "", window.location.pathname + window.location.search);
        }
      }
    } catch {
      // ignore storage errors
    }
  }, [activeDebateId]);

  useEffect(() => {
    if (activeDebate && activeDebate.id === activeDebateId) {
      debateCacheRef.current.set(activeDebate.id, { debate: activeDebate, turns });
    }
  }, [activeDebate, turns, activeDebateId]);

  const showToast = useCallback((text: string) => {
    setToast(text);
    setTimeout(() => setToast((cur) => (cur === text ? null : cur)), 4000);
  }, []);

  const refreshAll = useCallback(async () => {
    const [pRes, prRes, dRes, sRes, projRes, dbRes] = await Promise.all([
      api.getProviders(),
      api.getPresets(),
      api.getDiscovery(),
      api.getSettings(),
      api.listProjects(),
      api.listDebates(activeProjectId),
    ]);
    setProviders(pRes.providers);
    setPresets(prRes.presets);
    setDiscovery(dRes);
    setSettings(sRes.settings);
    setProjects(projRes.projects);
    setDebates(dbRes.debates);
  }, [activeProjectId]);

  const refreshDebates = useCallback(async () => {
    const [dbRes, projRes] = await Promise.all([
      api.listDebates(activeProjectId),
      api.listProjects(),
    ]);
    setDebates(dbRes.debates);
    setProjects(projRes.projects);
  }, [activeProjectId]);

  useEffect(() => {
    refreshAll().catch((err) => showToast(err instanceof Error ? err.message : String(err)));
  }, [refreshAll, showToast]);

  // Subscribe to SSE for active debate
  useEffect(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    if (!activeDebateId) {
      setActiveDebate(null);
      setTurns([]);
      setRunning(false);
      setSynthesisStale(false);
      setNotices({});
      return;
    }

    // Immediately hydrate from in-memory cache so tab/debate switching feels instant
    const cached = debateCacheRef.current.get(activeDebateId);
    if (cached) {
      setActiveDebate(cached.debate);
      setTurns(cached.turns);
      setRunning(cached.debate.status === "running");
    }

    // Clear stale view flags while loading new debate
    setSynthesisStale(false);
    setNotices({});
    lastSseEventAtRef.current = Date.now();

    let disposed = false;
    let gotSnapshot = false;
    let gotHttpSnapshot = false;
    let httpFailed = false;

    const es = new EventSource(`/api/debates/${encodeURIComponent(activeDebateId)}/stream`);
    eventSourceRef.current = es;

    const parse = (e: MessageEvent) => {
      snapshotVersion.current++;
      lastSseEventAtRef.current = Date.now();
      try {
        return JSON.parse(e.data) as Record<string, unknown>;
      } catch {
        return {};
      }
    };

    const initialVersion = ++snapshotVersion.current;
    // Fetch regular JSON snapshot in parallel so reverse-proxy SSE buffering never causes blank screens
    api
      .getDebate(activeDebateId)
      .then((res) => {
        if (disposed || activeDebateIdRef.current !== activeDebateId) return;
        gotHttpSnapshot = true;
        if (!gotSnapshot && initialVersion === snapshotVersion.current) {
          const { turns: fetchedTurns = [], ...debateMeta } = res.debate;
          debateCacheRef.current.set(activeDebateId, { debate: debateMeta, turns: fetchedTurns });
          setActiveDebate(debateMeta);
          setTurns(fetchedTurns);
          setRunning(res.running);
        }
      })
      .catch(() => {
        if (disposed || initialVersion !== snapshotVersion.current) return;
        httpFailed = true;
        if (!gotSnapshot && activeDebateIdRef.current === activeDebateId) {
          es.close();
          if (eventSourceRef.current === es) eventSourceRef.current = null;
          setRunning(false);
          debateCacheRef.current.delete(activeDebateId);
          showToast(tr("无法加载该讨论（可能已被删除）", "Failed to load debate (it may have been deleted)"));
          setActiveDebateId(null);
          void refreshDebates();
        }
      });

    es.addEventListener("snapshot", (e) => {
      gotSnapshot = true;
      const data = parse(e as MessageEvent);
      const isRunning = Boolean(data.running);
      if (data.debate) setActiveDebate(data.debate as Debate);
      if (Array.isArray(data.turns)) setTurns(data.turns as Turn[]);
      setRunning(isRunning);
      // Close EventSource immediately for completed historical debates so browser won't reconnect endlessly
      if (!isRunning) {
        es.close();
        if (eventSourceRef.current === es) eventSourceRef.current = null;
      }
    });

    es.onerror = () => {
      if (httpFailed && !gotSnapshot && !gotHttpSnapshot) {
        es.close();
        if (eventSourceRef.current === es) eventSourceRef.current = null;
        setRunning(false);
        if (activeDebateIdRef.current === activeDebateId) {
          showToast(tr("无法加载该讨论（可能已被删除）", "Failed to load debate (it may have been deleted)"));
          setActiveDebateId(null);
          void refreshDebates();
        }
      } else if (es.readyState === EventSource.CLOSED && !runningRef.current) {
        setRunning(false);
      }
    };

    es.addEventListener("round_start", (e) => {
      const data = parse(e as MessageEvent);
      setRunning(true);
      setActiveDebate((prev) =>
        prev
          ? {
              ...prev,
              status: "running",
              currentRound: Number(data.roundNumber ?? prev.currentRound),
              maxRounds: Number(data.maxRounds ?? prev.maxRounds),
            }
          : prev
      );
      void refreshDebates();
    });

    es.addEventListener("turn_start", (e) => {
      const data = parse(e as MessageEvent);
      const turn = data.turn as Turn | undefined;
      if (!turn) return;
      setTurns((prev) => (prev.some((t) => t.id === turn.id) ? prev : [...prev, turn]));
    });

    es.addEventListener("turn_delta", (e) => {
      const data = parse(e as MessageEvent);
      const turnId = String(data.turnId ?? "");
      const delta = String(data.delta ?? "");
      if (!turnId || !delta) return;
      setTurns((prev) =>
        prev.map((t) => (t.id === turnId ? { ...t, content: t.content + delta, rawContent: t.rawContent + delta } : t))
      );
    });

    es.addEventListener("tool_start", (e) => {
      const data = parse(e as MessageEvent);
      const turnId = String(data.turnId ?? "");
      const ev = data.toolEvent as ToolEvent | undefined;
      if (!turnId || !ev) return;
      setTurns((prev) =>
        prev.map((t) => {
          if (t.id !== turnId) return t;
          const exists = t.toolEvents.some((x) => x.id === ev.id);
          return {
            ...t,
            toolEvents: exists
              ? t.toolEvents.map((x) => (x.id === ev.id ? ev : x))
              : [...t.toolEvents, ev],
          };
        })
      );
    });

    es.addEventListener("tool_result", (e) => {
      const data = parse(e as MessageEvent);
      const turnId = String(data.turnId ?? "");
      const ev = data.toolEvent as ToolEvent | undefined;
      if (!turnId || !ev) return;
      setTurns((prev) =>
        prev.map((t) => {
          if (t.id !== turnId) return t;
          const exists = t.toolEvents.some((x) => x.id === ev.id);
          return {
            ...t,
            toolEvents: exists
              ? t.toolEvents.map((x) => (x.id === ev.id ? ev : x))
              : [...t.toolEvents, ev],
          };
        })
      );
    });

    es.addEventListener("turn_notice", (e) => {
      const data = parse(e as MessageEvent);
      const turnId = String(data.turnId ?? "");
      const message = String(data.message ?? "");
      if (!turnId || !message) return;
      setNotices((prev) => ({ ...prev, [turnId]: [...(prev[turnId] ?? []), message] }));
    });

    es.addEventListener("map_updated", () => setMapVersion(v => v + 1));
    es.addEventListener("turn_done", (e) => {
      const data = parse(e as MessageEvent);
      const turn = data.turn as Turn | undefined;
      if (!turn) return;
      setTurns((prev) =>
        prev.some((t) => t.id === turn.id) ? prev.map((t) => (t.id === turn.id ? turn : t)) : [...prev, turn]
      );
    });

    es.addEventListener("synthesis_start", (e) => {
      const data = parse(e as MessageEvent);
      const turn = data.turn as Turn | undefined;
      if (!turn) return;
      setTurns((prev) =>
        prev.some((t) => t.id === turn.id) ? prev.map((t) => (t.id === turn.id ? turn : t)) : [...prev, turn]
      );
    });

    es.addEventListener("synthesis_delta", (e) => {
      const data = parse(e as MessageEvent);
      const turnId = String(data.turnId ?? "");
      const delta = String(data.delta ?? "");
      if (!turnId || !delta) return;
      setTurns((prev) =>
        prev.map((t) => (t.id === turnId ? { ...t, content: t.content + delta, rawContent: t.rawContent + delta } : t))
      );
    });

    es.addEventListener("synthesis_done", (e) => {
      const data = parse(e as MessageEvent);
      const turn = data.turn as Turn | undefined;
      const sources = (data.sources as Citation[]) ?? [];
      if (turn) {
        setTurns((prev) => prev.map((t) => (t.id === turn.id ? turn : t)));
        if (turn.status === "done") {
          setSynthesisStale(false);
          setActiveDebate((prev) =>
            prev
              ? {
                  ...prev,
                  synthesisContent: turn.content,
                  synthesisSources: sources,
                }
              : prev
          );
        }
      }
    });

    es.addEventListener("project_memory_updated", (e) => {
      const data = parse(e as MessageEvent);
      const s = data.summary as
        | { decisionsAdded?: number; decisionsSuperseded?: number; evidenceUpserted?: number; notesUpdated?: number }
        | undefined;
      void refreshDebates();
      if (s) {
        showToast(
          tr(
            `项目知识库已同步：+${s.decisionsAdded ?? 0} 共识` +
              (s.decisionsSuperseded ? `（推翻 ${s.decisionsSuperseded} 条旧结论）` : "") +
              ` · +${s.evidenceUpserted ?? 0} 去重证据 · 更新 ${s.notesUpdated ?? 0} 张模型关注卡`,
            `Project KB synced: +${s.decisionsAdded ?? 0} decisions` +
              (s.decisionsSuperseded ? ` (${s.decisionsSuperseded} superseded)` : "") +
              ` · +${s.evidenceUpserted ?? 0} evidence · ${s.notesUpdated ?? 0} watchlists updated`
          )
        );
      }
    });

    es.addEventListener("project_memory_error", (e) => {
      const data = parse(e as MessageEvent);
      showToast(
        tr(
          `项目知识库同步失败（已回滚）：${String(data.message ?? "未知错误")}`,
          `Project KB sync failed (rolled back): ${String(data.message ?? "Unknown error")}`
        )
      );
    });

    es.addEventListener("debate_done", (e) => {
      const data = parse(e as MessageEvent);
      const status = String(data.status ?? "consensus") as DebateStatus;
      setRunning(false);
      if (data.synthesisStale === true) {
        setSynthesisStale(true);
      }
      setActiveDebate((prev) => (prev ? { ...prev, status } : prev));
      void refreshDebates();
      es.close();
    });

    es.addEventListener("debate_error", (e) => {
      const data = parse(e as MessageEvent);
      setRunning(false);
      const status = (data.status ?? "error") as DebateStatus;
      setActiveDebate((prev) => (prev ? { ...prev, status } : prev));
      showToast(
        tr(
          `讨论出错：${String(data.message ?? "未知错误")}`,
          `Debate error: ${String(data.message ?? "Unknown error")}`
        )
      );
      void refreshDebates();
      es.close();
    });

    return () => {
      disposed = true;
      snapshotVersion.current++;
      es.close();
    };
  }, [activeDebateId, streamKey, refreshDebates, showToast]);

  // Stalled-SSE polling fallback while a debate is actively running (handles proxy buffering / mobile drops)
  useEffect(() => {
    if (!activeDebateId || !running) return;
    const id = activeDebateId;
    const timer = setInterval(() => {
      if (activeDebateIdRef.current !== id) return;
      if (Date.now() - lastSseEventAtRef.current < 3000) return;
      const version = snapshotVersion.current;
      api
        .getDebate(id)
        .then((res) => {
          if (activeDebateIdRef.current !== id || version !== snapshotVersion.current) return;
          snapshotVersion.current++;
          const { turns: fetchedTurns = [], ...debateMeta } = res.debate;
          setActiveDebate(debateMeta);
          setTurns(fetchedTurns);
          setRunning(res.running);
          if (!res.running) void refreshDebates();
        })
        .catch(() => {
          // transient mobile network hiccup
        });
    }, 2500);
    return () => clearInterval(timer);
  }, [activeDebateId, running, refreshDebates]);

  // Refresh active debate cleanly when returning to the mobile tab
  useEffect(() => {
    const syncOnReturn = () => {
      if (document.visibilityState !== "visible") return;
      const id = activeDebateIdRef.current;
      if (!id) return;
      const version = snapshotVersion.current;
      api
        .getDebate(id)
        .then((res) => {
          if (activeDebateIdRef.current !== id || version !== snapshotVersion.current) return;
          snapshotVersion.current++;
          const { turns: fetchedTurns = [], ...debateMeta } = res.debate;
          setActiveDebate(debateMeta);
          setTurns(fetchedTurns);
          setRunning(res.running);
          if (
            res.running &&
            (!eventSourceRef.current || eventSourceRef.current.readyState === EventSource.CLOSED)
          ) {
            setStreamKey((k) => k + 1);
          }
        })
        .catch(() => {
          // ignore
        });
    };
    document.addEventListener("visibilitychange", syncOnReturn);
    window.addEventListener("pageshow", syncOnReturn);
    return () => {
      document.removeEventListener("visibilitychange", syncOnReturn);
      window.removeEventListener("pageshow", syncOnReturn);
    };
  }, []);

  async function handleCreateProject(name: string): Promise<ProjectSummary> {
    const { project } = await api.createProject({ name });
    await refreshDebates();
    showToast(tr(`已创建项目「${project.name}」`, `Created project "${project.name}"`));
    return project;
  }

  async function handleCreateDebate(payload: {
    topic: string;
    context?: string;
    maxRounds: number;
    studio?: { maskIdentities?: boolean; quick?: boolean; useSeatEffort?: boolean; host?: boolean; scoring?: boolean; workerId?: string; workerModel?: string; audit?: boolean };
    anonymousMode: boolean;
    searchMode: SearchMode;
    projectId?: string | null;
    useProjectMemory?: boolean;
    participants: Array<{
      providerId: string;
      model: string;
      roleHint?: string;
      reasoningEffort?: ReasoningEffort;
    }>;
    synthesizer?: { providerId: string; model: string; reasoningEffort?: ReasoningEffort } | null;
  }) {
    const { debate } = await api.createDebate({ ...payload, language: locale });
    // Immediately hydrate cache & state so mobile shows the new debate with zero blank loading screen
    debateCacheRef.current.set(debate.id, { debate, turns: [] });
    setComposerDraft(null);
    setNotices({});
    setActiveDebate(debate);
    setTurns([]);
    setRunning(true);
    setActiveDebateId(debate.id);
    setStreamKey((k) => k + 1);
    // Follow the destination selected in the composer, including standalone discussions.
    const nextProjectId = debate.projectId ?? null;
    if (activeProjectId !== nextProjectId) setActiveProjectId(nextProjectId);
    else void refreshDebates();
  }

  async function handleChairChat(
    message: string,
    mode: ChairFollowUpMode,
    extraRounds = 1
  ): Promise<boolean> {
    const targetId = activeDebateId;
    if (!targetId) return false;
    try {
      await api.chairChat(targetId, { message, mode, extraRounds });
      if (activeDebateIdRef.current === targetId) {
        setRunning(true);
        setStreamKey((k) => k + 1);
      }
      return true;
    } catch (err) {
      showToast(
        tr(
          `发送失败：${err instanceof Error ? err.message : String(err)}`,
          `Failed to send: ${err instanceof Error ? err.message : String(err)}`
        )
      );
      return false;
    }
  }

  async function handleInterject(message: string): Promise<boolean> {
    const targetId = activeDebateId;
    if (!targetId) return false;
    try {
      if (!message && activeDebate?.studio?.quick) await api.resume(targetId);
      else await api.interject(targetId, message, 1);
      if (running && activeDebate?.studio?.quick) return true;
      if (activeDebateIdRef.current === targetId) {
        setRunning(true);
        setStreamKey((k) => k + 1);
      }
      return true;
    } catch (err) {
      showToast(
        tr(
          `插话失败：${err instanceof Error ? err.message : String(err)}`,
          `Interjection failed: ${err instanceof Error ? err.message : String(err)}`
        )
      );
      return false;
    }
  }

  async function handleRetryTurn(turnId: string) {
    const targetId = activeDebateId;
    if (!targetId) return;
    try {
      await api.retryTurn(targetId, turnId);
      if (activeDebateIdRef.current === targetId) {
        setRunning(true);
        setStreamKey((k) => k + 1);
        showToast(tr("正在重新调用该模型…", "Retrying model turn…"));
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  function handleCloneDebate(d: Debate) {
    setComposerDraft({
      topic: d.topic,
      context: d.context,
      maxRounds: d.maxRounds,
      anonymousMode: d.anonymousMode,
      maskIdentities: d.studio?.maskIdentities,
      searchMode: d.searchMode,
      projectId: d.projectId,
      useProjectMemory: d.useProjectMemory,
      synthesizer: d.synthesizer
        ? {
            providerId: d.synthesizer.providerId,
            model: d.synthesizer.model,
            ...(d.synthesizer.reasoningEffort
              ? { reasoningEffort: d.synthesizer.reasoningEffort }
              : {}),
          }
        : null,
      participants: d.participants.map((p) => ({
        providerId: p.providerId,
        model: p.model,
        roleHint: p.roleHint,
        ...(p.reasoningEffort ? { reasoningEffort: p.reasoningEffort } : {}),
      })),
    });
    setActiveDebateId(null);
  }

  async function handleSynthesize(synthesizer?: {
    providerId: string;
    model: string;
    reasoningEffort?: ReasoningEffort;
  }) {
    const targetId = activeDebateId;
    if (!targetId) return;
    try {
      await api.synthesize(targetId, synthesizer);
      if (activeDebateIdRef.current === targetId) {
        if (synthesizer) {
          showToast(
            tr(
              `已切换总结模型为 ${synthesizer.model}${synthesizer.reasoningEffort ? ` (${synthesizer.reasoningEffort})` : ""}，正在生成新版本报告…`,
              `Switched synthesizer to ${synthesizer.model}${synthesizer.reasoningEffort ? ` (${synthesizer.reasoningEffort})` : ""}, generating new report…`
            )
          );
        }
        setRunning(true);
        setStreamKey((k) => k + 1);
      }
    } catch (err) {
      showToast(
        tr(
          activeDebate?.studio?.maskIdentities ? "总结启动失败，匿名展示已隐藏详情。" : `总结启动失败：${err instanceof Error ? err.message : String(err)}`,
          activeDebate?.studio?.maskIdentities ? "Failed to start synthesis. Details hidden." : `Failed to start synthesis: ${err instanceof Error ? err.message : String(err)}`
        )
      );
    }
  }

  async function handleShutdown() {
    try {
      await api.shutdown();
    } catch (err) {
      showToast(
        tr(
          `关闭失败：${err instanceof Error ? err.message : String(err)}`,
          `Shutdown failed: ${err instanceof Error ? err.message : String(err)}`
        )
      );
      return;
    }
    // Verify the local server actually exited before showing confirmation (#21)
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 200));
      try {
        const res = await fetch("/api/health");
        if (!res.ok) {
          setShutdownDone(true);
          return;
        }
      } catch {
        setShutdownDone(true);
        return;
      }
    }
    showToast(
      tr(
        "服务未能及时退出，请双击 stop-roundtable.vbs 重试",
        'Server did not exit in time. Double-click "stop-roundtable.vbs" to stop it.'
      )
    );
  }

  async function handleCancel() {
    const targetId = activeDebateId;
    if (!targetId) return;
    try {
      await api.cancel(targetId);
      if (activeDebateIdRef.current === targetId) {
        setRunning(false);
      }
      await refreshDebates();
    } catch (err) {
      showToast(
        tr(
          `停止失败：${err instanceof Error ? err.message : String(err)}`,
          `Stop failed: ${err instanceof Error ? err.message : String(err)}`
        )
      );
    }
  }

  async function handleEditHistory(id: string, patch: Partial<Pick<DebateSummary, "title" | "pinned">>) {
    await api.editDebateHistory(id, patch);
    const { title } = patch;
    if (title) {
      const cached = debateCacheRef.current.get(id);
      if (cached) cached.debate = { ...cached.debate, title };
      setActiveDebate(prev => prev?.id === id ? { ...prev, title } : prev);
    }
    setDebates(prev => prev.map(d => d.id === id ? { ...d, ...patch } : d)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt));
  }

  async function handleDelete(id: string) {
    await api.deleteDebate(id);
    debateCacheRef.current.delete(id);
    setDebates(prev => prev.filter(d => d.id !== id));
    if (activeDebateIdRef.current === id) {
      setActiveDebateId(null);
      setComposerDraft(null);
      setMenu(false);
    }
    void refreshDebates().catch(err => showToast(String(err)));
  }

  function openSettings(tab: "discussion" | "subscriptions" | "api" | "search" = "subscriptions") {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }

  const activeDebateProject = activeDebate?.projectId
    ? projects.find((p) => p.id === activeDebate.projectId) ?? null
    : null;

  if (shutdownDone) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-stone-50 px-6">
        <div className="max-w-sm rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-sm">
          <div className="text-lg font-semibold text-stone-900">
            {tr("AI Forum 本地服务已安全关闭", "AI Forum Server Stopped")}
          </div>
          <p className="mt-2 text-sm text-stone-500">
            {tr(
              "你可以直接关闭此浏览器标签页。下次双击 start-roundtable.vbs 或桌面快捷方式即可重新打开。",
              "You can close this tab now. Double-click start-roundtable.vbs or the desktop shortcut to start again."
            )}
          </p>
        </div>
      </div>
    );
  }

  const isMatchedDebate = Boolean(activeDebateId && activeDebate && activeDebate.id === activeDebateId);

  return (
    <div className="app-shell flex h-dvh w-full flex-col overflow-hidden bg-[#f7f6f2] text-stone-900 md:flex-row"
      onKeyDown={e => { if (e.key === "Escape") setMenu(false); }}>
      <div className="flex shrink-0 items-center gap-2 border-b border-stone-200 bg-white px-2 md:hidden">
        <button type="button" aria-expanded={menu} aria-controls="navigation"
          aria-label={tr("讨论菜单", "Discussion menu")} onClick={() => setMenu(!menu)}
          className="grid size-11 place-items-center rounded-lg">
          {menu ? <X size={20} /> : <Menu size={20} />}
        </button>
        <strong className="text-sm">Roundtable AI</strong>
        <button type="button" className="ml-auto min-h-11 px-2 text-sm"
          onClick={() => { setMenu(false); openSettings("discussion"); }}>{tr("设置", "Settings")}</button>
      </div>
      <div id="navigation" className={`${menu ? "block" : "hidden"} min-h-0 overflow-y-auto md:block md:shrink-0`}>
      <Sidebar
        debates={debates}
        projects={projects}
        activeProjectId={activeProjectId}
        activeId={activeDebateId}
        discovery={activeDebateId && (!isMatchedDebate || activeDebate?.studio?.maskIdentities) ? null : discovery}
        providers={providers}
        onSelectProject={(id) => {
          setActiveProjectId(id);
        }}
        onCreateProject={async (name) => {
          const p = await handleCreateProject(name);
          setActiveProjectId(p.id);
        }}
        onOpenProjectKb={(id) => { setMenu(false); setKbProjectId(id); }}
        onSelect={(id) => {
          setMenu(false);
          setActiveDebateId(id);
          setStreamKey((k) => k + 1);
        }}
        onNew={() => {
          setMenu(false);
          setComposerDraft(null);
          setActiveDebateId(null);
        }}
        onEditHistory={handleEditHistory}
        onDelete={handleDelete}
        onOpenSettings={(tab) => { setMenu(false); openSettings(tab); }}
        onShutdown={handleShutdown}
      />
      </div>

      <main className={`relative min-h-0 min-w-0 flex-1 overflow-hidden ${menu ? "hidden md:block" : ""}`}>
        {activeDebateId ? (
          isMatchedDebate && activeDebate ? (
            <DebateView
              key={activeDebate.id}
              debate={activeDebate}
              project={activeDebateProject}
              providers={providers}
              turns={turns}
              running={running}
              synthesisStale={synthesisStale}
              mapVersion={mapVersion}
              notices={notices}
              onOpenProjectKb={(id) => setKbProjectId(id)}
              onInterject={handleInterject}
              onChairChat={handleChairChat}
              onRetryTurn={handleRetryTurn}
              onCloneDebate={handleCloneDebate}
              onSynthesize={handleSynthesize}
              onCancel={handleCancel}
            />
          ) : (
            <div className="flex h-full items-center justify-center">
              <div className="space-y-3 text-center">
                <div className="mx-auto h-7 w-7 animate-spin rounded-full border-2 border-stone-300 border-t-stone-800" />
                <div className="text-xs text-stone-500">{tr("正在载入讨论记录…", "Loading debate…")}</div>
              </div>
            </div>
          )
        ) : (
          <NewDebateComposer
            providers={providers}
            projects={projects}
            defaultProjectId={activeProjectId}
            initialDraft={composerDraft}
            settings={settings}
            onCreateProject={handleCreateProject}
            onCreate={handleCreateDebate}
            onOpenSettings={openSettings}
          />
        )}
      </main>

      {kbProjectId && (
        <ProjectMemoryModal
          projectId={kbProjectId}
          providers={providers}
          onClose={() => setKbProjectId(null)}
          onChanged={refreshDebates}
          onDeleted={async (deletedId) => {
            if (activeProjectId === deletedId) setActiveProjectId(null);
            await refreshAll();
            showToast(
              tr("项目已删除（原有讨论保留为未归属）", "Project deleted (existing debates kept unassigned)")
            );
          }}
        />
      )}

      {settingsOpen && (
        <ProviderSettings
          initialTab={settingsTab}
          providers={providers}
          presets={presets}
          discovery={discovery}
          settings={settings}
          onClose={() => setSettingsOpen(false)}
          onRefresh={refreshAll}
        />
      )}

      {toast && (
        <div className="fixed bottom-5 right-5 z-50 rounded-xl border border-stone-800 bg-stone-900 px-4 py-2.5 text-xs font-medium text-white shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}
