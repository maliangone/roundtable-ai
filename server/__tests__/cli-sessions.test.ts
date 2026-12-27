import { runClaudePrint } from "../providers/adapters/claude-cli.ts";
import { buildCodexCliArgs, runCodexExec } from "../providers/adapters/codex-cli.ts";
import { buildAntigravityCliArgs } from "../providers/adapters/antigravity-cli.ts";
import { DEFAULT_SETTINGS } from "../db.ts";
import { expect, test } from "bun:test";
import { SeatSessions, startStream, turnCounters, type CliSession } from "../providers/adapters/cli-sessions.ts";
import type { ModelRunInput } from "../types.ts";

function input(n: number, participantId = "a", debateId = "debate"): ModelRunInput {
  return {
    provider: {
      id: "local", name: "local", protocol: "antigravity-cli", kind: "subscription", extra: {},
      presetId: null, baseUrl: "", apiKey: "", searchMode: "off", enabled: true,
      models: ["test"], defaultModel: "test", createdAt: 0, updatedAt: 0,
    },
    seat: {
      debateId, participantId, turnId: String(n), previous: n ? String(n - 1) : undefined,
      prefix: "topic", original: "snapshot", continuation: "new",
    },
    searchMode: "off", searchSettings: DEFAULT_SETTINGS.search,
    model: "test", signal: new AbortController().signal, onEvent() {},
    systemPrompt: "rules", userPrompt: "snapshot + budget",
  };
}

// Exercise Bun pipes, EOF and result boundaries without credentials or network access.
function fixture() {
  const children: ReturnType<typeof startStream>[] = [];
  async function run(request: ModelRunInput, session?: CliSession) {
    const stream = session?.stream ?? startStream([process.execPath, "-e", `
      let n = 0;
      for await (const line of console) {
        if (line === 'die') process.exit(1);
        if (line === 'hang') continue;
        console.log(++n + ':' + line);
        console.log('done');
      }
    `]);
    if (!session?.stream) children.push(stream);
    if (session) session.stream = stream;
    let text = "";
    try {
      await stream.send(request.userPrompt + "\n", line => {
        if (line === "done") return true;
        text += line;
        return false;
      }, request.signal, !session);
      return { text, toolEvents: [], citations: [] };
    } finally {
      if (!session) stream.close();
    }
  }
  return { run, children };
}

test("same seat queues on a single process, separate seats and debates have separate streams", async () => {
  const pool = new SeatSessions();
  const { run, children } = fixture();
  try {
    const answers = await Promise.all([input(0), input(1), input(0, "b"), input(0, "a", "other")].map(i => pool.run(i, run)));
    expect(answers.map(r => r.text)).toEqual(["1:snapshot + budget", "2:new + budget", "1:snapshot + budget", "1:snapshot + budget"]);
    expect(children.length).toBe(3);
    pool.clear("debate");
    expect(children.map(c => c.dead)).toEqual([true, true, false]);
    const privateCall = { ...input(2), seat: undefined };
    expect((await pool.run(privateCall, run)).text).toBe("1:snapshot + budget");
    expect(children.at(-1)?.dead).toBe(true);
  } finally { pool.clear(); }
});

test("rebuilds on rollback, config change, idle eviction and child death", async () => {
  const pool = new SeatSessions(100, 1);
  const { run, children } = fixture();
  try {
    await pool.run(input(0), run);
    await pool.run(input(1), run);
    expect((await pool.run(input(0), run)).text).toStartWith("1:snapshot");
    expect(children[0].dead).toBe(true);
    await pool.run({ ...input(1), model: "other" }, run);
    expect(children[1].dead).toBe(true);
    await pool.run(input(0, "b"), run);
    expect(children[2].dead).toBe(true);
    children[3].close();
    expect((await pool.run(input(1, "b"), run)).text).toStartWith("1:snapshot");
    await Bun.sleep(150);
    expect(children[4].dead).toBe(true);
  } finally { pool.clear(); }
});

test("EOF before output retries the full snapshot once, cancellation tears down the stream", async () => {
  const pool = new SeatSessions();
  const { run, children } = fixture();
  try {
    await pool.run(input(0), run);
    const next = input(1);
    next.userPrompt = next.seat!.original;
    next.seat!.continuation = "die";
    expect((await pool.run(next, run)).text).toBe("1:snapshot");
    expect((await pool.run(input(2), run)).text).toBe("2:new + budget");
    expect(children).toHaveLength(2);
    const controller = new AbortController();
    const pending = pool.run({ ...input(3), signal: controller.signal, userPrompt: "hang" }, run);
    await Bun.sleep(10);
    controller.abort(new Error("stop"));
    await expect(pending).rejects.toThrow("stop");
    expect(children.at(-1)?.dead).toBe(true);
  } finally { pool.clear(); }
});

test("running usage totals are charged only once", () => {
  const session = {};
  turnCounters(session, { input: 12265, cached: 0, calls: 1 });
  expect(turnCounters(session, { input: 14582, cached: 10062, calls: 2 }))
    .toEqual({ input: 2317, cached: 10062, calls: 1 });
  expect(turnCounters(session, { input: 16754, cached: 20392, calls: 3 }))
    .toEqual({ input: 2172, cached: 10330, calls: 1 });
});

test("a broken stream after a visible delta is discarded without replay", async () => {
  const pool = new SeatSessions();
  const { run, children } = fixture();
  try {
    await pool.run(input(0), run);
    let attempts = 0;
    await expect(pool.run(input(1), async (request, session) => {
      attempts++;
      request.onEvent({ type: "delta", text: "partial" });
      return run({ ...request, userPrompt: "die" }, session);
    })).rejects.toThrow();
    expect(attempts).toBe(1);
    expect(children[0].dead).toBe(true);
  } finally { pool.clear(); }
});

test("low-effort CLI settings survive session start and explicit resume", () => {
  const request = input(0);
  request.reasoningEffort = "low";
  request.model = "gemini-helium";
  request.provider.extra.modelReasoningLevels = { "gemini-helium": ["low"] };
  expect(buildAntigravityCliArgs(request).slice(-2)).toEqual(["--model", "gemini-helium-low"]);

  request.provider.protocol = "codex-cli";
  request.model = "gpt-6-luna";
  expect(buildCodexCliArgs(request)).toContain("--ephemeral");
  const start = buildCodexCliArgs(request, {});
  expect(start).not.toContain("--ephemeral");
  expect(start.slice(-7)).toEqual(["-s", "read-only", "-m", "gpt-6-luna", "-c", 'model_reasoning_effort="low"', "-"]);
  expect(buildCodexCliArgs(request, { threadId: "seat-thread" }))
    .toEqual([...start.slice(0, -1), "resume", "seat-thread", "-"]);
});

test("a change to reasoning effort starts a clean session with the public snapshot", async () => {
  const pool = new SeatSessions();
  const { run, children } = fixture();
  try {
    await pool.run(input(0), run);
    const result = await pool.run({ ...input(1), reasoningEffort: "low" }, run);
    expect(children).toHaveLength(2);
    expect(children[0].dead).toBe(true);
    expect(result.text).toBe("1:snapshot + budget");
  } finally { pool.clear(); }
});

// A local print-mode child requires EOF, reports its arguments, and simulates
// restored spend. It never launches a model or reads a real transcript.
const claudeFixture = [process.execPath, "-e", `
  const prompt = await Bun.stdin.text();
  const args = process.argv.slice(1);
  const resume = args.includes("--resume");
  const flag = resume ? "--resume" : "--session-id";
  const session_id = args.includes(flag) ? args[args.indexOf(flag) + 1] : crypto.randomUUID();
  if (resume && (prompt.endsWith("missing") || prompt.endsWith("quota"))) {
    const result = prompt.endsWith("quota") ? "Weekly quota reached" : "No conversation found with session ID";
    console.log(JSON.stringify({type: "result", session_id, is_error: true, result}));
    process.exit(1);
  }
  console.log(JSON.stringify({type: "system", subtype: "init", session_id}));
  console.log(JSON.stringify({
    type: "result", session_id, is_error: false, result: JSON.stringify({args, prompt, session_id}),
    total_cost_usd: resume ? 0.75 : 0.5, usage: {input_tokens: 7, cache_read_input_tokens: 12, output_tokens: 2}
  }));
`, "--"];

function claudeInput(n: number, seat = "a") {
  const request = input(n, seat);
  request.provider.protocol = "claude-cli";
  request.model = "haiku";
  request.reasoningEffort = "low";
  return request;
}

test("Claude print resumes only its own UUID, sends plain stdin and reports incremental spend", async () => {
  const pool = new SeatSessions();
  const run = (request: ModelRunInput, session?: CliSession) => runClaudePrint(claudeFixture, request, session);
  try {
    const first = JSON.parse((await pool.run(claudeInput(0), run)).text);
    const other = JSON.parse((await pool.run(claudeInput(0, "b"), run)).text);
    expect(first.session_id).not.toBe(other.session_id);
    expect(first.args).toContain("--session-id");
    expect(first.args).not.toContain("--no-session-persistence");
    const result = await pool.run(claudeInput(1), run);
    const next = JSON.parse(result.text);
    expect(next.args).toEqual([
      "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
      "--resume", first.session_id, "--model", "haiku", "--effort", "low", "--tools", "",
    ]);
    expect(next.prompt).toBe("<instructions>\nrules\n</instructions>\n\nnew + budget");
    expect(result.usage).toMatchObject({ costUsd: 0.25, inputTokens: 19, cachedInputTokens: 12 });
    const isolated = JSON.parse((await pool.run({ ...claudeInput(2), seat: undefined }, run)).text);
    expect(isolated.args).toContain("--no-session-persistence");
    expect(isolated.args).not.toContain("--resume");
  } finally { pool.clear(); }
});

test("Claude missing transcript rebuilds once, quota errors never replay", async () => {
  for (const failure of ["missing", "quota"]) {
    let calls = 0;
    const pool = new SeatSessions();
    const run = (request: ModelRunInput, session?: CliSession) => {
      calls++;
      return runClaudePrint(claudeFixture, request, session);
    };
    try {
      await pool.run(claudeInput(0), run);
      const request = claudeInput(1);
      request.seat!.continuation = failure;
      request.userPrompt = request.seat!.original;
      const pending = pool.run(request, run);
      if (failure === "quota") {
        await expect(pending).rejects.toThrow("Weekly quota reached");
        expect(calls).toBe(2);
      } else {
        const rebuilt = JSON.parse((await pending).text);
        expect(rebuilt.prompt).toEndWith("snapshot");
        expect(rebuilt.args).toContain("--session-id");
        expect(rebuilt.args).not.toContain("--resume");
        expect(calls).toBe(3);
        const next = JSON.parse((await pool.run(claudeInput(2), run)).text);
        expect(next.args).toContain("--resume");
        expect(next.session_id).toBe(rebuilt.session_id);
        expect(next.prompt).toEndWith("new + budget");
      }
    } finally { pool.clear(); }
  }
});

test("quick chat starts clean when the predecessor slid out of the recent window", async () => {
  const pool = new SeatSessions();
  const { run, children } = fixture();
  try {
    await pool.run({ ...input(0), quickReply: true }, run);
    const next = input(1);
    next.quickReply = true;
    next.seat!.continuation = undefined;
    expect((await pool.run(next, run)).text).toBe("1:snapshot + budget");
    expect(children[0].dead).toBe(true);
  } finally { pool.clear(); }
});

test("Codex resume preserves early provider errors and only retries a missing thread", async () => {
  for (const message of ["Weekly quota reached", "authentication failed", "thread not found"]) {
    const pool = new SeatSessions();
    let calls = 0;
    try {
      await pool.run(input(0), async (_, session) => {
        session!.threadId = "saved";
        return { text: "first", toolEvents: [], citations: [] };
      });
      const pending = pool.run(input(1), async (request, session) => {
        calls++;
        if (session && !session.threadId) {
          session.threadId = "rebuilt";
          return { text: request.userPrompt, toolEvents: [], citations: [] };
        }
        return runCodexExec([process.execPath, "-e", `
          await Bun.stdin.text();
          console.log(JSON.stringify({type:"error",message:${JSON.stringify(message)}}));
          process.exit(1);
        `, "--"], request, session);
      });
      if (message === "thread not found") {
        expect((await pending).text).toBe("snapshot + budget");
        expect(calls).toBe(2);
        await pool.run(input(2), async (request, session) => {
          expect(session?.threadId).toBe("rebuilt");
          expect(request.userPrompt).toBe("new + budget");
          return { text: "ok", toolEvents: [], citations: [] };
        });
      } else {
        await expect(pending).rejects.toThrow(message);
        expect(calls).toBe(1);
      }
    } finally { pool.clear(); }
  }
});
