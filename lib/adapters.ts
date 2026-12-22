// Adapters: one per way a vendor publishes its status. Each is a pure function, the vendor's raw answer in
// and events in the common shape out. It makes no requests of its own, so the same code runs in the reader,
// in a browser and in a check against a saved sample.
import { type Feed, type Item, parseFeed, plain, readFeed, type State } from "./parse.ts";

export type Via = "feed" | "statuspage" | "betterstack" | "posthog" | "ohdear" | "google" | "slack" | "heroku" | "m365" | "azure" | "azuredevops" | "salesforce" | "apple" | "zendesk" | "algolia" | "adobe" | "amplitude" | "docusign";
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
  id?: string; name?: string; status?: string; shortlink?: string; impact?: string; components?: { name?: string }[];
  created_at?: string; updated_at?: string; started_at?: string; scheduled_for?: string; resolved_at?: string;
  start_at?: string; end_at?: string;
  incident_updates?: Update[];
};
const words = (s = "") => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()); // "in_progress" -> "In progress"
const when = (...s: (string | undefined)[]) => new Date(s.find(Boolean) ?? 0);
// A list of names, as the source gives it; absent when the source has no such list. Not a guess from the text.
const names = <T,>(x: unknown, name: (t: T) => unknown): { parts?: string[] } =>
  Array.isArray(x) ? { parts: (x as T[]).flatMap((t) => { const n = name(t); return typeof n === "string" ? [n] : []; }) } : {};
const said = (s: unknown): { impact?: string } => (typeof s === "string" && s ? { impact: s } : {});

// NetSuite's page keeps data for its own scripts (uptime, data centre names) in an "incident" it posts anew every hour,
// titled "_system_metadata:" and base64 JSON; those scripts leave it out of the incidents they show (read 2026-12-22).
// Only that whole title matches ("eyJ" is `{"` in base64), so a title with any words in it is still an incident.
export const METADATA = /^_system_metadata:eyJ[A-Za-z0-9+/]*=*$/;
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
      steps: updates.map((u) => ({ at: when(u.display_at, u.created_at), phase: words(u.status), text: String(u.body ?? "").replace(/\s+/g, " ").trim() })).reverse(),
      ...said(e.impact),
      ...names<{ name?: string }>(e.components, (c) => c?.name),
    };
  };
  const list = (x: unknown) => (Array.isArray(x) ? (x as Entry[]) : []);
  return [...list(j.incidents).filter((e) => !METADATA.test(e.name ?? "")).map(entry("incident")), ...list(j.scheduled_maintenances).map(entry("maintenance"))]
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
  const resources = new Map(j.included.filter((x) => x.type === "status_page_resource").map((x) => [String(x.id), x.attributes?.public_name]));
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
        steps: ups.map((u) => ({ at: u.at, phase: "", text: u.text })),
        ...names<{ status_page_resource_id?: unknown }>(at.affected_resources, (x) => resources.get(String(x?.status_page_resource_id))),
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
  affected_components?: { start_at?: string; end_at?: string; component_name?: string }[];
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
      steps: ups.map(({ at, phase, text }) => ({ at, phase, text })),
      ...names<{ component_name?: string }>(e.affected_components, (c) => c?.component_name),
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
    const base = { id: String(u.time ?? ""), title: u.title ?? "", link: page, date: at(u), summary: text, update: text, start: at(u), ...said(u.severity) };
    if (u.severity === "scheduled") {
      const upcoming = at(u).getTime() > now;
      // The log gives a start and no end, so a window that has begun counts as finished.
      return [{ ...base, phase: upcoming ? "Scheduled" : "Completed", state: "ok", kind: "maintenance", upcoming, ...(!upcoming && { end: at(u) }), steps: [{ at: at(u), phase: "Scheduled", text }] }];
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
      steps: [{ at: at(u), phase: words(u.severity || "warning"), text }, ...(closed ? [{ at: at(closed), phase: "Resolved", text: cut(plain(String(closed.text ?? ""))) }] : [])],
    }];
  });
  // A monitor can be down with nothing posted about it. Say so, instead of showing green.
  const down = Object.values(j.monitors ?? {}).flat().filter((m) => m.status !== "up").map((m) => m.label ?? "A monitor");
  if ((down.length || j.summarizedStatus !== "up") && !items.some((i) => i.state === "incident")) {
    const today = new Date(new Date(now).toISOString().slice(0, 10)); // the file says "down", not since when; the day keeps this steady between reads
    const text = down.length ? `Down: ${down.join(", ")}` : `The page reports "${j.summarizedStatus}"`;
    // No id of its own: named() gives it the page and the day, so each day's outage is its own row in history.
    items.push({ id: "", title: down.length ? `${down[0]} is down` : "Service trouble", link: page, date: today, summary: text, update: text, phase: "Down", state: "incident", kind: "incident", upcoming: false, start: today, steps: [], ...(down.length && { parts: down }) });
  }
  return newest(items);
}

// Google's incident file, as used by Firebase, Google Cloud and Workspace: every recent incident, open
// until it has an end.
type Go = {
  id?: string; uri?: string; begin?: string; end?: string; created?: string; modified?: string; external_desc?: string; service_name?: string; status_impact?: string;
  severity?: string; affected_products?: { title?: string }[];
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
    const flat = (s: string) => s.replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
    const desc = flat(e.external_desc ?? "");
    // Workspace descriptions come in bold-headed sections ("**Title**", "**Summary:**", "**Description**"): the title is the first one's text.
    const head = (e.external_desc ?? "").match(/^\s*\*\*\s*(?:title|summary|description)\s*:?\s*\*\*([^]*?)(?=\*\*[^*\n]{1,40}\*\*|$)/i);
    const line = head ? flat(head[1]) : desc;
    return {
      id: e.id ?? e.uri ?? "",
      title: [e.service_name, line.length > 140 ? `${line.slice(0, 137)}...` : line].filter(Boolean).join(": "),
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
      steps: ups.map(({ at, phase, text }) => ({ at, phase, text })),
      ...said(e.severity), // low, medium or high, set once per incident; status_impact moves with each update
      ...names<{ title?: string }>(e.affected_products, (p) => p?.title),
    };
  }));
}

// Slack's /api/v2.0.0/history: recent entries, the active ones included. A "notice" is an announcement, not an outage.
type Sl = { id?: number | string; title?: string; type?: string; status?: string; url?: string; date_created?: string; date_updated?: string; services?: string[]; notes?: { body?: string; date_created?: string }[] };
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
      steps: notes.map((n) => ({ at: n.at, phase: "", text: n.text })),
      ...said(e.type), // Slack's own scale: an "outage" is worse than an "incident"
      ...names<string>(e.services, (n) => n),
    };
  }));
}

// Heroku's /api/v4/incidents: recent incidents and maintenance, each with its updates.
// The file gives a maintenance window no start time of its own, so one that is announced shows as under way.
type He = { id?: number | string; title?: string; state?: string; full_url?: string; created_at?: string; updated_at?: string; resolved_at?: string | null; systems?: { name?: string }[]; updates?: { created_at?: string; contents?: string; update_type?: string }[] };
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
      steps: ups.map(({ at, phase, text }) => ({ at, phase, text })),
      ...names<{ name?: string }>(e.systems, (x) => x?.name),
    };
  }));
}

// Microsoft 365's public status (status.cloud.microsoft/api/posts/m365Consumer): one row per consumer
// service, each "Operational" or carrying a post. The page's own code knows three words: "Operational",
// "Service degradation" (shown as down) and "Service restored". Anything else is not read as fine.
type Ms = { ServiceDisplayName?: string; ServiceWorkloadName?: string; Id?: string | null; AuthoredDateTime?: string; InternalDateTime?: string; Title?: string | null; Message?: string | null; Status?: string };
const real = (s?: string) => (s && !s.startsWith("0001-") ? s : undefined); // "0001-01-01" means "no date"
export function m365Items(body: string, page = ""): Item[] {
  const j = JSON.parse(body) as Ms[];
  if (!Array.isArray(j) || (j.length > 0 && !("ServiceWorkloadName" in j[0] && "Status" in j[0]))) throw new Error("Not a Microsoft 365 status file");
  return newest(j.flatMap((s): Item[] => {
    if (s.Status === "Operational" || s.Status === "Available") return [];
    if (s.Status !== "Service degradation" && s.Status !== "Service restored") throw new Error(`Microsoft 365 says "${s.Status}" for ${s.ServiceDisplayName}`);
    const done = s.Status === "Service restored";
    const text = cut(plain(s.Message ?? ""));
    // ponytail: LastUpdatedTime is the time of the read, so it is never used. Which date marks the restore is a
    // guess until a restored post has been seen live.
    const start = when(real(s.AuthoredDateTime), real(s.InternalDateTime));
    const date = when(real(s.InternalDateTime), real(s.AuthoredDateTime));
    return [{
      id: s.Id || `${s.ServiceWorkloadName}#${start.toISOString()}`,
      title: [s.ServiceDisplayName, s.Title?.trim()].filter(Boolean).join(": ") || "Microsoft 365",
      link: page,
      date,
      summary: text,
      update: text,
      phase: done ? "Service restored" : "Service degradation",
      state: done ? "ok" : "incident",
      kind: "incident",
      upcoming: false,
      start,
      ...(done && { end: date }),
      steps: [],
      ...(s.ServiceDisplayName && { parts: [s.ServiceDisplayName] }), // one row per service: the post is about that one
    }];
  }));
}

// Azure's feed lists only what its status page shows now, and that page "is only used for widespread
// incidents". So an entry is an open incident unless its title says it is over.
// ponytail: no live incident seen yet; check the wording the first time one appears.
export function azureItems(body: string): Item[] {
  return readFeed(body).items.map((i) => {
    const done = /^\s*\[?(resolved|mitigated)\b/i.test(i.title);
    return { ...i, kind: "incident", upcoming: false, state: done ? "ok" : "incident", phase: done ? "Mitigated" : i.phase || "Active", ...(done ? { end: i.end ?? i.date } : { end: undefined }) };
  });
}

// Azure DevOps' health file: every service in every geography, "healthy" or not, with one message for all.
// One entry per service that is not healthy, naming where. "advisory" with a maintenance message is
// maintenance; other known words are an incident; a word not seen before is not read as fine.
type Ado = { lastUpdated?: string; status?: { health?: string; message?: string }; services?: { id?: string; geographies?: { name?: string; health?: string }[] }[] };
const ADO_WORDS = new Set(["healthy", "advisory", "degraded", "unhealthy"]);
export function azureDevopsItems(body: string, page = ""): Item[] {
  const j = JSON.parse(body) as Ado;
  if (!j || !j.status || !Array.isArray(j.services)) throw new Error("Not an Azure DevOps health file");
  const all = [j.status.health, ...j.services.flatMap((s) => arr<{ health?: string }>(s.geographies).map((g) => g.health))];
  const odd = all.find((h) => !ADO_WORDS.has(h ?? ""));
  if (odd !== undefined) throw new Error(`Azure DevOps says "${odd}"`);
  const message = (j.status.message ?? "").trim();
  const start = when(j.lastUpdated);
  const item = (name: string, health: string, service?: string): Item => {
    const kind = health === "advisory" && /maintenance/i.test(message) ? "maintenance" : "incident";
    // ponytail: the file says when it last changed, not when each service did; that time keys the history.
    return { id: `${name}#${start.toISOString()}`, title: name, link: page, date: start, summary: message, update: message, phase: words(health), state: kind, kind, upcoming: false, start, steps: [], impact: health, ...(service && { parts: [service] }) };
  };
  const rank = (h = "") => ["healthy", "advisory", "degraded", "unhealthy"].indexOf(h);
  const items = j.services.flatMap((s) => {
    const bad = arr<{ name?: string; health?: string }>(s.geographies).filter((g) => g.health !== "healthy");
    if (!bad.length) return [];
    const worst = bad.reduce((w, g) => (rank(g.health) > rank(w) ? g.health! : w), "advisory");
    return [item(`${s.id ?? "Azure DevOps"} in ${bad.map((g) => g.name).join(", ")}`, worst, s.id)];
  });
  // The headline can be unhealthy with every service green. Say so, instead of showing green.
  if (!items.length && j.status.health !== "healthy") items.push(item("Azure DevOps", j.status.health!));
  return newest(items);
}

// Salesforce's /v1/incidents/active (api.status.salesforce.com): open incidents, each with the products
// (`serviceKeys`) and instances it touches and its updates. No title: the product and the kind stand in.
// The list is of active incidents, so an entry is open unless it says it is over.
// ponytail: planned maintenance is a separate list (/v1/maintenances) and is not read yet.
type Sf = {
  id?: number | string; status?: string; type?: string; createdAt?: string; updatedAt?: string; additionalInformation?: string | null;
  serviceKeys?: string[]; instanceKeys?: string[];
  IncidentImpacts?: { startTime?: string; endTime?: string | null; severity?: string }[];
  IncidentEvents?: { type?: string; message?: string; createdAt?: string }[];
};
export function salesforceItems(body: string, page = ""): Item[] {
  const j = JSON.parse(body) as Sf[];
  if (!Array.isArray(j) || (j.length > 0 && !("IncidentEvents" in j[0] && "serviceKeys" in j[0]))) throw new Error("Not a Salesforce incident list");
  return newest(j.map((e): Item => {
    const ups = arr<NonNullable<Sf["IncidentEvents"]>[number]>(e.IncidentEvents)
      .map((u) => ({ at: when(u.createdAt), phase: words(String(u.type ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()), text: (u.message ?? "").replace(/\s+/g, " ").trim() }))
      .sort((a, b) => a.at.getTime() - b.at.getTime());
    const impacts = arr<NonNullable<Sf["IncidentImpacts"]>[number]>(e.IncidentImpacts);
    const starts = impacts.flatMap((i) => (i.startTime ? [Date.parse(i.startTime)] : []));
    const done = /^(resolved|closed)$/i.test(e.status ?? "");
    const last = ups.at(-1);
    const parts = arr<string>(e.serviceKeys).filter((s) => typeof s === "string");
    return {
      id: String(e.id ?? ""),
      title: [parts.join(", "), words((e.type ?? "Incident").toLowerCase())].filter(Boolean).join(": "),
      link: e.additionalInformation || page,
      date: last?.at ?? when(e.updatedAt, e.createdAt),
      summary: cut(last?.text ?? ""),
      update: cut(last?.text ?? ""),
      phase: done ? "Resolved" : words(e.status || "Active"),
      state: done ? "ok" : "incident",
      kind: "incident",
      upcoming: false,
      start: starts.length ? new Date(Math.min(...starts)) : when(e.createdAt),
      ...(done && { end: when(e.updatedAt) }),
      steps: ups.map(({ at, phase, text }) => ({ at, phase, text })),
      ...said(impacts[0]?.severity),
      ...(parts.length && { parts }),
    };
  }));
}

// Apple's system status files (consumer services, and the developer one wrapped in `jsonCallback(...)`): every
// service, each with its recent events. One event is listed under each service it touches, so events are joined
// by messageId. The words are the ones the page's own code knows: eventStatus "ongoing", "upcoming", "resolved",
// "completed"; statusType "Outage", "Issue", "Performance", "Maintenance". A word not seen before is not read as fine.
type Ap = { messageId?: string; statusType?: string; eventStatus?: string; message?: string; epochStartDate?: number | null; epochEndDate?: number | null; usersAffected?: string; affectedServices?: string[] };
const APPLE_STATUS = new Set(["ongoing", "upcoming", "resolved", "completed"]);
const APPLE_TYPE = new Set(["outage", "issue", "performance", "maintenance"]);
export function appleItems(body: string, page = ""): Item[] {
  const j = JSON.parse(body.trim().replace(/^jsonCallback\(/, "").replace(/\);?$/, "")) as { services?: { serviceName?: string; events?: Ap[] }[] };
  if (!j || !Array.isArray(j.services)) throw new Error("Not an Apple system status file");
  const byId = new Map<string, { e: Ap; names: string[] }>();
  for (const s of j.services)
    for (const e of arr<Ap>(s.events)) {
      const status = String(e.eventStatus ?? "").toLowerCase(), type = String(e.statusType ?? "").toLowerCase();
      if (!APPLE_STATUS.has(status)) throw new Error(`Apple says "${e.eventStatus}" for ${s.serviceName}`);
      if (!APPLE_TYPE.has(type)) throw new Error(`Apple says "${e.statusType}" for ${s.serviceName}`);
      const key = e.messageId || `${s.serviceName}#${e.epochStartDate}`;
      const had = byId.get(key) ?? byId.set(key, { e, names: [] }).get(key)!;
      if (s.serviceName) had.names.push(s.serviceName);
    }
  const now = Date.now();
  return newest([...byId].map(([id, { e, names }]): Item => {
    const status = String(e.eventStatus).toLowerCase();
    const kind = String(e.statusType).toLowerCase() === "maintenance" ? "maintenance" : "incident";
    const done = status === "resolved" || status === "completed";
    const start = new Date(e.epochStartDate ?? 0);
    const end = e.epochEndDate ? new Date(e.epochEndDate) : undefined;
    const upcoming = status === "upcoming" || (kind === "maintenance" && !done && start.getTime() > now);
    const parts = [...new Set([...arr<string>(e.affectedServices), ...names])].filter((n) => typeof n === "string");
    const text = cut([e.message, e.usersAffected].filter(Boolean).join(" ").replace(/\s+/g, " ").trim());
    const shown = parts.length > 3 ? `${parts.slice(0, 3).join(", ")} and ${parts.length - 3} more` : parts.join(", ");
    return {
      id,
      title: [shown, words(String(e.statusType).toLowerCase())].filter(Boolean).join(": "),
      link: page,
      date: upcoming ? start : (done ? (end ?? start) : start),
      summary: text,
      update: text,
      phase: done ? (kind === "maintenance" ? "Completed" : "Resolved") : upcoming ? "Scheduled" : kind === "maintenance" ? "In progress" : words(String(e.statusType).toLowerCase()),
      state: done ? "ok" : kind,
      kind,
      upcoming,
      start,
      ...(done && { end: end ?? start }),
      steps: [],
      ...said(e.statusType),
      ...(parts.length && { parts }),
    };
  }));
}

// Zendesk's /api/ssp/incidents.json?days_back=N (JSON:API): the last N days of incidents, open ones included, each
// naming the services it touches in `included`. A status other than "resolved" is open.
// ponytail: planned maintenance is a separate list (/api/ssp/maintenance_incidents) and is not read yet.
type ZdIncident = { id?: string; attributes?: { name?: string; impact?: string; postmortem?: string | null; startedAt?: string; maintResolvesAt?: string | null; status?: string; resolvedAt?: string | null }; relationships?: { incidentServices?: { data?: { id?: string }[] } } };
export function zendeskItems(body: string, page = ""): Item[] {
  const j = JSON.parse(body) as { data?: ZdIncident[]; included?: { id?: string; type?: string; attributes?: { serviceName?: string; serviceParentId?: number | null } }[] };
  if (!j || !Array.isArray(j.data)) throw new Error("Not a Zendesk incident list");
  const services = new Map(arr<NonNullable<typeof j.included>[number]>(j.included).filter((x) => x.type === "incidentService").map((x) => [x.id, x.attributes ?? {}]));
  return newest(j.data.map((e): Item => {
    const a = e.attributes ?? {};
    const done = a.status === "resolved";
    const kind = a.maintResolvesAt ? "maintenance" : "incident";
    // Top-level services only: a child ("Admin function") is a part of its parent ("Workforce Management").
    const parts = [...new Set(arr<{ id?: string }>(e.relationships?.incidentServices?.data).map((r) => services.get(r.id)).filter((x) => x && x.serviceParentId == null).map((x) => x!.serviceName).filter((n): n is string => typeof n === "string"))];
    const start = when(a.startedAt);
    return {
      id: e.id ?? "",
      title: a.name ?? "",
      link: a.postmortem || page,
      date: done ? when(a.resolvedAt ?? undefined, a.startedAt) : start,
      summary: "",
      update: "",
      phase: done ? "Resolved" : words(a.status || "Active"),
      state: done ? "ok" : kind,
      kind,
      upcoming: false,
      start,
      ...(done && { end: when(a.resolvedAt ?? undefined, a.startedAt) }),
      steps: [],
      ...said(a.impact),
      ...(parts.length && { parts }),
    };
  }));
}

// Algolia's /2/status/service/all/period/current: one word for the whole service ("operational" when fine) and the
// downtime under way. Anything but "operational" is an incident under that word, never read as fine.
// ponytail: no titles or updates in this file; the incident list (/3/public/incidents) was empty when this was
// written, so its shape is unknown. Read it too once an entry has been seen.
export function algoliaItems(body: string, page = ""): Item[] {
  const j = JSON.parse(body) as Record<string, { status?: string; downtime_periods?: { s?: number; e?: number }[] }>;
  if (!j || typeof j !== "object" || typeof j.global?.status !== "string") throw new Error("Not an Algolia status file");
  return newest(Object.entries(j).flatMap(([area, v]): Item[] => {
    if (!v || v.status === "operational") return [];
    const open = arr<{ s?: number; e?: number }>(v.downtime_periods).filter((d) => typeof d.s === "number" && !d.e);
    // The file gives no start of its own when no downtime is listed: the day keeps the entry steady between reads.
    const start = open.length ? new Date(Math.min(...open.map((d) => d.s!))) : new Date(new Date().toISOString().slice(0, 10));
    const name = area === "global" ? "Algolia" : area;
    const text = `The status page reports "${words(String(v.status))}"`;
    return [{ id: area, title: `${name}: ${words(String(v.status))}`, link: page, date: start, summary: text, update: text, phase: words(String(v.status)), state: "incident", kind: "incident", upcoming: false, start, steps: [], impact: String(v.status), ...(area !== "global" && { parts: [area] }) }];
  }));
}

// Adobe's StatusEvents file (data.status.adobe.com), what status.adobe.com itself reads: incidents and maintenance
// across every Adobe product (Acrobat Sign, Marketo Engage, Commerce, Workfront, ...), each product with its own
// history of updates. Texts are tokens, looked up in the English messages the file carries. An incident is open
// while any product's newest update is "Discovery" or "Opened"; a word not seen before is not read as fine.
// ponytail: the file is about 6 MB, mostly the same messages in 19 languages. It answers "not modified" to the
// reader's conditional request while nothing is open, so most reads are small.
type AdHist = { status?: string; severity?: string; messageToken?: string; titleToken?: string; messageTime?: number; statusTime?: number; scheduledDate?: number; startedOn?: number; completedOn?: number };
type AdProduct = { name?: string; startedOn?: number; endedOn?: number; history?: Record<string, AdHist> };
type AdEvent = { id?: string; status?: string; scheduledDate?: number; startedOn?: number; completedOn?: number; products?: Record<string, AdProduct> };
const ADOBE_INCIDENT = new Set(["Discovery", "Opened", "Closed", "Dismissed"]);
const ADOBE_MAINTENANCE = new Set(["Scheduled", "Started", "Completed", "Canceled", "Cancelled"]);
export function adobeItems(body: string, page = ""): Item[] {
  type Msgs = { en?: Record<string, { textMessage?: string }> };
  const j = JSON.parse(body) as { incidentEvent?: { incidents?: Record<string, AdEvent>; messages?: Msgs }; maintenanceEvent?: { maintenance?: Record<string, AdEvent>; messages?: Msgs } };
  if (!j || !j.incidentEvent?.incidents || !j.maintenanceEvent?.maintenance) throw new Error("Not an Adobe status file");
  const sec = (n?: number) => new Date((n ?? 0) * 1000);
  const read = (kind: "incident" | "maintenance", e: AdEvent, msgs: Msgs | undefined): Item => {
    const say = (t?: string) => (t && msgs?.en?.[t]?.textMessage) || "";
    const products = Object.values(e.products ?? {});
    const all = products.flatMap((p) => Object.entries(p.history ?? {}).map(([t, h]) => ({ at: sec(h.messageTime ?? h.statusTime ?? Number(t)), h, p })));
    all.sort((a, b) => a.at.getTime() - b.at.getTime());
    const latest = products.map((p) => Object.entries(p.history ?? {}).sort(([a], [b]) => Number(b) - Number(a))[0]?.[1]).filter((h): h is AdHist => !!h);
    const known = kind === "incident" ? ADOBE_INCIDENT : ADOBE_MAINTENANCE;
    for (const w of [e.status, ...latest.map((h) => h.status)]) if (w !== undefined && !known.has(w)) throw new Error(`Adobe says "${w}" for ${e.id}`);
    const parts = [...new Set(products.map((p) => p.name).filter((n): n is string => typeof n === "string"))];
    const last = all.at(-1);
    const text = cut(say(last?.h.messageToken));
    let state: State, phase: string, upcoming = false, start: Date, end: Date | undefined;
    if (kind === "incident") {
      const open = latest.some((h) => h.status === "Discovery" || h.status === "Opened");
      const starts = products.flatMap((p) => (p.startedOn ? [p.startedOn] : []));
      const ends = products.flatMap((p) => (p.endedOn ? [p.endedOn] : []));
      start = starts.length ? sec(Math.min(...starts)) : (all[0]?.at ?? new Date(0));
      state = open ? "incident" : "ok";
      phase = open ? (latest.some((h) => h.status === "Opened") ? "Opened" : "Discovery") : latest.every((h) => h.status === "Dismissed") ? "Dismissed" : "Resolved";
      end = open ? undefined : ends.length ? sec(Math.max(...ends)) : (last?.at ?? start);
    } else {
      const w = e.status ?? latest[0]?.status ?? "";
      const done = /^(Completed|Cancell?ed)$/.test(w);
      start = sec(e.startedOn || e.scheduledDate);
      upcoming = !done && w !== "Started" && start.getTime() > Date.now();
      state = done || upcoming ? "ok" : "maintenance";
      phase = w;
      end = done ? sec(e.completedOn || undefined) : undefined;
      if (end && !e.completedOn) end = last?.at ?? start;
    }
    const sev = latest.map((h) => h.severity).find(Boolean);
    const shown = parts.length > 3 ? `${parts.slice(0, 3).join(", ")} and ${parts.length - 3} more` : parts.join(", ");
    return {
      id: e.id ?? "",
      title: [shown, kind === "maintenance" ? "Maintenance" : sev ? `${sev} issue` : "Issue"].filter(Boolean).join(": "),
      link: page,
      date: upcoming ? start : (last?.at ?? start),
      summary: text,
      update: text,
      phase,
      state,
      kind,
      upcoming,
      start,
      ...(end && { end }),
      steps: all.map(({ at, h, p }) => ({ at, phase: h.status ?? "", text: [p.name, say(h.messageToken)].filter(Boolean).join(": ") })),
      ...(sev && { impact: sev }),
      ...(parts.length && { parts }),
    };
  };
  return newest([
    ...Object.values(j.incidentEvent.incidents).map((e) => read("incident", e, j.incidentEvent!.messages)),
    ...Object.values(j.maintenanceEvent.maintenance).map((e) => read("maintenance", e, j.maintenanceEvent!.messages)),
  ]);
}

// Amplitude's /api/incidents/history: recent incidents, open ones included, each with its updates. Times are UTC
// without a zone ("2026-12-16 22:33:54"), as the page's own code reads them. One with `scheduled_for` is maintenance.
type Amp = { id?: number | string; title?: string; current_status?: string; severity?: string; created_at?: string; resolved_at?: string | null; scheduled_for?: string | null; scheduled_until?: string | null; affected_components?: { name?: string }[]; updates?: { body?: string; posted_status?: string; posted_at?: string }[] };
export function amplitudeItems(body: string, page = ""): Item[] {
  const j = JSON.parse(body) as { incidents?: Amp[] };
  if (!j || !Array.isArray(j.incidents)) throw new Error("Not an Amplitude incident list");
  const utc = (s?: string | null) => (s ? new Date(s.replace(" ", "T") + "Z") : undefined);
  return newest(j.incidents.map((e): Item => {
    const ups = arr<NonNullable<Amp["updates"]>[number]>(e.updates).map((u) => ({ at: utc(u.posted_at) ?? new Date(0), phase: words(u.posted_status), text: (u.body ?? "").replace(/\s+/g, " ").trim() })).sort((a, b) => a.at.getTime() - b.at.getTime());
    const kind = e.scheduled_for ? "maintenance" : "incident";
    const done = /^(resolved|completed)$/.test(e.current_status ?? "");
    const start = utc(e.scheduled_for) ?? utc(e.created_at) ?? new Date(0);
    const upcoming = kind === "maintenance" && !done && start.getTime() > Date.now();
    const last = ups.at(-1);
    return {
      id: String(e.id ?? ""),
      title: e.title ?? "",
      link: page && e.id != null ? `${page.replace(/\/+$/, "")}/incidents/${e.id}` : page,
      date: upcoming ? start : (last?.at ?? start),
      summary: cut(last?.text ?? ""),
      update: cut(last?.text ?? ""),
      phase: done ? (kind === "maintenance" ? "Completed" : "Resolved") : upcoming ? "Scheduled" : words(e.current_status),
      state: done || upcoming ? "ok" : kind,
      kind,
      upcoming,
      start,
      ...(done && { end: utc(e.resolved_at) ?? utc(e.scheduled_until) ?? last?.at ?? start }),
      steps: ups,
      ...said(e.severity),
      ...names<{ name?: string }>(e.affected_components, (c) => c?.name),
    };
  }));
}

// Docusign's incidents.json (health.docusign.com/production/1ds/ssg/apps/health/dynamic/), what its status page
// reads: incidents, maintenance and releases from the last six months, each with its updates. Finished when it
// says resolved, completed or canceled; a planned one that is "scheduled" is announced, not begun.
type Ds = { id?: string; title?: string; status?: string; impact?: string; type?: string; isPlanned?: boolean; beginsAt?: string | null; endsAt?: string | null; startedAt?: string | null; resolvedAt?: string | null; createdAt?: string; updatedAt?: string; components?: { name?: string }[]; events?: { body?: string; status?: string; displayAt?: string; createdAt?: string }[] };
export function docusignItems(body: string, page = ""): Item[] {
  const j = JSON.parse(body) as { incidents?: Ds[] };
  if (!j || !Array.isArray(j.incidents)) throw new Error("Not a Docusign incident list");
  return newest(j.incidents.map((e): Item => {
    const ups = arr<NonNullable<Ds["events"]>[number]>(e.events).map((u) => ({ at: when(u.displayAt, u.createdAt), phase: words(u.status), text: (u.body ?? "").replace(/\s+/g, " ").trim() })).sort((a, b) => a.at.getTime() - b.at.getTime());
    const kind = e.type === "incident" || (!e.type && !e.isPlanned) ? "incident" : "maintenance"; // a release is planned work too
    const done = /^(resolved|completed|canceled|cancelled)$/.test(e.status ?? "");
    const upcoming = !done && e.status === "scheduled";
    const start = when(kind === "maintenance" ? (e.beginsAt ?? undefined) : undefined, e.startedAt ?? undefined, e.createdAt);
    const last = ups.at(-1);
    return {
      id: e.id ?? "",
      title: e.title ?? "",
      link: page,
      date: upcoming ? start : (last?.at ?? when(e.updatedAt, e.createdAt)),
      summary: cut(last?.text ?? ""),
      update: cut(last?.text ?? ""),
      phase: words(e.status),
      state: done || upcoming ? "ok" : kind,
      kind,
      upcoming,
      start,
      ...(done && { end: when(e.resolvedAt ?? undefined, e.endsAt ?? undefined, last?.at.toISOString(), e.updatedAt) }),
      steps: ups,
      ...said(e.impact),
      ...names<{ name?: string }>(e.components, (c) => c?.name),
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
  m365: { accept: JSON_ONLY, read: m365Items },
  azure: { accept: "application/rss+xml, application/xml, text/xml, */*;q=0.1", read: azureItems },
  azuredevops: { accept: JSON_ONLY, read: azureDevopsItems },
  salesforce: { accept: JSON_ONLY, read: salesforceItems },
  apple: { accept: "application/json, text/javascript, */*;q=0.1", read: appleItems },
  zendesk: { accept: JSON_ONLY, read: zendeskItems },
  algolia: { accept: JSON_ONLY, read: algoliaItems },
  adobe: { accept: JSON_ONLY, read: adobeItems },
  amplitude: { accept: JSON_ONLY, read: amplitudeItems },
  docusign: { accept: JSON_ONLY, read: docusignItems },
};

// For the dashboard, which reads in a browser and wants a Feed.
export const feedReader = (via: Via = "feed", page?: string) => (via === "feed" ? parseFeed : (body: string): Feed => ({ title: "", items: ADAPTERS[via].read(body, page) }));
