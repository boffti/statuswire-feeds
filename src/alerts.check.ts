// Run: node --experimental-strip-types --no-warnings src/alerts.check.ts
// The alerts API and drain(), on the real schema in SQLite standing in for D1, with a fake network: receivers,
// slack.com and discord.com. Nothing leaves this machine.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Item } from "../lib/parse.ts";
import { type AlertEnv, alerts, drain, type Io } from "./alerts.ts";
import { d1, type Sql, type Stmt } from "./d1.ts";

const migrations = new URL("../migrations/", import.meta.url);
const fresh = () => {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) db.exec(readFileSync(new URL(f, migrations), "utf8"));
  return db;
};
const stmt = (db: DatabaseSync, query: string, values: unknown[] = []): Stmt & { run(): void } => ({
  bind: (...v) => {
    assert.ok(!v.includes(undefined), "D1 refuses undefined; bind null");
    return stmt(db, query, v);
  },
  all: async <T,>() => ({ results: db.prepare(numbered(query)).all(...(args(query, values) as never[])) as T[] }),
  run: () => void db.prepare(numbered(query)).run(...(args(query, values) as never[])),
});
// D1 binds ?1, ?2 by position; node:sqlite (Node 22) cannot, so each ?N becomes a plain ? with its value repeated.
const numbered = (q: string) => q.replace(/\?\d+/g, "?");
const args = (q: string, v: unknown[]) => (/\?\d/.test(q) ? [...q.matchAll(/\?(\d+)/g)].map((m) => v[Number(m[1]) - 1]) : v);
const over = (db: DatabaseSync): Sql => ({
  prepare: (q) => stmt(db, q),
  batch: async (list) => {
    db.exec("BEGIN");
    try {
      list.forEach((s) => (s as ReturnType<typeof stmt>).run());
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  },
});

// The network: each address answers with its handler; every call is kept to look at.
type Call = { url: string; init: RequestInit; body: string };
let calls: Call[] = [];
let routes = new Map<string, (c: Call) => Response>();
const net = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const c = { url: String(input), init, body: String(init.body ?? "") };
  calls.push(c);
  const h = routes.get(c.url);
  if (!h) throw new TypeError("fetch failed"); // no answer
  return h(c);
}) as typeof fetch;
const to = (url: string) => calls.filter((c) => c.url === url);

// Log lines, kept to check that none carries an address, a key or a token.
const logged: string[] = [];
console.error = (...a: unknown[]) => void logged.push(a.join(" "));

const KEY = "local-check-key-not-a-secret";
let t = 1_000_000;
let slept: number[] = [];
const db = fresh();
const io: Io = { sql: over(db), fetch: net, now: () => t, sleep: async (ms) => void slept.push(ms) };
let allow = true;
const env: AlertEnv = { ALERTS_KEY: KEY, ALERT_LIMIT: { limit: async () => ({ success: allow }) } as RateLimit, ALERTS_APP_URL: "https://app.example" };
const call = async (method: string, path: string, opts: { body?: unknown; auth?: string; env?: AlertEnv; ip?: string } = {}) => {
  const res = await alerts(new Request(`https://feeds.example${path}`, { method, headers: { ...(opts.auth && { authorization: `Bearer ${opts.auth}` }), ...(opts.ip && { "cf-connecting-ip": opts.ip }), "content-type": "application/json" }, ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }) }), opts.env ?? env, io);
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : undefined };
};
const okay = () => new Response("ok");
const dump = () => JSON.stringify(["alert_subs", "alert_sends", "alert_events"].map((t) => db.prepare(`SELECT * FROM ${t}`).all()));
const stopOf = (id: string) => createHmac("sha256", KEY).update(`stop:${id}`).digest("base64url"); // the contract's formula, worked out apart from the code

// Off without ALERTS_KEY: 404 with the contract's sentence. A preflight is answered either way, with CORS.
{
  const off = await call("GET", "/v1/alerts", { env: {} });
  assert.deepEqual([off.status, off.json], [404, { error: "Alerts are off on this copy" }]);
  assert.equal((await call("POST", "/v1/alerts", { env: {}, body: { url: "https://x.example/h", vendors: ["github"] } })).status, 404);
  const pre = await call("OPTIONS", "/v1/alerts/abc", { env: {} });
  assert.equal(pre.status, 204);
  assert.deepEqual(["access-control-allow-origin", "access-control-allow-methods", "access-control-allow-headers", "cache-control"].map((h) => pre.headers.get(h)), ["*", "GET, POST, PATCH, DELETE, OPTIONS", "authorization, content-type", "no-store"]);
  assert.equal(off.headers.get("access-control-allow-origin"), "*");
  // A pass with alerts off records no events (src/worker.ts passes !!ALERTS_KEY to d1); drain() is not called.
}

// GET /v1/alerts: on, and a client id only where both its id and secret are set.
assert.deepEqual((await call("GET", "/v1/alerts")).json, { on: true });
assert.deepEqual((await call("GET", "/v1/alerts", { env: { ...env, SLACK_CLIENT_ID: "s-id", SLACK_CLIENT_SECRET: "s", DISCORD_CLIENT_ID: "d-id" } })).json, { on: true, slack: "s-id" });

// Adding a generic address: a signed test goes out first, and the row is stored only after a 2xx.
const A = "https://hooks.example.com/a";
routes.set(A, okay);
const made = await call("POST", "/v1/alerts", { body: { url: A, vendors: ["github", "npm", "github"] } });
assert.equal(made.status, 201);
const { id, manage, secret } = made.json;
assert.deepEqual([made.json.kind, made.json.hint, typeof manage, /^whsec_/.test(secret)], ["json", "hooks.example.com …om/a", "string", true]);
{
  const [test] = to(A);
  const h = test.init.headers as Record<string, string>;
  const mac = createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${h["webhook-id"]}.${h["webhook-timestamp"]}.${test.body}`).digest("base64");
  assert.equal(h["webhook-signature"], `v1,${mac}`);
  assert.equal(test.init.redirect, "manual");
  const body = JSON.parse(test.body);
  assert.deepEqual([body.type, body.text, body.stop], ["test", "statuswire test: alerts for 2 services will be posted here", `https://app.example/alerts#stop=${id}.${stopOf(id)}`]);
  // Stored: encrypted address, hashed key, never either in the clear.
  assert.ok(!dump().includes(A) && !dump().includes(manage) && !dump().includes(secret.slice(6)));
}
// One subscription per address, whatever else differs.
assert.equal((await call("POST", "/v1/alerts", { body: { url: A, vendors: ["npm"] } })).status, 409);
// Refused before anything is sent: bad addresses, unknown or too many vendors, no body.
calls = [];
for (const body of [{ url: "http://x.example/h", vendors: ["npm"] }, { url: "https://10.0.0.1/h", vendors: ["npm"] }, { url: "https://x.example/h", vendors: ["no-such-vendor"] },
  { url: "https://x.example/h", vendors: Array(101).fill("npm") }, { url: "https://x.example/h", vendors: [] }, { vendors: ["npm"] }, "nope"]) {
  assert.equal((await call("POST", "/v1/alerts", { body })).status, 400, JSON.stringify(body).slice(0, 80));
}
assert.equal(calls.length, 0);
// A failed test stores nothing and says why, with Slack's own reason; a redirect is not followed.
const S = "https://hooks.slack.com/services/T0/B0/dead";
routes.set(S, () => new Response("no_service", { status: 404 }));
const count = () => (db.prepare("SELECT COUNT(*) AS n FROM alert_subs").get() as { n: number }).n;
assert.deepEqual(await call("POST", "/v1/alerts", { body: { url: S, vendors: ["npm"] } }).then((r) => [r.status, r.json]), [422, { error: "Slack answered 404 (no_service): check the address" }]);
routes.set("https://moved.example/h", () => new Response(null, { status: 301, headers: { location: "https://elsewhere.example/" } }));
assert.equal((await call("POST", "/v1/alerts", { body: { url: "https://moved.example/h", vendors: ["npm"] } })).status, 422);
assert.ok(!calls.some((c) => c.url.includes("elsewhere")));
assert.equal((await call("POST", "/v1/alerts", { body: { url: "https://silent.example/h", vendors: ["npm"] } })).json.error, "The address did not answer: check the address");
assert.equal(count(), 1);
// The copy's limit.
assert.equal((await call("POST", "/v1/alerts", { env: { ...env, ALERTS_MAX: "1" }, body: { url: "https://full.example/h", vendors: ["npm"] } })).status, 503);
// Too many changes from one network.
allow = false;
assert.equal((await call("POST", "/v1/alerts", { body: { url: "https://x.example/h", vendors: ["npm"] } })).status, 429);
assert.equal((await call("DELETE", `/v1/alerts/${id}`, { auth: manage })).status, 429);
allow = true;
// At most 10 active subscriptions per network: an IPv4 address, or an IPv6 address by its /48. Refused before any
// test is sent. Only 16 bits of an HMAC of the network are stored, never the address; a paused one frees its place.
{
  const add = (n: number, ip: string) => (routes.set(`https://net${n}.example/h`, okay), call("POST", "/v1/alerts", { ip, body: { url: `https://net${n}.example/h`, vendors: ["npm"] } }));
  for (let n = 0; n < 10; n++) assert.equal((await add(n, `2001:db8:5:${n}::1`)).status, 201);
  calls = [];
  const full = await add(10, "2001:db8:5:ffff::2"); // another /64 in the same /48
  assert.deepEqual([full.status, full.json.error, calls.length], [429, "This network already has 10 alert subscriptions. Stop one before adding another.", 0]);
  // A copy that cannot tell visitors apart (src/node.ts) has no such cap, and its limit still holds.
  const together = (more: object) => call("POST", "/v1/alerts", { ip: "2001:db8:5:ffff::2", env: { ...env, ALERTS_PER_NETWORK: "off", ...more }, body: { url: "https://net13.example/h", vendors: ["npm"] } });
  routes.set("https://net13.example/h", okay);
  assert.equal((await together({ ALERTS_MAX: "5" })).status, 503);
  const past = await together({});
  assert.equal(past.status, 201);
  db.prepare("DELETE FROM alert_subs WHERE id = ?").run(past.json.id);
  assert.equal((await add(10, "198.51.100.7")).status, 201);
  const nets = (db.prepare("SELECT DISTINCT net FROM alert_subs WHERE hint LIKE 'net%'").all() as { net: string }[]).map((r) => r.net).sort();
  const mac = (k: string) => createHmac("sha256", KEY).update(`net:${k}`).digest("hex").slice(0, 4);
  assert.deepEqual(nets, [mac("2001:db8:5::/48"), mac("198.51.100.7")].sort());
  assert.ok(!dump().includes("2001:db8") && !dump().includes("198.51.100"));
  db.prepare("UPDATE alert_subs SET paused = 'x', paused_at = ? WHERE hint LIKE 'net0.%'").run(t);
  assert.equal((await add(11, "2001:db8:5::9")).status, 201);
  // A test does not turn the paused one back on while its network is full, and sends nothing.
  const p0 = (db.prepare("SELECT id, manage_hash FROM alert_subs WHERE hint LIKE 'net0.%'").get() as { id: string }).id;
  const k0 = (await add(12, "192.0.2.50")).json; // a manage key we know, moved onto the full network's value
  db.prepare("UPDATE alert_subs SET net = (SELECT net FROM alert_subs WHERE id = ?), paused = 'x', paused_at = ? WHERE id = ?").run(p0, t, k0.id);
  calls = [];
  assert.deepEqual([(await call("POST", `/v1/alerts/${k0.id}/test`, { auth: k0.manage })).status, calls.length], [429, 0]);
  db.prepare("UPDATE alert_subs SET paused = 'x', paused_at = ? WHERE hint LIKE 'net1.%'").run(t);
  assert.equal((await call("POST", `/v1/alerts/${k0.id}/test`, { auth: k0.manage })).status, 200);
  db.prepare("DELETE FROM alert_subs WHERE hint LIKE 'net%'").run();
}

// Auth: the manage key reads and changes; a wrong or missing key, or the stop key, does not.
assert.equal((await call("GET", `/v1/alerts/${id}`)).status, 401);
assert.equal((await call("GET", `/v1/alerts/${id}`, { auth: "x".repeat(43) })).status, 401);
assert.equal((await call("GET", `/v1/alerts/${id}`, { auth: stopOf(id) })).status, 401);
assert.equal((await call("PATCH", `/v1/alerts/${id}`, { auth: stopOf(id), body: { vendors: ["npm"] } })).status, 401);
assert.equal((await call("GET", "/v1/alerts/00000000-0000-0000-0000-000000000000", { auth: manage })).status, 404);
assert.deepEqual((await call("GET", `/v1/alerts/${id}`, { auth: manage })).json, { id, hint: "hooks.example.com …om/a", kind: "json", channel: null, vendors: ["github", "npm"], paused: null, last: null, dropped: 0, created_at: new Date(t).toISOString() });
assert.deepEqual((await call("PATCH", `/v1/alerts/${id}`, { auth: manage, body: { vendors: ["github"] } })).json.vendors, ["github"]);
assert.equal((await call("PATCH", `/v1/alerts/${id}`, { auth: manage, body: { vendors: ["nope"] } })).status, 400);
// Tests: 5 an hour, the one sent when it was added included.
for (let n = 2; n <= 5; n++) assert.deepEqual((await call("POST", `/v1/alerts/${id}/test`, { auth: manage })).json, { ok: true });
assert.equal((await call("POST", `/v1/alerts/${id}/test`, { auth: manage })).status, 429);
t += 3_600_000;
assert.equal((await call("POST", `/v1/alerts/${id}/test`, { auth: manage })).status, 200);
// The stop key deletes, and only for its own id.
{
  routes.set("https://hooks.example.com/z", okay);
  const z = (await call("POST", "/v1/alerts", { body: { url: "https://hooks.example.com/z", vendors: ["npm"] } })).json;
  assert.equal((await call("DELETE", `/v1/alerts/${z.id}`, { auth: stopOf(id) })).status, 401);
  assert.equal((await call("DELETE", `/v1/alerts/${z.id}`, { auth: stopOf(z.id) })).status, 204);
  assert.equal((await call("GET", `/v1/alerts/${z.id}`, { auth: z.manage })).status, 404);
}
console.log("alerts API: all checks passed");

// Add to Slack and Add to Discord: only the webhook address (and Slack's channel name) is kept. Tokens and ids in the
// answer never reach storage or a log line.
{
  const oauth = { ...env, SLACK_CLIENT_ID: "111.222", SLACK_CLIENT_SECRET: "slack-client-secret", DISCORD_CLIENT_ID: "333", DISCORD_CLIENT_SECRET: "discord-client-secret" };
  const SLACK_HOOK = "https://hooks.slack.com/services/T9/B9/fromoauth";
  routes.set(SLACK_HOOK, okay);
  routes.set("https://slack.com/api/oauth.v2.access", (c) => {
    const form = new URLSearchParams(c.body);
    const ok = form.get("code") === "good-code" && form.get("redirect_uri") === "https://app.example/alerts" && (c.init.headers as Record<string, string>).authorization === `Basic ${btoa("111.222:slack-client-secret")}`;
    return Response.json(ok ? { ok: true, access_token: "xoxb-TOKEN-SECRET", refresh_token: "xoxe-REFRESH", team: { id: "TEAMID9" }, authed_user: { id: "USERID9" }, incoming_webhook: { url: SLACK_HOOK, channel: "#incidents", channel_id: "CHANID9" } } : { ok: false, error: "invalid_code" });
  });
  const before = count();
  const bad = await call("POST", "/v1/alerts", { env: oauth, body: { provider: "slack", code: "used-code", redirect_uri: "https://app.example/alerts", vendors: ["npm"] } });
  assert.deepEqual([bad.status, bad.json, count()], [400, { error: "Slack did not accept the sign-in, try again" }, before]);
  const s = await call("POST", "/v1/alerts", { env: oauth, body: { provider: "slack", code: "good-code", redirect_uri: "https://app.example/alerts", vendors: ["npm"] } });
  assert.deepEqual([s.status, s.json.kind, s.json.channel, s.json.hint, s.json.secret], [201, "slack", "#incidents", "hooks.slack.com …auth", undefined]);
  assert.equal(to(SLACK_HOOK).length, 1); // the test message went to the address Slack gave
  assert.equal((await call("GET", `/v1/alerts/${s.json.id}`, { auth: s.json.manage })).json.channel, "#incidents");

  const DISCORD_HOOK = "https://discord.com/api/webhooks/999/hooktoken";
  routes.set(DISCORD_HOOK, () => new Response(null, { status: 204 }));
  routes.set("https://discord.com/api/oauth2/token", (c) => {
    const f = Object.fromEntries(new URLSearchParams(c.body));
    assert.deepEqual(f, { grant_type: "authorization_code", code: "d-code", redirect_uri: "https://app.example/alerts", client_id: "333", client_secret: "discord-client-secret" });
    assert.equal((c.init.headers as Record<string, string>)["content-type"], "application/x-www-form-urlencoded");
    return Response.json({ access_token: "DISCORD-ACCESS-SECRET", refresh_token: "DISCORD-REFRESH", webhook: { url: DISCORD_HOOK, id: "999", token: "hooktoken", guild_id: "GUILDID9", channel_id: "CHANID8" } });
  });
  const d = await call("POST", "/v1/alerts", { env: oauth, body: { provider: "discord", code: "d-code", redirect_uri: "https://app.example/alerts", vendors: ["npm"] } });
  assert.deepEqual([d.status, d.json.kind, d.json.channel], [201, "discord", undefined]);
  // Not set up on this copy: refused before any call.
  calls = [];
  assert.equal((await call("POST", "/v1/alerts", { body: { provider: "discord", code: "x", redirect_uri: "https://app.example/alerts", vendors: ["npm"] } })).status, 400);
  assert.equal(calls.length, 0);
  for (const secret of ["xoxb-TOKEN-SECRET", "xoxe-REFRESH", "TEAMID9", "USERID9", "CHANID9", "DISCORD-ACCESS-SECRET", "DISCORD-REFRESH", "GUILDID9", "CHANID8", "slack-client-secret", "discord-client-secret", SLACK_HOOK, DISCORD_HOOK]) {
    assert.ok(!dump().includes(secret), `stored: ${secret}`);
    assert.ok(!logged.join("\n").includes(secret), `logged: ${secret}`);
  }
  for (const sub of [s.json.id, d.json.id]) await call("DELETE", `/v1/alerts/${sub}`, { auth: stopOf(sub) });
}
console.log("Add to Slack and Discord: all checks passed");

// drain(): fan-out, merge, the hourly cap, pacing, retries and pausing.
{
  // Fresh database and clock; subscriptions made through the API, events through the real record().
  const base = fresh();
  Object.assign(io, { sql: over(base) });
  t = 10_000_000;
  const add = async (url: string, vendors: string[], answer: (c: Call) => Response = okay) => {
    routes.set(url, answer);
    const r = await call("POST", "/v1/alerts", { body: { url, vendors } });
    assert.equal(r.status, 201, url);
    return r.json.id as string;
  };
  const gh = await add("https://r.example/github", ["github"]);
  const both = await add("https://r.example/both", ["github", "npm"]);
  const other = await add("https://r.example/other", ["vercel"]);
  const item = (over: Partial<Item>): Item => ({ id: "inc1", title: "Actions are slow", link: "https://www.githubstatus.com/incidents/inc1", date: new Date(t), summary: "", update: "Looking", phase: "Investigating", state: "incident", kind: "incident", upcoming: false, start: new Date(t), steps: [], ...over });
  const store = d1(over(base), () => t, true);
  const sends = (sub: string) => base.prepare("SELECT e.incident || ' ' || e.kind || ' ' || s.state AS x FROM alert_sends s JOIN alert_events e ON e.seq = s.event WHERE s.sub = ? ORDER BY s.event").all(sub).map((r) => String(r.x));
  const bodies = (url: string) => to(url).filter((c) => !c.body.includes('"type":"test"')).map((c) => JSON.parse(c.body));

  t += 1000;
  await store.record("github", [item({})]);
  t += 1000;
  await store.record("github", [item({ phase: "Identified" })]); // a second event for the same incident before the pass
  t += 1000;
  const late = await add("https://r.example/late", ["github"]); // made after both events: gets neither
  calls = [];
  let out = await drain(io, env);
  assert.deepEqual(out, { sent: 2, retrying: 0, failed: 0, paused: 0, dropped: 0 });
  assert.deepEqual([sends(gh), sends(both), sends(other), sends(late)], [["inc1 opened merged", "inc1 updated sent"], ["inc1 opened merged", "inc1 updated sent"], [], []]);
  assert.deepEqual(bodies("https://r.example/github").map((b) => [b.type, b.incident.phase, b.text]), [["incident.updated", "Identified", "GitHub updated an incident: Identified: Actions are slow"]]);
  assert.equal(bodies("https://r.example/github")[0].stop, `https://app.example/alerts#stop=${gh}.${stopOf(gh)}`);
  // The pass again: nothing new to send. The cursor keeps old events from being fanned out twice.
  assert.deepEqual(await drain(io, env), { sent: 0, retrying: 0, failed: 0, paused: 0, dropped: 0 });

  // Pacing: one subscription with 7 incidents opening gets 5 this pass, 1 second apart, and 2 on the next.
  t += 60_000;
  await store.record("npm", Array.from({ length: 7 }, (_, n) => item({ id: `n${n}`, link: "https://status.npmjs.org/x" })));
  slept = [];
  calls = [];
  out = await drain(io, env);
  assert.deepEqual([out.sent, slept], [5, [1000, 1000, 1000, 1000]]);
  t += 60_000;
  assert.equal((await drain(io, env)).sent, 2);
  assert.deepEqual(sends(both).filter((s) => s.startsWith("n")).map((s) => s.split(" ")[2]), Array(7).fill("sent"));

  // The hourly cap: 20 messages an hour; past it, dropped and counted.
  t += 60_000;
  await store.record("npm", Array.from({ length: 16 }, (_, n) => item({ id: `m${n}` })));
  for (let k = 0; k < 4; k++) { t += 60_000; await drain(io, env); }
  const states = sends(both).filter((s) => s.startsWith("m")).map((s) => s.split(" ")[2]);
  assert.deepEqual([states.filter((s) => s === "sent").length, states.filter((s) => s === "dropped").length], [20 - 1 - 7, 16 - 12]);

  // Retries: no answer, 429 or 5xx is tried again after 1, 5, 15 and 60 minutes, or Retry-After when longer; the
  // webhook-id stays the same. After 5 tries the send has failed.
  const flaky = await add("https://r.example/flaky", ["vercel"]);
  routes.set("https://r.example/flaky", () => new Response("busy", { status: 503 }));
  t += 2 * 3_600_000;
  await store.record("vercel", [item({ id: "v1", link: "https://www.vercel-status.com/x" })]);
  const next = () => (base.prepare("SELECT tries, next_at, state, status FROM alert_sends WHERE sub = ?").get(flaky) as { tries: number; next_at: number; state: string; status: number });
  const gaps: number[] = [];
  const msgIds = new Set<string>();
  for (let k = 0; k < 5; k++) {
    const before = t;
    calls = [];
    await drain(io, env);
    assert.equal(to("https://r.example/flaky").length, 1, `try ${k + 1}`);
    msgIds.add((to("https://r.example/flaky")[0].init.headers as Record<string, string>)["webhook-id"]);
    const n = next();
    if (n.state === "due") {
      gaps.push((n.next_at - before) / 60_000);
      t = n.next_at - 1;
      assert.equal((await drain(io, env)).sent + (await drain(io, env)).retrying, 0); // not before its time
      t = n.next_at;
    }
    if (k === 1) routes.set("https://r.example/flaky", () => new Response("slow down", { status: 429, headers: { "retry-after": "1200" } }));
    if (k === 2) routes.set("https://r.example/flaky", () => new Response("busy", { status: 503 }));
  }
  assert.deepEqual(gaps, [1, 5, 20, 60]); // the third wait is Retry-After's 20 minutes, longer than 15
  assert.deepEqual([next().state, next().tries, next().status], ["failed", 5, 503]);
  assert.deepEqual([...msgIds], [`msg_${flaky}_${(base.prepare("SELECT event FROM alert_sends WHERE sub = ?").get(flaky) as { event: number }).event}`]);
  assert.equal((base.prepare("SELECT fails FROM alert_subs WHERE id = ?").get(flaky) as { fails: number }).fails, 1);
  // Two more failed sends in a row pause it: "stopped answering". A paused subscription is sent nothing.
  routes.set("https://r.example/flaky", () => new Response("bad", { status: 400 })); // fails at once, no retry
  for (const n of [2, 3]) { t += 60_000; await store.record("vercel", [item({ id: `v${n}` })]); await drain(io, env); }
  const pausedRow = () => base.prepare("SELECT paused, paused_at, fails FROM alert_subs WHERE id = ?").get(flaky) as { paused: string | null; paused_at: number | null; fails: number };
  assert.equal(pausedRow().paused, "stopped answering (The address answered 400)");
  t += 60_000;
  await store.record("vercel", [item({ id: "v4" })]);
  calls = [];
  await drain(io, env);
  assert.equal(to("https://r.example/flaky").length, 0);
  assert.equal(sends(flaky).filter((s) => s.startsWith("v4")).length, 0); // not even queued while paused
  // A test that gets a 2xx turns it back on (the API's own test, with the manage key, is checked above; here the row).
  base.prepare("UPDATE alert_subs SET tests = 0").run();

  // 404 or 410 pauses at once, for any kind; 401 or 403 only for Discord. Slack's 403 is a failed send.
  const pauses: [string, number, string, boolean][] = [["https://r.example/gone", 410, "json", true], ["https://discord.com/api/webhooks/5/t", 403, "discord", true], ["https://hooks.slack.com/services/T/B/forbidden", 403, "slack", false]];
  const made: string[] = [];
  for (const [url] of pauses) made.push(await add(url, ["vercel"]));
  pauses.forEach(([url, status]) => routes.set(url, () => new Response("channel_is_archived", { status })));
  routes.set("https://discord.com/api/webhooks/5/t?wait=true&with_components=true", () => new Response("channel_is_archived", { status: 403 })); // Discord's first send waits for the message
  t += 60_000;
  await store.record("vercel", [item({ id: "v5" })]);
  await drain(io, env);
  assert.deepEqual(made.map((s) => !!(base.prepare("SELECT paused FROM alert_subs WHERE id = ?").get(s) as { paused: string | null }).paused), pauses.map((p) => p[3]));
  assert.equal((base.prepare("SELECT paused FROM alert_subs WHERE id = ?").get(made[1]) as { paused: string }).paused, "the address no longer exists (Discord answered 403 (channel_is_archived))");

  // Purge: events and sends after 30 days; a paused subscription 90 days after it was paused, with its sends.
  t += 31 * 86_400_000;
  await drain(io, env);
  assert.equal((base.prepare("SELECT COUNT(*) AS n FROM alert_events").get() as { n: number }).n, 0);
  assert.equal((base.prepare("SELECT COUNT(*) AS n FROM alert_sends").get() as { n: number }).n, 0);
  assert.ok(pausedRow());
  t += 60 * 86_400_000;
  await drain(io, env);
  assert.equal(pausedRow(), undefined);
  assert.ok(base.prepare("SELECT 1 FROM alert_subs WHERE id = ?").get(gh)); // a working one stays

  // No log line carries an address, a manage key or a stop key.
  const lines = logged.join("\n");
  for (const s of ["r.example", "hooks.slack.com", "discord.com/api/webhooks", stopOf(gh), manage]) assert.ok(!lines.includes(s), s);
}
console.log("alerts drain: all checks passed");

// Discord: one message per incident, edited in place, with what the database knows at send time. Fake Discord.
{
  const base = fresh();
  Object.assign(io, { sql: over(base) });
  t = 500_000_000;
  const HOOK = "https://discord.com/api/webhooks/77/tok";
  const FIRST = `${HOOK}?wait=true&with_components=true`;
  const edit = (m: string) => `${HOOK}/messages/${m}?with_components=true`;
  let id = 1000;
  routes.set(HOOK, () => new Response(null, { status: 204 })); // the test message, and the short one when it ends
  routes.set(FIRST, () => Response.json({ id: String(id++), channel_id: "1", content: "" }));
  for (const m of ["1000", "1002"]) routes.set(edit(m), () => Response.json({ id: m }));
  routes.set(edit("1001"), () => Response.json({ message: "Unknown Message", code: 10008 }, { status: 404 })); // deleted in Discord
  const sub = (await call("POST", "/v1/alerts", { body: { url: HOOK, vendors: ["github", "vercel"] } })).json.id as string;
  const store = d1(over(base), () => t, true);
  const item = (over: Partial<Item>): Item => ({ id: "inc1", title: "Actions are slow", link: "https://www.githubstatus.com/incidents/inc1", date: new Date(t), summary: "", update: "Looking", phase: "Investigating", state: "incident", kind: "incident", upcoming: false, start: new Date(500_000_000), steps: [], impact: "minor", parts: ["Actions", "Pages"], ...over });
  const kept = () => base.prepare("SELECT vendor, incident, message_id FROM alert_messages ORDER BY incident").all().map((r) => `${r.vendor} ${r.incident} ${r.message_id}`);
  const pass = async () => { calls = []; const out = await drain(io, env); return { out, sent: calls.map((c) => [c.init.method, c.url]), bodies: calls.map((c) => JSON.parse(c.body)) }; };

  // Opened: POST with wait and components; the id Discord gives is kept.
  t += 60_000;
  await store.record("github", [item({})]);
  let p = await pass();
  assert.deepEqual(p.sent, [["POST", FIRST]]);
  assert.deepEqual(kept(), ["github inc1 1000"]);
  const opened = p.bodies[0].embeds[0];
  assert.deepEqual(opened.fields.slice(0, 2).map((f: { value: string }) => f.value), ["Investigating", "Minor"]);
  assert.equal(opened.fields.find((f: { name: string }) => f.name === "Affected").value, "Actions, Pages");
  assert.equal(p.bodies[0].components[0].components[1].url, "https://app.example/");
  // Updated: that message is edited; nothing new is posted.
  t += 60_000;
  await store.record("github", [item({ phase: "Identified" })]);
  p = await pass();
  assert.deepEqual([p.sent, p.out.sent], [[["PATCH", edit("1000")]], 1]);
  assert.equal(p.bodies[0].embeds[0].fields.find((f: { name: string }) => f.name === "Timeline").value, `Investigating <t:${(500_000_000 + 60_000) / 1000}:t>  →  Identified <t:${(500_000_000 + 120_000) / 1000}:t>`);
  // Resolved: edited to its end, and a short new message so the channel hears it.
  t += 60_000;
  await store.record("github", [item({ phase: "Resolved", state: "ok", end: new Date(500_000_000 + 72 * 60_000) })]);
  p = await pass();
  assert.deepEqual(p.sent, [["PATCH", edit("1000")], ["POST", HOOK]]);
  assert.deepEqual([p.bodies[0].embeds[0].color, p.bodies[0].embeds[0].fields.find((f: { name: string }) => f.name === "Duration").value], [0x079455, "1 h 12 min"]);
  assert.deepEqual([p.bodies[1].embeds[0].title, p.bodies[1].embeds[0].description, p.bodies[1].allowed_mentions], ["GitHub marked an incident resolved", "[Actions are slow](https://www.githubstatus.com/incidents/inc1)", { parse: [] }]);
  // A message deleted in Discord: the edit answers 404, a full new message is posted and its id kept. Not a failed
  // send, and the subscription is not paused.
  t += 60_000;
  await store.record("github", [item({ id: "inc2", update: "Our provider Cloudflare is degraded", start: new Date(t) })]);
  await pass();
  t += 60_000;
  await store.record("github", [item({ id: "inc2", phase: "Monitoring", update: "Our provider Cloudflare is degraded", start: new Date(t - 60_000) })]);
  p = await pass();
  assert.deepEqual(p.sent, [["PATCH", edit("1001")], ["POST", FIRST]]);
  assert.deepEqual(p.out, { sent: 1, retrying: 0, failed: 0, paused: 0, dropped: 0 });
  assert.deepEqual(kept(), ["github inc1 1000", "github inc2 1002"]);
  assert.deepEqual({ ...base.prepare("SELECT paused, fails FROM alert_subs WHERE id = ?").get(sub) }, { paused: null, fails: 0 });
  // Another followed vendor naming the same provider within the hour: its message says so, and nothing more.
  t += 60_000;
  await store.record("vercel", [item({ id: "v1", title: "Builds failing", link: "https://www.vercel-status.com/v1", update: "Cloudflare reports issues", start: new Date(t) })]);
  p = await pass();
  assert.equal(p.bodies[0].embeds[0].fields.find((f: { name: string }) => f.name === "Also named").value, "GitHub's open incident also names Cloudflare.");
  // Kept 30 days, and deleted with the subscription.
  base.prepare("INSERT INTO alert_messages (sub, vendor, incident, message_id, made) VALUES ('old', 'npm', 'x', '9', ?)").run(t - 31 * 86_400_000);
  await pass();
  assert.ok(!kept().includes("npm x 9"));
  assert.equal(kept().length, 3);
  assert.equal((await call("DELETE", `/v1/alerts/${sub}`, { auth: stopOf(sub) })).status, 204);
  assert.deepEqual(kept(), []);
}
console.log("alerts on Discord: all checks passed");
