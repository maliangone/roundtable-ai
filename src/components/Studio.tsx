import { Credits } from "./Credits.tsx";
import { useEffect, useRef, useState } from "react";
import { ViewpointMap } from "./ViewpointMap.tsx";
import { Square, Volume2 } from "lucide-react";
import { api, type Debate, type Turn } from "../api.ts";
import { useI18n } from "../i18n.tsx";

export function ReadAloud({ text }: { text: string }) {
  const { tr } = useI18n();
  const [playing, setPlaying] = useState(false);
  const current = useRef<SpeechSynthesisUtterance | null>(null);
  useEffect(() => {
    const stop = () => {
      if (current.current) {
        current.current = null;
        window.speechSynthesis.cancel();
        setPlaying(false);
      }
    };
    window.addEventListener("roundtable-stop", stop);
    return () => {
      window.removeEventListener("roundtable-stop", stop);
      stop();
    };
  }, [text]);
  if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return null;
  function toggle() {
    window.dispatchEvent(new Event("roundtable-stop"));
    if (playing) return;
    const chunks = text.replace(/https?:\/\/\S+|[#*_`]/g, "").match(/[\s\S]{1,180}(?:[。！？.!?\s]|$)|[\s\S]{1,180}/g) ?? [];
    function next() {
      const part = chunks.shift();
      if (!part) {
        current.current = null;
        setPlaying(false);
        return;
      }
      const voice = new SpeechSynthesisUtterance(part);
      voice.lang = /[\u3400-\u9fff]/.test(text) ? "zh-CN" : "en-US";
      voice.onend = () => { if (current.current === voice) next(); };
      voice.onerror = () => {
        if (current.current === voice) {
          current.current = null;
          setPlaying(false);
        }
      };
      current.current = voice;
      window.speechSynthesis.speak(voice);
    }
    setPlaying(true);
    next();
  }
  const title = playing ? tr("停止", "Stop") : tr("朗读", "Read aloud");
  return <button type="button" title={title} aria-label={title} onClick={toggle} className="rounded p-1 text-stone-600 hover:bg-stone-100">
    {playing ? <Square size={14} /> : <Volume2 size={15} />}
  </button>;
}

function safeParseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as T) : null;
  } catch {
    return null;
  }
}

export function Studio({ debate, turns, running, jump, ask, mapVersion }: {
  mapVersion: number;
  ask: (question: string) => void;
  debate: Debate; turns: Turn[]; running: boolean; jump: (id: string, round: number) => void;
}) {
  const { tr } = useI18n();
  const [calls, setCalls] = useState<Awaited<ReturnType<typeof api.calls>>>([]);
  const [details, setDetails] = useState<Record<number, Awaited<ReturnType<typeof api.callDetail>>>>({});
  const [error, setError] = useState(false);
  const { host, workerId, audit } = debate.studio ?? {};
  const progress = turns.filter(t => t.status !== "streaming").map(t => t.id + t.status).join();
  useEffect(() => {
    if (!host && !workerId && !audit) return;
    let stale = false;
    const timer = setTimeout(() => api.calls(debate.id).then(rows => {
      if (!stale) { setCalls(rows); setError(false); }
    }).catch(() => { if (!stale) setError(true); }), 100);
    return () => { stale = true; clearTimeout(timer); };
  }, [debate.id, progress, running, host, workerId, audit, mapVersion]);

  const auxiliary = calls.filter(c => c.kind === "host" || c.kind === "codex" || c.kind.startsWith("helper/"));
  const extraTokens = auxiliary.reduce((n, c) => {
    const u = safeParseJson<{ totalTokens?: number }>(c.usage);
    return n + (typeof u?.totalTokens === "number" ? u.totalTokens : 0);
  }, 0);
  const cache = auxiliary.reduce((sum, c) => {
    const u = safeParseJson<{ cachedInputTokens?: number; inputTokens?: number }>(c.usage);
    if (typeof u?.cachedInputTokens === "number" && typeof u?.inputTokens === "number") {
      sum.read += u.cachedInputTokens;
      sum.input += u.inputTokens;
    }
    return sum;
  }, { read: 0, input: 0 });
  const rounds = Array.from({ length: debate.currentRound || 1 }, (_, i) => i + 1);
  const defaultOpen = Boolean(debate.studio?.host || debate.studio?.quick || debate.studio?.scoring);
  return <details open={defaultOpen} className="rounded-xl border border-stone-200 bg-white p-3 text-xs text-stone-700">
    <summary className="cursor-pointer font-medium">{tr("实时观点图", "Live discussion map")} · R{rounds.length}
      {audit && tr(" · 上下文审计", " · Context audit")}</summary>
    <div className="mt-1 space-y-2 sm:mt-3">
      <ViewpointMap debate={debate} turns={turns} calls={calls} jump={jump} ask={ask} />
      {debate.studio?.scoring && <Credits debate={debate} turns={turns} calls={calls} jump={jump} />}
      <details>
        <summary className="cursor-pointer">{tr("轮次与分歧", "Rounds and disputes")} · {rounds.length}</summary>
      {rounds.map(round => {
        const seats = turns.filter(t => t.roundNumber === round && t.participantId && t.roundType !== "synthesis");
        const disputes = [...new Set(seats.flatMap(t => t.stance?.disagreements ?? []))];
        return <div key={round}>
          <div className="flex items-center gap-2">
            <b>R{round}</b>
            <div className="flex min-w-0 flex-1 gap-1">
              {debate.participants.map(p => {
                const t = seats.findLast(s => s.participantId === p.id);
                const color = !t ? "bg-stone-100" : t.status === "error" ? "bg-rose-100" :
                  t.status === "streaming" ? "animate-pulse bg-sky-100" :
                  t.stance?.disagreements.length ? "bg-amber-100" : "bg-emerald-100";
                return <button key={p.id} disabled={!t} title={p.displayName + " · " + (t?.status ?? "…")}
                  onClick={() => t && jump(t.id, round)} className={`min-w-0 flex-1 truncate rounded py-1 text-stone-800 ${color}`}>
                  {p.anonymousLabel.slice(-1)} {t?.status === "done" ? "✓" : t?.status === "error" ? "×" : "…"}
                </button>;
              })}
            </div>
            <span>{seats.filter(t => t.status === "done").length}/{debate.studio?.quick ? 6 : debate.participants.length}</span>
          </div>
          {disputes.length > 0 && <details className="mt-1 text-amber-800">
            <summary className="cursor-pointer">{tr("未决分歧", "Open disputes")} · {disputes.length}</summary>
            {disputes.map(d => <p key={d} className="break-words">{d}</p>)}
          </details>}
        </div>;
      })}
      </details>
      {auxiliary.length > 0 && <p>{tr("主持与小兵另计", "Additional host and helper usage")} · {auxiliary.length} {tr("次调用", "calls")} · {extraTokens.toLocaleString()} {tr("个已报告 token", "reported tokens")}
        {cache.input > 0 && ` · ${tr("缓存命中", "Cache hit")} ${(100 * cache.read / cache.input).toFixed(1)}%`}</p>}
      {error && <p>{tr("无法加载调用记录", "Unable to load calls")}</p>}
      {!debate.studio?.maskIdentities && calls.length > 0 && <details>
        <summary className="cursor-pointer">{tr("调用记录", "Calls")} · {calls.length}</summary>
        {calls.map(row => {
          const c = { ...row, ...details[row.id] };
          return <details key={c.id} className="ml-2 mt-1" onToggle={e => {
            if (!e.currentTarget.open || !audit || (details[c.id] && c.usage !== null)) return;
            api.callDetail(debate.id, c.id).then(value => setDetails(prev => ({ ...prev, [c.id]: value })))
              .catch(() => setError(true));
          }}>
          <summary className="cursor-pointer">#{c.id} · R{c.roundNumber} · {c.kind} · {c.model} · {turns.find(t => t.id === c.turnId)?.anonymousLabel}</summary>
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-stone-50 p-2">
            {(() => {
              const p = safeParseJson<{ systemPrompt?: string; userPrompt?: string }>(c.prompts);
              return p
                ? (["systemPrompt", "userPrompt"] as const).map(k => k + "\n" + (p[k] ?? "") + "\n\n")
                : null;
            })()}
            {c.result}{"\n"}{c.usage}
          </pre>
        </details>; })}
      </details>}
    </div>
  </details>;
}
