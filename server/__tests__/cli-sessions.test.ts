import { buildCodexCliArgs } from "../providers/adapters/codex-cli.ts";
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
    expect(children).toHaveLength(2);
    const controller = new AbortController();
    const pending = pool.run({ ...input(2), signal: controller.signal, userPrompt: "hang" }, run);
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
