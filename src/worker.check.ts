// Run: node --experimental-strip-types src/worker.check.ts
// The public addresses, and what a pass does when a write fails. No Cloudflare needed: the handlers only
// ever touch the two bindings, so plain objects stand in for them.
import assert from "node:assert/strict";
import type { Item } from "../lib/parse.ts";
import { cycle, type Db, type Row } from "../lib/reader.ts";
import worker from "./worker.ts";

const bucket = (body?: string) => ({ get: async () => (body === undefined ? null : { text: async () => body }) });
const ask = (path: string, files: unknown, method = "GET", DB?: unknown) => worker.fetch(new Request(`https://feeds.example${path}`, { method }) as never, { FILES: files, DB } as never);
const quietly = async <T,>(f: () => Promise<T>) => { const say = console.error; console.error = () => {}; try { return await f(); } finally { console.error = say; } };

const empty = await ask("/v1/current.json", bucket());
assert.deepEqual([empty.status, empty.headers.get("retry-after")], [503, "60"]); // nothing published yet is not "all fine"
const snap = await ask("/v1/current.json", bucket('{"v":1}'));
assert.deepEqual([snap.status, await snap.text(), snap.headers.get("content-type"), snap.headers.get("access-control-allow-origin"), snap.headers.get("cache-control")], [200, '{"v":1}', "application/json; charset=utf-8", "*", "public, max-age=30"]);
const list = (await (await ask("/v1/vendors.json", bucket())).json()) as { v: number; vendors: Record<string, unknown>[] };
assert.ok(list.v === 1 && list.vendors.length > 300);
assert.deepEqual([...new Set(list.vendors.flatMap(Object.keys))].sort(), ["category", "domain", "id", "logo", "name", "number", "page"]); // where to look, not how we read it
assert.ok(list.vendors.every((v) => v.logo === undefined || v.logo === true));
assert.ok(list.vendors.every((v) => Number.isInteger(v.number))); // every vendor has its permanent number
assert.deepEqual([(await ask("/v1/current.json", bucket(), "POST")).status, (await ask("/nope", bucket())).status], [405, 404]);

// Badges: drawn from the snapshot, an SVG kept a minute, readable from any site. An unknown id costs no read.
{
  let reads = 0;
  const snapFile = { get: async () => (reads++, { text: async () => '{"v":1,"vendors":{"github":{"state":"incident"},"slack":{"state":"ok","unread":"timed out"}}}' }) };
  const gh = await ask("/v1/badge/github.svg", snapFile);
  assert.deepEqual([gh.status, gh.headers.get("content-type"), gh.headers.get("cache-control"), gh.headers.get("access-control-allow-origin"), gh.headers.get("set-cookie")], [200, "image/svg+xml; charset=utf-8", "public, max-age=60", "*", null]);
  assert.ok((await gh.text()).includes(">incident</text>"));
  assert.ok((await (await ask("/v1/badge/slack.svg", snapFile)).text()).includes(">unknown</text>")); // its last read failed
  const nope = await ask("/v1/badge/no-such-vendor.svg", snapFile);
  const body = await nope.text();
  assert.deepEqual([nope.status, nope.headers.get("cache-control"), body.includes(">unknown</text>"), body.includes("no-such-vendor"), reads], [404, "no-store", true, false, 2]);
  const early = await ask("/v1/badge/github.svg", bucket());
  assert.deepEqual([early.status, early.headers.get("cache-control"), (await early.text()).includes(">unknown</text>")], [503, "no-store", true]); // nothing published yet
}

// Logos: the deployed file for a vendor that has one, kept a week, readable from any site, never run as a page. No
// storage read and no rate limit. Anything else is a 404, and an odd id never reaches the files.
{
  const index = (await import("../lib/logos.json", { with: { type: "json" } })).default as Record<string, { ext: string }>;
  const id = Object.keys(index)[0];
  const asked: string[] = [];
  const LOGOS = { fetch: async (u: URL) => (asked.push(u.pathname), new Response(u.pathname === `/${id}.${index[id].ext}` ? "image bytes" : "nope", { status: u.pathname === `/${id}.${index[id].ext}` ? 200 : 404 })) };
  const LIMIT = { limit: async () => ({ success: false }) }; // would refuse anything it is asked about
  const logo = (path: string) => worker.fetch(new Request(`https://feeds.example${path}`) as never, { FILES: bucket(), LOGOS, LIMIT } as never);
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

// Hardening. Answers are data and say so; a failure is never cached; a query string can't make new cache entries
// or reach storage; and one caller can't keep storage busy.
{
  assert.deepEqual([empty.headers.get("cache-control"), snap.headers.get("x-content-type-options"), snap.headers.get("content-security-policy"), snap.headers.get("strict-transport-security")], ["no-store", "nosniff", "default-src 'none'; frame-ancestors 'none'", "max-age=31536000"]);
  let reads = 0;
  const counted = { get: async () => (reads++, { text: async () => "{}" }) };
  const bust = await ask("/v1/current.json?x=1", counted);
  assert.deepEqual([bust.status, bust.headers.get("location"), reads], [308, "/v1/current.json", 0]);
  const keys: string[] = [];
  const LIMIT = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: keys.length <= 2 }) };
  const from = (path: string) => worker.fetch(new Request(`https://feeds.example${path}`, { headers: { "cf-connecting-ip": "203.0.113.7" } }) as never, { FILES: counted, LIMIT } as never);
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
