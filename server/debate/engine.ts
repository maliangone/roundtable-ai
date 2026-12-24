import { randomUUID } from "node:crypto";
import {
  isValidReasoningEffort,
  type AdapterEvent,
  type DebateLanguage,
  type DebateRecord,
  DebateStatus,
  ModelRunner,
  ParticipantConfig,
  ProviderRecord,
  ReasoningEffort,
  SearchMode,
  type AppSettings,
  type ModelRunInput,
  ToolEvent,
  TurnRecord,
} from "../types.ts";
import {
  createDebate,
  getDebateById,
  getProviderById,
  getSettings,
  getTurnById,
  insertTurn,
  listProviders,
  listTurnsByDebate,
  updateDebate,
  updateTurn,
} from "../db.ts";
import { chairPrompts } from "./chair.ts";
import { helpers } from "../../shared/helpers.ts";
import { agenda, withWorker, studioRunner, type JobCache } from "./studio.ts";
import { defaultModelRunner } from "../providers/adapters/index.ts";
import {
  applyDebateToProjectMemory,
  buildProjectMemoryContext,
  makeModelKey,
  parseMemoryUpdates,
} from "../project/memory.ts";
import { evaluateConsensus, mergeCitations, parseStance } from "./consensus.ts";
import { buildChatPrompts, buildDebatePrompts, buildOpeningPrompts, buildSynthesisPrompts } from "./prompts.ts";

export interface SsePayload {
  type: string;
  debateId: string;
  timestamp: number;
  [key: string]: unknown;
}

type Subscriber = (event: SsePayload) => void;

const PARTICIPANT_COLORS = [
  "#2563eb",
  "#7c3aed",
  "#059669",
  "#d97706",
  "#dc2626",
  "#0891b2",
  "#db2777",
  "#4f46e5",
  "#65a30d",
  "#ea580c",
];
const ANON_LABELS = ["方案 A", "方案 B", "方案 C", "方案 D", "方案 E", "方案 F", "方案 G", "方案 H", "方案 I", "方案 J"];
const ANON_LABELS_EN = [
  "Proposal A",
  "Proposal B",
  "Proposal C",
  "Proposal D",
  "Proposal E",
  "Proposal F",
  "Proposal G",
  "Proposal H",
  "Proposal I",
  "Proposal J",
];

export interface CreateDebateInput {
  topic: string;
  context?: string;
  maxRounds?: number;
  studio?: { quick?: boolean; host?: boolean; scoring?: boolean; workerId?: string; workerModel?: string; audit?: boolean };
  anonymousMode?: boolean;
  searchMode?: SearchMode;
  language?: DebateLanguage;
  projectId?: string | null;
  useProjectMemory?: boolean;
  participants: Array<{
    providerId: string;
    model: string;
    roleHint?: string;
    reasoningEffort?: ReasoningEffort;
  }>;
  synthesizer?: { providerId: string; model: string; reasoningEffort?: ReasoningEffort } | null;
}

interface LiveTurnBuffer {
  token: number;
  content: string;
  rawContent: string;
  toolEvents: ToolEvent[];
}

interface ActiveDebateState {
  controller: AbortController;
  subscribers: Set<Subscriber>;
  runningPromise: Promise<void> | null;
  runToken: number;
  chatToken?: number;
  jobs?: JobCache;
  liveTurns: Map<string, LiveTurnBuffer>;
}

export class DebateManager {
  private active = new Map<string, ActiveDebateState>();
  private runner: ModelRunner;
  private providerLookup: (id: string) => ProviderRecord | null;
  private settingsLookup: () => Pick<AppSettings, "search" | "helpers">;

  constructor(deps?: {
    runner?: ModelRunner;
    providerLookup?: (id: string) => ProviderRecord | null;
    settingsLookup?: () => Pick<AppSettings, "search" | "helpers">;
  }) {
    this.runner = deps?.runner ?? defaultModelRunner;
    this.providerLookup = deps?.providerLookup ?? getProviderById;
    this.settingsLookup = deps?.settingsLookup ?? getSettings;
  }

  private getOrCreateState(debateId: string): ActiveDebateState {
    let state = this.active.get(debateId);
    if (!state) {
      state = {
        controller: new AbortController(),
        subscribers: new Set(),
        runningPromise: null,
        runToken: 0,
        liveTurns: new Map(),
      };
      this.active.set(debateId, state);
    }
    return state;
  }

  private cleanupIfIdle(debateId: string, promiseRef?: Promise<void>) {
    const s = this.active.get(debateId);
    if (!s) return;
    if (promiseRef && s.runningPromise === promiseRef) {
      s.runningPromise = null;
      s.jobs = undefined;
    }
    if (s.subscribers.size === 0 && !s.runningPromise && s.liveTurns.size === 0) {
      this.active.delete(debateId);
    }
  }

  subscribe(debateId: string, fn: Subscriber): () => void {
    const state = this.getOrCreateState(debateId);
    state.subscribers.add(fn);
    return () => {
      state.subscribers.delete(fn);
      if (state.subscribers.size === 0 && !state.runningPromise && state.liveTurns.size === 0) {
        this.active.delete(debateId);
      }
    };
  }

  private emit(debateId: string, type: string, data: Record<string, unknown> = {}) {
    const state = this.active.get(debateId);
    if (!state || state.subscribers.size === 0) return;
    const payload: SsePayload = {
      type,
      debateId,
      timestamp: Date.now(),
      ...data,
    };
    for (const sub of state.subscribers) {
      try {
        sub(payload);
      } catch {
        // ignore closed subscribers
      }
    }
  }

  getTurnsSnapshot(debateId: string): TurnRecord[] {
    const persisted = listTurnsByDebate(debateId);
    const liveMap = this.active.get(debateId)?.liveTurns;
    if (!liveMap || liveMap.size === 0) return persisted;
    return persisted.map((t) => {
      const live = liveMap.get(t.id);
      if (!live || t.status !== "streaming") return t;
      return {
        ...t,
        content: live.content,
        rawContent: live.rawContent,
        toolEvents: live.toolEvents.map((ev) => ({ ...ev })),
      };
    });
  }

  isRunning(debateId: string): boolean {
    return Boolean(this.active.get(debateId)?.runningPromise);
  }

  async waitForCompletion(debateId: string): Promise<void> {
    while (true) {
      const p = this.active.get(debateId)?.runningPromise;
      if (!p) break;
      await p;
    }
  }

  createAndStartDebate(input: CreateDebateInput): DebateRecord {
    if (input.participants.length < 2 || input.participants.length > 10) {
      throw new Error("请选择 2 至 10 位参会模型");
    }

    const lang: DebateLanguage = input.language === "en" ? "en" : "zh";
    const anonPool = lang === "en" ? ANON_LABELS_EN : ANON_LABELS;

    const participants: ParticipantConfig[] = input.participants.map((p, idx) => {
      const provider = this.providerLookup(p.providerId);
      if (!provider) {
        throw new Error(`未找到服务商: ${p.providerId}`);
      }
      const cleanName = provider.name.replace(/\s*\(本机订阅\)/, "");
      const roleHint = p.roleHint?.trim().slice(0, 120) || undefined;
      const providerDefaultEffort = isValidReasoningEffort(
        provider.extra?.userDefaultReasoningEffort
      )
        ? provider.extra.userDefaultReasoningEffort
        : undefined;
      const effectiveEffort = p.reasoningEffort ?? providerDefaultEffort;
      return {
        id: `p-${idx + 1}-${randomUUID().slice(0, 6)}`,
        providerId: provider.id,
        model: p.model || provider.defaultModel,
        displayName: cleanName,
        anonymousLabel: anonPool[idx] ?? (lang === "en" ? `Proposal ${idx + 1}` : `方案 ${idx + 1}`),
        color: PARTICIPANT_COLORS[idx % PARTICIPANT_COLORS.length],
        ...(roleHint ? { roleHint } : {}),
        ...(effectiveEffort ? { reasoningEffort: effectiveEffort } : {}),
      };
    });

    let synthesizer: ParticipantConfig | null = participants[0];
    if (input.synthesizer) {
      const sp = this.providerLookup(input.synthesizer.providerId);
      if (sp) {
        const synthModel = input.synthesizer.model || sp.defaultModel;
        const matchedParticipant = participants.find(
          (p) => p.providerId === sp.id && p.model === synthModel
        );
        const spDefaultEffort = isValidReasoningEffort(sp.extra?.userDefaultReasoningEffort)
          ? sp.extra.userDefaultReasoningEffort
          : undefined;
        const synthEffort =
          input.synthesizer.reasoningEffort ??
          matchedParticipant?.reasoningEffort ??
          spDefaultEffort;
        synthesizer = {
          id: "synthesizer",
          providerId: sp.id,
          model: synthModel,
          displayName: sp.name.replace(/\s*\(本机订阅\)/, ""),
          anonymousLabel: lang === "en" ? "Synthesizer" : "综合官",
          color: "#0f172a",
          ...(synthEffort ? { reasoningEffort: synthEffort } : {}),
        };
      }
    }

    const maxRounds = Math.min(Math.max(input.maxRounds ?? 3, 2), 6);
    const title = input.topic.trim().replace(/\s+/g, " ").slice(0, 48);

    const selection = input.studio?.workerId ?? this.settingsLookup().helpers?.selection;
    const debate = createDebate({
      id: randomUUID(),
      title: title || (lang === "en" ? "Untitled Debate" : "未命名讨论"),
      topic: input.topic.trim(),
      context: (input.context ?? "").trim(),
      status: "running",
      maxRounds,
      studio: { ...input.studio, workerId: selection === "off" ? undefined : selection },
      currentRound: 0,
      anonymousMode: input.anonymousMode ?? true,
      searchMode: input.searchMode ?? "auto",
      language: lang,
      projectId: input.projectId || null,
      useProjectMemory: input.useProjectMemory ?? true,
      synthesizer,
      participants,
      synthesisContent: "",
      synthesisSources: [],
    });

    const state = this.getOrCreateState(debate.id);
    const token = ++state.runToken;
    state.controller = new AbortController();
    const p = this.runLoop(debate.id, 1, maxRounds, state.controller.signal, token).finally(() =>
      this.cleanupIfIdle(debate.id, p)
    );
    state.runningPromise = p;

    return debate;
  }

  interjectAndContinue(debateId: string, message: string, extraRounds = 1): TurnRecord {
    const debate = getDebateById(debateId);
    if (!debate) throw new Error("未找到该讨论");
    const live = this.active.get(debateId);
    const chatting = this.isRunning(debateId) && debate.studio?.quick && live && live.chatToken === live.runToken;
    if (this.isRunning(debateId) && !chatting) throw new Error("当前讨论正在运行中，请先等待本轮完成或取消");

    const nextRound = Math.max(debate.currentRound + 1, 2);
    const loopEndRound = nextRound + Math.max(extraRounds, 1) - 1;
    const nextMax = Math.max(debate.maxRounds, loopEndRound);

    const humanTurn = insertTurn({
      id: randomUUID(),
      debateId,
      roundNumber: chatting ? debate.currentRound : nextRound,
      roundType: "human",
      participantId: null,
      providerId: null,
      model: null,
      displayName: debate.language === "en" ? "Human Moderator" : "人类主持人",
      anonymousLabel: null,
      content: message.trim(),
      rawContent: message.trim(),
      stance: null,
      toolEvents: [],
      citations: [],
      status: "done",
      errorMessage: null,
      durationMs: 0,
    });

    if (chatting) {
      this.emit(debateId, "turn_done", { turn: humanTurn });
      return humanTurn;
    }
    updateDebate(debateId, {
      status: "running",
      maxRounds: nextMax,
      currentRound: nextRound,
    });

    const state = this.getOrCreateState(debateId);
    const token = ++state.runToken;
    state.controller = new AbortController();
    this.emit(debateId, "turn_done", { turn: humanTurn });

    const p = this.runLoop(debateId, nextRound, loopEndRound, state.controller.signal, token).finally(() =>
      this.cleanupIfIdle(debateId, p)
    );
    state.runningPromise = p;

    return humanTurn;
  }

  private finalizeStreamingTurns(debateId: string, reason: string) {
    const state = this.active.get(debateId);
    const turns = listTurnsByDebate(debateId);
    const now = Date.now();
    for (const t of turns) {
      if (t.status === "streaming") {
        const live = state?.liveTurns.get(t.id);
        const content = live?.content ?? t.content;
        const rawContent = live?.rawContent ?? t.rawContent;
        const rawTools = live?.toolEvents ?? t.toolEvents;
        const toolEvents: ToolEvent[] = rawTools.map((ev) =>
          ev.status === "running"
            ? { ...ev, status: "error", summary: reason, endedAt: now }
            : ev
        );
        updateTurn(t.id, { content, rawContent, toolEvents, status: "error", errorMessage: reason });
        this.emit(debateId, "turn_done", {
          turn: { ...t, content, rawContent, toolEvents, status: "error", errorMessage: reason },
        });
      }
    }
    state?.liveTurns.clear();
  }

  forceSynthesize(
    debateId: string,
    customSynthesizer?: { providerId: string; model: string; reasoningEffort?: ReasoningEffort } | null
  ): void {
    const debate = getDebateById(debateId);
    if (!debate) throw new Error("未找到该讨论");

    if (customSynthesizer) {
      const sp = this.providerLookup(customSynthesizer.providerId);
      if (!sp) {
        throw new Error(`未找到指定的总结模型服务商: ${customSynthesizer.providerId}`);
      }
      const nextSynth: ParticipantConfig = {
        id: "synthesizer",
        providerId: sp.id,
        model: customSynthesizer.model || sp.defaultModel,
        displayName: sp.name.replace(/\s*\(本机订阅\)/, ""),
        anonymousLabel: debate.language === "en" ? "Synthesizer" : "综合官",
        color: "#0f172a",
        ...(customSynthesizer.reasoningEffort
          ? { reasoningEffort: customSynthesizer.reasoningEffort }
          : {}),
      };
      updateDebate(debateId, { synthesizer: nextSynth });
    }

    const state = this.getOrCreateState(debateId);
    // Finalize all superseded streaming turns atomically BEFORE starting synthesis (High #2)
    this.finalizeStreamingTurns(debateId, "已提前总结，此回合被中断");
    const token = ++state.runToken;
    const prevController = state.controller;
    state.controller = new AbortController();
    prevController.abort(new Error("已被强制总结取代"));

    updateDebate(debateId, { status: "running" });

    const p = this.runSynthesisOnly(debateId, state.controller.signal, token).finally(() =>
      this.cleanupIfIdle(debateId, p)
    );
    state.runningPromise = p;
  }

  retryTurn(debateId: string, turnId: string): TurnRecord {
    const debate = getDebateById(debateId);
    if (!debate) throw new Error("未找到该讨论");
    if (this.isRunning(debateId)) throw new Error("当前讨论正在运行中，请先等待本轮完成或停止");

    const target = getTurnById(turnId);
    if (!target || target.debateId !== debateId) {
      throw new Error("未找到要重试的发言记录");
    }
    if (target.roundType !== "opening" && target.roundType !== "debate") {
      throw new Error("仅支持重试参会模型的辩论回合");
    }
    const participant = debate.participants.find((p) => p.id === target.participantId);
    if (!participant) {
      throw new Error("未找到对应的参会模型配置");
    }

    const state = this.getOrCreateState(debateId);
    const token = ++state.runToken;
    state.controller = new AbortController();
    const prevStatus = debate.status;

    updateTurn(target.id, {
      content: "",
      rawContent: "",
      stance: null,
      toolEvents: [],
      citations: [],
      status: "streaming",
      errorMessage: null,
      durationMs: 0,
      usage: null,
    });
    updateDebate(debateId, { status: "running" });

    const resetTurn: TurnRecord = {
      ...target,
      content: "",
      rawContent: "",
      stance: null,
      toolEvents: [],
      citations: [],
      status: "streaming",
      errorMessage: null,
      durationMs: 0,
      usage: null,
    };

    const transcript = listTurnsByDebate(debateId);
    const historyTurns = debate.studio?.quick
      ? transcript.slice(0, transcript.findIndex(t => t.id === target.id))
      : transcript.filter(t => t.id !== target.id);
    const signal = state.controller.signal;

    const p = (async () => {
      try {
        await this.executeParticipantTurn(
          debate,
          participant,
          historyTurns,
          target.roundNumber,
          target.roundType as "opening" | "debate",
          signal,
          token,
          resetTurn
        );
        if (state.runToken !== token) return;
        // Recompute consensus on the latest debate round so status never goes stale (#8)
        const latestTurns = listTurnsByDebate(debateId);
        const latestDebateRound = latestTurns
          .filter((t) => t.roundType === "debate")
          .reduce((max, t) => Math.max(max, t.roundNumber), 0);
        let latestStatus: DebateStatus = prevStatus === "running" ? "deadlock" : prevStatus;
        let evalRes = evaluateConsensus([]);
        if (latestDebateRound > 0) {
          const roundDoneTurns = latestTurns.filter(
            (t) => t.roundNumber === latestDebateRound && t.roundType === "debate" && t.status === "done"
          );
          evalRes = evaluateConsensus(
            roundDoneTurns.map((t) => t.stance),
            debate.participants.length
          );
          latestStatus = evalRes.reached ? "consensus" : "deadlock";
        }
        updateDebate(debateId, { status: latestStatus });
        this.emit(debateId, "debate_done", {
          status: latestStatus,
          consensus: evalRes,
          synthesisStale: Boolean(debate.synthesisContent),
        });
      } catch (err) {
        if (state.runToken !== token) return;
        if (signal.aborted) {
          updateDebate(debateId, { status: "cancelled" });
          this.emit(debateId, "debate_done", { status: "cancelled" });
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        updateDebate(debateId, { status: "error" });
        this.emit(debateId, "debate_error", { message });
      }
    })();
    p.finally(() => this.cleanupIfIdle(debateId, p));
    state.runningPromise = p;

    return resetTurn;
  }

  cancelAllDebates(): void {
    for (const id of Array.from(this.active.keys())) {
      this.cancelDebate(id);
    }
  }

  cancelDebate(debateId: string): void {
    const state = this.active.get(debateId);
    if (state) {
      state.runToken++;
      state.controller.abort(new Error("用户已取消讨论"));
      state.runningPromise = null;
    }
    this.finalizeStreamingTurns(debateId, "已取消");
    const debate = getDebateById(debateId);
    if (debate && debate.status === "running") {
      updateDebate(debateId, { status: "cancelled" });
      this.emit(debateId, "debate_done", { status: "cancelled" });
    }
  }

  private async runSynthesisOnly(debateId: string, signal: AbortSignal, token: number) {
    const state = this.getOrCreateState(debateId);
    try {
      const debate = getDebateById(debateId);
      if (!debate) return;
      const allTurns = listTurnsByDebate(debateId);
      // Evaluate the LATEST attempted discussion round (including failed turns), NEVER an earlier round (High #4)
      const latestAttemptedRound = allTurns
        .filter((t) => t.roundType === "opening" || t.roundType === "debate")
        .reduce((max, t) => Math.max(max, t.roundNumber), 0);
      const lastRoundStances =
        latestAttemptedRound >= 2
          ? allTurns
              .filter((t) => t.roundNumber === latestAttemptedRound && t.roundType === "debate" && t.status === "done")
              .map((t) => t.stance)
          : [];
      const evalRes = evaluateConsensus(lastRoundStances, debate.participants.length);
      await this.executeSynthesis(debate, allTurns, evalRes.reached, evalRes.openDisagreements, signal, token);
      if (state.runToken !== token) return;
      const finalStatus: DebateStatus = evalRes.reached ? "consensus" : "deadlock";
      updateDebate(debateId, { status: finalStatus });
      this.emit(debateId, "debate_done", { status: finalStatus, consensus: evalRes });
    } catch (err) {
      if (state.runToken !== token) return;
      if (signal.aborted) {
        updateDebate(debateId, { status: "cancelled" });
        this.emit(debateId, "debate_done", { status: "cancelled" });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      updateDebate(debateId, { status: "error" });
      this.emit(debateId, "debate_error", { message });
    }
  }

  private async runLoop(
    debateId: string,
    startRound: number,
    maxRounds: number,
    signal: AbortSignal,
    token: number
  ) {
    const state = this.getOrCreateState(debateId);
    try {
      let consensusReached = false;
      let openDisagreements: string[] = [];
      let lastEval = evaluateConsensus([]);

      for (let round = startRound; round <= maxRounds; round++) {
        if (signal.aborted || state.runToken !== token) return;
        const debate = getDebateById(debateId);
        if (!debate) return;

        const roundType = round === 1 ? "opening" : "debate";
        updateDebate(debateId, { currentRound: round, status: "running" });
        this.emit(debateId, "round_start", { roundNumber: round, roundType, maxRounds });

        state.jobs = new Map();
        const historyTurns = listTurnsByDebate(debateId);
        let successfulTurns: TurnRecord[];
        if (debate.studio?.quick) {
          state.chatToken = token;
          successfulTurns = [];
          try {
            for (const p of debate.participants) {
              if (signal.aborted || state.runToken !== token) return;
              const turn = await this.executeParticipantTurn(debate, p, listTurnsByDebate(debateId), round, roundType, signal, token);
              if (turn.status === "done") successfulTurns.push(turn);
            }
          } finally {
            if (state.chatToken === token) state.chatToken = undefined;
          }
        } else {
          const settled = await Promise.allSettled(
            debate.participants.map(p => this.executeParticipantTurn(debate, p, historyTurns, round, roundType, signal, token))
          );
          successfulTurns = settled.flatMap(r => r.status === "fulfilled" && r.value.status === "done" ? [r.value] : []);
        }
        if (signal.aborted || state.runToken !== token) return;
        if (successfulTurns.length && debate.studio?.host) {
          if (debate.studio.quick) state.chatToken = token;
          try {
            await this.chairRound(debate, round, signal, token);
          } finally {
            if (state.chatToken === token) state.chatToken = undefined;
          }
          if (signal.aborted || state.runToken !== token) return;
        }
        state.jobs = undefined;
        const interrupted = debate.studio?.quick && listTurnsByDebate(debateId).some(t =>
          t.roundType === "human" && !historyTurns.some(old => old.id === t.id));
        if (interrupted && round === maxRounds) {
          maxRounds++;
          updateDebate(debateId, { maxRounds });
        }
        if (successfulTurns.length === 0) {
          throw new Error(`第 ${round} 轮所有模型均调用失败，请检查订阅登录态、API Key 或网络连接。`);
        }

        if (roundType === "debate") {
          lastEval = evaluateConsensus(
            successfulTurns.map((t) => t.stance),
            debate.participants.length
          );
          if (interrupted) lastEval = { ...lastEval, reached: false };
          consensusReached = lastEval.reached;
          openDisagreements = lastEval.openDisagreements;
        }

        this.emit(debateId, "round_done", {
          roundNumber: round,
          roundType,
          consensus: lastEval,
        });

        if (consensusReached) {
          break;
        }
      }

      if (signal.aborted || state.runToken !== token) return;

      const latestDebate = getDebateById(debateId);
      if (!latestDebate) return;
      const allTurns = listTurnsByDebate(debateId);
      await this.executeSynthesis(latestDebate, allTurns, consensusReached, openDisagreements, signal, token);

      if (state.runToken !== token) return;
      const finalStatus: DebateStatus = consensusReached ? "consensus" : "deadlock";
      updateDebate(debateId, { status: finalStatus });
      this.emit(debateId, "debate_done", { status: finalStatus, consensus: lastEval });
    } catch (err) {
      if (state.runToken !== token) return;
      if (signal.aborted) {
        updateDebate(debateId, { status: "cancelled" });
        this.emit(debateId, "debate_done", { status: "cancelled" });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      updateDebate(debateId, { status: "error" });
      this.emit(debateId, "debate_error", { message });
    }
  }

  private async chairRound(debate: DebateRecord, round: number, signal: AbortSignal, token: number) {
    const chair = debate.synthesizer ?? debate.participants[0];
    const provider = this.providerLookup(chair.providerId);
    if (!provider?.enabled) return;
    const transcript = listTurnsByDebate(debate.id);
    const last = transcript.findLast(t => t.roundNumber === round && t.participantId && t.status === "done");
    if (!last) return;
    try {
      await this.callFor(debate, round, last.id)("host", {
        provider, model: chair.model, reasoningEffort: chair.reasoningEffort,
        searchMode: "off", searchSettings: this.settingsLookup().search, signal, onEvent: () => {},
        ...chairPrompts(debate, transcript, round),
      });
    } catch {
      // Existing speeches and votes stay valid when the optional chair is unavailable.
    }
    if (this.active.get(debate.id)?.runToken === token) this.emit(debate.id, "map_updated", { round });
  }

  private callFor(debate: DebateRecord, round: number, turnId: string) {
    const call = studioRunner(this.runner, debate, round, turnId);
    return (kind: "seat" | "host" | "synthesis", input: ModelRunInput) => {
      const selection = debate.studio?.workerId;
      if (!selection) return call(kind, input);
      const pinned = selection === "auto" ? null : this.providerLookup(selection);
      const pool = helpers(selection === "auto" ? listProviders() : pinned ? [pinned] : [], selection);
      const profiles = this.settingsLookup().helpers?.profiles;
      const candidates = pool.map(provider => {
        const profile = profiles?.find(p => p.providerId === provider.id);
        const model = (pinned && debate.studio?.workerModel) || profile?.model || provider.defaultModel;
        const levels = (provider.extra.modelReasoningLevels as Record<string, unknown> | undefined)?.[model];
        const effort = Array.isArray(levels) && !levels.includes(profile?.effort) ? undefined : profile?.effort;
        return { provider, model, effort };
      }).filter(c => c.model);
      if (!candidates.length) {
        input.onEvent({ type: "notice", message: debate.language === "en" ? "No available helper" : "暂无可用小兵，继续独立作答" });
        return call(kind, input);
      }
      return withWorker(call, kind, input, candidates, this.active.get(debate.id)?.jobs);
    };
  }

  private async executeParticipantTurn(
    debate: DebateRecord,
    participant: ParticipantConfig,
    historyTurns: TurnRecord[],
    roundNumber: number,
    roundType: "opening" | "debate",
    signal: AbortSignal,
    token: number,
    existingTurn?: TurnRecord
  ): Promise<TurnRecord> {
    const state = this.getOrCreateState(debate.id);
    const startMs = Date.now();
    const turn =
      existingTurn ??
      insertTurn({
        id: randomUUID(),
        debateId: debate.id,
        roundNumber,
        roundType,
        participantId: participant.id,
        providerId: participant.providerId,
        model: participant.model,
        displayName: participant.displayName,
        anonymousLabel: participant.anonymousLabel,
        content: "",
        rawContent: "",
        stance: null,
        toolEvents: [],
        citations: [],
        status: "streaming",
        errorMessage: null,
        durationMs: 0,
      });

    const liveBuffer: LiveTurnBuffer = { token, content: "", rawContent: "", toolEvents: [] };
    state.liveTurns.set(turn.id, liveBuffer);
    this.emit(debate.id, "turn_start", { turn });

    const provider = this.providerLookup(participant.providerId);
    if (!provider) {
      const msg = `未找到服务商 ${participant.providerId}`;
      const durationMs = Date.now() - startMs;
      if (state.liveTurns.get(turn.id)?.token === token) state.liveTurns.delete(turn.id);
      if (state.runToken !== token) {
        return { ...turn, status: "error", errorMessage: msg, durationMs };
      }
      updateTurn(turn.id, { status: "error", errorMessage: msg, durationMs });
      const errTurn: TurnRecord = { ...turn, status: "error", errorMessage: msg, durationMs };
      this.emit(debate.id, "turn_done", { turn: errTurn });
      return errTurn;
    }

    const effectiveSearchMode: SearchMode =
      debate.searchMode === "off"
        ? "off"
        : provider.searchMode === "off"
          ? "off"
          : debate.searchMode === "local"
            ? "local"
            : provider.searchMode === "local"
              ? "local"
              : debate.searchMode === "native" || provider.searchMode === "native"
                ? "native"
                : "auto";

    const projectMemoryBlock =
      debate.projectId && debate.useProjectMemory
        ? buildProjectMemoryContext(debate.projectId, makeModelKey(participant.providerId, participant.model))
        : "";

    const prompts = debate.studio?.quick
      ? buildChatPrompts(debate, participant, historyTurns, roundNumber, projectMemoryBlock)
      : roundType === "opening"
        ? buildOpeningPrompts(debate, participant, projectMemoryBlock, effectiveSearchMode)
        : buildDebatePrompts(debate, participant, historyTurns, roundNumber, projectMemoryBlock, effectiveSearchMode);

    const toolEvents: ToolEvent[] = [];
    const toolMap = new Map<string, ToolEvent>();
    let rawContent = "";

    const handleEvent = (ev: AdapterEvent) => {
      if (state.runToken !== token) return;
      if (ev.type === "delta") {
        rawContent += ev.text;
        if (debate.studio?.quick) return;
        liveBuffer.content = rawContent;
        liveBuffer.rawContent = rawContent;
        this.emit(debate.id, "turn_delta", { turnId: turn.id, roundNumber, delta: ev.text });
      } else if (ev.type === "tool_start") {
        const existing = toolMap.get(ev.id);
        if (existing) {
          existing.input = ev.input || existing.input;
        } else {
          const item: ToolEvent = {
            id: ev.id,
            name: ev.name,
            input: ev.input,
            isNative: ev.isNative,
            status: "running",
            startedAt: Date.now(),
          };
          toolMap.set(ev.id, item);
          toolEvents.push(item);
        }
        liveBuffer.toolEvents = toolEvents;
        this.emit(debate.id, "tool_start", {
          turnId: turn.id,
          toolEvent: toolMap.get(ev.id),
        });
      } else if (ev.type === "tool_result") {
        let existing = toolMap.get(ev.id);
        if (!existing) {
          existing = {
            id: ev.id,
            name: ev.name,
            input: "",
            isNative: ev.isNative,
            status: ev.error ? "error" : "done",
            startedAt: Date.now(),
            endedAt: Date.now(),
          };
          toolMap.set(ev.id, existing);
          toolEvents.push(existing);
        }
        existing.summary = ev.summary;
        existing.urls = ev.urls;
        existing.status = ev.error ? "error" : "done";
        existing.endedAt = Date.now();
        liveBuffer.toolEvents = toolEvents;
        this.emit(debate.id, "tool_result", { turnId: turn.id, toolEvent: existing });
      } else if (ev.type === "notice") {
        this.emit(debate.id, "turn_notice", { turnId: turn.id, message: ev.message });
      }
    };

    try {
      const searchSettings = this.settingsLookup().search;
      const call = this.callFor(debate, roundNumber, turn.id);
      const focus = debate.studio?.host && !existingTurn ? agenda(debate.id, roundNumber - 1, turn.id) : null;
      if (focus) prompts.userPrompt += (debate.language === "en" ? "\n\nChair questions: " : "\n\n主持人追问：") + focus;
      const input = {
        provider,
        model: participant.model,
        systemPrompt: prompts.systemPrompt,
        userPrompt: prompts.userPrompt,
        searchMode: effectiveSearchMode,
        searchSettings,
        reasoningEffort: participant.reasoningEffort,
        signal,
        onEvent: handleEvent,
      };
      const runResult = await call("seat", input);

      const finalRaw = runResult.text || rawContent;
      const parsed = roundType === "debate" ? parseStance(finalRaw) : { cleanContent: finalRaw.trim(), stance: null };
      if (parsed.stance?.reviews) {
        const eligible = new Set(historyTurns.filter(t => t.roundNumber === roundNumber - 1 &&
          t.participantId && t.participantId !== participant.id && t.status === "done" &&
          (t.roundType === "opening" || t.roundType === "debate")).map(t => t.anonymousLabel?.slice(-1)));
        const filtered = parsed.stance.reviews.filter(r => eligible.has(r.seat));
        if (debate.studio?.scoring && !debate.studio.quick && filtered.length) parsed.stance.reviews = filtered;
        else delete parsed.stance.reviews;
      }
      if (debate.studio?.quick) {
        parsed.cleanContent = Array.from(parsed.cleanContent).slice(0, 200).join("");
        if (!parsed.cleanContent) throw new Error("Empty chat reply");
      }
      const durationMs = Date.now() - startMs;

      const now = Date.now();
      const finalizedToolEvents: ToolEvent[] = runResult.toolEvents.map((ev) =>
        ev.status === "running"
          ? { ...ev, status: "error", summary: "未返回结束状态", endedAt: now }
          : ev
      );

      if (state.liveTurns.get(turn.id)?.token === token) state.liveTurns.delete(turn.id);
      if (state.runToken !== token) {
        return { ...turn, content: parsed.cleanContent, rawContent: finalRaw, status: "done", durationMs };
      }

      updateTurn(turn.id, {
        content: parsed.cleanContent,
        rawContent: finalRaw,
        stance: parsed.stance,
        toolEvents: finalizedToolEvents,
        citations: runResult.citations,
        status: "done",
        durationMs,
        usage: runResult.usage ?? null,
      });

      const doneTurn: TurnRecord = {
        ...turn,
        content: parsed.cleanContent,
        rawContent: finalRaw,
        stance: parsed.stance,
        toolEvents: finalizedToolEvents,
        citations: runResult.citations,
        status: "done",
        durationMs,
        usage: runResult.usage ?? null,
      };
      this.emit(debate.id, "turn_done", { turn: doneTurn });
      if (debate.studio?.host && existingTurn && state.runToken === token) {
        await this.chairRound(debate, roundNumber, signal, token);
      }
      return doneTurn;
    } catch (err) {
      const durationMs = Date.now() - startMs;
      const now = Date.now();
      const message = signal.aborted ? "已取消" : err instanceof Error ? err.message : String(err);
      const finalizedTools: ToolEvent[] = toolEvents.map((ev) =>
        ev.status === "running"
          ? { ...ev, status: "error", summary: message, endedAt: now }
          : ev
      );
      if (state.liveTurns.get(turn.id)?.token === token) state.liveTurns.delete(turn.id);
      // NEVER mutate DB if this run token has been superseded by cancel/retry/forceSynthesize (High #1)
      if (state.runToken !== token) {
        return {
          ...turn,
          content: rawContent,
          rawContent,
          toolEvents: finalizedTools,
          status: "error",
          errorMessage: message,
          durationMs,
        };
      }
      updateTurn(turn.id, {
        content: rawContent,
        rawContent,
        toolEvents: finalizedTools,
        status: "error",
        errorMessage: message,
        durationMs,
      });
      const errTurn: TurnRecord = {
        ...turn,
        content: rawContent,
        rawContent,
        toolEvents: finalizedTools,
        status: "error",
        errorMessage: message,
        durationMs,
      };
      this.emit(debate.id, "turn_done", { turn: errTurn });
      return errTurn;
    }
  }

  private async executeSynthesis(
    debate: DebateRecord,
    allTurns: TurnRecord[],
    consensusReached: boolean,
    openDisagreements: string[],
    signal: AbortSignal,
    token: number
  ) {
    const state = this.getOrCreateState(debate.id);
    let synthConfig = debate.synthesizer ?? debate.participants[0];

    // If the chosen synthesizer is a participant whose turns ALL failed (unreachable provider),
    // automatically fall back to the first participant that produced at least one successful turn.
    if (synthConfig) {
      const synthTurns = allTurns.filter(
        (t) =>
          (t.roundType === "opening" || t.roundType === "debate") &&
          t.providerId === synthConfig!.providerId &&
          t.model === synthConfig!.model
      );
      const synthAllFailed =
        synthTurns.length > 0 && synthTurns.every((t) => t.status === "error");
      if (synthAllFailed) {
        const fallbackParticipant = debate.participants.find((p) =>
          allTurns.some(
            (t) =>
              (t.roundType === "opening" || t.roundType === "debate") &&
              t.participantId === p.id &&
              t.status === "done"
          )
        );
        if (fallbackParticipant) {
          synthConfig = fallbackParticipant;
        }
      }
    }

    const provider = synthConfig ? this.providerLookup(synthConfig.providerId) : null;
    if (!synthConfig || !provider) {
      throw new Error("未找到有效的总结模型服务商，无法生成综合报告");
    }

    // Build citations exclusively from current successful participant turns (never obsolete synthesis turns)
    const allCitations = mergeCitations(
      allTurns
        .filter((t) => (t.roundType === "opening" || t.roundType === "debate") && t.status === "done")
        .map((t) => t.citations)
    );
    const startMs = Date.now();
    const synthTurn = insertTurn({
      id: randomUUID(),
      debateId: debate.id,
      roundNumber: debate.currentRound + 1,
      roundType: "synthesis",
      participantId: synthConfig.id,
      providerId: synthConfig.providerId,
      model: synthConfig.model,
      displayName:
        debate.language === "en"
          ? `${synthConfig.displayName} · Synthesizer`
          : `${synthConfig.displayName} · 综合官`,
      anonymousLabel: null,
      content: "",
      rawContent: "",
      stance: null,
      toolEvents: [],
      citations: allCitations,
      status: "streaming",
      errorMessage: null,
      durationMs: 0,
    });

    const liveBuffer: LiveTurnBuffer = { token, content: "", rawContent: "", toolEvents: [] };
    state.liveTurns.set(synthTurn.id, liveBuffer);
    this.emit(debate.id, "synthesis_start", { turn: synthTurn, consensusReached });

    const synthMemoryBlock =
      debate.projectId && debate.useProjectMemory
        ? buildProjectMemoryContext(debate.projectId, makeModelKey(synthConfig.providerId, synthConfig.model))
        : "";

    const { systemPrompt, userPrompt } = buildSynthesisPrompts(
      debate,
      allTurns,
      consensusReached,
      openDisagreements,
      synthMemoryBlock
    );

    let text = "";
    try {
      const result = await this.callFor(debate, debate.currentRound, synthTurn.id)("synthesis", {
        provider,
        model: synthConfig.model,
        systemPrompt,
        userPrompt,
        searchMode: "off",
        searchSettings: this.settingsLookup().search,
        reasoningEffort: synthConfig.reasoningEffort,
        signal,
        onEvent: (ev) => {
          if (state.runToken !== token) return;
          if (ev.type === "delta") {
            text += ev.text;
            if (debate.studio?.quick) return;
            liveBuffer.content = text;
            liveBuffer.rawContent = text;
            this.emit(debate.id, "synthesis_delta", { turnId: synthTurn.id, delta: ev.text });
          }
        },
      });
      const rawFinalText = (result.text || text).trim();
      const parsedMem = parseMemoryUpdates(rawFinalText);
      const finalText = debate.studio?.quick ? Array.from(parsedMem.cleanContent).slice(0, 200).join("") : parsedMem.cleanContent;
      if (!finalText) {
        throw new Error("总结模型未返回有效内容");
      }
      const durationMs = Date.now() - startMs;

      if (state.liveTurns.get(synthTurn.id)?.token === token) state.liveTurns.delete(synthTurn.id);
      if (state.runToken !== token) return;

      updateTurn(synthTurn.id, {
        content: finalText,
        rawContent: rawFinalText,
        citations: allCitations,
        toolEvents: result.toolEvents,
        status: "done",
        durationMs,
        usage: result.usage ?? null,
      });
      updateDebate(debate.id, {
        synthesisContent: finalText,
        synthesisSources: allCitations,
      });

      this.emit(debate.id, "synthesis_done", {
        turn: {
          ...synthTurn,
          content: finalText,
          rawContent: rawFinalText,
          citations: allCitations,
          toolEvents: result.toolEvents,
          status: "done",
          durationMs,
          usage: result.usage ?? null,
        },
        sources: allCitations,
      });

      if (debate.projectId && debate.useProjectMemory) {
        try {
          const summary = applyDebateToProjectMemory(debate, allTurns, parsedMem.decisions);
          this.emit(debate.id, "project_memory_updated", {
            projectId: debate.projectId,
            summary,
          });
        } catch (memErr) {
          this.emit(debate.id, "project_memory_error", {
            projectId: debate.projectId,
            message: memErr instanceof Error ? memErr.message : String(memErr),
          });
        }
      }
    } catch (err) {
      const msg = signal.aborted ? "已取消" : err instanceof Error ? err.message : String(err);
      const durationMs = Date.now() - startMs;
      if (state.liveTurns.get(synthTurn.id)?.token === token) state.liveTurns.delete(synthTurn.id);
      if (state.runToken !== token) throw err;
      updateTurn(synthTurn.id, {
        content: text,
        rawContent: text,
        status: "error",
        errorMessage: msg,
        durationMs,
      });
      this.emit(debate.id, "synthesis_done", {
        turn: { ...synthTurn, content: text, status: "error", errorMessage: msg, durationMs },
        sources: allCitations,
      });
      // Propagate synthesis failure so callers mark the debate as error instead of false success (#7)
      throw err;
    }
  }
}

export const debateManager = new DebateManager();
