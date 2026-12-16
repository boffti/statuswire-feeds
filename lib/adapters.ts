// Adapters: one per way a vendor publishes its status. Each is a pure function, the vendor's raw answer in
// and events in the common shape out. It makes no requests of its own, so the same code runs in the reader,
// in a browser and in a check against a saved sample.
import { type Feed, type Item, parseFeed, plain, readFeed, type State } from "./parse.ts";

export type Via = "feed" | "statuspage" | "betterstack" | "posthog" | "ohdear" | "google" | "slack" | "heroku";
// `page` is the vendor's public status page, for formats that give no link of their own.
export type Adapter = { accept: string; read(body: string, page?: string): Item[] };

// Statuspage's /api/v2/summary.json: what is open and what is planned, with exact times and no guessing
// from words. It carries no finished incidents, so a vendor read this way has no history yet.
// ponytail: read /api/v2/incidents.json as well (hourly is plenty) when the database wants the past.
// The same shape turns up elsewhere and is read here too: /api/v2/incidents.json (the past as well as the
// present, used where a page has no summary list, as on incident.io), xAI's incidents file, and Webex's
// index file, which says start_at and end_at where Statuspage says scheduled_for.
type Update = { status?: string; body?: string; display_at?: string; created_at?: string };
type Entry = {
  id?: string; name?: string; status?: string; shortlink?: string;
  created_at?: string; updated_at?: string; started_at?: string; scheduled_for?: string; resolved_at?: string;
  start_at?: string; end_at?: string;
  incident_updates?: Update[];
};
const words = (s = "") => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()); // "in_progress" -> "In progress"
const when = (...s: (string | undefined)[]) => new Date(s.find(Boolean) ?? 0);

export function statuspageItems(body: string, page = ""): Item[] {
  const j = JSON.parse(body) as { page?: { url?: string }; incidents?: Entry[]; scheduled_maintenances?: Entry[] };
  if (!j || typeof j !== "object" || !(j.page || Array.isArray(j.incidents))) throw new Error("Not a Statuspage summary");
  const home = (j.page?.url ?? "").replace(/\/+$/, ""); // pages served by other hosts in this format leave out the short link
  const entry = (kind: "incident" | "maintenance") => (e: Entry): Item => {
    const updates = Array.isArray(e.incident_updates) ? e.incident_updates : []; // newest first
    const done = /^(resolved|completed|postmortem)$/.test(e.status ?? "");
    const upcoming = kind === "maintenance" && e.status === "scheduled";
    const state: State = done ? "ok" : kind;
    const text = (updates[0]?.body ?? "").replace(/\s+/g, " ").trim();
    return {
      id: e.id ?? "",
      title: e.name ?? "",
      link: e.shortlink ?? (home && e.id ? `${home}/incidents/${e.id}` : home || page),
      date: when(e.updated_at, e.created_at),
      summary: text.slice(0, 2000),
      update: text.slice(0, 2000),
      phase: words(e.status),
      state,
      kind,
      upcoming,
      start: when(kind === "maintenance" ? e.scheduled_for : e.started_at, e.start_at, e.created_at),
      ...(done && { end: when(e.resolved_at, e.end_at, e.updated_at) }),
      steps: updates.map((u) => ({ at: when(u.display_at, u.created_at), phase: words(u.status) })).reverse(),
    };
  };
  const list = (x: unknown) => (Array.isArray(x) ? (x as Entry[]) : []);
  return [...list(j.incidents).map(entry("incident")), ...list(j.scheduled_maintenances).map(entry("maintenance"))]
    .sort((a, b) => b.date.getTime() - a.date.getTime())
    .slice(0, KEEP);
}
const KEEP = 60; // newest items kept per vendor; history files run to hundreds

// Better Stack's /index.json: every report on the page, finished or not, with its updates and exact times.
type Bs = { id?: string; type?: string; attributes?: Record<string, unknown>; relationships?: { status_updates?: { data?: { id?: string }[] } } };
export function betterstackItems(body: string): Item[] {
  const j = JSON.parse(body) as { data?: { attributes?: { custom_domain?: string; subdomain?: string } }; included?: Bs[] };
  if (!j?.data?.attributes || !Array.isArray(j.included)) throw new Error("Not a Better Stack status page");
  const a = j.data.attributes;
  const home = a.custom_domain ? `https://${a.custom_domain}` : a.subdomain ? `https://${a.subdomain}.betteruptime.com` : "";
  const str = (x: unknown) => (typeof x === "string" ? x : undefined);
  const updates = new Map(j.included.filter((x) => x.type === "status_update").map((x) => [x.id, x.attributes ?? {}]));
  const now = Date.now();
  return j.included
    .filter((x) => x.type === "status_report")
    .map((r): Item => {
      const at = r.attributes ?? {};
      const kind = at.report_type === "maintenance" ? "maintenance" : "incident";
      const ups = (r.relationships?.status_updates?.data ?? [])
        .flatMap((u) => (updates.has(u.id) ? [updates.get(u.id)!] : []))
        .map((u) => ({ at: when(str(u.published_at)), text: (str(u.message) ?? "").replace(/\s+/g, " ").trim() }))
        .sort((x, y) => x.at.getTime() - y.at.getTime()); // oldest first
      const start = when(str(at.starts_at), ups[0]?.at.toISOString());
      const ends = str(at.ends_at) ? new Date(str(at.ends_at)!) : undefined;
      // Finished when the page says so, or when a maintenance window's end has passed. Any other word means still open.
      const done = at.aggregate_state === "resolved" || (kind === "maintenance" && !!ends && ends.getTime() <= now);
      const upcoming = !done && start.getTime() > now;
      const last = ups.at(-1);
      const phase = done ? (kind === "maintenance" ? "Completed" : "Resolved") : upcoming ? "Scheduled" : kind === "maintenance" ? "In progress" : words(str(at.aggregate_state));
      return {
        id: r.id ?? "",
        title: str(at.title) ?? "",
        link: home && r.id ? `${home}/incident/${r.id}` : home,
        date: upcoming ? start : (last?.at ?? start),
        summary: (last?.text ?? "").slice(0, 2000),
        update: (last?.text ?? "").slice(0, 2000),
        phase,
        state: done ? "ok" : kind,
        kind,
        upcoming,
        start,
        ...(done && { end: ends ?? last?.at ?? start }),
        steps: ups.map((u) => ({ at: u.at, phase: "" })),
      };
    })
    .sort((x, y) => y.date.getTime() - x.date.getTime())
    .slice(0, 60);
}

const newest = (items: Item[]) => items.sort((a, b) => b.date.getTime() - a.date.getTime()).slice(0, KEEP);
const cut = (s: string) => s.slice(0, 2000);
const arr = <T,>(x: unknown) => (Array.isArray(x) ? (x as T[]) : []);

// PostHog's /api/status (an incident.io page): what is active and what happened recently, with every update.
type Ph = {
  id?: string; name?: string; status?: string; published_at?: string;
  affected_components?: { start_at?: string; end_at?: string }[];
  updates?: { published_at?: string; status?: string; message_html?: string }[];
};
export function posthogItems(body: string, page = ""): Item[] {
  const j = JSON.parse(body) as Record<string, unknown>;
  if (!j || !("overall_status" in j) || !Array.isArray(j.active_incidents)) throw new Error("Not a PostHog status file");
  const seen = new Set<string>();
  const entry = (kind: "incident" | "maintenance") => (e: Ph): Item[] => {
    if (seen.has(e.id ?? "")) return []; // an active entry can also sit in the recent list
    seen.add(e.id ?? "");
    const ups = arr<NonNullable<Ph["updates"]>[number]>(e.updates)
      .map((u) => ({ at: when(u.published_at), phase: words(u.status).replace(/^Maintenance /, "").replace(/^./, (c) => c.toUpperCase()), text: plain(u.message_html ?? "") }))
      .sort((a, b) => a.at.getTime() - b.at.getTime());
    const done = /resolved|complete/.test(e.status ?? "");
    const times = (k: "start_at" | "end_at") => arr<{ start_at?: string; end_at?: string }>(e.affected_components).flatMap((c) => (c[k] ? [Date.parse(c[k]!)] : []));
    const start = times("start_at").length ? new Date(Math.min(...times("start_at"))) : when(e.published_at);
    const last = ups.at(-1);
    const upcoming = kind === "maintenance" && !done && start.getTime() > Date.now();
    return [{
      id: e.id ?? "",
      title: e.name ?? "",
      link: page,
      date: upcoming ? start : (last?.at ?? when(e.published_at)),
      summary: cut(last?.text ?? ""),
      update: cut(last?.text ?? ""),
      phase: last?.phase || words(e.status),
      state: done ? "ok" : kind,
      kind,
      upcoming,
      start,
      ...(done && { end: times("end_at").length ? new Date(Math.max(...times("end_at"))) : (last?.at ?? start) }),
      steps: ups.map(({ at, phase }) => ({ at, phase })),
    }];
  };
  return newest([
    ...[...arr<Ph>(j.active_incidents), ...arr<Ph>(j.recent_incidents)].flatMap(entry("incident")),
    ...[...arr<Ph>(j.active_maintenances), ...arr<Ph>(j.recent_maintenances)].flatMap(entry("maintenance")),
  ]);
}

// Oh Dear's /json: monitors that are up or down, and a flat log of updates. A recovery is not tied to the
// warning it answers.
// ponytail: any later "resolved" update closes every earlier warning. Match them by monitor name if two
// monitors ever fail at once and only one recovers.
type Od = { title?: string; text?: string; severity?: string; time?: number };
export function ohdearItems(body: string, page = ""): Item[] {
  const j = JSON.parse(body) as { summarizedStatus?: string; monitors?: Record<string, { label?: string; status?: string }[]>; updatesPerDay?: Record<string, Od[] | Record<string, Od>> };
  if (!j || typeof j.summarizedStatus !== "string" || !j.updatesPerDay) throw new Error("Not an Oh Dear status file");
  const log = Object.values(j.updatesPerDay).flatMap((d) => (Array.isArray(d) ? d : Object.values(d))).sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
  const at = (u: Od) => new Date((u.time ?? 0) * 1000);
  const now = Date.now();
  const items = log.flatMap((u, i): Item[] => {
    if (u.severity === "resolved") return []; // it closes the entries before it
    const text = cut(plain(u.text ?? ""));
    const base = { id: String(u.time ?? ""), title: u.title ?? "", link: page, date: at(u), summary: text, update: text, start: at(u) };
    if (u.severity === "scheduled") {
      const upcoming = at(u).getTime() > now;
      // The log gives a start and no end, so a window that has begun counts as finished.
      return [{ ...base, phase: upcoming ? "Scheduled" : "Completed", state: "ok", kind: "maintenance", upcoming, ...(!upcoming && { end: at(u) }), steps: [{ at: at(u), phase: "Scheduled" }] }];
    }
    if (u.severity === "info") return [{ ...base, phase: "Notice", state: "ok", kind: "notice", upcoming: false, steps: [] }];
    const closed = log.slice(i + 1).find((x) => x.severity === "resolved");
    return [{
      ...base,
      ...(closed && { date: at(closed), end: at(closed) }),
      phase: closed ? "Resolved" : words(u.severity || "warning"),
      state: closed ? "ok" : "incident",
      kind: "incident",
      upcoming: false,
      steps: [{ at: at(u), phase: words(u.severity || "warning") }, ...(closed ? [{ at: at(closed), phase: "Resolved" }] : [])],
    }];
  });
  // A monitor can be down with nothing posted about it. Say so, instead of showing green.
  const down = Object.values(j.monitors ?? {}).flat().filter((m) => m.status !== "up").map((m) => m.label ?? "A monitor");
  if ((down.length || j.summarizedStatus !== "up") && !items.some((i) => i.state === "incident")) {
    const today = new Date(new Date(now).toISOString().slice(0, 10)); // the file says "down", not since when; the day keeps this steady between reads
    const text = down.length ? `Down: ${down.join(", ")}` : `The page reports "${j.summarizedStatus}"`;
    // No id of its own: named() gives it the page and the day, so each day's outage is its own row in history.
    items.push({ id: "", title: down.length ? `${down[0]} is down` : "Service trouble", link: page, date: today, summary: text, update: text, phase: "Down", state: "incident", kind: "incident", upcoming: false, start: today, steps: [] });
  }
  return newest(items);
}

// Google's incident file, as used by Firebase, Google Cloud and Workspace: every recent incident, open
// until it has an end.
type Go = {
  id?: string; uri?: string; begin?: string; end?: string; created?: string; modified?: string; external_desc?: string; service_name?: string; status_impact?: string;
  updates?: { when?: string; text?: string; status?: string }[];
};
const GOOGLE: Record<string, string> = { AVAILABLE: "Resolved", SERVICE_INFORMATION: "Information", SERVICE_DISRUPTION: "Disruption", SERVICE_OUTAGE: "Outage" };
export function googleItems(body: string, page = ""): Item[] {
  const j = JSON.parse(body) as Go[];
  if (!Array.isArray(j) || (j.length > 0 && !("begin" in j[0] && "updates" in j[0]))) throw new Error("Not a Google incident file");
  const say = (s = "") => GOOGLE[s] ?? words(s.toLowerCase());
  return newest(j.map((e): Item => {
    const ups = arr<NonNullable<Go["updates"]>[number]>(e.updates).map((u) => ({ at: when(u.when), phase: say(u.status), text: (u.text ?? "").replace(/\*\*/g, "").replace(/\s+/g, " ").trim() })).sort((a, b) => a.at.getTime() - b.at.getTime());
    const last = ups.at(-1);
    const done = !!e.end;
    const desc = (e.external_desc ?? "").replace(/\s+/g, " ").trim();
    return {
      id: e.id ?? e.uri ?? "",
      title: [e.service_name, desc.length > 140 ? `${desc.slice(0, 137)}...` : desc].filter(Boolean).join(": "),
      link: page && e.uri ? `${page.replace(/\/+$/, "")}/${e.uri}` : page,
      date: when(e.modified, e.created, e.begin),
      summary: cut(last?.text ?? desc),
      update: cut(last?.text ?? desc),
      phase: done ? "Resolved" : last?.phase || say(e.status_impact),
      state: done ? "ok" : "incident",
      kind: "incident",
      upcoming: false,
      start: when(e.begin, e.created),
      ...(done && { end: when(e.end) }),
      steps: ups.map(({ at, phase }) => ({ at, phase })),
    };
  }));
}

// Slack's /api/v2.0.0/history: recent entries, the active ones included. A "notice" is an announcement, not an outage.
type Sl = { id?: number | string; title?: string; type?: string; status?: string; url?: string; date_created?: string; date_updated?: string; notes?: { body?: string; date_created?: string }[] };
export function slackItems(body: string, page = ""): Item[] {
  const raw = JSON.parse(body) as Sl[] | { active_incidents?: Sl[] };
  const j = Array.isArray(raw) ? raw : raw?.active_incidents; // /current wraps the same entries
  if (!Array.isArray(j) || (j.length > 0 && !("date_created" in j[0] && "type" in j[0]))) throw new Error("Not a Slack status file");
  return newest(j.map((e): Item => {
    const notes = arr<NonNullable<Sl["notes"]>[number]>(e.notes).map((n) => ({ at: when(n.date_created), text: plain(n.body ?? "") })).sort((a, b) => a.at.getTime() - b.at.getTime());
    const kind = e.type === "notice" ? "notice" : e.type === "maintenance" ? "maintenance" : "incident";
    const done = e.status !== "active";
    const text = cut(notes.at(-1)?.text ?? "");
    return {
      id: String(e.id ?? e.url ?? ""),
      title: e.title ?? "",
      link: e.url ?? page,
      date: when(e.date_updated, e.date_created),
      summary: text,
      update: text,
      phase: done ? "Resolved" : kind === "notice" ? "Notice" : words(e.type || "incident"),
      state: done || kind === "notice" ? "ok" : kind,
      kind,
      upcoming: false,
      start: when(e.date_created),
      ...(done && { end: when(e.date_updated, e.date_created) }),
      steps: notes.map((n) => ({ at: n.at, phase: "" })),
    };
  }));
}

// Heroku's /api/v4/incidents: recent incidents and maintenance, each with its updates.
// The file gives a maintenance window no start time of its own, so one that is announced shows as under way.
type He = { id?: number | string; title?: string; state?: string; full_url?: string; created_at?: string; updated_at?: string; resolved_at?: string | null; updates?: { created_at?: string; contents?: string; update_type?: string }[] };
export function herokuItems(body: string, page = ""): Item[] {
  const raw = JSON.parse(body) as He[] | { incidents?: He[]; scheduled?: He[] };
  const j = Array.isArray(raw) ? raw : raw && Array.isArray(raw.incidents) ? [...raw.incidents, ...arr<He>(raw.scheduled)] : undefined; // /current-status wraps the same entries
  if (!j || (j.length > 0 && !("state" in j[0] && "updates" in j[0]))) throw new Error("Not a Heroku status file");
  return newest(j.map((e): Item => {
    const ups = arr<NonNullable<He["updates"]>[number]>(e.updates).map((u) => ({ at: when(u.created_at), phase: words(u.update_type), text: (u.contents ?? "").replace(/\s+/g, " ").trim() })).sort((a, b) => a.at.getTime() - b.at.getTime());
    const kind = /maintenance/i.test(e.title ?? "") || ups.some((u) => u.phase === "Scheduled") ? "maintenance" : "incident";
    const done = e.state === "resolved";
    const last = ups.at(-1);
    const closed = ups.findLast((u) => u.phase === "Resolved"); // updates can follow the fix
    return {
      id: String(e.id ?? e.full_url ?? ""),
      title: e.title ?? "",
      link: e.full_url ?? page,
      date: last?.at ?? when(e.created_at), // updated_at moves months later when Heroku edits old entries
      summary: cut(last?.text ?? ""),
      update: cut(last?.text ?? ""),
      phase: done ? (kind === "maintenance" ? "Completed" : "Resolved") : last?.phase || words(e.state),
      state: done ? "ok" : kind,
      kind,
      upcoming: false,
      start: when(e.created_at),
      ...(done && { end: when(e.resolved_at ?? undefined, closed?.at.toISOString(), e.updated_at) }),
      steps: ups.map(({ at, phase }) => ({ at, phase })),
    };
  }));
}

const JSON_ONLY = "application/json, */*;q=0.1";
export const ADAPTERS: Record<Via, Adapter> = {
  feed: { accept: "application/atom+xml, application/rss+xml, application/xml, text/xml, */*;q=0.1", read: (body) => readFeed(body).items },
  statuspage: { accept: JSON_ONLY, read: statuspageItems },
  betterstack: { accept: JSON_ONLY, read: betterstackItems },
  posthog: { accept: JSON_ONLY, read: posthogItems },
  ohdear: { accept: JSON_ONLY, read: ohdearItems },
  google: { accept: JSON_ONLY, read: googleItems },
  slack: { accept: JSON_ONLY, read: slackItems },
  heroku: { accept: JSON_ONLY, read: herokuItems },
};

// For the dashboard, which reads in a browser and wants a Feed.
export const feedReader = (via: Via = "feed", page?: string) => (via === "feed" ? parseFeed : (body: string): Feed => ({ title: "", items: ADAPTERS[via].read(body, page) }));
