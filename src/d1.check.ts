// Run: node --experimental-strip-types src/d1.check.ts
// The real schema and the real statements, against SQLite in memory standing in for D1.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { statuspageItems } from "../lib/adapters.ts";
import { type Item, readFeed } from "../lib/parse.ts";
import { detail, named } from "../lib/reader.ts";
import { d1, type Sql, type Stmt } from "./d1.ts";

const db = new DatabaseSync(":memory:");
const migrations = new URL("../migrations/", import.meta.url);
for (const f of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) db.exec(readFileSync(new URL(f, migrations), "utf8")); // in order, as wrangler applies them
let written = 0;
const stmt = (query: string, values: unknown[] = []): Stmt & { run(): void } => ({
  bind: (...v) => {
    assert.ok(!v.includes(undefined), "D1 refuses undefined; bind null"); // SQLite here would also refuse it, but say why
    return stmt(query, v);
  },
  all: async <T,>() => ({ results: db.prepare(query).all(...(values as never[])) as T[] }),
  run: () => void (written += Number(db.prepare(query).run(...(values as never[])).changes)),
});
// D1 runs a batch as one transaction: all of it or none.
const sql: Sql = {
  prepare: (q) => stmt(q),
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
};
const store = d1(sql, () => 50_000);

const item = (over: Partial<Item>): Item => ({ id: "1", title: "API errors", link: "https://status.example.com/i/1", date: new Date(5_000), summary: "", update: "", phase: "Investigating", state: "incident", kind: "incident", upcoming: false, start: new Date(4_000), steps: [], ...over });
const all = (vendor: string) => db.prepare("SELECT id, state, phase, started_at, ended_at FROM incidents WHERE vendor = ? ORDER BY id").all(vendor).map((r) => ({ ...r }));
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
await store.record("b", [item({})]); // and if it comes back, it is open again
assert.deepEqual(all("b")[0], { id: "1", state: "incident", phase: "Investigating", started_at: 4_000, ended_at: null });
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
console.log("d1 storage: all checks passed");
