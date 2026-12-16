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

const UPSERT_ROW = "INSERT INTO vendors (id, row, updated_at) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET row = excluded.row, updated_at = excluded.updated_at";
// The WHERE keeps an unchanged incident from being written again: a vendor's whole list is passed in
// whenever any one entry changes.
const UPSERT_INCIDENT = `INSERT INTO incidents (vendor, link, started_at, title, kind, state, phase, ended_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (vendor, link, started_at) DO UPDATE SET title = excluded.title, kind = excluded.kind, state = excluded.state, phase = excluded.phase, ended_at = excluded.ended_at, updated_at = excluded.updated_at
WHERE title IS NOT excluded.title OR state IS NOT excluded.state OR phase IS NOT excluded.phase OR ended_at IS NOT excluded.ended_at`;
const CHUNK = 50; // statements per batch, well inside D1's limits

const ms = (d?: Date) => (d && !Number.isNaN(d.getTime()) ? d.getTime() : null);

export function d1(sql: Sql, now: () => number): Db {
  const batches = async (statements: Stmt[]) => {
    for (let i = 0; i < statements.length; i += CHUNK) await sql.batch(statements.slice(i, i + CHUNK));
  };
  return {
    rows: async () => (await sql.prepare("SELECT row FROM vendors").all<{ row: string }>()).results.map((r) => JSON.parse(r.row) as Row),
    save: (rows) => batches(rows.map((r) => sql.prepare(UPSERT_ROW).bind(r.id, JSON.stringify(r), now()))),
    record: (vendor, items: Item[]) =>
      batches(
        items
          .filter((i) => ms(i.start) !== null) // no start time, no place in a history
          .map((i) => sql.prepare(UPSERT_INCIDENT).bind(vendor, i.link, ms(i.start), i.title.slice(0, 500), i.kind, i.state, i.phase.slice(0, 100), ms(i.end), ms(i.date) ?? now())),
      ),
  };
}

// R2, with the headers a public JSON file needs.
export const r2 = (bucket: R2Bucket): Files => ({
  put: async (path, body) => {
    await bucket.put(path, body, { httpMetadata: { contentType: "application/json; charset=utf-8", cacheControl: "public, max-age=30" } });
  },
});
