// What the statuswire command (cli/) asks: POST /v1/check, "what do these services report right now?", and
// POST /v1/why, "which of them had an incident since then?". docs/api.md has the shapes. Both take a small JSON body, so
// the services someone uses are never in an address or a request log, and neither answer is kept at the edge. The
// answers are data only: the command does the wording.
import { originValidationResponse } from "@modelcontextprotocol/server";
import { UNLISTED } from "../lib/alerts.ts";
import { POPULAR } from "../lib/feeds.ts";
import { type Current, cut, link, named, status } from "../lib/mcp.ts";
import { detail, type Past, SNAPSHOT } from "../lib/reader.ts";
import { suggest } from "../lib/suggest.ts";
import { known } from "../lib/your-app.ts";
import { capped } from "./body.ts";
import { countRun, type Run } from "./counts.ts";
import { d1 } from "./d1.ts";
import { limitKey } from "./ip.ts";

const MAX_BODY = 16 * 1024;
const MAX_SERVICES = 50;
const MAX_NAME = 80;
const MAX_MINUTES = 7 * 24 * 60;
const MAX_INCIDENTS = 10; // per service, newest first
// ponytail: only the first five unknown names get suggestions, since each is compared with the whole catalogue.
const MAX_SUGGESTED = 5;

const HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "strict-transport-security": "max-age=31536000",
};
const answer = (status: number, body: unknown, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { ...HEADERS, ...extra } });
const no = (status: number, error: string, extra?: Record<string, string>) => answer(status, { error }, extra);

// The incidents that touched the time from `from` to `now`. `detail` has put right the start of a source that gives one
// time per read; where it was read only once, start and end are the same and the incident is that one point in time.
export function since(past: Past[], from: number, now: number) {
  return detail("", undefined, past, now).incidents.flatMap((i) => {
    if (i.upcoming || i.kind === "notice") return []; // announced and not begun, or only an announcement
    const kind = i.state === "incident" || i.kind === "incident" ? "incident" : "maintenance";
    // Still open: no end, whatever the source says (it can give a window's planned end), unless that end has passed.
    let end = i.end && (i.state === "ok" || Date.parse(i.end) <= now) ? Date.parse(i.end) : i.state === "ok" ? Date.parse(i.at) : undefined;
    // A write-up posted days later moves the end some sources give. The incident ended at the "Resolved" before it.
    const over = i.updates.slice(i.updates.findLastIndex((u) => !/^(resolved|completed|postmortem)$/i.test(u.phase)) + 1).find((u) => /^(resolved|completed)$/i.test(u.phase));
    if (i.state === "ok" && over) end = Math.min(end!, Date.parse(over.at));
    // Gone from the page before its planned end: it ended when the reader saw that. Gone before its start: it never began.
    // By the stored times, since `detail` can take the day a window was announced for its start.
    const own = past.find((p) => p.id === i.id)!;
    if (i.phase === UNLISTED) {
      if (kind === "maintenance" && own.at < own.start) return [];
      end = Math.min(end!, own.at);
    }
    const start = Math.min(Date.parse(i.start), end ?? now);
    // An incident that is open is happening, even if its page's clock is a little ahead of this one.
    if ((i.state !== "incident" && Date.parse(i.start) > now) || (end !== undefined && end < from)) return [];
    return [{ title: cut(i.title, 200)!, kind, phase: cut(i.phase, 60)!, start: new Date(start).toISOString(), ...(end !== undefined && { end: new Date(end).toISOString() }), ...link(i.link) }];
  }).sort((a, b) => a.kind.localeCompare(b.kind) || b.start.localeCompare(a.start));
}

type Service = Omit<ReturnType<typeof status>, "reason"> & { reason?: string; open?: object[]; last_incident?: unknown };
type Env = { DB: D1Database; FILES: R2Bucket; LIMIT?: RateLimit; COUNT_LIMIT?: RateLimit; MCP_COUNT?: string };
export async function ask(request: Request, env: Env, url: URL, ctx?: ExecutionContext): Promise<Response> {
  const command: Run["command"] = url.pathname === "/v1/why" ? "why" : "check";
  if (request.method !== "POST") return no(405, "Send a POST with a JSON body", { allow: "POST" });
  // As for /mcp: a page on another site may not spend its visitors' share of the limit, or add to the counts.
  if (originValidationResponse(request, [url.hostname])) return no(403, "A page on another site may not call this address");
  const key = limitKey(request.headers.get("cf-connecting-ip"));
  if (env.LIMIT && !(await env.LIMIT.limit({ key })).success) return no(429, "Too many requests. Answers change twice a minute at most.", { "retry-after": "30" });

  const raw = await capped(request, MAX_BODY);
  if (!raw) return no(413, `The body must not exceed ${MAX_BODY} bytes`);
  let body: { services?: unknown; minutes?: unknown; ci?: unknown };
  try {
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return no(400, "The body is not JSON");
  }
  const { services, minutes = 60, ci = false } = body ?? {};
  if (!Array.isArray(services) || !services.length || services.length > MAX_SERVICES || !services.every((s) => typeof s === "string" && s.length > 0 && s.length <= MAX_NAME)) return no(400, `services must be a list of 1 to ${MAX_SERVICES} names, each at most ${MAX_NAME} characters`);
  if (!Number.isInteger(minutes) || (minutes as number) < 1 || (minutes as number) > MAX_MINUTES) return no(400, `minutes must be a whole number from 1 to ${MAX_MINUTES}`);
  if (typeof ci !== "boolean") return no(400, "ci must be true or false");
  const found = services.map(named);
  // Told by its place in the list, not echoed back.
  const unknown = found.flatMap((v, index) => (v ? [] : [index])).map((index, n) => ({ index, did_you_mean: n < MAX_SUGGESTED ? suggest(services[index], POPULAR, 3) : [] }));
  if (unknown.length) return answer(400, { error: "Not every service is in the catalogue", unknown });
  const vendors = [...new Set(found as NonNullable<(typeof found)[number]>[])];

  const now = Date.now(), from = now - (minutes as number) * 60_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  try {
    const file = await env.FILES.get(SNAPSHOT);
    if (!file) return no(503, "The reader has not published yet", { "retry-after": "60" });
    const snapshot = JSON.parse(await file.text()) as Current;
    const live = known(snapshot, now) ? snapshot : undefined; // too old to be "now": every service is unknown
    const recent = d1(env.DB, () => now).recent(vendors.map((v) => v.id), command === "why" ? from : now);
    // For `check` the history only adds when each open incident was last updated, so a failure there costs only that.
    const past = await (command === "why" ? recent : recent.catch((e) => (console.error(`ask: update times could not be read: ${e instanceof Error ? e.message : e}`), new Map<string, Past[]>())));
    const out = vendors.map((v) => {
      const { last_incident: _, ...s }: Service = status(v, live);
      if (!live) s.reason = `statuswire has read no status page since ${snapshot.at}`;
      const mine = past.get(v.id) ?? [];
      if (command === "why") {
        const all = since(mine, from, now);
        return { id: s.id, name: s.name, page: s.page, state: s.state, ...(s.reason && { reason: s.reason }), incidents: all.slice(0, MAX_INCIDENTS), ...(all.length > MAX_INCIDENTS && { incidents_left_out: all.length - MAX_INCIDENTS }) };
      }
      const stored = detail("", undefined, mine, now).incidents;
      const open = live?.vendors[v.id]?.open?.map((e, n) => {
        const at = stored.find((i) => i.state !== "ok" && i.title === e.title.slice(0, 500) && i.link === e.link.slice(0, 500))?.at;
        return { ...s.open![n], ...(at && { updated: at }) };
      });
      return { ...s, ...(open && { open }) };
    });
    const res = answer(200, { v: 1, at: iso(now), published: snapshot.at, ...(command === "why" && { from: iso(from) }), services: out });
    const { COUNT_LIMIT } = env; // without it nothing is counted, since nothing would bound the writes
    if (env.MCP_COUNT === "on" && ctx && COUNT_LIMIT) countRun(env.DB as never, (p) => ctx.waitUntil(p), { command, ci, country: request.cf?.country, services: vendors.map((v) => v.id) }, () => COUNT_LIMIT.limit({ key }));
    return res;
  } catch (e) {
    console.error(`ask: the status data could not be read: ${e instanceof Error ? e.message : e}`);
    return no(503, "The status data could not be read just now", { "retry-after": "60" });
  }
}
