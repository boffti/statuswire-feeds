// Run: node --experimental-strip-types src/ask.check.ts
// /v1/check and /v1/why, asked through the worker's fetch handler, over the real migrations and statements in SQLite in
// memory standing in for D1. History goes in through the reader's own `record`, so it is stored as the reader stores it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Item } from "../lib/parse.ts";
import { POPULAR } from "../lib/feeds.ts";
import { d1 } from "./d1.ts";
import { limiter, sqlite } from "./node.ts";
import worker from "./worker.ts";

const raw = new DatabaseSync(":memory:");
const migrations = new URL("../migrations/", import.meta.url);
for (const f of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) raw.exec(readFileSync(new URL(f, migrations), "utf8"));
const DB = sqlite(raw);
const lines: string[] = [];
console.error = (...a: unknown[]) => void lines.push(a.join(" "));

const NOW = Date.now(), MIN = 60_000;
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * MIN);
const iso = (minutesAgo: number) => at(minutesAgo).toISOString();
const item = (id: string, start: number, end: number | undefined, extra: Partial<Item> = {}): Item => ({
  id, title: `Title ${id}`, link: `https://status.example/${id}`, date: at(end ?? start), summary: "", update: "", phase: end === undefined ? "Investigating" : "Resolved",
  state: end === undefined ? "incident" : "ok", kind: "incident", upcoming: false, start: at(start), ...(end !== undefined && { end: at(end) }), steps: [], ...extra,
});
const record = (vendor: string, items: Item[], now = NOW) => d1(DB as never, () => now).record(vendor, items);

let snapshot: unknown = { v: 1, at: iso(1), vendors: { github: { state: "ok" }, stripe: { state: "ok" }, npm: { state: "ok" }, slack: { state: "ok" } } };
const FILES = { get: async () => (snapshot ? { text: async () => JSON.stringify(snapshot) } : null) };
let waits: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException() {} };
async function post(path: string, body: unknown, env: Record<string, unknown> = {}, init: { headers?: Record<string, string>; country?: unknown; method?: string } = {}) {
  const method = init.method ?? "POST";
  const request = new Request(`https://feeds.example${path}`, { method, headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.77", "user-agent": "Canary/9", ...init.headers }, ...(method === "POST" && { body: typeof body === "string" ? body : JSON.stringify(body) }) });
  if ("country" in init) Object.defineProperty(request, "cf", { value: { country: init.country, city: "Canaryville" } });
  const res = await worker.fetch(request as never, { FILES, DB, ...env } as never, ctx as never);
  await Promise.all(waits);
  waits = [];
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
}
type Told = { title: string; kind: string; start: string; end?: string };
const why = async (service: string, minutes = 60) => (await post("/v1/why", { services: [service], minutes })).body.services[0].incidents as Told[];
const titles = async (service: string, minutes?: number) => (await why(service, minutes)).map((i) => i.title);

// ---------- what is refused ----------
{
  const both = async (body: unknown, status: number, env = {}, init = {}) => {
    for (const path of ["/v1/check", "/v1/why"]) {
      const r = await post(path, body, env, init);
      assert.deepEqual([r.status, typeof r.body.error, r.headers.get("cache-control")], [status, "string", "no-store"], `${path} ${JSON.stringify(body ?? "").slice(0, 80)}`);
      assert.ok(!JSON.stringify(r.body).includes("canary"), "nothing sent is echoed back");
    }
  };
  for (const services of [undefined, null, "github", [], {}, [""], [1], [null], ["canary".repeat(20)], Array(51).fill("github")]) await both({ services }, 400);
  for (const body of ["", "{canary", "null", "[]", "7", '"github"']) await both(body, 400);
  for (const minutes of [0, -1, 1.5, 10_081, "60", null, 1e300]) await both({ services: ["github"], minutes }, 400);
  for (const ci of [1, "true", null]) await both({ services: ["github"], ci }, 400);
  await both({ services: ["github"], pad: "x".repeat(16 * 1024) }, 413);
  await both({ services: ["github"] }, 429, { LIMIT: { limit: async () => ({ success: false }) } });
  await both({ services: ["github"] }, 403, {}, { headers: { origin: "https://evil.example" } });
  await both(undefined, 405, {}, { method: "GET" });
  assert.equal((await post("/v1/check", { services: Array(50).fill("github"), minutes: 10_080, ci: true })).body.services.length, 1); // the most allowed, and one service once
  // The rate limit counts an IPv6 caller by its /64, as /mcp does.
  const keys: string[] = [];
  await post("/v1/check", { services: ["github"] }, { LIMIT: { limit: async ({ key }: { key: string }) => (keys.push(key), { success: true }) } }, { headers: { "cf-connecting-ip": "2001:db8:1:2:3::4" } });
  assert.deepEqual(keys, ["2001:db8:1:2::/64"]);
}

// ---------- names ----------
{
  const r = await post("/v1/check", { services: ["GitHub", "githb", "npm", "canary-zzzzzzzzzzzz", "---"] });
  assert.deepEqual([r.status, r.body.unknown.map((u: any) => u.index), r.body.unknown[0].did_you_mean[0].id, r.body.unknown[1].did_you_mean], [400, [1, 3, 4], "github", []]);
  const ok = await post("/v1/check", { services: ["GITHUB", "Google Cloud", "github"] });
  assert.deepEqual(ok.body.services.map((s: any) => s.id), ["github", "gcp"]);
  // Fifty unknown names of full length: only the first five are compared with the catalogue.
  const many = await post("/v1/check", { services: Array.from({ length: 50 }, (_, i) => `githb${i}`) });
  assert.equal(many.body.unknown.filter((u: any) => u.did_you_mean.length).length, 5);
}

// ---------- check ----------
{
  const event = (id: string, kind = "incident", minutesAgo = 90) => ({ title: `Title ${id}`, link: `https://status.example/${id}`, kind, phase: "Investigating", at: iso(minutesAgo) });
  await record("stripe", [item("s1", 90, undefined, { steps: [{ at: at(90), phase: "Investigating" }, { at: at(12), phase: "Update" }] })]);
  const before = snapshot;
  snapshot = { v: 1, at: iso(1), vendors: { stripe: { state: "incident", open: [event("s1"), event("s2")] }, npm: { state: "incident", unread: "The status page answered 503", open: [event("n1")] }, slack: { state: "maintenance", open: [event("m1", "maintenance")], planned: [event("p1", "maintenance", -600)] }, github: { state: "ok", last: event("g1") } } };
  const r = await post("/v1/check", { services: ["stripe", "npm", "slack", "github", "vercel"] });
  const [stripe, npm, slack, github, vercel] = r.body.services;
  assert.deepEqual([r.status, r.body.v, r.body.published, r.headers.get("cache-control")], [200, 1, iso(1), "no-store"]);
  assert.deepEqual([stripe.state, stripe.open[0].updated, "updated" in stripe.open[1]], ["incident", iso(12), false]); // the second is not in the history
  assert.deepEqual([npm.state, npm.last_known, npm.reason], ["unknown", "incident", "The status page answered 503"]); // unread is never "ok", nor its old state
  assert.deepEqual([slack.state, slack.open.length, slack.planned[0].at], ["maintenance", 1, iso(-600)]);
  assert.deepEqual(github, { id: "github", name: "GitHub", page: "https://www.githubstatus.com", state: "ok" });
  assert.deepEqual([vercel.state, vercel.reason], ["unknown", "statuswire has not read this vendor yet"]);

  // A history that cannot be read costs `check` only the update times, and `why` its answer.
  const down = { DB: { prepare: () => ({ bind: () => ({ all: async () => { throw new Error("D1 is down"); } }) }) } };
  const part = await post("/v1/check", { services: ["stripe"] }, down);
  assert.deepEqual([part.status, part.body.services[0].state, "updated" in part.body.services[0].open[0]], [200, "incident", false]);
  assert.equal((await post("/v1/why", { services: ["stripe"] }, down)).status, 503);
  assert.deepEqual(lines.splice(0), ["ask: update times could not be read: D1 is down", "ask: the status data could not be read: D1 is down"]);

  // The reader stopped: nothing is reported as now, in either answer.
  snapshot = { ...(snapshot as object), at: iso(11) };
  for (const path of ["/v1/check", "/v1/why"]) {
    const [s] = (await post(path, { services: ["github"] })).body.services;
    assert.deepEqual([s.state, s.reason], ["unknown", `statuswire has read no status page since ${iso(11)}`]);
  }
  snapshot = undefined;
  assert.equal((await post("/v1/check", { services: ["github"] })).status, 503);
  snapshot = before;
}

// ---------- why: what overlaps the window (the last 60 minutes here) ----------
{
  await record("github", [
    item("over before it", 200, 61),
    item("ended inside", 200, 30),
    item("wholly inside", 40, 20),
    item("still open", 500, undefined),
    item("a notice", 20, 20, { kind: "notice" }),
    item("planned, dated when it was announced", 30, undefined, { kind: "maintenance", state: "maintenance", upcoming: true }),
    item("maintenance under way", 30, undefined, { kind: "maintenance", state: "maintenance", end: at(-60) }),
    item("maintenance ahead", -30, undefined, { kind: "maintenance", state: "maintenance", upcoming: true }),
  ]);
  const got = await why("github");
  assert.deepEqual(got.map((i) => [i.title, i.kind, i.start, i.end]), [
    ["Title wholly inside", "incident", iso(40), iso(20)],
    ["Title ended inside", "incident", iso(200), iso(30)],
    ["Title still open", "incident", iso(500), undefined],
    ["Title maintenance under way", "maintenance", iso(30), undefined], // its planned end is ahead: not over
  ]);
  assert.deepEqual(await titles("github", 25), ["Title wholly inside", "Title still open", "Title maintenance under way"]);
  assert.equal((await titles("github", 90)).length, 5);

  // A start a little ahead of this clock: an open incident is happening, and counts from now. Anything else has not begun.
  await record("sentry", [item("clock ahead", -3, undefined), item("not begun", -3, undefined, { kind: "maintenance", state: "maintenance" })]);
  const ahead = await why("sentry");
  assert.deepEqual(ahead.map((i) => [i.title, i.end]), [["Title clock ahead", undefined]]);
  assert.ok(Date.parse(ahead[0].start) <= Date.now());

  // Maintenance that left the page before its planned end is over since the reader saw that; before its start, it never was.
  const window = (id: string, start: number, end: number, extra: Partial<Item> = {}) => item(id, start, undefined, { kind: "maintenance", state: "maintenance", end: at(end), ...extra });
  const announced = { upcoming: true, steps: [] as Item["steps"], date: at(300) };
  await record("datadog", [window("ended early", 120, -120), window("called off", 30, -120, announced), window("ended long ago", 290, -120)], NOW - 300 * MIN);
  await record("datadog", [window("ended early", 120, -120), window("called off", 30, -120, announced)], NOW - 200 * MIN);
  await record("datadog", [window("ended early", 120, -120)], NOW - 100 * MIN);
  await record("datadog", [], NOW - 40 * MIN);
  assert.deepEqual((await why("datadog", 180)).map((i) => [i.title, i.start, i.end]), [["Title ended early", iso(120), iso(40)]]);
  assert.deepEqual(await why("datadog", 30), []);

  // A source with one time per entry: start and end are the same. Read once, it is that one point in time.
  await record("npm", [item("one time", 30, 30), item("one time, before", 70, 70)]);
  assert.deepEqual((await why("npm")).map((i) => [i.title, i.start, i.end]), [["Title one time", iso(30), iso(30)]]);
  // Read while it was open as well, it began at the first time the reader saw, though the source has moved its date on.
  await record("vercel", [item("moves", 100, undefined, { date: at(100) })], NOW - 100 * MIN);
  await record("vercel", [item("moves", 45, 45)]);
  assert.deepEqual((await why("vercel")).map((i) => [i.start, i.end]), [[iso(100), iso(45)]]);
  // Open with a date that keeps moving: since the first time, with no end.
  await record("netlify", [item("open", 300, undefined, { date: at(300) })], NOW - 300 * MIN);
  await record("netlify", [item("open", 5, undefined, { date: at(5), phase: "Identified" })]);
  assert.deepEqual((await why("netlify", 1)).map((i) => [i.start, i.end]), [[iso(300), undefined]]);

  // A write-up posted now does not stretch an incident that ended days ago into the window. One that reopened does count.
  const step = (minutesAgo: number, phase: string) => ({ at: at(minutesAgo), phase });
  await record("slack", [
    item("written up", 5000, 10, { phase: "Postmortem", steps: [step(5000, "Investigating"), step(4900, "Resolved"), step(10, "Postmortem")] }),
    item("reopened", 5000, 10, { steps: [step(5000, "Investigating"), step(4900, "Resolved"), step(50, "Investigating"), step(10, "Resolved")] }),
  ]);
  assert.deepEqual(await titles("slack"), ["Title reopened"]);
  // Gone from the source's list: it ended when the reader saw that.
  await record("openai", [item("listed", 90, undefined)], NOW - 90 * MIN);
  await record("openai", [], NOW - 15 * MIN);
  assert.deepEqual((await why("openai")).map((i) => i.end), [iso(15)]);
  assert.deepEqual(await titles("openai", 14), []);

  // Many: ten are listed, and the rest counted.
  await record("render", Array.from({ length: 13 }, (_, i) => item(`r${i}`, 50 - i, 30)));
  const many = (await post("/v1/why", { services: ["render", "npm"] })).body;
  assert.deepEqual([many.services[0].incidents.length, many.services[0].incidents_left_out, "incidents_left_out" in many.services[1]], [10, 3, false]);
  assert.equal(Date.parse(many.at) - Date.parse(many.from), 60 * MIN);
}

// A vendor's own text is cut, and a link that is not http(s) is left out.
{
  await record("twilio", [item("x", 20, 10, { title: "a".repeat(400), link: "javascript:alert(1)" })]);
  const [i] = (await why("twilio")) as (Told & { link?: string })[];
  assert.deepEqual([i.title.length, i.link], [200, undefined]);
}

// ---------- counts ----------
{
  const runs = () => raw.prepare("SELECT command, ci, country, count FROM cli_runs ORDER BY command, ci, country").all().map((r) => Object.values(r));
  const services = () => raw.prepare("SELECT command, service, count FROM cli_services ORDER BY command, service").all().map((r) => Object.values(r));
  const columns = (table: string) => raw.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  // Everything above ran without MCP_COUNT: nothing was counted. "off" is the same.
  await post("/v1/check", { services: ["github"] }, { MCP_COUNT: "off" }, { country: "US" });
  assert.deepEqual([runs(), services()], [[], []]);

  // No row can hold both a country and a service, and nothing else about the caller has a column.
  assert.deepEqual([columns("cli_runs"), columns("cli_services")], [["day", "command", "ci", "country", "count"], ["day", "command", "service", "count"]]);

  // Nor is anything counted where nothing limits it.
  await post("/v1/check", { services: ["github"] }, { MCP_COUNT: "on" });
  assert.deepEqual([runs(), services()], [[], []]);

  const on = { MCP_COUNT: "on", COUNT_LIMIT: { limit: async () => ({ success: true }) } };
  await post("/v1/check", { services: ["github", "GitHub", "npm"], ci: true }, on, { country: "US" });
  await post("/v1/check", { services: ["github"], ci: true }, on, { country: "US" });
  await post("/v1/why", { services: ["npm"] }, on, { country: "DE" });
  for (const country of [undefined, null, "", "usa", "canary", 7]) await post("/v1/why", { services: ["npm"] }, on, { country });
  await post("/v1/why", { services: ["npm"] }, on); // no `cf` at all: Node and Docker
  assert.deepEqual(runs(), [["check", 1, "US", 2], ["why", 0, "", 7], ["why", 0, "DE", 1]]);
  assert.deepEqual(services(), [["check", "github", 2], ["check", "npm", 1], ["why", "npm", 8]]);
  // The day is a date and no more.
  assert.deepEqual(raw.prepare("SELECT DISTINCT day FROM cli_runs UNION SELECT DISTINCT day FROM cli_services").all().map((r) => r.day), [new Date().toISOString().slice(0, 10)]);

  // A question that was not answered is not counted.
  const before = JSON.stringify([runs(), services()]);
  await post("/v1/check", { services: ["githb"] }, on);
  await post("/v1/check", { services: [] }, on);
  await post("/v1/check", { services: ["github"] }, { ...on, LIMIT: { limit: async () => ({ success: false }) } });
  assert.equal(JSON.stringify([runs(), services()]), before);

  // One address, an IPv6 one by its /64, is counted 10 times a minute. Past that it is answered, and nothing is written.
  let written = 0;
  const watched = { ...DB, batch: async () => void written++ };
  const busy = { ...on, DB: watched, COUNT_LIMIT: limiter(10, () => 0) };
  for (let n = 0; n < 13; n++) assert.equal((await post("/v1/check", { services: ["github"] }, busy, { headers: { "cf-connecting-ip": `2001:db8:1:2::${n}` } })).status, 200);
  assert.equal(written, 10);
  await post("/v1/check", { services: ["github"] }, busy, { headers: { "cf-connecting-ip": "203.0.113.9" } });
  assert.equal(written, 11); // another address has its own share
  await post("/v1/check", { services: ["github"] }, { ...on, DB: watched, COUNT_LIMIT: { limit: async () => { throw new Error("no limiter"); } } });
  assert.deepEqual([written, lines.splice(0)], [11, ["ask: a count could not be written: no limiter"]]);

  // A count that fails or never finishes does not touch the answer.
  const broken = { ...DB, batch: async () => { throw new Error("no such table: cli_runs"); } };
  assert.equal((await post("/v1/check", { services: ["github"] }, { ...on, DB: broken })).status, 200);
  assert.deepEqual(lines.splice(0), ["ask: a count could not be written: no such table: cli_runs"]);
  const stuck = { ...DB, batch: () => new Promise(() => {}) };
  const res = await worker.fetch(new Request("https://feeds.example/v1/check", { method: "POST", body: '{"services":["github"]}' }) as never, { FILES, DB: stuck, ...on } as never, ctx as never);
  assert.equal(res.status, 200);
}

assert.ok(POPULAR.length * 2 < 5000); // the rows-a-day note in src/counts.ts
process.stdout.write("ask: all checks passed\n");
process.exit(0); // the write that never finishes, above
