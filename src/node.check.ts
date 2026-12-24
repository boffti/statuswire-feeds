// Run: node --experimental-strip-types src/node.check.ts
// The Node entry (src/node.ts) against real sockets: the private-address guard, who the caller is, the settings, a
// whole start with its migrations, lock, pass, alerts and stop, and that no address defaults to the hosted service.
// Names are resolved by a stand-in so nothing here needs the internet; every connection is real.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fetch as plain } from "undici";
import { backup, clientIp, guarded, isBlockedAddress, migrate, open, type Resolve, restore, settings, start, toRequest } from "./node.ts";

const listen = async (handler: Parameters<typeof createServer>[1]) => {
  const server = createServer(handler);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return { server, port: (server.address() as AddressInfo).port };
};
const close = (s: Server) => new Promise<void>((ok) => (s.closeAllConnections(), s.close(() => ok())));
const tmp = () => mkdtempSync(join(tmpdir(), "statuswire-node-"));
const quiet = { log: () => {} };
// Why a fetch failed: undici puts the connection's error in `cause`.
const refusal = (p: Promise<unknown>) => p.then(() => "connected", (e: Error & { cause?: { code?: string } }) => e.cause?.code ?? e.message);

// ---------- which addresses are private ----------
for (const ip of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "100.64.0.1", "0.0.0.0", "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:7f00:1", "64:ff9b::a00:1", "2002:a00:1::", "not an ip"])
  assert.ok(isBlockedAddress(ip), ip);
for (const ip of ["93.184.216.34", "1.1.1.1", "2606:4700::1111"]) assert.ok(!isBlockedAddress(ip), ip);

// ---------- the guard, on real connections ----------
{
  let hits = 0;
  const target = await listen((_, res) => (hits++, res.end("reached")));
  const at = (host: string) => `http://${host}:${target.port}/`;
  // A name resolving to any private address is refused, IPv4, IPv6 and IPv4-mapped alike, and so is a name with a
  // public and a private answer. Nothing connects.
  for (const answer of ["10.0.0.1", "192.168.0.10", "169.254.169.254", "127.0.0.1", "::1", "fd12::1", "::ffff:127.0.0.1", "::ffff:192.168.0.1", "93.184.216.34,10.0.0.1"]) {
    const send = guarded(async () => answer.split(",").map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));
    assert.equal(await refusal(send(at("hooks.example.com"))), "EPRIVATE", answer);
  }
  // An address written as an IP gets no lookup, so it is checked before connecting: every spelling of loopback.
  const never: Resolve = async () => assert.fail("an IP address needs no lookup");
  for (const host of ["127.0.0.1", "[::1]", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "2130706433", "0x7f.1", "127.1"]) assert.equal(await refusal(guarded(never)(at(host))), "EPRIVATE", host);
  assert.equal(hits, 0);

  // With ALERTS_ALLOW_LOCAL (tests only) loopback is let through, and only loopback. The lookup's answer is where the
  // socket goes: the name below exists nowhere else.
  const local = guarded(async () => [{ address: "127.0.0.1", family: 4 }], true);
  assert.equal(await (await local(at("catcher.test"))).text(), "reached");
  assert.equal(await refusal(guarded(async () => [{ address: "10.1.2.3", family: 4 }], true)(at("hooks.example.com"))), "EPRIVATE");

  // A redirect to a private address is refused at its own connection, written as an IP or as a name.
  const hop = await listen((req, res) => res.writeHead(302, { location: req.url === "/ip" ? "http://10.0.0.1/x" : req.url === "/v6" ? "http://[fd00::1]/x" : "http://inside.example/x" }).end());
  const names: Resolve = async (host) => [{ address: host === "inside.example" ? "192.168.1.20" : "127.0.0.1", family: 4 }];
  for (const path of ["/ip", "/v6", "/name"]) assert.equal(await refusal(guarded(names, true)(`http://first.example:${hop.port}${path}`)), "EPRIVATE", path);

  // DNS that answers differently the second time: the guard asks once per connection and connects to the address it
  // checked. A first answer that is private is refused even though the next would be public...
  let asked = 0;
  const flip: Resolve = async () => [{ address: asked++ === 0 ? "10.0.0.5" : "93.184.216.34", family: 4 }];
  assert.equal(await refusal(guarded(flip)(at("rebind.example"))), "EPRIVATE");
  assert.equal(asked, 1);
  // ...and an allowed first answer is the one connected to, not a private second one.
  asked = 0;
  const flop: Resolve = async () => [{ address: asked++ === 0 ? "127.0.0.1" : "10.0.0.5", family: 4 }];
  assert.equal(await (await guarded(flop, true)(at("rebind.example"))).text(), "reached");
  assert.equal(asked, 1);
  await Promise.all([close(target.server), close(hop.server)]);
}

// ---------- who the caller is ----------
{
  // On a real socket: a forged cf-connecting-ip is dropped. CLIENT_IP_HEADER is used only when set, its right-most entry.
  let ipHeader: string | undefined;
  const echo = await listen((req, res) => res.end(toRequest(req, ipHeader).headers.get("cf-connecting-ip")));
  const ask = (headers: Record<string, string>) =>
    new Promise<string>((ok, fail) => httpRequest({ host: "127.0.0.1", port: echo.port, headers }, (res) => { let b = ""; res.on("data", (c) => (b += c)).on("end", () => ok(b)); }).on("error", fail).end());
  assert.equal(await ask({ "cf-connecting-ip": "203.0.113.9" }), "127.0.0.1");
  assert.equal(await ask({ "cf-connecting-ip": "203.0.113.9", "x-real-ip": "198.51.100.1" }), "127.0.0.1"); // not set: ignored
  ipHeader = "x-real-ip";
  assert.equal(await ask({ "cf-connecting-ip": "203.0.113.9", "x-real-ip": "198.51.100.1" }), "198.51.100.1");
  assert.equal(await ask({ "cf-connecting-ip": "203.0.113.9" }), "127.0.0.1"); // the proxy sent none: the connection
  assert.equal(await ask({ "x-real-ip": "not an address" }), "127.0.0.1");
  ipHeader = "x-forwarded-for";
  assert.equal(await ask({ "x-forwarded-for": "6.6.6.6, 198.51.100.2" }), "198.51.100.2"); // the nearest proxy's entry
  ipHeader = "cf-connecting-ip"; // behind a Cloudflare Tunnel: the value Cloudflare set is used
  assert.equal(await ask({ "cf-connecting-ip": "203.0.113.9" }), "203.0.113.9");
  assert.equal(await ask({ "cf-connecting-ip": "2001:db8::1, 203.0.113.9" }), "203.0.113.9");
  assert.equal(await ask({}), "127.0.0.1"); // none sent: the connection
  await close(echo.server);
  assert.equal(clientIp({}, "::ffff:192.0.2.1"), "192.0.2.1"); // an IPv4 caller on a dual-stack socket
}

// ---------- settings ----------
{
  const refused = (env: Record<string, string>) => assert.throws(() => settings(env), /will not start/);
  const KEY = "k".repeat(16) + "0123456789abcdef";
  refused({ ALERTS_KEY: KEY }); // alerts on, but nowhere for stop links to point
  // The comment after an empty setting in an env file, read as the setting: long enough, and known to everyone.
  assert.throws(() => settings({ ALERTS_KEY: "# the output of: openssl rand -base64 32", WALL_URL: "https://status.example" }), /a comment, not a key/);
  // A key someone already uses keeps working, whatever is in it: with another, the addresses people saved are lost.
  const phrase = "correct horse battery staple #1 correct horse";
  assert.equal(settings({ ALERTS_KEY: phrase, WALL_URL: "https://status.example" }).vars.ALERTS_KEY, phrase);
  // The cap per network is off only where visitors cannot be told apart, and the total is low there unless it is set.
  const most = (env: Record<string, string>) => settings(env).vars.ALERTS_MAX;
  assert.deepEqual([most({}), most({ ALERTS_MAX: "" }), most({ CLIENT_IP_HEADER: "x-real-ip", RELAY_CLIENT_IP_HEADER: "" }), most({ ALERTS_MAX: "500" })], ["100", "100", "100", "500"]);
  for (const bad of ["10,000", "1e6", "0", "00", "-5", "lots", "5.5", "10 alerts"]) assert.throws(() => settings({ ALERTS_MAX: bad }), /will not start:\n- ALERTS_MAX must be a whole number above 0/, bad);
  assert.deepEqual([most({ CLIENT_IP_HEADER: "x-real-ip" }), most({ CLIENT_IP_HEADER: "x-real-ip", ALERTS_MAX: "20" })], [undefined, "20"]);
  const cap = (env: Record<string, string>) => settings(env).vars.ALERTS_PER_NETWORK;
  assert.deepEqual([cap({}), cap({ CLIENT_IP_HEADER: "x-real-ip", RELAY_CLIENT_IP_HEADER: "" })], ["off", "off"]);
  assert.deepEqual([cap({ CLIENT_IP_HEADER: "x-real-ip" }), cap({ CLIENT_IP_HEADER: "x-real-ip", RELAY_CLIENT_IP_HEADER: "cf-connecting-ip" }), cap({ CLIENT_IP_HEADER: "x-real-ip", ALERTS_PER_NETWORK: "off" })], [undefined, undefined, undefined]);
  refused({ ALERTS_KEY: KEY, WALL_URL: "status.example" });
  // One address does for both alert settings, and either can still be set on its own. No logo without https.
  const urls = (env: Record<string, string>) => { const { vars } = settings({ ALERTS_KEY: KEY, ...env }); return [vars.ALERTS_APP_URL, vars.ALERTS_LOGO_URL]; };
  assert.deepEqual(urls({ WALL_URL: "https://status.example/" }), ["https://status.example", "https://status.example/feeds"]);
  assert.deepEqual(urls({ WALL_URL: "http://localhost:3080" }), ["http://localhost:3080", undefined]);
  assert.deepEqual(urls({ WALL_URL: "https://status.example", ALERTS_APP_URL: "https://a.example", ALERTS_LOGO_URL: "https://f.example" }), ["https://a.example", "https://f.example"]);
  refused({ ALERTS_KEY: "short", ALERTS_APP_URL: "http://localhost:3000" });
  refused({ ALERTS_KEY: KEY, ALERTS_APP_URL: "javascript:alert(1)" });
  refused({ ALERTS_LOGO_URL: "http://feeds.example" }); // Slack and Discord fetch logos from public https only
  assert.equal(settings({ CLIENT_IP_HEADER: "CF-Connecting-IP" }).ipHeader, "cf-connecting-ip"); // behind a Cloudflare Tunnel
  refused({ PORT: "99999" });
  // Nothing set: alerts, logos and usage counts off, and no address anywhere in the worker's settings.
  const bare = settings({});
  assert.deepEqual([bare.vars.ALERTS_KEY, bare.vars.ALERTS_APP_URL, bare.vars.ALERTS_LOGO_URL, bare.vars.MCP_COUNT, bare.vars.ALERTS_ALLOW_LOCAL, bare.port, bare.data], [undefined, undefined, undefined, "off", undefined, 8787, "/data"]);
  assert.ok(!JSON.stringify(bare).includes("statuswire.foo"));
}

// ---------- a whole start: migrations, the stale lock, the routes, a pass, alerts, stop ----------
const SLACK_PATH = "/services/T0/B0/x";
const caught: string[] = [];
const catcher = await listen((req, res) => { let b = ""; req.on("data", (c) => (b += c)).on("end", () => (caught.push(b), res.end("ok"))); });
// Every vendor name resolves to a private address, so every read is refused by the guard: no internet needed.
const inside: Resolve = async () => [{ address: "10.9.9.9", family: 4 }];
const KEY = "a".repeat(8) + "Zq3x9Lm2Pw7Rt5Yv1Bn8Ck4Hd6Js0Fg";
const wrangler = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "")) as { vars: Record<string, string> };
const http = (port: number, path: string, init: RequestInit = {}) => plain(`http://127.0.0.1:${port}${path}`, init as never) as unknown as Promise<Response>;
const subscribe = (port: number, ip = "203.0.113.1") =>
  http(port, "/v1/alerts", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify({ url: `http://127.0.0.1:${catcher.port}${SLACK_PATH}`, vendors: ["github"] }) });

// start() puts the guarded fetch in globalThis.fetch for the worker, so the checks talk to it with undici's own.
async function run(env: Record<string, string>, body: (port: number, app: Awaited<ReturnType<typeof start>>) => Promise<void>) {
  const lines: string[] = [];
  const app = await start({ PORT: "0", FIRST_PASS: "off", ...env }, { resolve: inside, log: (l) => lines.push(l) });
  try {
    await body(app.port, app);
  } finally {
    await app.stop(5000);
  }
  return lines;
}
const asked = async (port: number) => {
  const [id] = Object.keys(((await (await http(port, "/v1/current.json")).json()) as { vendors: object }).vendors);
  const res = await http(port, "/v1/check", { method: "POST", headers: { "cf-ipcountry": "US" }, body: JSON.stringify({ services: [id] }) });
  const { services } = (await res.json()) as { services: { state: string; reason: string }[] };
  return [res.status, services[0].state, services[0].reason];
};
const counted = (db: DatabaseSync) => ["cli_runs", "cli_services"].map((t) => db.prepare(`SELECT count(*) AS n FROM ${t}`).get()!.n);
// One event for github, after the subscription, then a pass: the reader reads nothing (every vendor is refused) and
// drain() sends the event to the catcher.
const event = (db: DatabaseSync) =>
  db.prepare("INSERT INTO alert_events (vendor, incident, kind, phase, title, link, text, started_at, ended_at, at) VALUES ('github', 'i1', 'opened', 'Investigating', 'Slow pushes', 'https://www.githubstatus.com/incidents/i1', 'Looking into it', ?, NULL, ?)").run(Date.now(), Date.now() + 1);

{
  const data = tmp();
  // First start: every migration, nothing published yet.
  const first = await run({ DATA_DIR: data }, async (port) => {
    assert.equal((await http(port, "/v1/vendors.json")).status, 200);
    assert.equal((await http(port, "/v1/dependencies.json")).status, 200);
    assert.equal((await http(port, "/v1/graph.json")).status, 200);
    assert.equal((await http(port, "/v1/current.json")).status, 503);
    assert.equal((await http(port, "/v1/logo/github")).headers.get("content-type"), "image/png");
    // "Your app" reads its logos from logos/ too. Nothing is published yet, so it is the grey picture.
    const app = await http(port, "/v1/your-app.svg");
    assert.deepEqual([app.status, app.headers.get("content-type"), (await app.text()).includes("data:image/webp;base64,")], [200, "image/svg+xml; charset=utf-8", true]);
    const head = await http(port, "/v1/vendors.json", { method: "HEAD" });
    assert.deepEqual([head.status, await head.text()], [200, ""]);
    assert.deepEqual([(await http(port, "/v1/alerts")).status], [404]); // alerts off without ALERTS_KEY
  });
  assert.match(first[0], /migrations applied: 0001_init\.sql.*0009_cli_counts\.sql; alerts off; usage counts off$/);

  // A lock left by a run that was killed holds the next passes off for 15 minutes; a start clears it.
  const db = new DatabaseSync(join(data, "feeds.db"));
  db.prepare("INSERT INTO pass_lock (name, holder, expires) VALUES ('pass', 'killed run', ?)").run(Date.now() + 15 * 60_000);
  db.close();
  const second = await run({ DATA_DIR: data }, async (port, app) => {
    // A pass: every read refused by the guard, so every vendor is unread, and the snapshot is published.
    await app.pass();
    const snap = (await (await http(port, "/v1/current.json")).json()) as { vendors: Record<string, { unread?: string }> };
    const all = Object.values(snap.vendors);
    assert.ok(all.length === 250 && all.every((v) => v.unread === "fetch failed")); // a pass reads 250 at most
    assert.equal(app.db.prepare("SELECT count(*) AS n FROM pass_lock").get()!.n, 0); // and let go of its lock
    // The statuswire command's questions are answered here as on Cloudflare, and nothing is counted: MCP_COUNT is unset.
    assert.deepEqual(await asked(port), [200, "unknown", "fetch failed"]);
    assert.deepEqual(counted(app.db), [0, 0]);
  });
  assert.match(second[0], /migrations applied: none; cleared a pass lock left by an earlier run/);
  await run({ DATA_DIR: data, MCP_COUNT: "on" }, async (port, app) => {
    await asked(port);
    assert.deepEqual(counted(app.db), [1, 1]); // turned on by the copy's owner
    assert.equal(app.db.prepare("SELECT country FROM cli_runs").get()!.country, ""); // only Cloudflare says a country
  });
}

{
  // A copy deployed from wrangler.jsonc counts nothing until its owner says so.
  assert.equal(wrangler.vars.MCP_COUNT, "off");
  // The hosted service's own settings (wrangler.jsonc) still give hosted links and logos: it must not change.
  assert.deepEqual([wrangler.vars.ALERTS_APP_URL, wrangler.vars.ALERTS_LOGO_URL], ["https://app.statuswire.foo", "https://feeds.statuswire.foo"]);
  assert.ok(!("ALERTS_PER_NETWORK" in wrangler.vars));
  caught.length = 0;
  await run({ DATA_DIR: tmp(), ALERTS_KEY: KEY, ALERTS_ALLOW_LOCAL: "on", ALERTS_APP_URL: wrangler.vars.ALERTS_APP_URL, ALERTS_LOGO_URL: wrangler.vars.ALERTS_LOGO_URL }, async (port, app) => {
    const made = await subscribe(port);
    assert.equal(made.status, 201);
    const { id } = (await made.json()) as { id: string };
    assert.ok(caught[0].includes(`https://app.statuswire.foo/alerts#stop=${id}.`)); // the test message
    event(app.db);
    await app.pass();
    assert.equal(caught.length, 2);
    assert.ok(caught[1].includes("https://feeds.statuswire.foo/v1/logo/github") && caught[1].includes("<https://app.statuswire.foo/|Open your wall>"));
  });

  // A copy with its own dashboard and no ALERTS_LOGO_URL: its own links, no logo, and no hosted address anywhere.
  caught.length = 0;
  await run({ DATA_DIR: tmp(), ALERTS_KEY: KEY, ALERTS_ALLOW_LOCAL: "on", ALERTS_APP_URL: "http://localhost:3000" }, async (port, app) => {
    assert.equal((await subscribe(port)).status, 201);
    event(app.db);
    await app.pass();
    assert.equal(caught.length, 2);
    assert.ok(caught[0].includes("http://localhost:3000/alerts#stop=") && caught[1].includes("<http://localhost:3000/|Open your wall>"));
    assert.ok(!caught.join("").includes("/v1/logo/") && !caught.join("").includes("statuswire.foo"));
  });
}

{
  // The limit on alert changes (10 a minute) counts the connection, whatever cf-connecting-ip says: the 11th is refused.
  await run({ DATA_DIR: tmp(), ALERTS_KEY: KEY, ALERTS_ALLOW_LOCAL: "on", ALERTS_APP_URL: "http://localhost:3000" }, async (port) => {
    const codes = [];
    for (let i = 0; i < 11; i++) codes.push((await http(port, "/v1/alerts", { method: "POST", headers: { "cf-connecting-ip": `198.51.100.${i}` }, body: "{}" })).status);
    assert.deepEqual([codes[0], codes[10]], [400, 429]);
  });
  // Behind a proxy that sets x-real-ip, each visitor is counted apart.
  await run({ DATA_DIR: tmp(), ALERTS_KEY: KEY, ALERTS_ALLOW_LOCAL: "on", ALERTS_APP_URL: "http://localhost:3000", CLIENT_IP_HEADER: "x-real-ip" }, async (port) => {
    const codes = [];
    for (let i = 0; i < 11; i++) codes.push((await http(port, "/v1/alerts", { method: "POST", headers: { "x-real-ip": `198.51.100.${i}` }, body: "{}" })).status);
    assert.ok(codes.every((c) => c === 400));
  });
  // Alerts on Cloudflare with ALERTS_KEY and no ALERTS_APP_URL say so, and a pass records nothing (src/worker.ts).
  const { alerts, unset } = await import("./alerts.ts");
  const res = await alerts(new Request("https://feeds.example/v1/alerts"), { ALERTS_KEY: KEY }, { sql: undefined as never, fetch, now: Date.now });
  assert.deepEqual([res.status, ((await res.json()) as { error: string }).error], [503, unset({ ALERTS_KEY: KEY })]);
}
await close(catcher.server);

// ---------- served under a path by a proxy: links and redirects carry it, and only a trusted proxy can say so ----------
{
  const where = async (port: number, prefix: string) => {
    const sent = { host: "status.example", "x-forwarded-proto": "https", "x-forwarded-prefix": prefix };
    // node:http, because fetch sets its own Host.
    const ask = (method: string, path: string, headers = {}, body = "") =>
      new Promise<{ location?: string; text: string }>((ok, no) => {
        const r = httpRequest({ port, host: "127.0.0.1", method, path, headers: { ...sent, ...headers } }, (res) => {
          let text = "";
          res.on("data", (c) => (text += c)).on("end", () => ok({ location: res.headers.location, text }));
        });
        r.on("error", no).end(body);
      });
    const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "find_vendor", arguments: { query: "github" } } };
    const mcp = await ask("POST", "/mcp", { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" }, JSON.stringify(call));
    return [(await ask("GET", "/v1/current.json?x=1")).location, /https?:\/\/[^"\\]*\/v1\/vendors\.json/.exec(mcp.text)?.[0]];
  };
  await run({ DATA_DIR: tmp(), CLIENT_IP_HEADER: "x-real-ip" }, async (port) => {
    assert.deepEqual(await where(port, "/feeds"), ["/feeds/v1/current.json", "https://status.example/feeds/v1/vendors.json"]);
    for (const odd of ["//evil.example", "/feeds/", "/a b", "/..", "feeds", "https://evil.example"])
      assert.deepEqual(await where(port, odd), ["/v1/current.json", "https://status.example/v1/vendors.json"], odd);
  });
  await run({ DATA_DIR: tmp() }, async (port) => {
    assert.deepEqual(await where(port, "/feeds"), ["/v1/current.json", "http://status.example/v1/vendors.json"]);
  });
}

// ---------- migrations twice, backup, restore ----------
{
  const all = readdirSync(new URL("../migrations/", import.meta.url)).filter((f) => f.endsWith(".sql")).length;
  const data = tmp();
  const db = open(join(data, "feeds.db"));
  assert.equal(migrate(db).length, all);
  assert.deepEqual(migrate(db), []);
  db.close();
  assert.equal(new DatabaseSync(backup(data)).prepare("SELECT count(*) AS n FROM d1_migrations").get()!.n, all);

  // The same backup command works every day, and the newer copy replaces the older.
  const add = (dir: string, name: string) => {
    const d = open(join(dir, "feeds.db"));
    d.prepare("INSERT INTO mcp_counts (day, kind, name, outcome) VALUES ('2026-01-01', 'tool', ?, 'ok')").run(name);
    return d;
  };
  const names = (file: string) => {
    const d = new DatabaseSync(file, { readOnly: true });
    try {
      return d.prepare("SELECT name FROM mcp_counts ORDER BY name").all().map((r) => r.name);
    } finally {
      d.close();
    }
  };
  const copy = join(data, "backup.db");
  backup(data, copy);
  add(data, "kept").close();
  assert.equal(backup(data, copy), copy);
  assert.deepEqual(names(copy), ["kept"]);
  assert.deepEqual(readdirSync(data).filter((f) => f.endsWith(".tmp")), []);

  // A backup that fails takes its half-written copy with it, and leaves the good one alone.
  {
    const before = readdirSync(data).sort();
    mkdirSync(join(data, "taken")); // renaming a file onto a folder fails, after the copy is written
    assert.throws(() => backup(data, join(data, "taken")), /No backup was made/);
    rmSync(join(data, "taken"), { recursive: true });
    assert.deepEqual([readdirSync(data).sort(), names(copy)], [before, ["kept"]]);
  }
  // No database, or one with nothing in it: no backup, and none is made by looking.
  const bare = tmp();
  assert.throws(() => backup(bare, join(bare, "b.db")), /There is no database/);
  assert.deepEqual(readdirSync(bare), []);
  open(join(bare, "feeds.db")).close();
  assert.throws(() => backup(bare, join(bare, "b.db")), /No backup was made: no such table/);
  assert.deepEqual(readdirSync(bare), ["feeds.db"]);

  // Restore over a data folder in use since, whose server was killed: its -wal and -shm files are still there.
  const used = tmp();
  const file = join(used, "feeds.db");
  const seed = open(file);
  migrate(seed);
  const live = add(used, "later");
  assert.ok(existsSync(`${file}-wal`));
  // While a server has the database open, nothing is touched.
  await assert.rejects(restore(used, createReadStream(copy)), /still running: stop it first/);
  assert.ok(existsSync(`${file}-wal`));
  live.close();
  seed.close();
  for (const end of ["-wal", "-shm"]) writeFileSync(file + end, "left by a server that was killed");
  assert.deepEqual(await restore(used, createReadStream(copy)), { subs: 0, kept: true, moved: undefined });
  // The one it replaced is kept beside it, whole. The next restore gives that one a number.
  const old = `${file}.before-restore`;
  assert.deepEqual([readdirSync(used).sort(), names(old)], [["feeds.db", "feeds.db.before-restore"], ["later"]]);
  assert.deepEqual(await restore(used, createReadStream(old)), { subs: 0, kept: true, moved: "feeds.db.before-restore.1" }); // and it can be put back
  assert.deepEqual([readdirSync(used).sort(), names(file), names(old)], [["feeds.db", "feeds.db.before-restore", "feeds.db.before-restore.1"], ["later"], ["kept"]]);
  await restore(used, createReadStream(copy));
  const back = open(file);
  assert.deepEqual([migrate(back), back.prepare("SELECT name FROM mcp_counts").all().map((r) => r.name)], [[], ["kept"]]);
  back.close();

  // Not a backup: refused, and what is there stays.
  await assert.rejects(restore(used, Readable.from((async function* () { yield Buffer.from("SQLite"); throw new Error("cut short"); })())), /Nothing was restored: cut short/);
  for (const junk of ["", "not a database at all, only some text that is long enough to be one, or so it might seem"])
    await assert.rejects(restore(used, Readable.from([Buffer.from(junk)])), /Nothing was restored/);
  assert.deepEqual([names(file), readdirSync(used).filter((f) => /restore($|-)/.test(f) && !f.includes("before"))], [["kept"], []]);
}

// ---------- the real process: refuses a bad setting, stops cleanly on SIGTERM ----------
{
  const node = (env: Record<string, string>) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", new URL("./node.ts", import.meta.url).pathname], { env: { PATH: process.env.PATH, ...env } });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    return { child, out: () => out, exit: new Promise<number | null>((ok) => child.on("exit", ok)) };
  };
  const bad = node({ DATA_DIR: tmp(), ALERTS_KEY: KEY });
  assert.equal(await bad.exit, 1);
  assert.match(bad.out(), /ALERTS_KEY is set but WALL_URL is not/);

  // backup and restore as a person runs them: through a pipe, nothing else on standard output, nothing left behind.
  const from = tmp();
  const db = open(join(from, "feeds.db"));
  migrate(db);
  const cli = (data: string, args: string[], input?: Buffer) =>
    spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", new URL("./node.ts", import.meta.url).pathname, ...args], { env: { PATH: process.env.PATH, DATA_DIR: data }, input, maxBuffer: 1e8 });
  const saved = cli(from, ["backup", "-"]);
  assert.deepEqual([saved.status, saved.stdout.subarray(0, 15).toString(), readdirSync(from).filter((f) => f.startsWith("backup"))], [0, "SQLite format 3", []]);
  db.close();
  const to = tmp();
  const put = cli(to, ["restore"], saved.stdout);
  assert.deepEqual([put.status, put.stdout.toString(), readdirSync(to)], [0, "restored; alerts in it: 0. Start the feed service again.\n", ["feeds.db"]]);
  const used = open(join(to, "feeds.db"));
  used.exec("INSERT INTO mcp_counts (day, kind, name, outcome) VALUES ('2026-01-01', 'tool', 'x', 'ok')");
  used.close();
  const again = cli(to, ["restore"], saved.stdout);
  assert.match(again.stdout.toString(), /^restored; alerts in it: 0\. The database it replaced is kept as feeds\.db\.before-restore\. Start/);
  // A volume with no database: an error and nothing on standard output, so the command after && does not run.
  for (const args of [["backup", "-"], ["backup"]]) {
    const none = tmp();
    const r = cli(none, args);
    assert.deepEqual([r.status, r.stdout.length, readdirSync(none)], [1, 0, []]);
    assert.match(r.stderr.toString(), /^No backup was made\. There is no database in .*\n$/);
  }
  const no = cli(to, ["restore"], Buffer.from("nonsense"));
  assert.equal(no.status, 1);
  assert.match(no.stderr.toString(), /Nothing was restored/);

  // A restore killed before each of its steps, then a start, then the restore again. Whatever the moment: there is always
  // a feeds.db, so no start makes an empty one, and the database that was there is in one of the two places, whole.
  const kill = join(tmp(), "kill.mjs");
  writeFileSync(kill, `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module"; import { DatabaseSync } from "node:sqlite";
    let left = Number(process.env.KILL_AT);
    for (const f of ["rmSync", "renameSync", "linkSync", "copyFileSync"]) {
      const real = fs[f];
      fs[f] = (...a) => {
        if (f === "linkSync" && process.env.NO_LINKS) throw new Error("no hard links here");
        if (left-- === 0) { process.kill(process.pid, "SIGKILL"); for (;;); }
        return real(...a);
      };
    }
    // SQLite clears up the -wal of nearly any database it opens. For one it leaves behind, put it back.
    const wal = process.env.DATA_DIR + "/feeds.db-wal";
    const was = process.env.KEEP_WAL && fs.existsSync(wal) && fs.readFileSync(wal);
    const close = DatabaseSync.prototype.close;
    DatabaseSync.prototype.close = function () {
      close.call(this);
      if (was && !fs.existsSync(wal)) fs.writeFileSync(wal, was);
    };
    syncBuiltinESMExports();`);
  const put1 = (dir: string, name: string) => {
    const d = open(join(dir, "feeds.db"));
    migrate(d);
    d.prepare("INSERT INTO mcp_counts (day, kind, name, outcome) VALUES ('2026-01-01', 'tool', ?, 'ok')").run(name);
    return d;
  };
  const named = (f: string) => {
    const d = new DatabaseSync(f, { readOnly: true });
    try {
      return String(d.prepare("SELECT group_concat(name) AS n FROM (SELECT name FROM mcp_counts ORDER BY name)").get()!.n);
    } finally {
      d.close();
    }
  };
  const source = tmp();
  put1(source, "backup").close();
  const wanted = readFileSync(backup(source));
  const elsewhere = tmp();
  put1(elsewhere, "older").close();
  const [broken, brokenWal] = [Buffer.alloc(8192, "damaged "), Buffer.alloc(4096, "its wal ")];
  for (const damaged of [false, true])
    for (const links of [true, false]) {
      let steps = 0;
      for (let done = false; !done; steps++) {
        const dir = tmp();
        const [file, old] = [join(dir, "feeds.db"), join(dir, "feeds.db.before-restore")];
        if (damaged) (writeFileSync(file, broken), writeFileSync(`${file}-wal`, brokenWal));
        else {
          // As a killed server leaves it: the last changes are only in the -wal.
          const from = tmp();
          const d = put1(from, "original");
          for (const end of ["", "-wal"]) copyFileSync(join(from, `feeds.db${end}`), file + end);
          d.close();
        }
        copyFileSync(join(elsewhere, "feeds.db"), old);
        writeFileSync(`${old}-wal`, "the older one's wal");
        const restoring = (at: number) =>
          spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", kill, new URL("./node.ts", import.meta.url).pathname, "restore"], { env: { PATH: process.env.PATH, DATA_DIR: dir, KILL_AT: String(at), ...(links ? {} : { NO_LINKS: "1" }), ...(damaged ? { KEEP_WAL: "1" } : {}) }, input: wanted });
        const r = restoring(steps);
        done = r.status === 0;
        assert.ok(done || r.signal === "SIGKILL", `${r.stderr}`);
        const at = `${damaged ? "damaged" : "sound"}, ${links ? "links" : "copies"}, killed before step ${steps}`;
        const is = (f: string, b: Buffer | string) => existsSync(f) && readFileSync(f).equals(Buffer.from(b));
        const kept = () => readdirSync(dir).filter((f) => /before-restore(\.\d+)?$/.test(f)).map((f) => join(dir, f));
        assert.ok(existsSync(file), at);
        const swapped = is(file, wanted);
        if (done) assert.ok(swapped, at);
        if (damaged) {
          const whole = (f: string) => is(f, broken) && is(`${f}-wal`, brokenWal);
          // Between the two moves the -wal is still under the old name, beside a feeds.db that is the same file.
          assert.ok(is(file, broken) || kept().some(whole), at);
          assert.ok([`${file}-wal`, ...kept().map((f) => `${f}-wal`)].some((f) => is(f, brokenWal)), at);
          assert.equal(restoring(-1).status, 0, at);
          assert.ok(kept().some((f) => is(f, broken)) && kept().some((f) => is(`${f}-wal`, brokenWal)), `${at}, then restored`);
        } else {
          assert.equal(named(file), swapped ? "backup" : "original", at);
          if (swapped) assert.equal(named(old), "original", at);
          await run({ DATA_DIR: dir }, async (_, app) => void app.db.exec("INSERT INTO mcp_counts (day, kind, name, outcome) VALUES ('2026-01-02', 'tool', 'since', 'ok')"));
          assert.equal(named(file), swapped ? "backup,since" : "original,since", at);
          assert.equal(restoring(-1).status, 0, at);
          assert.equal(named(old), swapped ? "backup,since" : "original,since", `${at}, then restored`);
          assert.ok(kept().some((f) => named(f).startsWith("original")), `${at}, then restored`);
          assert.ok(kept().some((f) => named(f) === "older"), at);
        }
        assert.ok(readdirSync(dir).some((f) => f.endsWith("-wal") && is(join(dir, f), "the older one's wal")), at);
        assert.equal(named(file), "backup", at);
        assert.deepEqual(readdirSync(dir).filter((f) => /\.(restore|new)|feeds\.db-/.test(f)), [], at);
      }
      assert.ok(steps > 6, `only ${steps} steps`);
    }
  // A database that was only set up, or an empty file, is not kept, and what is kept stays under its name.
  {
    const dir = tmp();
    const [file, old] = [join(dir, "feeds.db"), join(dir, "feeds.db.before-restore")];
    put1(dir, "original").close();
    const put2 = () => restore(dir, Readable.from([wanted]));
    assert.deepEqual([(await put2()).kept, named(old)], [true, "original"]);
    rmSync(file);
    await run({ DATA_DIR: dir }, async () => {});
    assert.deepEqual([await put2(), named(old), named(file)], [{ subs: 0, kept: false, moved: undefined }, "original", "backup"]);
    writeFileSync(file, "");
    assert.deepEqual([(await put2()).kept, named(old)], [false, "original"]);
    assert.deepEqual([(await put2()).moved, named(`${old}.1`), named(old)], ["feeds.db.before-restore.1", "original", "backup"]);
  }

  const good = node({ DATA_DIR: tmp(), PORT: "0", FIRST_PASS: "off" });
  for (let i = 0; i < 100 && !good.out().includes("listening"); i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(good.out(), /listening/);
  good.child.kill("SIGTERM");
  assert.equal(await good.exit, 0);
  assert.match(good.out(), /statuswire-feeds stopped\n$/);
}

console.log("node entry: all checks passed");
