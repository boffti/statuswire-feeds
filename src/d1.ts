// The reader's database and file store on Cloudflare: D1 and R2. Only this file and worker.ts know
// which platform they run on; a container build swaps these two for Postgres and a folder.
import type { Item } from "../lib/parse.ts";
import type { Db, Files, History, Past, Row } from "../lib/reader.ts";

// The slice of D1 this file uses, so a check can stand in for it without the platform.
export type Sql = {
  prepare(query: string): Stmt;
  batch(statements: Stmt[]): Promise<unknown>;
};
export type Stmt = { bind(...values: unknown[]): Stmt; all<T>(): Promise<{ results: T[] }> };

const UPSERT_ROW = "INSERT INTO vendors (id, row) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET row = excluded.row";
// The WHERE keeps an unchanged incident from being written again: a vendor's whole list is passed in
// whenever any one entry changes.
const COLUMNS = ["link", "title", "kind", "state", "phase", "started_at", "ended_at", "upcoming"];
const UPSERT_INCIDENT = `INSERT INTO incidents (vendor, id, ${COLUMNS.join(", ")}, updated_at) VALUES (?, ?, ${COLUMNS.map(() => "?").join(", ")}, ?)
ON CONFLICT (vendor, id) DO UPDATE SET ${[...COLUMNS, "updated_at"].map((c) => `${c} = excluded.${c}`).join(", ")}
WHERE ${COLUMNS.map((c) => `${c} IS NOT excluded.${c}`).join(" OR ")}`;
// Some sources list only what is open (Statuspage's summary), so the only sign an incident ended is that
// it is gone. The ids travel as one JSON value, which keeps the statement inside D1's 100-value limit.
// ponytail: a read that parses but comes back short closes entries that are still open; the next full read
// reopens them. Require two reads in a row before closing if that ever shows up in the history.
// A planned window that drops off the page (cancelled, or a source that marked it finished but still planned)
// is closed too, so nothing stays "upcoming" forever. An end it already had is kept.
const CLOSE_UNLISTED = `UPDATE incidents SET state = 'ok', upcoming = 0, phase = 'No longer listed', ended_at = COALESCE(ended_at, ?), updated_at = ?
WHERE vendor = ? AND (state != 'ok' OR upcoming = 1) AND id NOT IN (SELECT value FROM json_each(?))`;
// Every step of every listed incident, as one JSON value: [incident, at, n, phase, body, stamped]. `n` tells
// apart steps stamped the same minute. A step seen again keeps the text it had when it was newest; sources
// carry only the newest update's text.
const UPSERT_UPDATES = `INSERT INTO incident_updates (vendor, incident, at, n, phase, body, stamped)
SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), json_extract(value, '$[4]'), json_extract(value, '$[5]') FROM json_each(?) WHERE true
ON CONFLICT (vendor, incident, at, n) DO UPDATE SET phase = excluded.phase, body = CASE WHEN excluded.body != '' THEN excluded.body ELSE body END, stamped = excluded.stamped
WHERE phase IS NOT excluded.phase OR stamped IS NOT excluded.stamped OR (excluded.body != '' AND body IS NOT excluded.body)`;
// A vendor's recent history: anything still open (planned windows not yet begun are open), and whatever
// finished, or is dated, since the cutoff. ponytail: capped at 200 incidents; page it if a vendor ever has more in a month.
const HISTORY = `SELECT id, link, title, kind, state, phase, started_at, ended_at, updated_at, upcoming,
  (SELECT json_group_array(json_array(at, n, phase, body, stamped)) FROM incident_updates u WHERE u.vendor = i.vendor AND u.incident = i.id) AS updates
FROM incidents i WHERE vendor = ? AND (state != 'ok' OR COALESCE(ended_at, updated_at) >= ?)
ORDER BY updated_at DESC LIMIT 200`;
const CHUNK = 50; // statements per batch; a batch is one transaction and counts as one query

const ms = (d?: Date) => (d && !Number.isNaN(d.getTime()) ? d.getTime() : null);
// Vendor text, kept to a sane size.
const text = (s: unknown, max: number) => String(s ?? "").slice(0, max);

// The steps to keep for one item, oldest first. The newest carries the item's update text. A source that stamps
// no steps gives one per read, at the item's date and marked unstamped, so its story still builds up as it is read.
// ponytail: Oh Dear's newest step is the recovery but its text is the warning's; fix there if it matters.
function story(i: Item): [string, number, number, string, string, number][] {
  const id = text(i.id, 300);
  const stamped = i.steps.length > 0;
  const list = stamped ? i.steps.map((s) => [ms(s.at), text(s.phase, 100)] as const) : [[ms(i.date), text(i.phase, 100)] as const];
  const seen = new Map<number, number>(); // steps so far at each instant
  return list.flatMap(([at, phase], k) => {
    if (!at || at <= 0) return [];
    const n = seen.get(at) ?? 0;
    seen.set(at, n + 1);
    return [[id, at, n, phase, k === list.length - 1 ? text(i.update, 2000) : "", stamped ? 1 : 0]];
  });
}

type Stored = { id: string; link: string; title: string; kind: Past["kind"]; state: Past["state"]; phase: string; started_at: number; ended_at: number | null; updated_at: number; upcoming: number; updates: string };

export function d1(sql: Sql, now: () => number): Db & { history: History } {
  const batches = async (statements: Stmt[]) => {
    for (let i = 0; i < statements.length; i += CHUNK) await sql.batch(statements.slice(i, i + CHUNK));
  };
  return {
    rows: async () => (await sql.prepare("SELECT row FROM vendors").all<{ row: string }>()).results.map((r) => JSON.parse(r.row) as Row),
    save: (rows) => batches(rows.map((r) => sql.prepare(UPSERT_ROW).bind(r.id, JSON.stringify(r)))),
    record: (vendor, items: Item[]) => {
      const kept = items.filter((i) => ms(i.start) !== null); // no start time, no place in a history
      return batches([
        ...kept.map((i) => sql.prepare(UPSERT_INCIDENT).bind(vendor, text(i.id, 300), text(i.link, 500), text(i.title, 500), i.kind, i.state, text(i.phase, 100), ms(i.start), ms(i.end), i.upcoming ? 1 : 0, ms(i.date) ?? now())),
        sql.prepare(UPSERT_UPDATES).bind(vendor, JSON.stringify(kept.flatMap(story))),
        sql.prepare(CLOSE_UNLISTED).bind(now(), now(), vendor, JSON.stringify(items.map((i) => text(i.id, 300)))),
      ]);
    },
    history: async (vendor, since) => {
      const [rows, found] = await Promise.all([
        sql.prepare("SELECT row FROM vendors WHERE id = ?").bind(vendor).all<{ row: string }>(),
        sql.prepare(HISTORY).bind(vendor, since).all<Stored>(),
      ]);
      return {
        ...(rows.results[0] && { row: JSON.parse(rows.results[0].row) as Row }),
        incidents: found.results.map((r) => ({
          id: r.id, title: r.title, link: r.link, kind: r.kind, state: r.state, phase: r.phase,
          start: r.started_at, ...(r.ended_at != null && { end: r.ended_at }), at: r.updated_at, upcoming: r.upcoming === 1,
          updates: (JSON.parse(r.updates) as [number, number, string, string, number][]).map(([at, n, phase, body, stamped]) => ({ at, n, phase, body, stamped: stamped === 1 })),
        })),
      };
    },
  };
}

// ponytail: stored bare. Give the object httpMetadata (content type, cache time) when the bucket is served
// directly from a custom domain; today the worker sets those headers itself.
export const r2 = (bucket: R2Bucket): Files => ({ put: async (path, body) => void (await bucket.put(path, body)) });
