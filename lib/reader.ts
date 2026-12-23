// The reader: checks every vendor's status and publishes one snapshot of who is up right now.
// No platform calls in here. Whatever runs it (a Cloudflare worker, a container, a laptop) supplies Env
// and calls cycle() once a minute.
import { ADAPTERS, type Via } from "./adapters.ts";
import { currentState, type Item, type Kind, type State } from "./parse.ts";

export type Vendor = { id: string; url: string; page?: string; via?: Via }; // `via` picks the adapter; a feed unless it says otherwise
export type Event = { title: string; link: string; kind: Kind; phase: string; at: string };
// What is known about one vendor. `unread` is why the last read failed; the rest is then the last good read.
export type Row = {
  id: string;
  state: State;
  unread?: string;
  fails?: number;
  open: Event[]; // happening now, newest first
  planned: Event[]; // announced, soonest first
  last?: Event; // most recent finished incident; `at` is when it ended
  etag?: string;
  modified?: string;
  owed?: true; // this read's incident history was not written; read in full again next pass
  blind?: true; // never read successfully: `state` is a placeholder, not something a page said
};

// The interfaces. Mail is the fourth; the reader sends none, so it arrives with alerts.
export type Db = {
  rows(): Promise<Row[]>;
  save(rows: Row[]): Promise<void>;
  // Incident history. `items` is everything the vendor lists right now, each with an id that is the same
  // on every read; an open entry that is no longer listed has ended.
  record(vendor: string, items: Item[]): Promise<void>;
};
export type Files = { put(path: string, body: string): Promise<void> };
export type Clock = { now(): number };
export type Env = { db: Db; files: Files; clock: Clock; fetch: typeof fetch };

export const SNAPSHOT = "v1/current.json";
const UA = "statuswire/0.1 (+status feed reader)";
const QUIET = 4; // minutes between reads of a vendor with nothing going on
const BEAT = 5; // minutes between snapshots when nothing changed, so readers can tell the reader is alive
const LANES = 6; // outgoing connections at once (the Cloudflare per-request limit)

const hash = (s: string) => [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
const calm = (r?: Row) => !!r && !r.unread && r.state === "ok"; // nothing open right now
const quiet = (r?: Row) => calm(r) && !r!.planned.length; // and nothing announced either

// Who to read this minute. Computed from the clock and the vendor's id, so nothing has to be stored to
// schedule: a calm vendor comes due every QUIET minutes, spread evenly (when more are due than fit, see dueList); anything open, never read or
// just failed comes up every minute. A vendor that keeps failing drops back to the calm pace.
export function due(v: Vendor, row: Row | undefined, minute: number): boolean {
  if (!row) return true;
  if (row.owed || (!calm(row) && (row.fails ?? 0) < 2)) return true;
  return minute % QUIET === hash(v.id) % QUIET;
}

// Most urgent first, so a cap on reads per cycle drops quiet ones, and different ones each time: the order within a
// rank is a circle whose starting point moves on every round by the golden ratio, so whoever is dropped now is not
// dropped again on their next turn. ponytail: that holds while under a third of the quiet ones due are dropped; raise
// `max` (and check LOCK_MS in src/d1.ts) before the catalogue grows past that.
export function dueList(vendors: Vendor[], rows: Map<string, Row>, minute: number): Vendor[] {
  const rank = (v: Vendor) => (!rows.get(v.id) ? 0 : calm(rows.get(v.id)) ? 2 : 1);
  const turn = (v: Vendor) => Math.imul(hash(v.id) - Math.floor(minute / QUIET), 0x9e3779b1) >>> 0;
  return vendors.filter((v) => due(v, rows.get(v.id), minute)).sort((a, b) => rank(a) - rank(b) || turn(a) - turn(b));
}

const event = (i: Item, at: Date): Event => ({ title: i.title, link: i.link, kind: i.kind, phase: i.phase, at: at.toISOString() });

export function rowFrom(id: string, items: Item[]): Row {
  const now = items.filter((i) => !i.upcoming);
  const done = now.find((i) => i.state === "ok" && i.kind === "incident" && i.end);
  return {
    id,
    state: currentState({ title: "", items }),
    open: now.filter((i) => i.state !== "ok").slice(0, 5).map((i) => event(i, i.start)),
    planned: items.filter((i) => i.upcoming).sort((a, b) => a.start.getTime() - b.start.getTime()).slice(0, 5).map((i) => event(i, i.start)),
    ...(done && { last: event(done, done.end!) }),
  };
}

// History is keyed by an item's id, so every item needs one of its own. Where the source gives none, or
// gives several items the same one (a page whose entries all link to the page itself), the start time
// tells them apart. That time can move, so such an entry can be stored twice; a source with real ids cannot.
export function named(items: Item[]): Item[] {
  const seen = new Map<string, number>();
  for (const i of items) seen.set(i.id, (seen.get(i.id) ?? 0) + 1);
  const at = (d: Date) => (Number.isNaN(d.getTime()) ? "" : d.toISOString());
  return items.map((i) => (i.id && seen.get(i.id) === 1 ? i : { ...i, id: `${i.id || i.link}#${at(i.start) || at(i.date)}` }));
}

// Read one vendor. Returns the new row when anything about it changed, and the items when it was read in full.
async function check(env: Env, v: Vendor, row?: Row): Promise<{ row: Row; items?: Item[] } | undefined> {
  const adapter = ADAPTERS[v.via ?? "feed"];
  try {
    // "Not modified" is only safe to accept while nothing is open or planned: those change with the clock, not the feed.
    const cond = quiet(row) ? { ...(row!.etag && { "if-none-match": row!.etag }), ...(row!.modified && { "if-modified-since": row!.modified }) } : {};
    const res = await env.fetch(v.url, {
      headers: { "user-agent": UA, accept: adapter.accept, ...cond },
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 304) return;
    if (!res.ok) throw new Error(`The status page answered ${res.status}`);
    // ponytail: no size cap while reading; the catalogue is ours. Cap the stream before reading feeds people paste in.
    const items = named(adapter.read(await res.text(), v.page));
    const next: Row = { ...rowFrom(v.id, items), etag: res.headers.get("etag") ?? undefined, modified: res.headers.get("last-modified") ?? undefined };
    return JSON.stringify(next) === JSON.stringify(row) ? undefined : { row: next, items };
  } catch (e) {
    // Never green when blind: keep what was last known, but say it could not be read.
    // An error with no message still gives a reason: an empty one would read as "fine" everywhere it is tested.
    const unread = (e instanceof Error && e.name === "TimeoutError" ? "The status page did not answer in time" : e instanceof Error ? e.message : String(e)) || "The status page could not be read";
    const fails = Math.min((row?.fails ?? 0) + 1, 2);
    if (row?.unread === unread && row.fails === fails) return;
    return { row: { ...(row ?? { id: v.id, state: "ok", open: [], planned: [], blind: true }), unread, fails } };
  }
}

// What the world sees of a row: no caching headers, no counters.
const view = ({ state, unread, open, planned, last }: Row) => ({ state, ...(unread && { unread }), ...(open.length && { open }), ...(planned.length && { planned }), ...(last && { last }) });

export function snapshot(vendors: Vendor[], rows: Map<string, Row>, now: number) {
  // A vendor with no row has never been read; leaving it out says "unknown", which is the truth.
  return { v: 1, at: new Date(now).toISOString(), vendors: Object.fromEntries(vendors.flatMap((v) => (rows.has(v.id) ? [[v.id, view(rows.get(v.id)!)]] : []))) };
}

// One incident as history keeps it. Times are ms since 1970; `at` is its latest update as last stored. `updates`
// are the steps seen across every read, in any order: `n` orders steps stamped the same instant, `body` is known
// only for steps that were newest when read, and `stamped` is false where the source gave no time of its own.
export type Past = {
  id: string; title: string; link: string; kind: Kind; state: State; phase: string;
  start: number; end?: number; at: number; upcoming: boolean;
  updates: { at: number; n: number; phase: string; body: string; stamped: boolean }[];
};
// What a storage supplies to serve one vendor's detail: its row (if ever read) and its incidents since `since`.
export type History = (vendor: string, since: number) => Promise<{ row?: Row; incidents: Past[] }>;
export const DETAIL_DAYS = 30;

// One vendor's detail: its state and about a month of incidents, each with every update, oldest first.
// Close to the dashboard's Feed: an incident is an Item with `date` = `at`, `update` = the last update's text
// and `steps` = `updates`. ponytail: no `parts`; components are stored (incidents.parts), not published.
export function detail(id: string, row: Row | undefined, past: Past[], now: number) {
  const iso = (ms: number) => new Date(ms).toISOString();
  const incidents = past.map((p) => {
    const updates = p.updates.toSorted((a, b) => a.at - b.at || a.n - b.n);
    // A source with no stamps of its own gives its item's date as the start, which moves on with every update;
    // the first update the reader saw is earlier. A stamped start (a planned window, say) is left alone.
    const start = Math.min(p.start, ...updates.filter((u) => !u.stamped).map((u) => u.at));
    const at = Math.max(p.at, ...updates.map((u) => u.at)); // never older than its newest update
    const upcoming = p.upcoming && !(p.end != null && p.end <= now); // an end in the past is not "announced, not begun"
    return {
      id: p.id, title: p.title, link: p.link, kind: p.kind, state: p.state, phase: p.phase,
      start: iso(start), ...(p.end != null && { end: iso(p.end) }), ...(upcoming && { upcoming: true }), at: iso(at),
      updates: updates.map((u) => ({ at: iso(u.at), phase: u.phase, ...(u.body && { text: u.body }), ...(!u.stamped && { unstamped: true }) })),
    };
  });
  return {
    v: 1,
    at: iso(now),
    id,
    // Never read successfully: no state at all, rather than a guessed "ok". A failed last read says why.
    ...(row && !row.blind && { state: row.state }),
    ...(row?.unread || !row ? { unread: row?.unread ?? "The reader has not read this vendor yet" } : {}),
    incidents: incidents.toSorted((a, b) => b.at.localeCompare(a.at)),
  };
}

// One pass. Reads who is due, stores only rows that changed, and publishes the snapshot only when what
// the world sees changed (or on the BEAT). A quiet cycle writes nothing.
export async function cycle(env: Env, vendors: Vendor[], max = 250) {
  const now = env.clock.now();
  const minute = Math.floor(now / 60_000);
  const rows = new Map((await env.db.rows()).map((r) => [r.id, r]));
  const queue = dueList(vendors, rows, minute).slice(0, max);
  const read = queue.length;
  const changed: Row[] = [];
  let published = false;
  await Promise.all(
    Array.from({ length: LANES }, async () => {
      for (let v = queue.shift(); v; v = queue.shift()) {
        const before = rows.get(v.id);
        const next = await check(env, v, before);
        if (!next) continue;
        published ||= !before || JSON.stringify(view(before)) !== JSON.stringify(view(next.row));
        rows.set(v.id, next.row);
        try {
          if (next.items) await env.db.record(v.id, next.items);
          changed.push(next.row);
        } catch (e) {
          // One vendor's history failing must not cost the rest of the pass. The row is saved as read, so every
          // later snapshot agrees with this one, but marked as owing history and without its caching headers:
          // the next pass reads it in full and writes the history again.
          // ponytail: retried every minute for as long as it fails; back off if one vendor's history ever sticks.
          const owed: Row = { ...next.row, etag: undefined, modified: undefined, owed: true };
          rows.set(v.id, owed);
          changed.push(owed);
          console.error(`history for ${v.id} was not written: ${e instanceof Error ? e.message : e}`);
        }
      }
    }),
  );
  // Publish before saving. If publishing fails, nothing was saved, so each change is found and published
  // again the next time its vendor is read (in a round or two, see dueList); saving first would leave a stale snapshot
  // that no later pass knew to replace.
  published ||= minute % BEAT === 0;
  if (published) await env.files.put(SNAPSHOT, JSON.stringify(snapshot(vendors, rows, now)));
  if (changed.length) await env.db.save(changed);
  return { read, changed: changed.length, published };
}
