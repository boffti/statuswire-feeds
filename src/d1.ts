// The reader's database and file store on Cloudflare: D1 and R2. Only this file and worker.ts know
// which platform they run on; a container build swaps these two for Postgres and a folder.
import type { Item } from "../lib/parse.ts";
import type { HealthInput, LogRow } from "../lib/health.ts";
import type { Db, Files, History, Past, Row } from "../lib/reader.ts";
import { changes, type Open } from "../lib/alerts.ts";

// The slice of D1 this file uses, so a check can stand in for it without the platform.
export type Sql = {
  prepare(query: string): Stmt;
  batch(statements: Stmt[]): Promise<unknown>;
};
export type Stmt = { bind(...values: unknown[]): Stmt; all<T>(): Promise<{ results: T[] }> };

const UPSERT_ROW = "INSERT INTO vendors (id, row) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET row = excluded.row";
// The state log: a row for each vendor whose state now differs from its last logged one, so it writes only on a
// change, and running it twice writes nothing. "Could not read" counts from the first failed read, as the published
// snapshot does; `fails` only paces retries, so it is not logged. `at` is when the change was stored: it happened
// since the vendor's previous read. Comparing every vendor, not just the saved ones, means a change stored by
// anything else (an older build, a batch that failed half way) is caught at the next save.
// ponytail: about 750 rows read per save (every vendor and its last log row); compare only the saved ids if reads ever matter.
const LOG = `INSERT INTO vendor_log (vendor, at, state, reason)
SELECT id, ?, state, reason FROM (SELECT id, CASE WHEN json_extract(row, '$.unread') IS NOT NULL THEN 'unread' ELSE json_extract(row, '$.state') END AS state,
  substr(json_extract(row, '$.unread'), 1, 200) AS reason FROM vendors) v
WHERE json_array(v.state, v.reason) IS NOT (SELECT json_array(l.state, l.reason) FROM vendor_log l WHERE l.vendor = v.id ORDER BY l.at DESC, l.seq DESC LIMIT 1)`;
// The WHERE keeps an unchanged incident from being written again: a vendor's whole list is passed in
// whenever any one entry changes.
// `updated_at` (published as `at`) moves only when a published column changes: the stored-only ones (STORED) are
// filled in on rows written before they existed without moving them. `end_inferred` is always 0 here: an incident
// the source lists has, if any, the source's own end.
const COLUMNS = ["link", "title", "kind", "state", "phase", "started_at", "ended_at", "upcoming"];
const STORED = ["impact", "parts", "end_inferred"];
const differs = (cols: string[]) => cols.map((c) => `${c} IS NOT excluded.${c}`).join(" OR ");
const UPSERT_INCIDENT = `INSERT INTO incidents (vendor, id, ${[...COLUMNS, ...STORED].join(", ")}, updated_at) VALUES (?, ?, ${[...COLUMNS, ...STORED].map(() => "?").join(", ")}, ?)
ON CONFLICT (vendor, id) DO UPDATE SET ${[...COLUMNS, ...STORED].map((c) => `${c} = excluded.${c}`).join(", ")},
  updated_at = CASE WHEN ${differs(COLUMNS)} THEN excluded.updated_at ELSE updated_at END
WHERE ${differs([...COLUMNS, ...STORED])}`;
// Some sources list only what is open (Statuspage's summary), so the only sign an incident ended is that
// it is gone. The ids travel as one JSON value, which keeps the statement inside D1's 100-value limit.
// ponytail: a read that parses but comes back short closes entries that are still open; the next full read
// reopens them. Require two reads in a row before closing if that ever shows up in the history.
// A planned window that drops off the page (cancelled, or a source that marked it finished but still planned)
// is closed too, so nothing stays "upcoming" forever. An end it already had is kept; an end set here is marked
// `end_inferred`, so statistics can leave it out (SET reads the row as it was, so ended_at here is the old one).
// It also marks rows an older build closed this way after migration 0003 ran (its backfill rule, on rows already
// closed), touching nothing else on them, so a deploy that lags the migration heals at the vendor's next record.
const CLOSE_UNLISTED = `UPDATE incidents SET state = 'ok', upcoming = 0, phase = 'No longer listed', ended_at = COALESCE(ended_at, ?),
  updated_at = CASE WHEN state = 'ok' AND upcoming = 0 THEN updated_at ELSE ? END,
  end_inferred = CASE WHEN ended_at IS NULL OR (state = 'ok' AND upcoming = 0) THEN 1 ELSE end_inferred END
WHERE vendor = ? AND ((state != 'ok' OR upcoming = 1) AND id NOT IN (SELECT value FROM json_each(?))
  OR state = 'ok' AND upcoming = 0 AND phase = 'No longer listed' AND ended_at = updated_at AND end_inferred = 0)`;
// Every step of one listed incident, as one JSON value: [incident, at, n, phase, body, stamped, step_text]. `n` tells
// apart steps stamped the same minute. `body` is what the detail publishes: the newest update's text, which a step
// seen again keeps. `step_text` is each step's own text where the source gives it (null where not), kept unpublished;
// a later read without it keeps the one stored. One statement per incident: with every step's text, one vendor's
// whole list could pass D1's 2 MB limit on a single value. ponytail: one incident with ~900 full-length steps still
// would; split its steps across statements then.
const UPSERT_UPDATES = `INSERT INTO incident_updates (vendor, incident, at, n, phase, body, stamped, step_text)
SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), json_extract(value, '$[4]'), json_extract(value, '$[5]'), json_extract(value, '$[6]') FROM json_each(?) WHERE true
ON CONFLICT (vendor, incident, at, n) DO UPDATE SET phase = excluded.phase, body = CASE WHEN excluded.body != '' THEN excluded.body ELSE body END, stamped = excluded.stamped,
  step_text = COALESCE(excluded.step_text, step_text)
WHERE phase IS NOT excluded.phase OR stamped IS NOT excluded.stamped OR (excluded.body != '' AND body IS NOT excluded.body)
  OR (excluded.step_text IS NOT NULL AND step_text IS NOT excluded.step_text)`;
// A vendor's recent history: anything still open (planned windows not yet begun are open), and whatever
// finished, or is dated, since the cutoff. ponytail: capped at 200 incidents; page it if a vendor ever has more in a month.
const PAST = `SELECT vendor, id, link, title, kind, state, phase, started_at, ended_at, updated_at, upcoming,
  (SELECT json_group_array(json_array(at, n, phase, body, stamped)) FROM incident_updates u WHERE u.vendor = i.vendor AND u.incident = i.id) AS updates
FROM incidents i`;
const HISTORY = `${PAST} WHERE vendor = ? AND (state != 'ok' OR COALESCE(ended_at, updated_at) >= ?)
ORDER BY updated_at DESC LIMIT 200`;
// The same for several vendors at once (src/ask.ts): what is open, and what ended since the cutoff. No LIMIT: one that
// cut a vendor off would read as "nothing reported". The caller keeps the cutoff to a week or less.
const RECENT = `${PAST} WHERE vendor IN (SELECT value FROM json_each(?)) AND (state != 'ok' OR COALESCE(ended_at, updated_at) >= ?)`;
// Alerts (lib/alerts.ts, `changes`): the vendor's open incidents as stored before this read, and the events found by
// comparing them with what it lists now, written as one statement. The unique key (vendor, incident, kind, phase)
// makes a retried read or an owed history write each event once.
const OPEN = "SELECT id, phase, title, link, started_at FROM incidents WHERE vendor = ? AND kind = 'incident' AND state != 'ok' AND upcoming = 0";
const EVENTS = `INSERT OR IGNORE INTO alert_events (vendor, incident, kind, phase, title, link, text, started_at, ended_at, at)
SELECT ?, json_extract(value, '$.incident'), json_extract(value, '$.kind'), json_extract(value, '$.phase'), json_extract(value, '$.title'),
  json_extract(value, '$.link'), json_extract(value, '$.text'), json_extract(value, '$.start'), json_extract(value, '$.end'), ? FROM json_each(?)`;
const CHUNK = 50; // statements per batch; a batch is one transaction and counts as one query
// A pass started before the last one finished would save and publish what it read, and if it finished last, put back
// what the newer pass had replaced. So a pass first takes the lock, in one statement: the database runs statements
// one at a time, so of two passes one gets it, and the other does nothing. The lock lapses LOCK_MS after it was
// taken whether or not its holder let go. 15 minutes is the longest Cloudflare lets a scheduled run go on, so a pass
// is always over when its lock lapses. (One pass is at most 250 reads, 6 at a time, 8 seconds each: under 6 minutes
// of reading.) ponytail: a pass killed outright (over its CPU time, say) never lets go, so it holds the next passes
// off for up to 15 minutes; shorten this towards the reading bound if the logs ever show that.
export const LOCK_MS = 15 * 60_000;
const TAKE = `INSERT INTO pass_lock (name, holder, expires) VALUES ('pass', ?, ?)
ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, expires = excluded.expires WHERE pass_lock.expires <= ?`;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Runs `pass` unless another pass holds the lock; then it returns undefined and runs nothing.
export async function alone<T>(sql: Sql, now: () => number, pass: () => Promise<T>): Promise<T | undefined> {
  const me = crypto.randomUUID();
  const at = now();
  try {
    await sql.prepare(TAKE).bind(me, at + LOCK_MS, at).all();
    const [lock] = (await sql.prepare("SELECT holder FROM pass_lock WHERE name = 'pass'").all<{ holder: string }>()).results;
    if (lock?.holder !== me) return undefined;
  } catch (e) {
    // This build deployed before its migration: run unlocked, as builds before it did, rather than not at all.
    if (!message(e).includes("no such table: pass_lock")) throw e;
    console.error("pass lock table missing (migration 0004 not applied): running unlocked");
    return pass();
  }
  try {
    return await pass();
  } finally {
    await sql.prepare("DELETE FROM pass_lock WHERE name = 'pass' AND holder = ?").bind(me).all().catch((e) => console.error(`pass lock not freed, it lapses on its own: ${message(e)}`));
  }
}

const ms = (d?: Date) => (d && !Number.isNaN(d.getTime()) ? d.getTime() : null);
// Vendor text, kept to a sane size.
const text = (s: unknown, max: number) => String(s ?? "").slice(0, max);
// The same, but absent stays absent (NULL), never "".
const maybe = (s: unknown, max: number) => (s == null ? null : text(s, max));
// Up to 20 component names, as JSON; NULL where the source names none.
const parts = (i: Item) => (i.parts ? JSON.stringify(i.parts.slice(0, 20).map((p) => text(p, 100))) : null);

// The steps to keep for one item, oldest first. The newest carries the item's update text. A source that stamps
// no steps gives one per read, at the item's date and marked unstamped, so its story still builds up as it is read.
// ponytail: Oh Dear's newest step is the recovery but its text is the warning's; fix there if it matters.
function story(i: Item): [string, number, number, string, string, number, string | null][] {
  const id = text(i.id, 300);
  const stamped = i.steps.length > 0;
  const list = stamped ? i.steps.map((s) => [ms(s.at), text(s.phase, 100), maybe(s.text, 2000)] as const) : [[ms(i.date), text(i.phase, 100), null] as const];
  const seen = new Map<number, number>(); // steps so far at each instant
  return list.flatMap(([at, phase, own], k) => {
    if (!at || at <= 0) return [];
    const n = seen.get(at) ?? 0;
    seen.set(at, n + 1);
    return [[id, at, n, phase, k === list.length - 1 ? text(i.update, 2000) : "", stamped ? 1 : 0, own]];
  });
}

// For /v1/health.json (lib/health.ts): the state log over a window, and the few rows around it. SQLite keeps the other
// columns of the row that gave MAX(at), so each GROUP BY returns that row. ponytail: these scan vendor_log's recent
// rows on each request (a few thousand at most, since it logs only changes); keep a table of totals if it ever grows.
const LOG_WINDOW = "SELECT vendor, at, state FROM vendor_log WHERE at >= ?";
const LOG_BEFORE = "SELECT vendor, state, MAX(at) AS at FROM vendor_log WHERE at < ? GROUP BY vendor";
const LAST_FAIL = "SELECT vendor, state, reason, MAX(at) AS at FROM vendor_log WHERE state = 'unread' GROUP BY vendor";
const FAILING_SINCE = `SELECT vendor, state, MIN(at) AS at FROM vendor_log l WHERE state = 'unread'
  AND at > COALESCE((SELECT MAX(at) FROM vendor_log g WHERE g.vendor = l.vendor AND g.state != 'unread'), -1) GROUP BY vendor`;

type Stored = { vendor: string; id: string; link: string; title: string; kind: Past["kind"]; state: Past["state"]; phase: string; started_at: number; ended_at: number | null; updated_at: number; upcoming: number; updates: string };

const past = (r: Stored): Past => ({
  id: r.id, title: r.title, link: r.link, kind: r.kind, state: r.state, phase: r.phase,
  start: r.started_at, ...(r.ended_at != null && { end: r.ended_at }), at: r.updated_at, upcoming: r.upcoming === 1,
  updates: (JSON.parse(r.updates) as [number, number, string, string, number][]).map(([at, n, phase, body, stamped]) => ({ at, n, phase, body, stamped: stamped === 1 })),
});

// `alerts`: also record alert events (only when the copy has ALERTS_KEY, so a copy without alerts stores none).
export function d1(sql: Sql, now: () => number, alerts = false): Db & { history: History; recent(vendors: string[], since: number): Promise<Map<string, Past[]>>; healthLog(from: number): Promise<Pick<HealthInput, "window" | "before" | "lastFail" | "failingSince">> } {
  const batches = async (statements: Stmt[]) => {
    for (let i = 0; i < statements.length; i += CHUNK) await sql.batch(statements.slice(i, i + CHUNK));
  };
  return {
    rows: async () => (await sql.prepare("SELECT row FROM vendors").all<{ row: string }>()).results.map((r) => JSON.parse(r.row) as Row),
    save: async (rows) => {
      await batches(rows.map((r) => sql.prepare(UPSERT_ROW).bind(r.id, JSON.stringify(r))));
      // Apart from the rows, so a log that fails costs only the log: the next save logs whatever still differs.
      await sql.batch([sql.prepare(LOG).bind(now())]).catch((e) => console.error(`vendor log was not written: ${e instanceof Error ? e.message : e}`));
    },
    record: async (vendor, items: Item[]) => {
      const kept = items.filter((i) => ms(i.start) !== null); // no start time, no place in a history
      const events = alerts ? changes((await sql.prepare(OPEN).bind(vendor).all<Open>()).results, items) : [];
      // The events go first, in the same batch (one transaction) as the incidents they were found against. A list
      // long enough to need a second batch can fail after the first committed: the events are then stored and the
      // incidents not, so the next read finds the same events again and the unique key ignores them. Never the
      // other way round, which would lose an alert.
      return batches([
        ...(events.length ? [sql.prepare(EVENTS).bind(vendor, now(), JSON.stringify(events))] : []),
        ...kept.map((i) => sql.prepare(UPSERT_INCIDENT).bind(vendor, text(i.id, 300), text(i.link, 500), text(i.title, 500), i.kind, i.state, text(i.phase, 100), ms(i.start), ms(i.end), i.upcoming ? 1 : 0, maybe(i.impact, 50), parts(i), 0, ms(i.date) ?? now())),
        ...kept.map(story).filter((s) => s.length).map((s) => sql.prepare(UPSERT_UPDATES).bind(vendor, JSON.stringify(s))),
        sql.prepare(CLOSE_UNLISTED).bind(now(), now(), vendor, JSON.stringify(items.map((i) => text(i.id, 300)))),
      ]);
    },
    healthLog: async (from: number) => {
      const [window, before, lastFail, failingSince] = await Promise.all([
        sql.prepare(LOG_WINDOW).bind(from).all<LogRow>(),
        sql.prepare(LOG_BEFORE).bind(from).all<LogRow>(),
        sql.prepare(LAST_FAIL).all<LogRow & { reason: string }>(),
        sql.prepare(FAILING_SINCE).all<LogRow>(),
      ]);
      return { window: window.results, before: before.results, lastFail: lastFail.results, failingSince: failingSince.results };
    },
    history: async (vendor, since) => {
      const [rows, found] = await Promise.all([
        sql.prepare("SELECT row FROM vendors WHERE id = ?").bind(vendor).all<{ row: string }>(),
        sql.prepare(HISTORY).bind(vendor, since).all<Stored>(),
      ]);
      return {
        ...(rows.results[0] && { row: JSON.parse(rows.results[0].row) as Row }),
        incidents: found.results.map(past),
      };
    },
    recent: async (vendors, since) => {
      const { results } = await sql.prepare(RECENT).bind(JSON.stringify(vendors), since).all<Stored>();
      return new Map(vendors.map((v) => [v, results.filter((r) => r.vendor === v).map(past)]));
    },
  };
}

// ponytail: stored bare. Give the object httpMetadata (content type, cache time) when the bucket is served
// directly from a custom domain; today the worker sets those headers itself.
export const r2 = (bucket: R2Bucket): Files => ({ put: async (path, body) => void (await bucket.put(path, body)) });
