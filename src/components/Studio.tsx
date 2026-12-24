import { useEffect, useRef, useState } from "react";
import { Square, Volume2 } from "lucide-react";
import { api, type Debate, type Turn } from "../api.ts";
import { useI18n } from "../i18n.tsx";

export function Avatar({ label }: { label: string }) {
  const index = Math.max(0, label.slice(-1).toUpperCase().charCodeAt(0) - 65);
  return <span className="text-xl" aria-hidden>{Array.from("🦊🐼🐯🐸🐨🐵🐰🐱🐶🦁")[index % 10] ?? "🤖"}</span>;
}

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

export function Studio({ debate, turns, running, jump }: {
  debate: Debate; turns: Turn[]; running: boolean; jump: (id: string, round: number) => void;
}) {
  const { tr } = useI18n();
  const [calls, setCalls] = useState<Awaited<ReturnType<typeof api.calls>>>([]);
  const [error, setError] = useState(false);
  const { host, workerId, audit } = debate.studio ?? {};
  const progress = turns.map(t => t.id + t.status).join();
  useEffect(() => {
    if (!host && !workerId && !audit) return;
    let stale = false;
    api.calls(debate.id).then(rows => {
      if (!stale) { setCalls(rows); setError(false); }
    }).catch(() => { if (!stale) setError(true); });
    return () => { stale = true; };
  }, [debate.id, progress, running, host, workerId, audit]);

  const auxiliary = calls.filter(c => c.kind === "host" || c.kind === "codex");
  const extraTokens = auxiliary.reduce((n, c) => n + (c.usage ? JSON.parse(c.usage)?.totalTokens ?? 0 : 0), 0);
  const rounds = Array.from({ length: debate.currentRound || 1 }, (_, i) => i + 1);
  return <details open={true} className="rounded-xl border border-stone-200 bg-white p-3 text-xs text-stone-700">
    <summary className="cursor-pointer font-medium">{tr("实时观点与分歧", "Live positions and disputes")} · R{rounds.length}
      {audit && tr(" · 上下文审计", " · Context audit")}</summary>
    <div className="mt-1 space-y-2 sm:mt-3">
      <table className="w-full table-fixed text-left">
        <thead><tr><th className="w-1/4">{tr("席位", "Seat")}</th><th>{tr("最新观点 / 主持追问", "Latest point / chair question")}</th><th className="w-1/4">{tr("分歧", "Disputes")}</th></tr></thead>
        <tbody>{debate.participants.map(p => {
          const last = turns.findLast(t => t.participantId === p.id && t.status === "done" && t.roundType !== "synthesis");
          const note = last && calls.findLast(c => c.kind === "host" && c.turnId === last.id)?.result;
          const point = note || last?.stance?.summary || last?.content || "…";
          return <tr key={p.id} className="border-t border-stone-100 align-top">
            <td className="break-words py-2 pr-2">{p.anonymousLabel} · {p.displayName}</td>
            <td className="break-words py-2 pr-2">{note && <b className="text-indigo-700">{tr("主持 · ", "Chair · ")}</b>}
              {point.slice(0, 200)}{point.length > 200 && "…"}</td>
            <td className="break-words py-2">{last?.stance?.disagreements.join(" / ").slice(0, 100) || "—"}</td>
          </tr>;
        })}</tbody>
      </table>
      {rounds.map(round => {
        const seats = turns.filter(t => t.roundNumber === round && t.participantId && t.roundType !== "synthesis");
        const disputes = [...new Set(seats.flatMap(t => t.stance?.disagreements ?? []))];
        return <div key={round}>
          <div className="flex items-center gap-2">
            <b>R{round}</b>
            <div className="flex min-w-0 flex-1 gap-1">
              {debate.participants.map(p => {
                const t = seats.find(s => s.participantId === p.id);
                const color = !t ? "bg-stone-100" : t.status === "error" ? "bg-rose-100" :
                  t.status === "streaming" ? "animate-pulse bg-sky-100" :
                  t.stance?.disagreements.length ? "bg-amber-100" : "bg-emerald-100";
                return <button key={p.id} disabled={!t} title={p.displayName + " · " + (t?.status ?? "…")}
                  onClick={() => t && jump(t.id, round)} className={`min-w-0 flex-1 truncate rounded py-1 text-stone-800 ${color}`}>
                  {p.anonymousLabel.slice(-1)} {t?.status === "done" ? "✓" : t?.status === "error" ? "×" : "…"}
                </button>;
              })}
            </div>
            <span>{seats.filter(t => t.status === "done").length}/{debate.participants.length}</span>
          </div>
          {disputes.length > 0 && <details className="mt-1 text-amber-800">
            <summary className="cursor-pointer">{tr("未决分歧", "Open disputes")} · {disputes.length}</summary>
            {disputes.map(d => <p key={d} className="break-words">{d}</p>)}
          </details>}
        </div>;
      })}
      {auxiliary.length > 0 && <p>{tr("主持与小兵另计", "Additional host and helper usage")} · {auxiliary.length} {tr("次调用", "calls")} · {extraTokens.toLocaleString()} {tr("个已报告 token", "reported tokens")}</p>}
      {error && <p>{tr("无法加载调用记录", "Unable to load calls")}</p>}
      {calls.length > 0 && <details>
        <summary className="cursor-pointer">{tr("调用记录", "Calls")} · {calls.length}</summary>
        {calls.map(c => <details key={c.id} className="ml-2 mt-1">
          <summary className="cursor-pointer">#{c.id} · R{c.roundNumber} · {c.kind} · {c.model} · {turns.find(t => t.id === c.turnId)?.anonymousLabel}</summary>
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-stone-50 p-2">
            {c.prompts && ["systemPrompt", "userPrompt"].map(k => k + "\n" + JSON.parse(c.prompts!)[k] + "\n\n")}
            {c.result}{"\n"}{c.usage}
          </pre>
        </details>)}
      </details>}
    </div>
  </details>;
}
