// Run: node --experimental-strip-types src/worker.check.ts
// The public addresses, and what a pass does when a write fails. No Cloudflare needed: the handlers only
// ever touch the two bindings, so plain objects stand in for them.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Item } from "../lib/parse.ts";
import { cycle, type Db, type Row } from "../lib/reader.ts";
import worker from "./worker.ts";
import { badge } from "../lib/badge.ts";
// The worker never waits on the context here: MCP_COUNT is unset, so nothing is counted.
const NO_CTX = { waitUntil() {}, passThroughOnException() {} } as never;

const bucket = (body?: string) => ({ get: async () => (body === undefined ? null : { text: async () => body }) });
const ask = (path: string, files: unknown, method = "GET", DB?: unknown) => worker.fetch(new Request(`https://feeds.example${path}`, { method }) as never, { FILES: files, DB } as never, NO_CTX);
const quietly = async <T,>(f: () => Promise<T>) => { const say = console.error; console.error = () => {}; try { return await f(); } finally { console.error = say; } };

const empty = await ask("/v1/current.json", bucket());
assert.deepEqual([empty.status, empty.headers.get("retry-after")], [503, "60"]); // nothing published yet is not "all fine"
const snap = await ask("/v1/current.json", bucket('{"v":1}'));
assert.deepEqual([snap.status, await snap.text(), snap.headers.get("content-type"), snap.headers.get("access-control-allow-origin"), snap.headers.get("cache-control")], [200, '{"v":1}', "application/json; charset=utf-8", "*", "public, max-age=30"]);
// The dependency map is served whole, from the files deployed with the code: every link has its source.
const deps = (await (await ask("/v1/dependencies.json", bucket())).json()) as { v: number; providers: Record<string, { vendor: string; url: string; checked: string }[]> };
assert.equal(deps.v, 1);
assert.ok(deps.providers.aws.length > 0 && Object.values(deps.providers).flat().every((l) => l.url && l.checked));
const graph = (await (await ask("/v1/graph.json", bucket())).json()) as typeof deps;
assert.ok(graph.v === 1 && graph.providers.stripe.length > 0 && Object.values(graph.providers).flat().every((l) => l.url && l.checked));
const list = (await (await ask("/v1/vendors.json", bucket())).json()) as { v: number; vendors: Record<string, unknown>[] };
assert.ok(list.v === 1 && list.vendors.length > 300);
assert.deepEqual([...new Set(list.vendors.flatMap(Object.keys))].sort(), ["category", "domain", "id", "logo", "name", "number", "page"]); // where to look, not how we read it
assert.ok(list.vendors.every((v) => v.logo === undefined || v.logo === true));
assert.ok(list.vendors.every((v) => Number.isInteger(v.number))); // every vendor has its permanent number
assert.deepEqual([(await ask("/v1/current.json", bucket(), "POST")).status, (await ask("/nope", bucket())).status], [405, 404]);

// OpenAI's domain check: the token alone, as plain text, or a 404 on a copy that has none.
{
  const path = "/.well-known/openai-apps-challenge";
  const res = await worker.fetch(new Request(`https://feeds.example${path}`) as never, { FILES: bucket(), OPENAI_APPS_CHALLENGE: "token-123\n" } as never, NO_CTX);
  assert.deepEqual([res.status, await res.text(), res.headers.get("content-type"), res.headers.get("cache-control")], [200, "token-123", "text/plain; charset=utf-8", "no-store"]);
  assert.equal((await ask(path, bucket())).status, 404);
}

// The service's own icon: a real icon file, and a 404 on a copy without the files.
{
  const file = await readFile(new URL("../logos/favicon.ico", import.meta.url));
  const LOGOS = { fetch: async (u: URL) => new Response(u.pathname === "/favicon.ico" ? new Uint8Array(file) : null, { status: u.pathname === "/favicon.ico" ? 200 : 404 }) };
  const res = await worker.fetch(new Request("https://feeds.example/favicon.ico") as never, { FILES: bucket(), LOGOS } as never, NO_CTX);
  assert.deepEqual([res.status, res.headers.get("content-type"), res.headers.get("cache-control")], [200, "image/x-icon", "public, max-age=604800"]);
  assert.deepEqual([...file.subarray(0, 4)], [0, 0, 1, 0]);
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(file));
  assert.equal((await ask("/favicon.ico", bucket())).status, 404);
}

// Badges: drawn from the snapshot, an SVG kept a minute, readable from any site. An unknown id costs no read.
// The pill by default; `?style=flat` is the old badge, with the same headers, status and rules.
{
  let reads = 0, at = new Date().toISOString();
  const snapFile = { get: async () => (reads++, { text: async () => JSON.stringify({ v: 1, at, vendors: { github: { state: "incident" }, slack: { state: "ok", unread: "timed out" }, stripe: { state: "ok" } } }) }) };
  const headers = (r: Response) => [r.status, r.headers.get("content-type"), r.headers.get("cache-control"), r.headers.get("access-control-allow-origin"), r.headers.get("set-cookie"), r.headers.get("x-content-type-options")];
  const gh = await ask("/v1/badge/github.svg", snapFile);
  assert.deepEqual(headers(gh), [200, "image/svg+xml; charset=utf-8", "public, max-age=60", "*", null, "nosniff"]);
  const pillBody = await gh.text();
  assert.ok(pillBody.includes(">Incident</text>") && pillBody.includes("prefers-color-scheme:dark") && !pillBody.includes("<image")); // no LOGOS binding here: no logo
  const flat = await ask("/v1/badge/github.svg?style=flat", snapFile);
  assert.deepEqual(headers(flat), headers(gh));
  assert.equal(await flat.text(), badge("GitHub", "incident")); // exactly the old badge
  // The pill's policy lets it use its own <style> and its data: logo, so it draws when opened on its own in a tab; it
  // still runs no script and loads nothing from outside. The flat badge keeps every header it had, policy included.
  const every = (r: Response) => { const all: string[][] = []; r.headers.forEach((v, k) => all.push([k, v])); return all.sort(); };
  const PILL_POLICY = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'";
  const FLAT_HEADERS = [["access-control-allow-origin", "*"], ["cache-control", "public, max-age=60"], ["content-security-policy", "default-src 'none'; frame-ancestors 'none'"], ["content-type", "image/svg+xml; charset=utf-8"], ["cross-origin-resource-policy", "cross-origin"], ["strict-transport-security", "max-age=31536000"], ["x-content-type-options", "nosniff"]];
  assert.deepEqual(every(flat), FLAT_HEADERS);
  assert.deepEqual(every(gh), FLAT_HEADERS.map(([k, v]) => [k, k === "content-security-policy" ? PILL_POLICY : v]));
  for (const [path, files, status] of [["/v1/badge/no-such-vendor.svg", snapFile, 404], ["/v1/badge/github.svg?theme=dark", snapFile, 200], ["/v1/badge/github.svg", bucket(), 503]] as const) {
    const [round, square] = [await ask(path, files), await ask(`${path.split("?")[0]}?style=flat`, files)];
    assert.deepEqual([round.status, round.headers.get("content-security-policy"), square.status, square.headers.get("content-security-policy")], [status, PILL_POLICY, status, "default-src 'none'; frame-ancestors 'none'"]);
  }
  assert.ok((await (await ask("/v1/badge/slack.svg", snapFile)).text()).includes(">Unknown</text>")); // its last read failed
  assert.ok((await (await ask("/v1/badge/slack.svg?style=flat", snapFile)).text()).includes(">unknown</text>"));
  // A pinned theme carries that theme only.
  const dark = await (await ask("/v1/badge/github.svg?theme=dark", snapFile)).text();
  const light = await (await ask("/v1/badge/github.svg?theme=light", snapFile)).text();
  assert.ok(dark.includes(".s{fill:#19191b") && !dark.includes("prefers-color-scheme") && light.includes(".s{fill:#ffffff") && !light.includes("prefers-color-scheme"));
  for (const [path, style] of [["/v1/badge/no-such-vendor.svg", "Unknown"], ["/v1/badge/no-such-vendor.svg?style=flat", "unknown"]]) {
    const nope = await ask(path, snapFile);
    const body = await nope.text();
    assert.deepEqual([nope.status, nope.headers.get("cache-control"), body.includes(`>${style}</text>`), body.includes("no-such-vendor")], [404, "no-store", true, false]);
  }
  assert.equal(reads, 8);
  const early = await ask("/v1/badge/github.svg", bucket());
  assert.deepEqual([early.status, early.headers.get("cache-control"), (await early.text()).includes(">Unknown</text>")], [503, "no-store", true]); // nothing published yet
  const earlyFlat = await ask("/v1/badge/github.svg?style=flat", bucket());
  assert.deepEqual([earlyFlat.status, earlyFlat.headers.get("cache-control"), (await earlyFlat.text()).includes(">unknown</text>")], [503, "no-store", true]);
  // A snapshot from over 10 minutes ago means the reader has stopped: neither red nor green is shown as now.
  at = new Date(Date.now() - 11 * 60_000).toISOString();
  for (const id of ["github", "stripe"]) {
    const [old, oldFlat] = [await ask(`/v1/badge/${id}.svg`, snapFile), await ask(`/v1/badge/${id}.svg?style=flat`, snapFile)];
    assert.deepEqual([old.status, (await old.text()).includes(">Unknown</text>"), (await oldFlat.text()).includes(">unknown</text>")], [200, true, true], id);
  }
  at = new Date().toISOString();
  assert.ok((await (await ask("/v1/badge/stripe.svg", snapFile)).text()).includes(">Operational</text>"));
  reads = 8;
  // Any other query string goes to the one address for that look, without a read: an odd style is the pill, and a
  // theme means nothing to the flat badge. The query cannot make new cache entries.
  const moved = async (path: string) => { const r = await ask(path, snapFile); return [r.status, r.headers.get("location"), r.headers.get("cache-control")]; };
  assert.deepEqual(
    await Promise.all(["/v1/badge/github.svg?style=round", "/v1/badge/github.svg?style=flat&theme=dark", "/v1/badge/github.svg?theme=blue", "/v1/badge/github.svg?theme=dark&x=1", "/v1/badge/github.svg?style=pill&theme=light", "/v1/badge/no-such-vendor.svg?style=%3Cx%3E"].map(moved)),
    [[308, "/v1/badge/github.svg", "public, max-age=30"], [308, "/v1/badge/github.svg?style=flat", "public, max-age=30"], [308, "/v1/badge/github.svg", "public, max-age=30"], [308, "/v1/badge/github.svg?theme=dark", "public, max-age=30"], [308, "/v1/badge/github.svg?theme=light", "public, max-age=30"], [308, "/v1/badge/no-such-vendor.svg", "public, max-age=30"]],
  );
  assert.equal(reads, 8);
  // The logo: the small copy from the deployed files, inside the SVG. Nothing else is fetched; a vendor without a copy,
  // or a copy that cannot be read, gets the pill without a logo. The flat badge never asks for it.
  const index = (await import("../lib/logos.json", { with: { type: "json" } })).default as Record<string, { ext: string }>;
  const asked: string[] = [];
  const LOGOS = { fetch: async (u: URL) => (asked.push(u.pathname), u.pathname === "/small/github.png" ? new Response(Uint8Array.from([1, 2, 3])) : new Response("nope", { status: 404 })) };
  const withLogos = (path: string) => worker.fetch(new Request(`https://feeds.example${path}`) as never, { FILES: snapFile, LOGOS } as never, NO_CTX);
  assert.equal(index.github?.ext, "png");
  const logoed = await (await withLogos("/v1/badge/github.svg")).text();
  assert.ok(logoed.includes('<image href="data:image/png;base64,AQID"'));
  const none = (await import("../lib/feeds.ts")).POPULAR.find((v) => !index[v.id]);
  if (none) assert.ok(!(await (await withLogos(`/v1/badge/${none.id}.svg`)).text()).includes("<image"));
  assert.ok(!(await (await withLogos("/v1/badge/slack.svg")).text()).includes("<image")); // a copy that cannot be read
  await withLogos("/v1/badge/github.svg?style=flat");
  await withLogos("/v1/badge/no-such-vendor.svg");
  assert.deepEqual(asked, ["/small/github.png", `/small/slack.${index.slack?.ext}`]);
  // A logo read that throws is a pill without a logo, not a failed badge.
  const broken = { fetch: async () => { throw new Error("assets are down"); } };
  const unread = await worker.fetch(new Request("https://feeds.example/v1/badge/github.svg") as never, { FILES: snapFile, LOGOS: broken } as never, NO_CTX);
  const unreadBody = await unread.text();
  assert.deepEqual([unread.status, unreadBody.includes(">Incident</text>"), unreadBody.includes("<image")], [200, true, false]);
}

// Logos: the deployed file for a vendor that has one, kept a week, readable from any site, never run as a page. No
// storage read and no rate limit. Anything else is a 404, and an odd id never reaches the files.
{
  const index = (await import("../lib/logos.json", { with: { type: "json" } })).default as Record<string, { ext: string }>;
  const id = Object.keys(index)[0];
  const asked: string[] = [];
  const LOGOS = { fetch: async (u: URL) => (asked.push(u.pathname), new Response(u.pathname === `/${id}.${index[id].ext}` ? "image bytes" : "nope", { status: u.pathname === `/${id}.${index[id].ext}` ? 200 : 404 })) };
  const LIMIT = { limit: async () => ({ success: false }) }; // would refuse anything it is asked about
  const logo = (path: string) => worker.fetch(new Request(`https://feeds.example${path}`) as never, { FILES: bucket(), LOGOS, LIMIT } as never, NO_CTX);
  if (id) {
    const ok = await logo(`/v1/logo/${id}`);
    assert.deepEqual([ok.status, await ok.text(), ok.headers.get("content-type"), ok.headers.get("cache-control"), ok.headers.get("access-control-allow-origin"), ok.headers.get("x-content-type-options")], [200, "image bytes", index[id].ext === "svg" ? "image/svg+xml" : "image/png", "public, max-age=604800", "*", "nosniff"]);
    assert.match(ok.headers.get("content-security-policy")!, /default-src 'none'.*sandbox/);
    assert.equal(list.vendors.find((v) => v.id === id)!.logo, true);
  }
  const none = (await import("../lib/feeds.ts")).POPULAR.find((v) => !index[v.id]);
  for (const path of [...(none ? [`/v1/logo/${none.id}`] : []), "/v1/logo/no-such-vendor", "/v1/logo/..%2Fwrangler.jsonc", "/v1/logo/github.png", "/v1/logo/toString"]) {
    const res = await logo(path);
    assert.deepEqual([path, res.status, res.headers.get("cache-control")], [path, 404, "public, max-age=3600"]);
  }
  if (none) assert.equal(list.vendors.find((v) => v.id === none.id)!.logo, undefined);
  assert.deepEqual(asked, id ? [`/${id}.${index[id].ext}`] : []);
}

// One vendor's detail: read from the database (the queries themselves are checked in d1.check.ts), same headers
// as the snapshot. Only vendors in the catalogue have one.
{
  const asked: unknown[][] = [];
  const DB = {
    prepare: (q: string) => ({
      bind: (...v: unknown[]) => ({
        all: async () => {
          asked.push(v);
          if (q.includes("FROM vendors")) return { results: [{ row: JSON.stringify({ id: "github", state: "incident", unread: "The status page did not answer in time", open: [], planned: [] }) }] };
          return { results: [{ id: "1", link: "https://x/1", title: "API errors", kind: "incident", state: "incident", phase: "Identified", started_at: 1_000, ended_at: null, updated_at: 3_000, upcoming: 0, updates: "[[3000,0,\"Identified\",\"Found it\",1],[1000,0,\"Investigating\",\"\",1]]" }] };
        },
      }),
    }),
  };
  const res = await ask("/v1/vendors/github.json", bucket(), "GET", DB);
  assert.deepEqual([res.status, res.headers.get("content-type"), res.headers.get("access-control-allow-origin"), res.headers.get("cache-control")], [200, "application/json; charset=utf-8", "*", "public, max-age=30"]);
  const body = (await res.json()) as { id: string; state: string; unread?: string; incidents: { end?: string; updates: { phase: string; text?: string }[] }[] };
  assert.deepEqual([body.id, body.state, body.unread, body.incidents[0].end, body.incidents[0].updates], ["github", "incident", "The status page did not answer in time", undefined, [{ at: "1970-01-01T00:00:01.000Z", phase: "Investigating" }, { at: "1970-01-01T00:00:03.000Z", phase: "Identified", text: "Found it" }]]);
  assert.ok(asked.every((v) => v[0] === "github") && (asked[1][1] as number) < Date.now() - 29 * 86_400_000); // about a month back
  assert.deepEqual([(await ask("/v1/vendors/nope.json", bucket(), "GET", DB)).status, (await ask("/v1/vendors/.json", bucket(), "GET", DB)).status, asked.length], [404, 404, 2]);
  // The database failing is a 503 the browser can read, not the platform's error page.
  const down = { prepare: () => ({ bind: () => ({ all: async () => { throw new Error("D1_ERROR: overloaded"); } }) }) };
  const busy = await quietly(() => ask("/v1/vendors/github.json", bucket(), "GET", down));
  assert.deepEqual([busy.status, busy.headers.get("retry-after"), busy.headers.get("access-control-allow-origin"), busy.headers.get("cache-control")], [503, "60", "*", "no-store"]); // a failure is never cached
}

// The reading record: built from the database and the snapshot's time (the queries are checked in d1.check.ts).
{
  const results = (q: string) => (q.includes("FROM vendors") ? [{ row: JSON.stringify({ id: "slack", state: "ok", unread: "timed out", open: [], planned: [] }) }] : q.includes("MIN(at)") ? [{ vendor: "slack", at: Date.now() - 5 * 60_000, state: "unread" }] : []);
  const stmt = (q: string) => ({ bind: () => stmt(q), all: async () => ({ results: results(q) }) });
  const DB = { prepare: stmt };
  const snap = { get: async () => ({ text: async () => '{"v":1,"at":"2026-12-19T10:00:00.000Z","vendors":{}}' }) };
  const res = await ask("/v1/health.json", snap, "GET", DB);
  assert.deepEqual([res.status, res.headers.get("access-control-allow-origin"), res.headers.get("cache-control")], [200, "*", "public, max-age=30"]);
  const body = (await res.json()) as { published: string; totals: Record<string, number>; vendors: Record<string, { status: string; reason?: string }> };
  assert.equal(body.published, "2026-12-19T10:00:00.000Z");
  assert.deepEqual([body.vendors.slack.status, body.vendors.slack.reason, body.vendors.github.status], ["failing", "timed out", "stale"]); // github: never read
  assert.equal(Object.values(body.totals).reduce((a, b) => a + b), Object.keys(body.vendors).length);
  const down = { prepare: () => ({ bind: () => ({ all: async () => { throw new Error("D1_ERROR: overloaded"); } }), all: async () => { throw new Error("D1_ERROR: overloaded"); } }) };
  const busy = await quietly(() => ask("/v1/health.json", snap, "GET", down));
  assert.deepEqual([busy.status, busy.headers.get("cache-control")], [503, "no-store"]);
}

// Hardening. Answers are data and say so; a failure is never cached; a query string can't make new cache entries
// or reach storage; and one caller can't keep storage busy.
{
  assert.deepEqual([empty.headers.get("cache-control"), snap.headers.get("x-content-type-options"), snap.headers.get("content-security-policy"), snap.headers.get("strict-transport-security")], ["no-store", "nosniff", "default-src 'none'; frame-ancestors 'none'", "max-age=31536000"]);
  let reads = 0;
  const counted = { get: async () => (reads++, { text: async () => "{}" }) };
  const bust = await ask("/v1/current.json?x=1", counted);
  assert.deepEqual([bust.status, bust.headers.get("location"), reads], [308, "/v1/current.json", 0]);
  // The redirect never sends a browser to another site: an address starting "//host" or "/\\host" stays on this one.
  for (const [path, to] of [["//evil.example/x?a=1", "/evil.example/x"], ["/\\evil.example?a=1", "/evil.example"], ["///evil.example/v1/badge/github.svg?x=1", "/evil.example/v1/badge/github.svg"], ["//v1/badge/github.svg?style=round", "/v1/badge/github.svg"]]) {
    const res = await worker.fetch(new Request(`https://feeds.example${path}`) as never, { FILES: counted } as never, NO_CTX);
    const where = res.headers.get("location")!;
    assert.deepEqual([path, res.status, where, new URL(where, "https://feeds.example/").host], [path, 308, to, "feeds.example"]);
  }
  assert.equal(reads, 0);
  const keys: string[] = [];
  const LIMIT = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: keys.length <= 2 }) };
  const from = (path: string) => worker.fetch(new Request(`https://feeds.example${path}`, { headers: { "cf-connecting-ip": "203.0.113.7" } }) as never, { FILES: counted, LIMIT } as never, NO_CTX);
  assert.deepEqual([(await from("/v1/current.json")).status, (await from("/v1/vendors.json")).status, (await from("/v1/current.json")).status], [200, 200, 200]); // the list costs no read, so it isn't counted
  const over = await from("/v1/current.json");
  assert.deepEqual([over.status, over.headers.get("retry-after"), over.headers.get("cache-control"), over.headers.get("access-control-allow-origin"), reads, keys], [429, "30", "no-store", "*", 2, ["203.0.113.7", "203.0.113.7", "203.0.113.7"]]);
  console.log("worker hardening: all checks passed");
}

// A pass, with storage that can be told to fail.
const stamp = new Date().toISOString(); // one fixed time, so a second read finds nothing new
const feed = (state: string) => `<feed xmlns="http://www.w3.org/2005/Atom"><title>X</title><entry><id>1</id><title>API errors</title><link href="https://x.example/1"/><updated>${stamp}</updated><content>${state} - text</content></entry></feed>`;
const vendors = [{ id: "one", url: "https://one.example/feed" }, { id: "two", url: "https://two.example/feed" }];
function world() {
  const w = { saved: new Map<string, Row>(), history: [] as string[], puts: [] as string[], failRecord: "", failPut: false, state: "Investigating", ids: new Map<string, string[]>() };
  const db: Db = {
    rows: async () => [...w.saved.values()],
    save: async (rows) => rows.forEach((r) => w.saved.set(r.id, r)),
    record: async (vendor: string, items: Item[]) => {
      if (vendor === w.failRecord) throw new Error("database is busy");
      w.ids.set(vendor, items.map((i) => i.id));
      w.history.push(vendor);
    },
  };
  const env = {
    db,
    files: { put: async (_p: string, body: string) => { if (w.failPut) throw new Error("bucket is down"); w.puts.push(body); } },
    clock: { now: () => 61_000 }, // minute 1: not a beat, so a publish means something changed
    fetch: (async () => new Response(feed(w.state))) as typeof fetch,
  };
  return { w, env, run: () => cycle(env, vendors) };
}

// One vendor's history failing costs only that vendor. Its state is saved, so later snapshots cannot go back to
// the old one, and its history is written on the next pass.
{
  const { w, run } = world();
  w.failRecord = "two";
  const first = await quietly(run);
  assert.deepEqual([first.changed, first.published, w.history], [2, true, ["one"]]);
  assert.deepEqual([w.saved.get("two")!.state, w.saved.get("two")!.owed, w.saved.get("one")!.owed], ["incident", true, undefined]);
  assert.deepEqual(Object.keys(JSON.parse(w.puts[0]).vendors).sort(), ["one", "two"]); // the snapshot still says what was read
  w.failRecord = "";
  await run();
  assert.deepEqual([w.saved.get("two")!.owed, w.history, w.puts.length], [undefined, ["one", "two"], 1]); // paid, and nothing new to publish
}
// A read that fails says nothing about what is open, so it must not reach history (an empty list would close everything).
{
  const { w, run, env } = world();
  await run();
  env.fetch = (async () => new Response("down", { status: 503 })) as typeof fetch;
  await run();
  assert.deepEqual([w.history, w.saved.get("one")!.state, !!w.saved.get("one")!.unread], [["one", "two"], "incident", true]);
}
// History gets ids made unique by named(): two entries sharing a guid must not land on one row.
{
  const { w, run, env } = world();
  const twin = feed("Investigating").replace(/<entry>.*<\/entry>/s, (e) => e + e.replace(stamp, "2026-12-01T00:00:00Z"));
  env.fetch = (async () => new Response(twin)) as typeof fetch;
  await run();
  assert.equal(new Set(w.ids.get("one")).size, 2);
}
// A failed publish is tried again by the next pass, because nothing was saved to hide the change.
{
  const { w, run } = world();
  w.failPut = true;
  await assert.rejects(run, /bucket is down/);
  assert.equal(w.saved.size, 0);
  w.failPut = false;
  const again = await run();
  assert.deepEqual([again.published, w.puts.length, w.saved.size], [true, 1, 2]);
  assert.deepEqual([(await run()).published, w.puts.length], [false, 1]); // and a quiet pass still writes nothing
}
console.log("worker: all checks passed");
