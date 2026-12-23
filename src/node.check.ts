// Run: node --experimental-strip-types src/node.check.ts
// The Node entry (src/node.ts) against real sockets: the private-address guard, who the caller is, the settings, a
// whole start with its migrations, lock, pass, alerts and stop, and that no address defaults to the hosted service.
// Names are resolved by a stand-in so nothing here needs the internet; every connection is real.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fetch as plain } from "undici";
import { backup, clientIp, guarded, isBlockedAddress, migrate, open, type Resolve, settings, start, toRequest } from "./node.ts";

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
  refused({ ALERTS_KEY: "short", ALERTS_APP_URL: "http://localhost:3000" });
  refused({ ALERTS_KEY: KEY, ALERTS_APP_URL: "javascript:alert(1)" });
  refused({ ALERTS_LOGO_URL: "http://feeds.example" }); // Slack and Discord fetch logos from public https only
  assert.equal(settings({ CLIENT_IP_HEADER: "CF-Connecting-IP" }).ipHeader, "cf-connecting-ip"); // behind a Cloudflare Tunnel
  refused({ PORT: "99999" });
  // Nothing set: alerts, logos and MCP counts off, and no address anywhere in the worker's settings.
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
  assert.match(first[0], /migrations applied: 0001_init\.sql.*0008_alert_network\.sql; alerts off; MCP counts off$/);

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
  });
  assert.match(second[0], /migrations applied: none; cleared a pass lock left by an earlier run/);
}

{
  // The hosted service's own settings (wrangler.jsonc) still give hosted links and logos: it must not change.
  assert.deepEqual([wrangler.vars.ALERTS_APP_URL, wrangler.vars.ALERTS_LOGO_URL], ["https://app.statuswire.foo", "https://feeds.statuswire.foo"]);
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

// ---------- migrations twice, backup ----------
{
  const all = readdirSync(new URL("../migrations/", import.meta.url)).filter((f) => f.endsWith(".sql")).length;
  const data = tmp();
  const db = open(join(data, "feeds.db"));
  assert.equal(migrate(db).length, all);
  assert.deepEqual(migrate(db), []);
  db.close();
  assert.equal(new DatabaseSync(backup(data)).prepare("SELECT count(*) AS n FROM d1_migrations").get()!.n, all);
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
  assert.match(bad.out(), /ALERTS_KEY is set but ALERTS_APP_URL is not/);

  const good = node({ DATA_DIR: tmp(), PORT: "0", FIRST_PASS: "off" });
  for (let i = 0; i < 100 && !good.out().includes("listening"); i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(good.out(), /listening/);
  good.child.kill("SIGTERM");
  assert.equal(await good.exit, 0);
  assert.match(good.out(), /statuswire-feeds stopped\n$/);
}

console.log("node entry: all checks passed");
