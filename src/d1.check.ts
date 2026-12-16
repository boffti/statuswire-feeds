// Run: node --experimental-strip-types src/d1.check.ts
// The real schema and the real statements, against SQLite in memory standing in for D1.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Item } from "../lib/parse.ts";
import { d1, type Sql, type Stmt } from "./d1.ts";

const db = new DatabaseSync(":memory:");
db.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
let written = 0;
const stmt = (query: string, values: unknown[] = []): Stmt & { run(): void } => ({
  bind: (...v) => stmt(query, v),
  all: async <T,>() => ({ results: db.prepare(query).all(...(values as never[])) as T[] }),
  run: () => void (written += Number(db.prepare(query).run(...(values as never[])).changes)),
});
const sql: Sql = { prepare: (q) => stmt(q), batch: async (list) => list.forEach((s) => (s as ReturnType<typeof stmt>).run()) };
const store = d1(sql, () => 1_000);

const item = (over: Partial<Item>): Item => ({ title: "API errors", link: "https://status.example.com/i/1", date: new Date(5_000), summary: "", update: "", phase: "Investigating", state: "incident", kind: "incident", upcoming: false, start: new Date(4_000), steps: [], ...over });
const count = () => (db.prepare("SELECT COUNT(*) AS n FROM incidents").get() as { n: number }).n;

// Rows come back as they went in, and saving again replaces, not duplicates.
await store.save([{ id: "a", state: "ok", open: [], planned: [] }, { id: "b", state: "incident", open: [], planned: [], etag: "x" }]);
await store.save([{ id: "a", state: "incident", open: [], planned: [] }]);
assert.deepEqual((await store.rows()).sort((x, y) => x.id.localeCompare(y.id)), [{ id: "a", state: "incident", open: [], planned: [] }, { id: "b", state: "incident", open: [], planned: [], etag: "x" }]);

// History: the same list again writes nothing; a change updates in place; an entry that left the page stays.
await store.record("a", [item({}), item({ link: "https://status.example.com/i/2", start: new Date(2_000), state: "ok", phase: "Resolved", end: new Date(3_000) })]);
assert.equal(count(), 2);
written = 0;
await store.record("a", [item({})]);
assert.deepEqual([written, count()], [0, 2]);
await store.record("a", [item({ state: "ok", phase: "Resolved", end: new Date(9_000) })]);
assert.deepEqual([written, count()], [1, 2]);
assert.deepEqual({ ...db.prepare("SELECT state, phase, ended_at FROM incidents WHERE link LIKE '%/i/1'").get() }, { state: "ok", phase: "Resolved", ended_at: 9_000 });

// Two incidents that share a link (formats that only give the status page) are kept apart by start time.
await store.record("b", [item({ link: "https://status.example.com", start: new Date(1) }), item({ link: "https://status.example.com", start: new Date(2) }), item({ start: new Date(Number.NaN) })]);
assert.equal(count(), 4); // and one with no start time is left out

// More than one batch's worth goes in whole.
await store.record("c", Array.from({ length: 120 }, (_, n) => item({ link: `https://status.example.com/i/${n}` })));
assert.equal(count(), 124);
console.log("d1 storage: all checks passed");
