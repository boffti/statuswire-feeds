// Run: node --experimental-strip-types src/d1.check.ts
// The real schema and the real statements, against SQLite in memory standing in for D1.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { ADAPTERS, statuspageItems, type Via } from "../lib/adapters.ts";
import { type Item, readFeed } from "../lib/parse.ts";
import { detail, named, type Row, snapshot } from "../lib/reader.ts";
import { alone, d1, LOCK_MS, type Sql, type Stmt } from "./d1.ts";

const db = new DatabaseSync(":memory:");
const migrations = new URL("../migrations/", import.meta.url);
for (const f of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) db.exec(readFileSync(new URL(f, migrations), "utf8")); // in order, as wrangler applies them
let written = 0;
const stmt = (query: string, values: unknown[] = [], base = db): Stmt & { run(): void } => ({
  bind: (...v) => {
    assert.ok(!v.includes(undefined), "D1 refuses undefined; bind null"); // SQLite here would also refuse it, but say why
    return stmt(query, v, base);
  },
  all: async <T,>() => ({ results: base.prepare(query).all(...(values as never[])) as T[] }),
  run: () => void (written += Number(base.prepare(query).run(...(values as never[])).changes)),
});
// D1 runs a batch as one transaction: all of it or none.
const over = (base: DatabaseSync): Sql => ({
  prepare: (q) => stmt(q, [], base),
  batch: async (list) => {
    base.exec("BEGIN");
    try {
      list.forEach((s) => (s as ReturnType<typeof stmt>).run());
      base.exec("COMMIT");
    } catch (e) {
      base.exec("ROLLBACK");
      throw e;
    }
  },
});
const sql = over(db);
const store = d1(sql, () => 50_000);

const item = (over: Partial<Item>): Item => ({ id: "1", title: "API errors", link: "https://status.example.com/i/1", date: new Date(5_000), summary: "", update: "", phase: "Investigating", state: "incident", kind: "incident", upcoming: false, start: new Date(4_000), steps: [], ...over });
const all = (vendor: string) => db.prepare("SELECT id, state, phase, started_at, ended_at FROM incidents WHERE vendor = ? ORDER BY id").all(vendor).map((r) => ({ ...r }));
const inferred = (vendor: string) => db.prepare("SELECT end_inferred AS e FROM incidents WHERE vendor = ? ORDER BY id").all(vendor).map((r) => r.e);
const count = () => (db.prepare("SELECT COUNT(*) AS n FROM incidents").get() as { n: number }).n;

// Rows come back as they went in, and saving again replaces, not duplicates.
await store.save([{ id: "a", state: "ok", open: [], planned: [] }, { id: "b", state: "incident", open: [], planned: [], etag: "x" }]);
await store.save([{ id: "a", state: "incident", open: [], planned: [] }]);
assert.deepEqual((await store.rows()).sort((x, y) => x.id.localeCompare(y.id)), [{ id: "a", state: "incident", open: [], planned: [] }, { id: "b", state: "incident", open: [], planned: [], etag: "x" }]);

// The same list again writes nothing.
const done = item({ id: "2", state: "ok", phase: "Resolved", start: new Date(2_000), end: new Date(3_000) });
await store.record("a", [item({}), done]);
written = 0;
await store.record("a", [item({}), done]);
assert.deepEqual([written, count()], [0, 2]);

// One incident stays one row while its start time moves, its kind changes, and it resolves.
await store.record("a", [item({ start: new Date(4_500), kind: "maintenance" }), done]);
assert.deepEqual(all("a")[0], { id: "1", state: "incident", phase: "Investigating", started_at: 4_500, ended_at: null });
assert.equal((db.prepare("SELECT kind FROM incidents WHERE vendor = 'a' AND id = '1'").get() as { kind: string }).kind, "maintenance");
await store.record("a", [item({ state: "ok", phase: "Resolved", start: new Date(4_800), end: new Date(9_000) }), done]);
assert.deepEqual(all("a"), [{ id: "1", state: "ok", phase: "Resolved", started_at: 4_800, ended_at: 9_000 }, { id: "2", state: "ok", phase: "Resolved", started_at: 2_000, ended_at: 3_000 }]);

// An open incident that is no longer listed has ended; a finished one that drops off is left as it was.
await store.record("b", [item({}), done]);
await store.record("b", []);
assert.deepEqual(all("b"), [{ id: "1", state: "ok", phase: "No longer listed", started_at: 4_000, ended_at: 50_000 }, { id: "2", state: "ok", phase: "Resolved", started_at: 2_000, ended_at: 3_000 }]);
assert.deepEqual(inferred("b"), [1, 0]); // that end is the reader's guess, and says so; the source's own end does not
await store.record("b", [item({})]); // and if it comes back, it is open again
assert.deepEqual(all("b")[0], { id: "1", state: "incident", phase: "Investigating", started_at: 4_000, ended_at: null });
assert.deepEqual(inferred("b"), [0, 0]);
await store.record("c", []); // closing is per vendor: another vendor listing nothing leaves b's incident open
assert.equal(all("b")[0].ended_at, null);

// The same through the real code path: a Statuspage summary lists an incident, then stops listing it.
const summary = readFileSync(new URL("../lib/samples/statuspage-summary.json", import.meta.url), "utf8");
await store.record("sp", named(statuspageItems(summary)));
const open = all("sp").filter((r) => r.state !== "ok").length;
assert.ok(open >= 1);
await store.record("sp", named(statuspageItems(JSON.stringify({ ...JSON.parse(summary), incidents: [], scheduled_maintenances: [] }))));
assert.deepEqual([all("sp").length, all("sp").filter((r) => r.state !== "ok").length], [4, 0]);

// And a feed whose entry carries no stamps, so its start is whatever "updated" says: three updates, one row.
const entry = (updated: string, text: string) => `<feed xmlns="http://www.w3.org/2005/Atom"><title>X</title><entry><id>tag:x,2026:Incident/77</id><title>Login errors</title><link href="https://x.example/incidents/77"/><updated>${updated}</updated><content>${text}</content></entry></feed>`;
for (const [at, text] of [["2026-12-16T10:00:00Z", "Investigating - looking"], ["2026-12-16T10:20:00Z", "Identified - found it"], ["2026-12-16T10:45:00Z", "Resolved - fixed"]]) {
  await store.record("feed", named(readFeed(entry(at, text)).items));
}
assert.deepEqual(all("feed").map((r) => [r.id, r.state]), [["tag:x,2026:Incident/77", "ok"]]);

// Sources with no id of their own: items that share one are told apart, items that have one keep it.
const ids = named([item({ id: "" }), item({ id: "", start: new Date(8_000) }), item({ id: "dup" }), item({ id: "dup", start: new Date(8_000) }), item({ id: "own" })]).map((i) => i.id);
assert.equal(new Set(ids).size, 5);
assert.deepEqual([ids[0], ids[4]], ["https://status.example.com/i/1#1970-01-01T00:00:04.000Z", "own"]);

// Odd input: no start time is left out, a title that is not text is stored as text, and a long list goes in whole.
await store.record("c", [item({ id: "x", start: new Date(Number.NaN) }), item({ id: "y", title: 42 as unknown as string })]);
assert.deepEqual(all("c").map((r) => r.id), ["y"]);
await store.record("d", Array.from({ length: 120 }, (_, n) => item({ id: `n${n}` })));
assert.equal(all("d").length, 120);

// Updates: one incident read three times as it moves along. Each read lists every step so far but carries only
// the newest one's text; history keeps them all, each with the text it had when it was newest.
const at = (n: number) => new Date(n * 60_000);
const iso = (n: number) => at(n).toISOString();
const reads: [string, Item["state"], string][] = [["Investigating", "incident", "Looking into it"], ["Identified", "incident", "Found the cause"], ["Resolved", "ok", "Fixed"]];
for (let n = 1; n <= reads.length; n++) {
  const [phase, state, update] = reads[n - 1];
  const steps = reads.slice(0, n).map(([p], k) => ({ at: at(10 + k), phase: p }));
  await store.record("u", [item({ id: "inc", phase, state, update, start: at(10), date: at(9 + n), steps, ...(state === "ok" && { end: at(9 + n) }) })]);
}
written = 0;
await store.record("u", [item({ id: "inc", phase: "Resolved", state: "ok", update: "Fixed", start: at(10), date: at(12), end: at(12), steps: reads.map(([p], k) => ({ at: at(10 + k), phase: p })) })]); // the same again changes nothing
assert.equal(written, 0);
const u = await store.history("u", 0);
assert.deepEqual(u.incidents[0].updates.toSorted((a, b) => a.at - b.at), [
  { at: 600_000, n: 0, phase: "Investigating", body: "Looking into it", stamped: true },
  { at: 660_000, n: 0, phase: "Identified", body: "Found the cause", stamped: true },
  { at: 720_000, n: 0, phase: "Resolved", body: "Fixed", stamped: true },
]);

// The detail built from that history: newest incident first, updates oldest first whatever order they were stored in.
await store.save([{ id: "u", state: "ok", open: [], planned: [] }]);
const d = detail("u", (await store.history("u", 0)).row, (await store.history("u", 0)).incidents, 1_000_000);
assert.deepEqual(d, {
  v: 1, at: "1970-01-01T00:16:40.000Z", id: "u", state: "ok",
  incidents: [{
    id: "inc", title: "API errors", link: "https://status.example.com/i/1", kind: "incident", state: "ok", phase: "Resolved",
    start: iso(10), end: iso(12), at: iso(12),
    updates: [{ at: iso(10), phase: "Investigating", text: "Looking into it" }, { at: iso(11), phase: "Identified", text: "Found the cause" }, { at: iso(12), phase: "Resolved", text: "Fixed" }],
  }],
});

// Two steps stamped the same minute (Statuspage stamps to the minute) stay two, in order, and saving them again
// writes nothing: before, they shared one row and every save flipped its phase.
const twin = item({ id: "m", state: "ok", phase: "Resolved", update: "Fixed", start: at(1), date: at(2), end: at(2), steps: [{ at: at(1), phase: "Investigating" }, { at: at(2), phase: "Monitoring" }, { at: at(2), phase: "Resolved" }] });
await store.record("same", [twin]);
written = 0;
await store.record("same", [twin]);
await store.record("same", [twin]);
assert.equal(written, 0);
assert.deepEqual(detail("same", undefined, (await store.history("same", 0)).incidents, 0).incidents[0].updates.map((s) => s.phase), ["Investigating", "Monitoring", "Resolved"]);

// A second update with the same phase changes no incident column, yet the published `at` follows it.
await store.record("again", [item({ id: "a", start: at(1), date: at(1), steps: [{ at: at(1), phase: "Investigating" }] })]);
await store.record("again", [item({ id: "a", start: at(1), date: at(10), steps: [{ at: at(1), phase: "Investigating" }, { at: at(10), phase: "Investigating" }] })]);
assert.equal(detail("again", undefined, (await store.history("again", 0)).incidents, 0).incidents[0].at, iso(10));

// A source that stamps no steps: its start is whatever its date says, so it moves on with each update. Each read
// whose date moved adds a step, marked unstamped, and the published start is the first one seen.
for (const n of [1, 5, 9]) await store.record("nostep", [item({ id: "x", phase: `Phase ${n}`, update: `update ${n}`, date: at(n), start: at(n) })]);
const ns = detail("nostep", undefined, (await store.history("nostep", 0)).incidents, 0).incidents[0];
assert.deepEqual([ns.start, ns.at, ns.updates], [iso(1), iso(9), [1, 5, 9].map((n) => ({ at: iso(n), phase: `Phase ${n}`, text: `update ${n}`, unstamped: true }))]);

// The window: what finished before the cutoff is left out, however it is marked; what is still open is kept
// however old; what is dated after the cutoff is kept.
const DAY = 86_400_000;
await store.record("w", [
  item({ id: "old", state: "ok", start: new Date(DAY), end: new Date(2 * DAY), date: new Date(2 * DAY) }),
  item({ id: "open", start: new Date(DAY), date: new Date(DAY) }),
  item({ id: "planned", kind: "maintenance", state: "maintenance", upcoming: true, start: new Date(90 * DAY), date: new Date(DAY) }),
  item({ id: "planned-ok", kind: "maintenance", state: "ok", upcoming: true, start: new Date(90 * DAY), date: new Date(90 * DAY) }), // no end, dated ahead (Oh Dear)
  item({ id: "stale", kind: "maintenance", state: "ok", upcoming: true, start: new Date(DAY), end: new Date(2 * DAY), date: new Date(2 * DAY) }), // finished, still marked planned
  item({ id: "recent", state: "ok", start: new Date(50 * DAY), end: new Date(51 * DAY), date: new Date(51 * DAY) }),
  item({ id: "stale-recent", kind: "maintenance", state: "ok", upcoming: true, start: new Date(45 * DAY), end: new Date(46 * DAY), date: new Date(46 * DAY) }),
]);
const w = await store.history("w", 40 * DAY);
assert.deepEqual([w.row, w.incidents.map((i) => i.id).sort()], [undefined, ["open", "planned", "planned-ok", "recent", "stale-recent"]]);
const wd = detail("w", undefined, w.incidents, 60 * DAY).incidents;
assert.deepEqual(wd.filter((i) => i.upcoming).map((i) => i.id).sort(), ["planned", "planned-ok"]); // never upcoming with an end in the past
// A planned window that drops off the page is closed, and no longer planned.
await store.record("w", [item({ id: "open", start: new Date(DAY), date: new Date(DAY) })]);
const closed = db.prepare("SELECT id, state, upcoming, ended_at FROM incidents WHERE vendor = 'w' AND upcoming = 1").all();
assert.deepEqual(closed, []);
assert.equal((db.prepare("SELECT ended_at FROM incidents WHERE vendor = 'w' AND id = 'stale'").get() as { ended_at: number }).ended_at, 2 * DAY); // an end it had is kept
assert.deepEqual(db.prepare("SELECT id FROM incidents WHERE vendor = 'w' AND end_inferred = 1 ORDER BY id").all().map((r) => r.id), ["planned", "planned-ok"]); // and is not marked inferred

// A feed that stamps each update (Statuspage's history feed) gives every update's text; each step keeps its own.
await store.record("stamps", named(readFeed(entry("2026-12-16T10:45:30Z", "Dec 16, 10:45 UTC Resolved - Fixed. Dec 16, 10:20 UTC Identified - Found it. Dec 16, 10:00 UTC Investigating - Looking.")).items));
assert.deepEqual(db.prepare("SELECT phase, body, step_text FROM incident_updates WHERE vendor = 'stamps' ORDER BY at").all().map((r) => [r.phase, r.body, r.step_text]), [
  ["Investigating", "", "Looking."], ["Identified", "", "Found it."], ["Resolved", "Fixed.", "Fixed."],
]);

// A step's own text, once stored, is not wiped by a later read that does not give it.
await store.record("keep", [item({ id: "k", update: "Looking", steps: [{ at: at(1), phase: "Investigating", text: "Looking" }] })]);
await store.record("keep", [item({ id: "k", update: "Looking harder", steps: [{ at: at(1), phase: "Investigating" }] })]);
assert.deepEqual(db.prepare("SELECT body, step_text FROM incident_updates WHERE vendor = 'keep'").all().map((r) => [r.body, r.step_text]), [["Looking harder", "Looking"]]);

// The state log: a row when a vendor's state changes, none when it does not. "Could not read" is a state of its
// own, with why, from the first failed read. Rows stored the same instant keep the order they happened in.
{
  const log = (v: string) => db.prepare("SELECT state, reason FROM vendor_log WHERE vendor = ? ORDER BY at, seq").all(v).map((r) => [r.state, r.reason]);
  const ok: Row = { id: "s", state: "ok", open: [], planned: [] };
  const down = { ...ok, unread: "The status page answered 503", fails: 1 };
  await store.save([ok]);
  await store.save([ok]); // the same pass, run again
  assert.deepEqual(log("s"), [["ok", null]]);
  await store.save([{ ...ok, state: "incident" }]);
  assert.deepEqual(log("s"), [["ok", null], ["incident", null]]); // one change, one row
  await store.save([{ ...ok, etag: "new" }, { id: "t", state: "maintenance", open: [], planned: [] }]); // back to ok; another vendor saved alongside
  await store.save([down]);
  await store.save([{ ...down, fails: 2 }]); // still failing the same way: the reader backs off, nothing changes here
  await store.save([ok]);
  assert.deepEqual(log("s"), [["ok", null], ["incident", null], ["ok", null], ["unread", "The status page answered 503"], ["ok", null]]);
  assert.deepEqual(log("t"), [["maintenance", null]]);
  await store.save([{ id: "never", state: "ok", open: [], planned: [], blind: true, unread: "x".repeat(500), fails: 1 }]); // first read failed: never "ok"
  assert.deepEqual(log("never").map(([state, reason]) => [state, (reason as string).length]), [["unread", 200]]);
}
// Two log rows stored the same instant: the later one (by seq) is the latest, whatever order the database reads
// them in. Without the index it reads them in table order, so the oldest comes first.
{
  const bare = new DatabaseSync(":memory:");
  for (const f of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) bare.exec(readFileSync(new URL(f, migrations), "utf8"));
  bare.exec("DROP INDEX vendor_log_by_time; INSERT INTO vendor_log (vendor, at, state) VALUES ('s', 1, 'ok'), ('s', 1, 'incident')");
  await d1(over(bare), () => 2).save([{ id: "s", state: "incident", open: [], planned: [] }]);
  assert.equal((bare.prepare("SELECT COUNT(*) AS n FROM vendor_log").get() as { n: number }).n, 2); // still incident: nothing to log
}
// A log that cannot be written costs only the log: the rows are saved.
{
  const nolog = new DatabaseSync(":memory:");
  for (const f of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) nolog.exec(readFileSync(new URL(f, migrations), "utf8"));
  nolog.exec("DROP TABLE vendor_log");
  const err = console.error;
  const said: unknown[] = [];
  console.error = (m: unknown) => void said.push(m);
  try {
    await d1(over(nolog), () => 2).save([{ id: "s", state: "incident", open: [], planned: [] }]);
  } finally {
    console.error = err;
  }
  assert.deepEqual([(nolog.prepare("SELECT id FROM vendors").all()).map((r) => r.id), said.length], [["s"], 1]);
}
console.log("d1 storage: all checks passed");

// Two passes started together on one database: one runs, the other does nothing. Each takes the lock before
// either looks to see who holds it, as two passes on Cloudflare can.
{
  const base = new DatabaseSync(":memory:");
  for (const f of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) base.exec(readFileSync(new URL(f, migrations), "utf8"));
  const at = (t: number) => () => t;
  const ran: string[] = [];
  const pass = (name: string, until?: Promise<unknown>) => async () => { ran.push(name); await until; return name; };
  let finish = () => {};
  const a = alone(over(base), at(0), pass("a", new Promise<void>((r) => (finish = r))));
  const b = alone(over(base), at(0), pass("b"));
  assert.equal(await b, undefined);
  finish();
  assert.deepEqual([await a, ran], ["a", ["a"]]);
  // A pass lets go when it ends, and when it throws.
  assert.equal(await alone(over(base), at(1), pass("c")), "c");
  await assert.rejects(alone(over(base), at(2), async () => { throw new Error("feed parser crashed"); }), /feed parser crashed/);
  assert.equal(await alone(over(base), at(3), pass("d")), "d");
  // A pass killed outright never lets go: its lock holds until it lapses, then the next pass runs.
  void alone(over(base), at(10), () => new Promise(() => {}));
  assert.equal(await alone(over(base), at(10 + LOCK_MS - 1), pass("too soon")), undefined);
  assert.equal(await alone(over(base), at(10 + LOCK_MS), pass("e")), "e");
  // One that lets go after its lock lapsed frees only its own, never the lock a later pass took since.
  let slowEnds = () => {}, laterEnds = () => {};
  const slow = alone(over(base), at(100 * LOCK_MS), pass("slow", new Promise<void>((r) => (slowEnds = r))));
  await new Promise((r) => setImmediate(r)); // slow holds the lock and is running
  const later = alone(over(base), at(101 * LOCK_MS), pass("later", new Promise<void>((r) => (laterEnds = r))));
  await new Promise((r) => setImmediate(r));
  slowEnds();
  assert.equal(await slow, "slow");
  assert.equal(await alone(over(base), at(101 * LOCK_MS), pass("while later runs")), undefined);
  laterEnds();
  assert.equal(await later, "later");
  assert.deepEqual(ran, ["a", "c", "d", "e", "slow", "later"]);
  assert.equal((base.prepare("SELECT COUNT(*) AS n FROM pass_lock").get() as { n: number }).n, 0);
  // Deployed before migration 0004: the pass runs unlocked, as before, and says so. Any other failure runs nothing.
  const said: unknown[] = [];
  const err = console.error;
  console.error = (m: unknown) => void said.push(m);
  try {
    const bare = new DatabaseSync(":memory:");
    assert.equal(await alone(over(bare), at(0), pass("unlocked")), "unlocked");
    const busy: Sql = { prepare: () => { throw new Error("D1_ERROR: database is overloaded"); }, batch: async () => {} };
    await assert.rejects(alone(busy, at(0), pass("never")), /overloaded/);
  } finally {
    console.error = err;
  }
  assert.deepEqual([ran.slice(6), said.length], [["unlocked"], 1]);
  console.log("pass lock: all checks passed");
}

// The new migration on a database the old schema already filled, as the hosted one is: old rows keep their meaning,
// the end of one closed as no longer listed is marked inferred and no other is, and the code then works on it.
{
  const old = new DatabaseSync(":memory:");
  const names = readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort();
  const apply = (keep: (f: string) => boolean) => names.filter(keep).forEach((f) => old.exec(readFileSync(new URL(f, migrations), "utf8")));
  apply((f) => f < "0003");
  old.exec(`INSERT INTO vendors VALUES ('v', '{"id":"v","state":"incident","unread":"The status page answered 503","fails":2,"open":[],"planned":[]}');
INSERT INTO incidents (vendor, id, link, title, kind, state, phase, started_at, ended_at, updated_at, upcoming) VALUES
  ('v', 'gone', 'l', 't', 'incident', 'ok', 'No longer listed', 1000, 90000, 90000, 0),
  ('v', 'had-end', 'l', 't', 'maintenance', 'ok', 'No longer listed', 1000, 5000, 90000, 0),
  ('v', 'said', 'l', 't', 'incident', 'ok', 'Resolved', 1000, 5000, 5000, 0);
INSERT INTO incident_updates (vendor, incident, at, n, phase, body) VALUES ('v', 'said', 5000, 0, 'Resolved', 'Fixed');`);
  apply((f) => f >= "0003");
  assert.deepEqual(old.prepare("SELECT id, impact, parts, end_inferred FROM incidents ORDER BY id").all().map((r) => [r.id, r.impact, r.parts, r.end_inferred]), [["gone", null, null, 1], ["had-end", null, null, 0], ["said", null, null, 0]]);
  assert.deepEqual(old.prepare("SELECT body, step_text, stamped FROM incident_updates").all().map((r) => ({ ...r })), [{ body: "Fixed", step_text: null, stamped: 1 }]);
  const kept = d1(over(old), () => 100_000);
  assert.equal(detail("v", (await kept.history("v", 0)).row, (await kept.history("v", 0)).incidents, 100_000).incidents.find((i) => i.id === "said")!.updates[0].text, "Fixed");
  await kept.save((await kept.rows()));
  assert.deepEqual(old.prepare("SELECT vendor, at, state, reason FROM vendor_log").all().map((r) => ({ ...r })), [{ vendor: "v", at: 100_000, state: "unread", reason: "The status page answered 503" }]);
  // An older build still running after the migration closes one the old way: the next record marks it, and
  // moves nothing else on it.
  old.exec("INSERT INTO incidents (vendor, id, link, title, kind, state, phase, started_at, ended_at, updated_at, upcoming) VALUES ('v', 'late', 'l', 't', 'incident', 'ok', 'No longer listed', 1000, 95000, 95000, 0)");
  await kept.record("v", named(statuspageItems(summary)));
  assert.equal((old.prepare("SELECT COUNT(*) AS n FROM incidents WHERE impact IS NOT NULL").get() as { n: number }).n, 4);
  assert.deepEqual(old.prepare("SELECT id, ended_at, updated_at, end_inferred FROM incidents WHERE id IN ('gone', 'had-end', 'late', 'said') ORDER BY id").all().map((r) => [r.id, r.ended_at, r.updated_at, r.end_inferred]), [
    ["gone", 90000, 90000, 1], ["had-end", 5000, 90000, 0], ["late", 95000, 95000, 1], ["said", 5000, 5000, 0],
  ]);
}

// What the world sees does not change with what is stored. Every adapter's saved sample goes through real passes
// into this database: one that reads them, one in which the Statuspage vendor lists nothing (so its incidents close
// as no longer listed), and the same again. The snapshot and every vendor's detail hash the same as they did on the
// code before HIG-390 stored more; what is stored besides is checked after.
{
  const real = Date.now;
  Date.now = () => Date.parse("2026-12-16T19:00:00Z"); // the samples are December 2026 reads
  try {
    const { cycle } = await import("../lib/reader.ts");
    const { createHash } = await import("node:crypto");
    const files: Record<string, [string, string]> = {
      sp: ["statuspage", "statuspage-summary.json"], xai: ["statuspage", "xai-incidents.json"], webex: ["statuspage", "webex-index.json"], fin: ["statuspage", "incidentio-incidents.json"],
      bs: ["betterstack", "betterstack-index.json"], bso: ["betterstack", "betterstack-open.json"], ph: ["posthog", "posthog-status.json"], od: ["ohdear", "ohdear.json"],
      go: ["google", "google-incidents.json"], sl: ["slack", "slack-history.json"], he: ["heroku", "heroku-incidents.json"], ms: ["m365", "m365-consumer.json"],
      az: ["azure", "azure-feed.xml"], ado: ["azuredevops", "azuredevops-health.json"], fastly: ["feed", "fastly-statuscast.xml"],
    };
    const vendors = Object.entries(files).map(([id, [via]]) => ({ id: `g-${id}`, url: `https://${id}.example/`, page: `https://${id}.example`, via: via as never }));
    const sample = (id: string) => readFileSync(new URL(`../lib/samples/${files[id][1]}`, import.meta.url), "utf8");
    let emptied = false, clock = Date.now();
    const puts: string[] = [];
    const env = {
      db: d1(sql, () => clock), files: { put: async (_p: string, body: string) => void puts.push(body) }, clock: { now: () => clock },
      fetch: (async (u: string) => {
        const id = new URL(u).hostname.split(".")[0];
        return new Response(emptied && id === "sp" ? JSON.stringify({ ...JSON.parse(sample(id)), incidents: [], scheduled_maintenances: [] }) : sample(id));
      }) as typeof fetch,
    };
    const logged = () => db.prepare("SELECT vendor, state FROM vendor_log WHERE vendor LIKE 'g-%' ORDER BY seq").all().map((r) => `${r.vendor} ${r.state}`);
    await cycle(env, vendors);
    assert.equal(logged().length, vendors.length); // each vendor's first state
    clock += 60_000, emptied = true;
    await cycle(env, vendors);
    assert.deepEqual(logged().slice(vendors.length), ["g-sp ok"]); // the one that changed, once
    const details = await Promise.all(vendors.map(async (v) => { const h = await d1(sql, () => clock).history(v.id, clock - 30 * DAY); return JSON.stringify(detail(v.id, h.row, h.incidents, clock)); }));
    const out = [puts.at(-1), ...details].join("\n");
    assert.equal(createHash("sha256").update(out).digest("hex"), "290980cbd7c63c4f449d631457f83897a44f5023c4e8f5418a2ec909d7633f56");
    written = 0;
    clock += 60_000;
    await cycle(env, vendors);
    assert.equal(written, 0); // a pass where nothing changed writes nothing, the log included

    // Impact and components as each source gives them; NULL where it gives none (a feed, incident.io's file).
    const inc = (vendor: string) => db.prepare("SELECT id, impact, parts, end_inferred FROM incidents WHERE vendor = ? ORDER BY id").all(vendor).map((r) => ({ ...r }));
    assert.deepEqual(inc("g-xai").map((r) => [r.impact, r.parts]), [["minor", '["Third-party Model Providers"]'], ["minor", '["Grok Bot"]']]);
    assert.deepEqual(inc("g-sp").map((r) => [r.impact, r.parts]), [["minor", "[]"], ["minor", "[]"], ["maintenance", '["Newark, United States - (EWR)"]'], ["maintenance", '["London, United Kingdom - (LHR)"]']]);
    assert.deepEqual(inc("g-fin").map((r) => [r.impact, r.parts]), [["minor", null], ["major", null]]);
    assert.ok(inc("g-fastly").length && inc("g-fastly").every((r) => r.impact === null && r.parts === null));
    assert.deepEqual(inc("g-go").map((r) => [r.impact, r.parts]), [["low", '["Cloud Messaging"]'], ["medium", '["Hosting"]']]);
    assert.deepEqual(inc("g-sl").map((r) => r.parts), ['["Connectivity","Messaging","Apps/Integrations/APIs","Workspace/Org Administration"]', '["Connectivity"]', '["Workspace/Org Administration"]']);
    assert.deepEqual([inc("g-bs")[2].parts, inc("g-he")[2].parts, inc("g-ph")[2].parts, inc("g-ado")[0].impact], ['["Functions"]', '["Apps","Data","Tools"]', '["REST API Query endpoints"]', "advisory"]);
    // Ended because the source stopped listing them: marked. Ended by the source's own word: not.
    assert.deepEqual([inc("g-sp").map((r) => r.end_inferred), [...inc("g-xai"), ...inc("g-he")].map((r) => r.end_inferred)], [[1, 1, 1, 1], [0, 0, 0, 0, 0]]);
    // Every step's own text is kept where the source gives it, not only the newest; `body` (what is published) is as before.
    const steps = db.prepare("SELECT body, step_text FROM incident_updates WHERE vendor = 'g-xai' AND incident = 'ps_4ef1c61bf31169f0' ORDER BY at").all();
    assert.deepEqual(steps.map((r) => [!!r.body, (r.step_text as string).slice(0, 24)]), [[false, "We are investigating a s"], [false, "A fix has been implement"], [true, "This incident has been r"]]);
    assert.equal(steps[2].body, steps[2].step_text);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM incident_updates WHERE vendor LIKE 'g-%' AND vendor NOT IN ('g-fastly', 'g-ms', 'g-ado', 'g-az') AND step_text IS NULL").get() as { n: number }).n, 0);

    // The first pass after deploy, on rows the old build wrote (no impact or parts), with a source whose incident
    // moved its date and nothing that is published (a postmortem posted, say): the new columns are filled in and
    // what is published stays byte for byte as it was, as it would have under the old build.
    const up = new DatabaseSync(":memory:");
    for (const f of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) up.exec(readFileSync(new URL(f, migrations), "utf8"));
    emptied = false;
    await cycle({ ...env, db: d1(over(up), () => clock), files: { put: async () => {} } }, vendors);
    up.exec("UPDATE incidents SET impact = NULL, parts = NULL");
    const upStore = d1(over(up), () => clock + 300_000);
    const published = async () => {
      const rows = new Map((await upStore.rows()).map((r) => [r.id, r]));
      const all = await Promise.all(vendors.map(async (v) => { const h = await upStore.history(v.id, clock - 30 * DAY); return JSON.stringify(detail(v.id, h.row, h.incidents, clock)); }));
      return [JSON.stringify(snapshot(vendors, rows, clock)), ...all].join("\n");
    };
    const before = await published();
    const moved = JSON.parse(sample("xai"));
    moved.incidents[0].updated_at = "2026-12-16T18:00:00Z";
    for (const v of vendors) {
      const id = v.id.slice(2);
      await upStore.record(v.id, named(ADAPTERS[files[id][0] as Via].read(id === "xai" ? JSON.stringify(moved) : sample(id), v.page)));
    }
    assert.equal(await published(), before);
    assert.equal((up.prepare("SELECT COUNT(*) AS n FROM incidents WHERE vendor = 'g-xai' AND impact = 'minor' AND parts IS NOT NULL").get() as { n: number }).n, 2);
  } finally {
    Date.now = real;
  }
}
console.log("published output unchanged, statistics stored: all checks passed");

// /v1/health.json: the real statements over a state log, then lib/health.ts on what they return.
{
  const { health, STALE_MS } = await import("../lib/health.ts");
  const h = new DatabaseSync(":memory:");
  for (const f of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) h.exec(readFileSync(new URL(f, migrations), "utf8"));
  const DAY = 86_400_000;
  const now = 30 * DAY;
  const from = now - 7 * DAY;
  const add = (vendor: string, at: number, state: string, reason: string | null = null) =>
    h.prepare("INSERT INTO vendor_log (vendor, at, state, reason) VALUES (?, ?, ?, ?)").run(vendor, at, state, reason);
  // a: fine all week, but failed for a day long before it. b: failed for the last 1.75 days, the reason changing on
  // the way. c: started failing 10 minutes ago. d: first logged 2 days ago. e: never read.
  add("a", 1 * DAY, "ok"); add("a", 2 * DAY, "unread", "The status page answered 503"); add("a", 3 * DAY, "incident"); add("a", now - 3 * DAY, "ok");
  add("b", 1 * DAY, "ok"); add("b", now - 1.75 * DAY, "unread", "timeout"); add("b", now - DAY, "unread", "The status page answered 500");
  add("c", 1 * DAY, "ok"); add("c", now - 10 * 60_000, "unread", "timeout");
  add("d", now - 2 * DAY, "maintenance");
  const log = await d1(over(h), () => now).healthLog(from);
  const rows: Row[] = [
    { id: "a", state: "ok", open: [], planned: [] },
    { id: "b", state: "ok", open: [], planned: [], unread: "The status page answered 500", fails: 2 },
    { id: "c", state: "ok", open: [], planned: [], unread: "timeout", fails: 1 },
    { id: "d", state: "maintenance", open: [], planned: [] },
    { id: "e", state: "ok", open: [], planned: [], blind: true, unread: "timeout", fails: 2 },
  ];
  const out = health({ now, ids: ["a", "b", "c", "d", "e", "f"], rows, ...log, published: "2026-12-19T00:00:00.000Z" });
  assert.deepEqual(out.totals, { working: 2, failing: 1, stale: 3 });
  assert.deepEqual(out.vendors.a, { status: "working", last_failure: { at: new Date(2 * DAY).toISOString(), reason: "The status page answered 503" }, readable: 1, since: new Date(from).toISOString() });
  assert.deepEqual(out.vendors.b, { status: "stale", reason: "The status page answered 500", failing_since: new Date(now - 1.75 * DAY).toISOString(), last_failure: { at: new Date(now - DAY).toISOString(), reason: "The status page answered 500" }, readable: 0.75, since: new Date(from).toISOString() });
  assert.equal(out.vendors.c.status, "failing"); // under STALE_MS
  assert.ok(now - Date.parse(out.vendors.c.failing_since!) < STALE_MS);
  assert.deepEqual([out.vendors.d.readable, out.vendors.d.since], [1, new Date(now - 2 * DAY).toISOString()]); // covered only since it was first logged
  assert.deepEqual([out.vendors.e.status, out.vendors.e.never_read, out.vendors.e.reason], ["stale", true, "timeout"]);
  assert.deepEqual(out.vendors.f, { status: "stale", never_read: true, reason: "The reader has not read this vendor yet" }); // no row, no log: nothing claimed
  assert.equal(out.published, "2026-12-19T00:00:00.000Z");
}
console.log("health: all checks passed");

// Alert events: record() compares what was stored with what was just read and writes each change once, in the same
// transaction as the incidents. Only with alerts on, and only for kind "incident".
{
  const a = new DatabaseSync(":memory:");
  for (const f of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) a.exec(readFileSync(new URL(f, migrations), "utf8"));
  let t = 1_000;
  const on = d1(over(a), () => t, true);
  const events = () => a.prepare("SELECT vendor, incident, kind, phase, text, at FROM alert_events ORDER BY seq").all().map((r) => `${r.vendor} ${r.incident} ${r.kind} ${r.phase} @${r.at}`);
  await on.record("v", [item({}), item({ id: "m", kind: "maintenance", state: "maintenance" })]);
  await on.record("v", [item({ update: "still looking" })]); // new text, same stage: nothing; the maintenance drops off: nothing
  t = 2_000;
  await on.record("v", [item({ phase: "Identified" })]);
  t = 3_000;
  await on.record("v", [item({ phase: "Resolved", state: "ok", end: new Date(9_000) })]);
  await on.record("v", [item({ id: "gone" })]);
  t = 4_000;
  await on.record("v", []);
  assert.deepEqual(events(), ["v 1 opened Investigating @1000", "v 1 updated Identified @2000", "v 1 resolved Resolved @3000", "v gone opened Investigating @3000", "v gone resolved No longer listed @4000"]);
  // The same reads again (a retried pass, history owed): nothing new.
  await on.record("v", [item({ id: "gone" })]); // reopened with the stage it opened with: the unique key keeps the first
  assert.equal(events().length, 5);
  // A batch that fails writes no event either: the next read finds the change again.
  a.exec("ALTER TABLE incident_updates RENAME TO iu");
  await assert.rejects(on.record("v", [item({ id: "new", steps: [{ at: new Date(4_000), phase: "Investigating" }] })]));
  assert.equal(events().length, 5);
  a.exec("ALTER TABLE iu RENAME TO incident_updates");
  await on.record("v", [item({ id: "new", steps: [{ at: new Date(4_000), phase: "Investigating" }] })]);
  assert.equal(events().at(-1), "v new opened Investigating @4000");
  // Alerts off: the same change stores no event.
  await d1(over(a), () => t, false).record("w", [item({})]);
  assert.equal((a.prepare("SELECT COUNT(*) AS n FROM alert_events WHERE vendor = 'w'").get() as { n: number }).n, 0);
}
console.log("alert events: all checks passed");
