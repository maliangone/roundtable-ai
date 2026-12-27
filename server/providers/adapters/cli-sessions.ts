import type { ModelRunInput, ModelRunResult } from "../../types.ts";
import { getCliSandboxDir, readNdjsonStream } from "./types.ts";

export class SessionLost extends Error {}

// One reader owns stdout for the child's lifetime. Only a terminal event
// releases the current collector, even when stdin remains open.
export function startStream(cmd: string[]) {
  const proc = Bun.spawn(cmd, {
    cwd: getCliSandboxDir(), stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true,
    env: { ...process.env, NO_COLOR: "1", DISABLE_AUTOUPDATER: "1" },
  });
  let pending: { line: (line: string) => boolean; resolve: () => void; reject: (e: unknown) => void } | undefined;
  let closed = false;
  let eof = false;
  function close(error: unknown = new SessionLost("CLI stream closed before result")) {
    if (closed) return;
    closed = true;
    pending?.reject(error);
    pending = undefined;
    try { proc.stdin.end(); } catch {}
    try { proc.kill(); } catch {}
  }
  let diagnostic = "";
  const stderr = proc.stderr.pipeTo(new WritableStream({
    write(chunk) {
      if (diagnostic.length < 400) diagnostic += new TextDecoder().decode(chunk).slice(0, 400);
    },
  })).catch(() => {});
  const reader = readNdjsonStream(proc.stdout, line => {
    if (pending?.line(line)) {
      pending.resolve();
      pending = undefined;
    }
  }).catch(close);
  void reader.then(() => {
    eof = true;
    if (pending) close(new SessionLost(`CLI stream ended: ${diagnostic.trim()}`));
  });

  return {
    close,
    get dead() { return closed || eof || proc.exitCode !== null || proc.signalCode !== null; },
    async send(payload: string, line: (line: string) => boolean, signal: AbortSignal, once = false) {
      signal.throwIfAborted();
      if (this.dead) throw new SessionLost("CLI exited");
      const abort = () => close(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      try {
        await new Promise<void>((resolve, reject) => {
          pending = { line, resolve, reject };
          try {
            proc.stdin.write(payload);
            if (once) proc.stdin.end();
            else void Promise.resolve(proc.stdin.flush()).catch(() => close());
          } catch { close(); }
        });
        if (once) {
          await reader;
          const code = await proc.exited;
          signal.throwIfAborted();
          await stderr;
          if (code !== 0) throw new Error(`CLI exit ${code}: ${diagnostic.trim()}`);
        }
      } finally {
        signal.removeEventListener("abort", abort);
      }
    },
  };
}

export interface CliSession {
  stream?: ReturnType<typeof startStream>;
  threadId?: string;
  claudeCost?: number;
  counters?: Record<string, number>;
}

// agy stream-json and codex exec resume both report running totals.
export function turnCounters(session: CliSession | undefined, totals: Record<string, number>) {
  const before = session?.counters;
  if (session) session.counters = totals;
  return Object.fromEntries(Object.entries(totals).map(([key, value]) =>
    [key, Math.max(0, value - (before?.[key] ?? 0))]));
}

type Run = (input: ModelRunInput, session?: CliSession) => Promise<ModelRunResult>;
interface Entry extends CliSession {
  debate: string;
  config: string;
  turn: string;
  timer?: ReturnType<typeof setTimeout>;
}

export class SeatSessions {
  private entries = new Map<string, Entry>();
  private tails = new Map<string, Promise<void>>();

  constructor(private idleMs = 600_000, private capacity = 10) {}

  private drop(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.entries.delete(key);
    entry.stream?.close();
  }

  clear(debate?: string) {
    for (const [key, entry] of this.entries) {
      if (!debate || entry.debate === debate) this.drop(key);
    }
  }

  async run(input: ModelRunInput, run: Run) {
    const seat = input.seat;
    if (!seat) return run(input);
    const key = JSON.stringify([seat.debateId, seat.participantId]);
    const previous = this.tails.get(key);
    let release!: () => void;
    const tail = new Promise<void>(resolve => { release = resolve; });
    this.tails.set(key, tail);
    try {
      await previous;
      input.signal.throwIfAborted();
      const config = JSON.stringify([input.provider.id, input.provider.protocol, input.provider.extra.cliPath,
        input.model, input.reasoningEffort, input.searchMode, seat.prefix]);
      let entry = this.entries.get(key);
      // Require an exact predecessor in the DB snapshot. A failed, uncommitted
      // or repeated turn (including a helper follow-up) must start clean.
      const missingHistory = input.quickReply && seat.continuation === undefined;
      if (entry && (missingHistory || entry.config !== config || entry.turn !== seat.previous || entry.stream?.dead)) {
        this.drop(key);
        entry = undefined;
      }
      const warm = !!entry;
      if (!entry) {
        if (this.entries.size >= this.capacity) {
          const idle = [...this.entries].find(([, e]) => e.timer);
          if (!idle) return await run(input);
          this.drop(idle[0]);
        }
        entry = { debate: seat.debateId, config, turn: seat.turnId };
      }
      clearTimeout(entry.timer);
      entry.timer = undefined;
      entry.turn = seat.turnId;
      this.entries.delete(key);
      this.entries.set(key, entry);
      let emitted = false;
      try {
        // Preserve any budget, chair focus and helper directory appended by the engine.
        const continuation = seat.continuation !== undefined && input.userPrompt.startsWith(seat.original)
          ? seat.continuation + input.userPrompt.slice(seat.original.length)
          : input.userPrompt;
        if (warm && continuation !== input.userPrompt) seat.recordPrompt?.(continuation);
        const result = await run(warm ? {
          ...input,
          userPrompt: continuation,
          onEvent(event) {
            if (event.type !== "notice") emitted = true;
            input.onEvent(event);
          },
        } : input, entry);
        if (!entry.stream && !entry.threadId) this.drop(key);
        return result;
      } catch (error) {
        this.drop(key);
        // Never replay streamed output or observable tool calls.
        if (warm && error instanceof SessionLost && !emitted && !input.signal.aborted) {
          seat.recordPrompt?.(input.userPrompt);
          entry = { debate: seat.debateId, config, turn: seat.turnId };
          this.entries.set(key, entry);
          try {
            const result = await run(input, entry);
            if (!entry.stream && !entry.threadId) this.drop(key);
            return result;
          } catch (retryError) {
            this.drop(key);
            throw retryError;
          }
        }
        throw error;
      } finally {
        if (this.entries.get(key) === entry) {
          entry.timer = setTimeout(() => this.drop(key), this.idleMs);
          entry.timer.unref();
        }
      }
    } finally {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}

export const cliSessions = new SeatSessions();
process.on("exit", () => cliSessions.clear());
