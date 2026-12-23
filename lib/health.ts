// How well each vendor's status page is being read: /v1/health.json. Built from what the reader already stores, the
// current rows and the state log (vendor_log), so it adds no reads of anyone's page. The log has a row each time a
// vendor's state changes, "could not read" included, not one per read: so "failing since" and "readable" are known
// to the minute of the read that changed them, and when a working vendor was last read is not stored at all (one
// with an open incident is read every minute and a quiet one every few minutes, while the reader runs, which `published`
// shows). No platform calls in here.
import type { Row } from "./reader.ts";

export const HEALTH = "v1/health.json";
export const HEALTH_DAYS = 7;
export const STALE_MS = 60 * 60_000; // failing this long, or never read: what is shown for it is old
const DAY = 86_400_000;

export type LogRow = { vendor: string; at: number; state: string };
export type Status = "working" | "failing" | "stale";
export type VendorHealth = {
  status: Status;
  never_read?: true; // no read of its page has ever worked
  reason?: string; // why the last read failed
  failing_since?: string; // when its reads started failing; the last good read was the one before
  last_failure?: { at: string; reason: string }; // the most recent failure, over or not
  readable?: number; // share of the time covered (`since` to now) its page could be read, 0 to 1
  since?: string; // start of that time: 7 days ago, or when the log first saw it if later
};
export type Health = { v: 1; at: string; days: number; published?: string; totals: Record<Status, number>; vendors: Record<string, VendorHealth> };

export type HealthInput = {
  now: number;
  ids: string[]; // the catalogue, in its order
  rows: Row[];
  window: LogRow[]; // every log row of the last HEALTH_DAYS, any order
  before: LogRow[]; // each vendor's last log row before that, if any
  lastFail: (LogRow & { reason: string })[]; // each vendor's newest "could not read" row
  failingSince: LogRow[]; // each vendor's first "could not read" row after its last readable one
  published?: string; // when the reader last published /v1/current.json
};

const iso = (ms: number) => new Date(ms).toISOString();
const by = <T extends { vendor: string }>(list: T[]) => new Map(list.map((r) => [r.vendor, r]));

// Share of [from, now] the vendor was readable, walking its log. Undefined when the log has nothing on it.
function readable(start: LogRow | undefined, rows: LogRow[], from: number, now: number): { readable: number; since: number } | undefined {
  const steps = [...(start ? [{ ...start, at: from }] : []), ...rows.toSorted((a, b) => a.at - b.at)];
  if (!steps.length) return undefined;
  const since = steps[0].at;
  if (now <= since) return undefined;
  let ok = 0;
  steps.forEach((s, i) => {
    if (s.state !== "unread") ok += (steps[i + 1]?.at ?? now) - s.at;
  });
  return { readable: Math.round((ok / (now - since)) * 1000) / 1000, since };
}

export function health({ now, ids, rows, window, before, lastFail, failingSince, published }: HealthInput): Health {
  const from = now - HEALTH_DAYS * DAY;
  const row = new Map(rows.map((r) => [r.id, r]));
  const start = by(before);
  const fail = by(lastFail);
  const since = by(failingSince);
  const logs = new Map<string, LogRow[]>();
  for (const r of window) logs.set(r.vendor, [...(logs.get(r.vendor) ?? []), r]);
  const totals: Record<Status, number> = { working: 0, failing: 0, stale: 0 };
  const vendors: Record<string, VendorHealth> = {};
  for (const id of ids) {
    const r = row.get(id);
    const never = !r || r.blind;
    const down = since.get(id)?.at;
    const reason = r?.unread ?? (never ? "The reader has not read this vendor yet" : undefined);
    const status: Status = never || (r.unread && down !== undefined && now - down >= STALE_MS) ? "stale" : r.unread ? "failing" : "working";
    const last = fail.get(id);
    const share = readable(start.get(id), logs.get(id) ?? [], from, now);
    totals[status]++;
    vendors[id] = {
      status,
      ...(never && { never_read: true as const }),
      ...(reason && { reason }),
      ...(r?.unread && down !== undefined && { failing_since: iso(down) }),
      ...(last && { last_failure: { at: iso(last.at), reason: last.reason } }),
      ...(share && { readable: share.readable, since: iso(share.since) }),
    };
  }
  return { v: 1, at: iso(now), days: HEALTH_DAYS, ...(published && { published }), totals, vendors };
}
