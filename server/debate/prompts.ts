import { chatMemory, seatId } from "./chat.ts";
import { rubric } from "./rubric.ts";
import { compact } from "./studio.ts";
import type { DebateRecord, ParticipantConfig, SearchMode, TurnRecord } from "../types.ts";
import { labelForTurn } from "./consensus.ts";

// Keep durable decisions near the front and the personal watchlist at the end.
function memoryBlock(text = "") {
  return text.length <= 6000 ? text : text.slice(0, 4950) + "\n[…]\n" + text.slice(-1000);
}

function formatContextBlock(debate: DebateRecord): string {
  const isEn = debate.language === "en";
  const parts = [`## ${isEn ? "Discussion Topic" : "讨论议题"}\n${debate.topic.trim()}`];
  if (debate.context.trim()) {
    parts.push(`## ${isEn ? "Context & Constraints" : "背景与约束条件"}\n${debate.context.trim()}`);
  }
  return parts.join("\n\n");
}

function getParticipantLabel(debate: DebateRecord, participant: ParticipantConfig): string {
  return debate.anonymousMode ? participant.anonymousLabel : `${participant.displayName} (${participant.model})`;
}

export function buildOpeningPrompts(
  debate: DebateRecord,
  participant: ParticipantConfig,
  projectMemoryBlock?: string,
  effectiveSearchMode?: SearchMode,
  seatFirst = false
) {
  const isEn = debate.language === "en";
  const selfLabel = getParticipantLabel(debate, participant);
  const canSearch = (effectiveSearchMode ?? debate.searchMode) !== "off";

  if (isEn) {
    const roleLine = participant.roleHint?.trim()
      ? `Your assigned review lens: focus strongly on "${participant.roleHint.trim()}".`
      : "";

    const systemPrompt = [
      `You are participating in a multi-model roundtable debate. Use the assigned seat below.`,
      seatFirst ? "Blind opening. Propose independently without seeing peer answers."
        : "This is Round 1: Blind Opening. Other participants cannot see your answer, and you cannot see theirs.",
      canSearch
        ? `You may freely use web search tools to verify up-to-date facts, docs, benchmarks, pricing, or community practices, and cite real URLs.`
        : `Web search is disabled. Rely on solid knowledge and explicitly call out uncertain assumptions.`,
      `Respond in clear English (unless the user explicitly asks for another language) with a concrete, opinionated proposal covering:`,
      `1. Core conclusion & recommended approach`,
      `2. Key reasoning & factual evidence (include real URLs if you searched)`,
      `3. Potential risks, edge cases, and trade-offs vs. alternatives`,
      `Keep it crisp and substantive—avoid filler and challenge flawed assumptions.`,
    ]
      .filter(Boolean)
      .join("\n");

    const userPrompt = [
      `Your seat is ${selfLabel}.`, roleLine,
      formatContextBlock(debate),
      memoryBlock(projectMemoryBlock),
      `Please present your independent initial proposal.`,
    ]
      .filter(Boolean)
      .join("\n\n");
    return { systemPrompt, userPrompt };
  }

  const roleLine = participant.roleHint?.trim()
    ? `你的专属评审角色视角：请重点从「${participant.roleHint.trim()}」的角度审视并提出意见。`
    : "";

  const systemPrompt = [
    `你正在参与一场多模型圆桌讨论，请按指定席位发言。`,
    seatFirst ? "独立盲答阶段。请在看不到其他参与者回答的情况下独立提出方案。"
      : "当前是第 1 轮：独立盲答阶段。其他参与者看不到你的回答，你也看不到他们的回答。",
    canSearch
      ? `你可以自由使用联网搜索工具查证最新事实、文档、基准数据、价格或社区实践，并在引用时给出真实 URL。`
      : `当前未开启联网搜索，请基于你的可靠知识进行分析，并坦诚标注不确定的假设。`,
    `请用简体中文（除非用户明确要求其他语言）给出扎实、具体、有取舍的初始方案：`,
    `1. 核心结论与推荐方案`,
    `2. 关键理由与事实依据（若搜索了资料请注明来源链接）`,
    `3. 潜在风险、边界条件与替代方案权衡`,
    `保持简洁锐利、避免空话套话，不要迎合不存在的假设。`,
  ]
    .filter(Boolean)
    .join("\n");

  const userPrompt = [`你是「${selfLabel}」。`, roleLine, formatContextBlock(debate), memoryBlock(projectMemoryBlock), `请独立给出你的初始方案。`]
    .filter(Boolean)
    .join("\n\n");
  return { systemPrompt, userPrompt };
}

export function buildDebatePrompts(
  debate: DebateRecord,
  participant: ParticipantConfig,
  allTurns: TurnRecord[],
  roundNumber: number,
  projectMemoryBlock?: string,
  effectiveSearchMode?: SearchMode,
  seatFirst = false
) {
  const isEn = debate.language === "en";
  const selfLabel = getParticipantLabel(debate, participant);
  const canSearch = (effectiveSearchMode ?? debate.searchMode) !== "off";
  const hasProject = Boolean(debate.projectId && debate.useProjectMemory);

  const participantMap = new Map(debate.participants.map((p) => [p.id, p]));
  const prevRoundTurns = allTurns.filter(
    (t) =>
      (t.roundType === "opening" || t.roundType === "debate") &&
      t.roundNumber < roundNumber &&
      t.status === "done"
  );
  const latestRoundNum = prevRoundTurns.reduce((max, t) => Math.max(max, t.roundNumber), 0);
  const latestPeerTurns = prevRoundTurns.filter((t) => t.roundNumber === latestRoundNum);
  const humanTurns = allTurns.filter(
    (t) => t.roundType === "human" && t.status === "done" && t.roundNumber <= roundNumber
  );

  const earlier = publicNotes(debate, prevRoundTurns.filter(t => t.roundNumber < latestRoundNum));
  const formatPeer = (t: TurnRecord) => {
    const p = t.participantId ? participantMap.get(t.participantId) : undefined;
    const lbl = labelForTurn(debate, p, t);
    const stanceNote =
      t.stance && t.stance.status !== "unknown"
        ? isEn
          ? `\n- Previous stance: ${t.stance.status}${
              t.stance.disagreements.length ? `; open disagreements: ${t.stance.disagreements.join("; ").slice(0, 300)}` : ""
            }`
          : `\n- 上一轮立场：${t.stance.status}${
              t.stance.disagreements.length ? `；未决分歧：${t.stance.disagreements.join("；").slice(0, 300)}` : ""
            }`
        : "";
    const key = debate.studio?.scoring && p ? `[${p.anonymousLabel.slice(-1)}] ` : "";
    return `### ${key}${lbl}${stanceNote}\n${t.content.trim()}`;
  };
  const peerSections = compact(latestPeerTurns, isEn, 16000).map(formatPeer);
  // A resumed CLI already has this seat's prior turns. The other seats
  // responded in parallel, so send every peer, even those stored before us.
  const continuation = seatFirst && latestRoundNum === roundNumber - 1 ? [
    isEn ? `You are [${participant.anonymousLabel.slice(-1)}]. Round ${roundNumber} of ${debate.maxRounds}. Cross-examine peers and end with a stance block.`
         : `你的席位是 [${participant.anonymousLabel.slice(-1)}]。第 ${roundNumber} 轮，共最多 ${debate.maxRounds} 轮。请交叉质询并在末尾附上立场块。`,
    ...humanTurns.filter(t => t.roundNumber === roundNumber)
      .map(t => (isEn ? "Human moderator: " : "人类主持人要求：") + t.content),
    isEn ? `## Previous Round Peer Arguments (Round ${latestRoundNum})` : `## 上一轮其他席位观点（第 ${latestRoundNum} 轮）`,
    compact(latestPeerTurns.filter(t => t.participantId !== participant.id), isEn, 16000)
      .map(formatPeer).join("\n\n---\n\n"),
  ].join("\n\n") : undefined;

  if (isEn) {
    const humanSection =
      humanTurns.length > 0
        ? `\n\n## Human Moderator Guidance / Constraints\n${humanTurns
            .map((h) => `- [Before Round ${h.roundNumber}] ${h.content.trim()}`)
            .join("\n")}\n(Prioritize the moderator's new constraints.)`
        : "";

    const stanceExample = hasProject
      ? `{"status": "agree" | "conditional_agree" | "disagree", "agreements": ["key agreed points"], "disagreements": ["unresolved core disagreements, or [] if fully converged"], "summary": "1-2 sentences summarizing your best integrated solution", "watchlist": ["overwrite-only: up to 5 open doubts or risk perspectives to keep watching in this project; never duplicate shared facts"]}`
      : `{"status": "agree" | "conditional_agree" | "disagree", "agreements": ["key agreed points"], "disagreements": ["unresolved core disagreements, or [] if fully converged"], "summary": "1-2 sentences summarizing your best integrated solution"}`;

    const roleLine = participant.roleHint?.trim()
      ? `Your assigned review lens: keep critiquing and verifying from "${participant.roleHint.trim()}".`
      : "";

    const systemPrompt = [
      "You are participating in a multi-model roundtable debate. Use the assigned seat below.",
      debate.anonymousMode
        ? `All peer arguments are anonymized to eliminate brand bias and sycophancy. Judge strictly on logic, rigor, and evidence.`
        : `Evaluate peer arguments objectively without rubber-stamping.`,
      canSearch
        ? `If any peer cites dubious stats, outdated facts, or unverified claims, actively run web searches to fact-check them.`
        : `Scrutinize every peer's logic and assumptions carefully.`,
      `In this round, you must:`,
      `1. **Cross-Examine**: pinpoint flaws, hidden assumptions, or strong complementary ideas in other proposals.`,
      `2. **Revise & Converge**: honestly adopt stronger peer arguments; defend your stance with concrete evidence if you disagree.`,
      `3. **Structured Stance Block**: at the very end of your reply, **must** include a valid JSON \`\`\`stance fenced block (no comments):`,
      "```stance",
      stanceExample,
      "```",
      `Only set "agree" with empty disagreements [] when you genuinely believe there are no substantive disagreements left. Never fake consensus.`,
      debate.studio?.scoring && rubric(true, false),
      "Cross-Examination & Convergence.",
    ]
      .filter(Boolean)
      .join("\n");

    const seat = [`Your seat is [${participant.anonymousLabel.slice(-1)}] ${selfLabel}.`, roleLine];
    const userPrompt = [
      ...(seatFirst ? seat : []),
      formatContextBlock(debate),
      memoryBlock(projectMemoryBlock),
      humanSection,
      earlier,
      `This is Round ${roundNumber} (of up to ${debate.maxRounds}).`,
      `## Previous Round Arguments (Round ${latestRoundNum})`,
      peerSections.join("\n\n---\n\n"),
      ...(!seatFirst ? seat : []),
      `\nPlease provide your Round ${roundNumber} cross-examination, revision, and stance block.`,
    ]
      .filter(Boolean)
      .join("\n\n");

    return { systemPrompt, userPrompt, continuation };
  }

  const humanSection =
    humanTurns.length > 0
      ? `\n\n## 人类主持人最新指导 / 约束\n${humanTurns
          .map((h) => `- [第 ${h.roundNumber} 轮前] ${h.content.trim()}`)
          .join("\n")}\n（请务必优先遵循主持人的新约束。）`
      : "";

  const stanceExample = hasProject
    ? `{"status": "agree" | "conditional_agree" | "disagree", "agreements": ["已达成共识的要点"], "disagreements": ["尚未解决的核心分歧，若完全达成共识则留空数组 []"], "summary": "用1-2句话概括当前你认为最优的整合方案", "watchlist": ["覆写制：最多5条你在此项目后续仍需盯紧的疑点或风险视角，禁存事实副本，已被新共识解决或证伪的务必删除"]}`
    : `{"status": "agree" | "conditional_agree" | "disagree", "agreements": ["已达成共识的要点"], "disagreements": ["尚未解决的核心分歧，若完全达成共识则留空数组 []"], "summary": "用1-2句话概括当前你认为最优的整合方案"}`;

  const roleLine = participant.roleHint?.trim()
    ? `你的专属评审角色视角：请继续从「${participant.roleHint.trim()}」的角度重点挑刺与核验。`
    : "";

  const systemPrompt = [
    "你正在参与一场多模型圆桌辩论，请按下方指定席位回答。",
    debate.anonymousMode
      ? `为了避免品牌偏见和盲从，所有发言均已匿名化。请仅依据论据质量、逻辑严谨度和事实证据评判观点。`
      : `请客观评判其他参与者的论据，不要盲目附和。`,
    canSearch
      ? `如果发现其他参与者引用了存疑的数据、过时的事实或未证实的假设，请主动调用联网搜索核实打假。`
      : `请仔细核查各方逻辑与假设是否自洽。`,
    `本轮你必须做到：`,
    `1. **交叉质询**：明确指出其他方案中的漏洞、错误假设或更好的互补点。`,
    `2. **修正与收敛**：如果他人论据更强，坦率承认并吸收进你的方案；如果坚持己见，给出更扎实的证据。`,
    `3. **结构化立场声明**：在回复的最末尾，**必须**附带一个如下格式的 \`\`\`stance 代码块（合法 JSON，不要多余注释）：`,
    "```stance",
    stanceExample,
    "```",
    `只有当你真心认为大家的方案已经收敛、不存在实质性分歧时才填 "agree" 并让 disagreements 为 []；不要为了早点结束而虚假同意。`,
    debate.studio?.scoring && rubric(false, false),
    "交叉质询与收敛阶段。",
  ]
    .filter(Boolean)
    .join("\n");

  const seat = [`你的席位是 [${participant.anonymousLabel.slice(-1)}] ${selfLabel}。`, roleLine];
  const userPrompt = [
    ...(seatFirst ? seat : []),
    formatContextBlock(debate),
    memoryBlock(projectMemoryBlock),
    humanSection,
    earlier,
    `当前是第 ${roundNumber} 轮（共最多 ${debate.maxRounds} 轮）。`,
    `## 上一轮各方观点（第 ${latestRoundNum} 轮）`,
    peerSections.join("\n\n---\n\n"),
    ...(!seatFirst ? seat : []),
    `\n请开始你第 ${roundNumber} 轮的交叉质询、方案修正与立场声明。`,
  ]
    .filter(Boolean)
    .join("\n\n");

  return { systemPrompt, userPrompt, continuation };
}

export function buildSynthesisPrompts(
  debate: DebateRecord,
  allTurns: TurnRecord[],
  consensusReached: boolean,
  openDisagreements: string[],
  projectMemoryBlock?: string
) {
  const isEn = debate.language === "en";
  const participantMap = new Map(debate.participants.map((p) => [p.id, p]));
  const debateTurns = allTurns.filter(
    (t) => (t.roundType === "opening" || t.roundType === "debate" || t.roundType === "human") && t.status === "done"
  );

  const byRound = new Map<number, TurnRecord[]>();
  for (const t of compact(debateTurns, isEn)) {
    const arr = byRound.get(t.roundNumber) ?? [];
    arr.push(t);
    byRound.set(t.roundNumber, arr);
  }

  const transcript = Array.from(byRound.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([roundNum, turns]) => {
      const header = debate.studio?.quick ? (isEn ? `## Chat ${roundNum}` : `## 快聊 ${roundNum}`) : isEn
        ? roundNum === 1
          ? `## Round 1 · Blind Opening`
          : `## Round ${roundNum} · Debate & Cross-Examination`
        : roundNum === 1
          ? `## 第 1 轮 · 独立盲答`
          : `## 第 ${roundNum} 轮 · 辩论与质询`;
      const body = turns
        .map((t) => {
          if (t.roundType === "human") {
            return `### [${isEn ? "Human Moderator" : "人类主持人插话"}]\n${t.content.trim()}`;
          }
          const p = t.participantId ? participantMap.get(t.participantId) : undefined;
          const realName = p ? `${p.displayName} (${p.model})` : t.displayName;
          const lbl = debate.anonymousMode && t.anonymousLabel ? `${t.anonymousLabel} / ${realName}` : realName;
          const stanceText =
            t.stance && t.stance.status !== "unknown"
              ? isEn
                ? `\n> Stance: ${t.stance.status}${
                    t.stance.disagreements.length ? ` | Disagreements: ${t.stance.disagreements.join("; ").slice(0, 300)}` : ""
                  }`
                : `\n> 立场: ${t.stance.status}${
                    t.stance.disagreements.length ? ` | 分歧: ${t.stance.disagreements.join("；").slice(0, 300)}` : ""
                  }`
              : "";
          return `### ${lbl}${stanceText}\n${t.content.trim()}`;
        })
        .join("\n\n");
      return `${header}\n\n${body}`;
    })
    .join("\n\n====================\n\n");

  const hasProject = Boolean(debate.projectId && debate.useProjectMemory);

  if (isEn) {
    const statusLine = consensusReached
      ? `The debate formally **reached consensus** after cross-examination.`
      : `The debate reached the round limit or was synthesized early with **remaining open disagreements**${
          openDisagreements.length > 0 ? `: ${openDisagreements.join("; ").slice(0, 1500)}` : ""
        }. Represent disagreements honestly—do not fabricate consensus.`;

    const memoryInstruction = hasProject
      ? [
          `6. At the very end of your reply, **must** include a \`\`\`memory_updates fenced block to update this project's shared consensus ledger (up to 3 key long-term decisions; set supersedesTitle if replacing an older decision):`,
          "```memory_updates",
          `{"decisions":[{"title":"Short Decision Title","decision":"Clear decision","rationale":"Core rationale","status":"active","supersedesTitle":"old title if superseded, otherwise omit"}]}`,
          "```",
          `Note: if a point still has unresolved disagreement, set status to "open_dispute".`,
        ].join("\n")
      : "";

    const systemPrompt = debate.studio?.quick
      ? ["You are the Chief Synthesizer. Recap the chat in English within 200 characters. Include the decision, remaining dispute and next step.", statusLine, memoryInstruction].join("\n")
      : [
      `You are the Chief Synthesizer of this roundtable forum. Produce the final actionable decision report from the complete transcript.`,
      statusLine,
      `Respond in clear English Markdown containing these sections:`,
      `1. **Final Recommendation (Executive Summary & Action Steps)**: give the clearest, immediately executable solution.`,
      consensusReached
        ? `2. **Core Consensus Points**: list the key points agreed upon by all participants.`
        : `2. **Agreed Points** and **Remaining Core Disagreements** (present each side's claim, evidence, and best-fit scenario so the user can decide).`,
      `3. **Debate Evolution & Key Revisions**: summarize what blind spots were uncovered and how the solution improved.`,
      `4. **Risks & Next Steps**: 3–5 concrete immediate action items.`,
      `5. **Reference Sources**: keep only real URLs that appeared in the transcript (never fabricate links).`,
      memoryInstruction,
    ]
      .filter(Boolean)
      .join("\n");

    const userPrompt = [
      formatContextBlock(debate),
      memoryBlock(projectMemoryBlock),
      `## Full Debate Transcript\n\n${transcript}`,
      `Please write the final synthesis report.`,
    ]
      .filter(Boolean)
      .join("\n\n");
    return { systemPrompt, userPrompt };
  }

  const statusLine = consensusReached
    ? `本次讨论已通过多轮交叉质询正式**达成共识**。`
    : `本次讨论已达到轮次上限或由用户触发总结，**尚有未完全收敛的分歧**${
        openDisagreements.length > 0 ? `：${openDisagreements.join("；").slice(0, 1500)}` : ""
      }。请诚实呈现分歧，绝不捏造虚假共识。`;

  const memoryInstruction = hasProject
    ? [
        `6. 在回复的最末尾，**必须**附带一个 \`\`\`memory_updates 代码块，用于更新本项目的共享共识账本（最多 3 条最关键的长期结论，若推翻了旧共识请在 supersedesTitle 填写旧结论标题）：`,
        "```memory_updates",
        `{"decisions":[{"title":"简短决策标题","decision":"明确结论","rationale":"核心依据","status":"active","supersedesTitle":"若推翻旧结论则填旧标题，否则省略"}]}`,
        "```",
        `注意：若某要点仍有明显分歧，status 填 "open_dispute"。`,
      ].join("\n")
    : "";

  const systemPrompt = debate.studio?.quick
    ? ["你是首席综合官。快聊总结不超过200字，仅保留结论、分歧与下一步。", statusLine, memoryInstruction].join("\n")
    : [
    `你是圆桌论坛的首席综合官（Synthesizer）。你的职责是基于全部辩论记录，为用户产出最终可落地的决策方案。`,
    statusLine,
    `请用简体中文输出结构清晰的 Markdown 文档，包含以下章节：`,
    `1. **最终方案（执行摘要与具体步骤）**：直接给出最清晰、可立即执行的最优方案。`,
    consensusReached
      ? `2. **核心共识要点**：列出所有模型一致认可的关键结论。`
      : `2. **已达成共识的部分** 与 **尚未解决的核心分歧**（分别列明各方主张、论据及适用场景，帮助用户最终拍板）。`,
    `3. **辩论演进与关键修正**：简要记录讨论过程中发现了哪些盲点、推翻了哪些错误假设、方案是如何一步步变好的。`,
    `4. **风险与下一步行动清单**：列出 3–5 条立即可执行的下一步操作。`,
    `5. **参考来源**：仅保留辩论记录中真实出现过的有效 URL（不要编造链接）。`,
    memoryInstruction,
  ]
    .filter(Boolean)
    .join("\n");

  const userPrompt = [
    formatContextBlock(debate),
    memoryBlock(projectMemoryBlock),
    `## 完整讨论记录\n\n${transcript}`,
    `请撰写最终综合方案。`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { systemPrompt, userPrompt };
}

// Only public positions cross seats. Keep a short, chronological record of older decisions.
function publicNotes(debate: DebateRecord, turns: TurnRecord[]) {
  if (!turns.length) return "";
  const rows = turns.map(t => {
    const p = debate.participants.find(p => p.id === t.participantId);
    const point = t.stance?.summary || t.content;
    const disputes = t.stance?.disagreements.join(" / ") || "";
    return `R${t.roundNumber} ${labelForTurn(debate, p, t)}: ${point.slice(0, 180)} | ${disputes.slice(0, 120)}`;
  });
  return (debate.language === "en" ? "Earlier public positions / disputes" : "早前公开观点与分歧") + "\n" + rows.slice(-60).reverse().reduce((tail, row) => tail.length + row.length < 4800 ? row + "\n" + tail : tail, "");
}

export function buildChatPrompts(debate: DebateRecord, p: ParticipantConfig, history: TurnRecord[], round: number, memory: string) {
  const en = debate.language === "en";
  const { recent, archive, index, constraints } = chatMemory(history.filter(t => t.roundNumber <= round));
  const systemPrompt = [
    en ? "Chat naturally. One concrete point in at most 200 characters. Respect user constraints. Do not repeat."
      : "像真人聊天一样接上前一句，讲清一个观点和理由。100到200字以内，不写长文、标题或清单。优先遵守用户约束，不重复。",
    "End with a separate line NEXT:B naming the most relevant other seat, or NEXT:STOP when done or waiting for user input. Do not call on everyone by default.",
  ].join("\n");
  const prefix = [
    en ? "Your seat is " + seatId(p) : "你的席位是 " + seatId(p), p.roleHint,
    formatContextBlock(debate), memoryBlock(memory).slice(0, 1800),
    "Seats: " + debate.participants.map(person => seatId(person) + (person.roleHint ? " " + person.roleHint.slice(0, 40) : "")).join(", "),
  ].filter(Boolean).join("\n\n");
  const guidance = [
    constraints && "Earlier user guidance: " + constraints,
    archive.size && "Archive H1-H" + archive.size + " (recent titles only): " + JSON.stringify(index),
  ];
  const lines = recent.map(t => (t.roundType === "human" ? (en ? "User" : "用户") : t.anonymousLabel?.slice(-1)) + ": " + t.content);
  const last = recent.findLastIndex(t => t.participantId === p.id);
  const userPrompt = [prefix, ...guidance, ...lines].filter(Boolean).join("\n\n");
  // If the previous reply slid out of the window, rebuild from the usual snapshot.
  const continuation = last < 0 ? undefined : [
    en ? "Continue the discussion." : "请继续讨论。", ...guidance, ...lines.slice(last + 1),
  ].filter(Boolean).join("\n\n");
  return { systemPrompt, userPrompt, archive, prefix, continuation };
}

export interface ChairDispatch {
  rounds: number;
  focus: string;
}

export function parseChairDispatch(raw: string): { cleanContent: string; dispatch: ChairDispatch | null } {
  const text = raw.trim();
  const re = /(?:^|\n)DISPATCH_DEBATE:\s*(\{[\s\S]*\})\s*$/;
  const match = text.match(re);
  if (!match || match.index === undefined) {
    return { cleanContent: text, dispatch: null };
  }
  const cleanContent = text.slice(0, match.index).trim();
  try {
    const parsed = JSON.parse(match[1]) as { rounds?: unknown; focus?: unknown };
    const rawRounds = typeof parsed.rounds === "number" ? Math.round(parsed.rounds) : 0;
    if (!Number.isFinite(rawRounds) || rawRounds < 1) {
      return { cleanContent: cleanContent || text, dispatch: null };
    }
    const rounds = Math.min(3, Math.max(1, rawRounds));
    const focus = typeof parsed.focus === "string" ? parsed.focus.trim().slice(0, 600) : "";
    return { cleanContent, dispatch: { rounds, focus } };
  } catch {
    return { cleanContent: text, dispatch: null };
  }
}

export function buildChairQaPrompts(
  debate: DebateRecord,
  allTurns: TurnRecord[],
  userMessage: string,
  allowDispatch: boolean,
  projectMemoryBlock?: string
) {
  const isEn = debate.language === "en";
  const doneTurns = allTurns.filter((t) => t.status === "done");
  const priorRoundSummary = publicNotes(
    debate,
    doneTurns.filter((t) => t.roundType === "opening" || t.roundType === "debate")
  );
  const qaHistory = doneTurns
    .filter(
      (t) =>
        t.roundType === "chair_chat" ||
        (t.roundType === "human" && t.anonymousLabel === "to_chair")
    )
    .slice(-12);

  const qaBlock = qaHistory.length
    ? qaHistory
        .map((t) =>
          t.roundType === "human"
            ? `${isEn ? "User" : "用户"}: ${t.content.trim()}`
            : `${isEn ? "Chair" : "主持人"}: ${t.content.trim()}`
        )
        .join("\n\n")
    : "";

  const systemPrompt = isEn
    ? [
        `You are the Chair / Chief Synthesizer of this roundtable debate, now continuing a follow-up discussion with the user.`,
        `Ground your answer in the final synthesis, agreed points, open disagreements, and evidence from the debate.`,
        allowDispatch
          ? [
              `You can dynamically decide how to handle the user's message:`,
              `- If the user is asking a question, seeking clarification, comparing trade-offs, or brainstorming 1-on-1, answer directly and thoroughly in clear Markdown. Do NOT append any directive line.`,
              `- If the user asks the panel models to debate further, test a new constraint, challenge a conclusion, or if multi-model re-examination is clearly needed, reply with a concise 1-2 sentence orchestration plan (stating how many rounds and what focus), and end your reply with a final line:`,
              `DISPATCH_DEBATE: {"rounds": 1, "focus": "<specific instruction for the panel>"}`,
              `(rounds must be an integer 1 to 3.)`,
            ].join("\n")
          : `Answer the user directly 1-on-1 in clear Markdown. Do NOT schedule extra debate rounds or output any DISPATCH_DEBATE directive.`,
      ].join("\n")
    : [
        `你是本场圆桌讨论的主持人兼首席综合官（Chair / Synthesizer），现在正在与用户进行后续沟通。`,
        `请紧扣最终综合方案、已达成的共识、未决分歧与各方论据作答。`,
        allowDispatch
          ? [
              `你可以由自己动态决定如何响应用户的指令：`,
              `- 如果用户是在提问、追问细节、权衡取舍或与你一对一深入探讨，请直接用清晰的 Markdown 详尽回答，**不要**附加任何调度指令。`,
              `- 如果用户明确希望各模型继续辩论、引入新硬性约束推翻原方案、或确实需要多模型再次交叉质询，请先用 1–2 句话简明说明你打算安排几轮及讨论重点，并在回复的**最后一行**严格输出：`,
              `DISPATCH_DEBATE: {"rounds": 1, "focus": "<给参会模型本轮的聚焦指令>"}`,
              `（rounds 为 1 到 3 的整数。）`,
            ].join("\n")
          : `请直接与用户进行高质量的一对一回答（清晰 Markdown），**不要**安排额外辩论轮次，也不要输出任何 DISPATCH_DEBATE 指令。`,
      ].join("\n");

  const userPrompt = [
    formatContextBlock(debate),
    memoryBlock(projectMemoryBlock),
    debate.synthesisContent
      ? `## ${isEn ? "Latest Final Synthesis" : "当前最终综合方案"}\n${debate.synthesisContent.slice(0, 12000)}`
      : "",
    priorRoundSummary,
    qaBlock ? `## ${isEn ? "Prior Chair Q&A" : "此前与主持人对话"}\n${qaBlock}` : "",
    `## ${isEn ? "User's Latest Message" : "用户最新消息"}\n${userMessage.trim()}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  return { systemPrompt, userPrompt };
}
