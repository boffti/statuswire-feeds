// Run: node --experimental-strip-types src/worker.check.ts
// The public addresses, and what a pass does when a write fails. No Cloudflare needed: the handlers only
// ever touch the two bindings, so plain objects stand in for them.
import assert from "node:assert/strict";
import type { Item } from "../lib/parse.ts";
import { cycle, type Db, type Row } from "../lib/reader.ts";
import worker from "./worker.ts";

const bucket = (body?: string) => ({ get: async () => (body === undefined ? null : { text: async () => body }) });
const ask = (path: string, files: unknown, method = "GET") => worker.fetch(new Request(`https://feeds.example${path}`, { method }) as never, { FILES: files } as never);

const empty = await ask("/v1/current.json", bucket());
assert.deepEqual([empty.status, empty.headers.get("retry-after")], [503, "60"]); // nothing published yet is not "all fine"
const snap = await ask("/v1/current.json", bucket('{"v":1}'));
assert.deepEqual([snap.status, await snap.text(), snap.headers.get("content-type"), snap.headers.get("access-control-allow-origin"), snap.headers.get("cache-control")], [200, '{"v":1}', "application/json; charset=utf-8", "*", "public, max-age=30"]);
const list = (await (await ask("/v1/vendors.json", bucket())).json()) as { v: number; vendors: Record<string, unknown>[] };
assert.ok(list.v === 1 && list.vendors.length > 300);
assert.deepEqual([...new Set(list.vendors.flatMap(Object.keys))].sort(), ["category", "domain", "id", "name", "page"]); // where to look, not how we read it
assert.deepEqual([(await ask("/v1/current.json", bucket(), "POST")).status, (await ask("/nope", bucket())).status], [405, 404]);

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
const quietly = async <T,>(f: () => Promise<T>) => { const say = console.error; console.error = () => {}; try { return await f(); } finally { console.error = say; } };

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
