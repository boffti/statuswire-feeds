// The reader's database and file store on Cloudflare: D1 and R2. Only this file and worker.ts know
// which platform they run on; a container build swaps these two for Postgres and a folder.
import type { Item } from "../lib/parse.ts";
import type { Db, Files, Row } from "../lib/reader.ts";

// The slice of D1 this file uses, so a check can stand in for it without the platform.
export type Sql = {
  prepare(query: string): Stmt;
  batch(statements: Stmt[]): Promise<unknown>;
};
export type Stmt = { bind(...values: unknown[]): Stmt; all<T>(): Promise<{ results: T[] }> };

const UPSERT_ROW = "INSERT INTO vendors (id, row) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET row = excluded.row";
// The WHERE keeps an unchanged incident from being written again: a vendor's whole list is passed in
// whenever any one entry changes.
const COLUMNS = ["link", "title", "kind", "state", "phase", "started_at", "ended_at"];
const UPSERT_INCIDENT = `INSERT INTO incidents (vendor, id, ${COLUMNS.join(", ")}, updated_at) VALUES (?, ?, ${COLUMNS.map(() => "?").join(", ")}, ?)
ON CONFLICT (vendor, id) DO UPDATE SET ${[...COLUMNS, "updated_at"].map((c) => `${c} = excluded.${c}`).join(", ")}
WHERE ${COLUMNS.map((c) => `${c} IS NOT excluded.${c}`).join(" OR ")}`;
// Some sources list only what is open (Statuspage's summary), so the only sign an incident ended is that
// it is gone. The ids travel as one JSON value, which keeps the statement inside D1's 100-value limit.
// ponytail: a read that parses but comes back short closes entries that are still open; the next full read
// reopens them. Require two reads in a row before closing if that ever shows up in the history.
const CLOSE_UNLISTED = `UPDATE incidents SET state = 'ok', phase = 'No longer listed', ended_at = ?, updated_at = ?
WHERE vendor = ? AND state != 'ok' AND id NOT IN (SELECT value FROM json_each(?))`;
const CHUNK = 50; // statements per batch; a batch is one transaction and counts as one query

const ms = (d?: Date) => (d && !Number.isNaN(d.getTime()) ? d.getTime() : null);
// Vendor text, kept to a sane size. ponytail: history keeps the newest state only, not each update's text;
// add an incident_updates table when the Atom feeds or the dashboard need the full story.
const text = (s: unknown, max: number) => String(s ?? "").slice(0, max);

export function d1(sql: Sql, now: () => number): Db {
  const batches = async (statements: Stmt[]) => {
    for (let i = 0; i < statements.length; i += CHUNK) await sql.batch(statements.slice(i, i + CHUNK));
  };
  return {
    rows: async () => (await sql.prepare("SELECT row FROM vendors").all<{ row: string }>()).results.map((r) => JSON.parse(r.row) as Row),
    save: (rows) => batches(rows.map((r) => sql.prepare(UPSERT_ROW).bind(r.id, JSON.stringify(r)))),
    record: (vendor, items: Item[]) =>
      batches([
        ...items
          .filter((i) => ms(i.start) !== null) // no start time, no place in a history
          .map((i) => sql.prepare(UPSERT_INCIDENT).bind(vendor, text(i.id, 300), text(i.link, 500), text(i.title, 500), i.kind, i.state, text(i.phase, 100), ms(i.start), ms(i.end), ms(i.date) ?? now())),
        sql.prepare(CLOSE_UNLISTED).bind(now(), now(), vendor, JSON.stringify(items.map((i) => text(i.id, 300)))),
      ]),
  };
}

// ponytail: stored bare. Give the object httpMetadata (content type, cache time) when the bucket is served
// directly from a custom domain; today the worker sets those headers itself.
export const r2 = (bucket: R2Bucket): Files => ({ put: async (path, body) => void (await bucket.put(path, body)) });
