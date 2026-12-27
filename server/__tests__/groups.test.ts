import { beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createApp } from "../app.ts";
import { getDb, setDbForTesting } from "../db.ts";
import { DEFAULT_LIMIT, mention, resolveMention, topicAfterPick, sameSetup, type Group } from "../../shared/groups.ts";

let app: ReturnType<typeof createApp>;
beforeEach(() => {
  setDbForTesting(new Database(":memory:"));
  app = createApp({ skipStartupDiscovery: true, serveStatic: false });
});

const path = "/api/groups";
const seat = { providerId: "cli", model: "alpha", reasoningEffort: "high" as const };
const group: Group = {
  id: "group-1", name: "技术组", participants: [{ ...seat, roleHint: "开发" }, { ...seat, model: "beta" }],
  synthesizer: { ...seat, reasoningEffort: "low" }, quick: false, host: true, scoring: false,
  workerId: "off", maskIdentities: true, maxRounds: 4, searchMode: "off", anonymousMode: true,
};
const put = (groups: unknown[], revision = 0, defaults: unknown[] = []) =>
  app.request(path, { method: "PUT", body: JSON.stringify({ groups, revision, defaults }) });

test("groups persist across app instances without secrets or discussion content", async () => {
  expect(await (await app.request(path)).json()).toEqual({ revision: 0, groups: [], defaults: [] });
  const saved = await put([{ ...group, synthesizer: { ...group.synthesizer, apiKey: "private" }, topic: "private", context: "private", audit: true,
    projectId: "not-shared", participants: group.participants.map(p => ({ ...p, apiKey: "secret" })) }]);
  expect(saved.status).toBe(200);
  const other = createApp({ skipStartupDiscovery: true, serveStatic: false });
  expect(await (await other.request(path)).json()).toEqual({ groups: [group], revision: 1, defaults: [] });
  expect((await put([])).status).toBe(409);
  expect((await put([], 1)).status).toBe(200);
});

test("group names and IDs are unique and no more than five groups can be stored", async () => {
  const many = Array.from({ length: 6 }, (_, i) => ({ ...group, name: "Team" + i, id: "id-" + i }));
  expect((await put(many)).status).toBe(400);
  expect((await put([group, { ...group, name: "other" }])).status).toBe(400);
  expect((await put([many[0], { ...many[1], name: "team0" }])).status).toBe(400);
  expect((await put([{ ...group, name: "two words" }])).status).toBe(400);
  expect((await put([{ ...group, participants: [seat] }])).status).toBe(400);
  expect((await put(many.slice(0, 5))).status).toBe(200);
});

test("project defaults follow group IDs across renames and cannot reference missing groups", async () => {
  const response = await app.request("/api/projects", { method: "POST", body: JSON.stringify({ name: "Demo" }) });
  const { project } = await response.json() as { project: { id: string } };
  const defaults = [{ projectId: project.id, groupId: group.id }, { projectId: "", groupId: group.id }];
  expect((await put([group], 0, defaults)).status).toBe(200);
  const renamed = await put([{ ...group, name: "New" }], 1, defaults);
  expect((await renamed.json() as { defaults: unknown[] }).defaults).toEqual(defaults);
  expect((await put([], 2, defaults)).status).toBe(400);
  expect((await put([], 2)).status).toBe(200);
});

test("mentions accept Chinese punctuation, preserve multiline topics and ignore embedded handles", () => {
  expect(mention("＠技术组：讨论一下\n第二行")).toEqual({ name: "技术组", topic: "讨论一下\n第二行" });
  expect(mention("@Team-2  plan")).toEqual({ name: "team-2", topic: "plan" });
  expect(mention("Ask @Team-2 today")).toBeNull();
  expect(mention("user@mail.com")).toBeNull();
});

test("simultaneous saves at one revision give one winner and one retriable conflict", async () => {
  const responses = await Promise.all([put([group]), put([{ ...group, name: "other" }])]);
  expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
  expect(await responses.find(r => r.status === 409)!.json()).toEqual({ error: "GROUP_CONFLICT" });
});

test("duplicate and excessive defaults are rejected and deleted projects are pruned", async () => {
  const response = await app.request("/api/projects", { method: "POST", body: JSON.stringify({ name: "demo" }) });
  const { project } = await response.json() as { project: { id: string } };
  const entry = { projectId: project.id, groupId: group.id };
  expect((await put([group], 0, [entry, entry])).status).toBe(400);
  const many = Array.from({ length: DEFAULT_LIMIT + 1 }, (_, i) => ({ ...entry, projectId: String(i) }));
  expect((await put([group], 0, many)).status).toBe(400);
  expect((await put([group], 0, [entry])).status).toBe(200);
  expect((await app.request("/api/projects/" + project.id, { method: "DELETE" })).status).toBe(200);
  expect(await (await put([group], 1, [entry])).json()).toMatchObject({ defaults: [] });
});

test("invalid storage is recoverable without discarding the original", async () => {
  const db = getDb();
  for (const raw of ["{", '{"revision":"unsupported"}']) {
    db.query("INSERT OR REPLACE INTO app_settings VALUES ('groups', ?)").run(raw);
    expect(await (await app.request(path)).json()).toMatchObject({ recovery: true, groups: [] });
    expect(db.query("SELECT value_json FROM app_settings WHERE key='groups'").get()).toEqual({ value_json: raw });
    expect((await put([group])).status).toBe(200);
    expect(db.query("SELECT value_json FROM app_settings WHERE key LIKE 'groups-backup-%' AND value_json=?").get(raw))
      .toEqual({ value_json: raw });
  }
});

test("only saved handles are consumed, and partial handles only on explicit selection", () => {
  for (const text of ["@Override", "@media 查询怎么写", "@unknown: test", "@技术"]) {
    expect(resolveMention(text, [group])).toBeNull();
    if (text !== "@技术") expect(topicAfterPick(text, [group])).toBe(text);
  }
  expect(topicAfterPick("@技术", [group])).toBe("");
  expect(resolveMention("＠技术组：第二行", [group])).toEqual({ group, topic: "第二行" });
});

test("normalized settings ignore property order and omitted defaults but respect seat order", () => {
  const reordered = { reasoningEffort: seat.reasoningEffort, model: seat.model, providerId: seat.providerId, roleHint: "开发" };
  expect(sameSetup(group, { ...group, useSeatEffort: false, participants: [reordered, group.participants[1]] })).toBe(true);
  expect(sameSetup(group, { ...group, participants: [...group.participants].reverse() })).toBe(false);
  expect(sameSetup(group, { ...group, synthesizer: seat })).toBe(false);
});
