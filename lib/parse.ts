export type State = "ok" | "incident" | "maintenance";
export type Kind = "incident" | "maintenance" | "notice";
export type Item = {
  id: string; // the source's own name for this event, the same on every read; "" when it gives none
  title: string;
  link: string;
  date: Date;
  summary: string; // whole description, plain text
  update: string; // newest update only, without its timestamp/status prefix
  phase: string; // newest status word as written, e.g. "Investigating"
  state: State; // is it still open?
  kind: Kind; // what sort of event it is, open or not
  upcoming: boolean;
  start: Date; // when it began, as best the feed tells
  end?: Date; // when it was resolved; undefined while open
  steps: { at: Date; phase: string; text?: string }[]; // every stamped update, oldest first; `text` where the source gives each one's own
  impact?: string; // how bad, in the source's own word (Statuspage's "major", Google's "high"); absent where it gives none
  parts?: string[]; // the components the source says it touches, by name; absent where it names none
};
export type Feed = { title: string; items: Item[] };

const STALE_MS = 3 * 24 * 3600 * 1000; // an "open" incident older than this is assumed finished

// Status pages have no shared status field, so read the first state word in the text.
// Statuspage: "<strong>Resolved</strong> - …", incident.io: "Status: Identified", Google: "RESOLVED: …".
// ponytail: keyword heuristic; add per-provider adapters (e.g. Statuspage JSON) when it misreads.
const WORD = /\b(resolved|completed|postmortem|scheduled|in progress|maintenance|investigating|identified|monitoring|verifying|update|degraded|outage|disruption)\b/i;

// A title that *starts* with a state ("RESOLVED: …") wins; otherwise the update text, then the title.
// A first sentence that says the work is over ("The scheduled maintenance has been completed.") beats the
// word "scheduled" inside it. StatusCast posts plain sentences with no status word in front.
const DONE = /^(?![^.]*\b(?:investigating|identified|monitoring|verifying)\b)[^.]{0,80}?\b(?:has|have) been (?:completed|resolved)\b/i;
export function classify(title: string, summary: string): State | "scheduled" {
  if (DONE.test(summary)) return "ok";
  const lead = /^\s*\[?(resolved|update|completed)\b/i.exec(title);
  const m = (lead ?? WORD.exec(summary) ?? WORD.exec(title))?.[1].toLowerCase();
  if (!m || m === "resolved" || m === "completed" || m === "postmortem") return "ok";
  if (m === "scheduled") return "scheduled"; // announced, not started
  if (m === "in progress" || m === "maintenance") return "maintenance";
  return "incident";
}

export function stripHtml(html: string): string {
  // Tags become spaces so "UTC</small><strong>Resolved" doesn't read as "UTCResolved".
  const doc = new DOMParser().parseFromString(html.replace(/<[^>]+>/g, " "), "text/html");
  return (doc.body.textContent ?? "").replace(/\s+/g, " ").trim();
}

// Statuspage stacks updates newest first: "Dec 13, 21:00 UTC Resolved - text Dec 13, 19:47 UTC Update - …".
// incident.io starts with "Status: Identified …". Keep only the newest update.
// Pages stamp in whatever zone their owner picked: "21:00 UTC", "20:51 CET", "10:26 PST".
const STAMP = /[A-Z][a-z]{2} ?\d{1,2} ?, ?\d{1,2}:\d{2} [A-Z]{2,5}/;
export function splitUpdate(summary: string): { update: string; phase: string } {
  const anyZone = STAMP.source;
  const sp = new RegExp(`^${anyZone}\\s+([A-Za-z][A-Za-z ]{1,20}?)\\s+-\\s+`).exec(summary);
  if (sp) {
    const rest = summary.slice(sp[0].length);
    const next = new RegExp(anyZone).exec(rest);
    return { phase: sp[1], update: (next ? rest.slice(0, next.index) : rest).trim() };
  }
  const io = /^Status:\s*([A-Za-z ]+?)\s+(?=[A-Z])/.exec(summary);
  if (io) return { phase: io[1], update: summary.slice(io[0].length).replace(/\s*Affected components.*$/, "").trim() };
  return { phase: "", update: summary };
}

// Hours ahead of UTC for abbreviations that mean one thing. CST (US or China) and IST (India, Ireland or Israel) are left out on purpose.
const ZONES: Record<string, number> = {
  UTC: 0, GMT: 0, WET: 0, BST: 1, CET: 1, WEST: 1, CEST: 2, EET: 2, EEST: 3, MSK: 3, JST: 9, KST: 9, AEST: 10, AEDT: 11, NZST: 12, NZDT: 13,
  EDT: -4, EST: -5, CDT: -5, MDT: -6, MST: -7, PDT: -7, PST: -8, AKDT: -8, AKST: -9, HST: -10,
};

// How far a page's stamps run ahead of UTC, in ms. `newest` is the latest stamp read as if it were UTC.
// Known abbreviation first. Otherwise use the feed itself: an item's date is its latest update with a real
// offset, so the gap between the two, when it is a whole number of quarter hours, is the zone.
export function zoneOffset(zone: string, newest: Date, date: Date): number | undefined {
  if (zone in ZONES) return ZONES[zone] * 3_600_000;
  const Q = 900_000;
  const off = Math.round((newest.getTime() - date.getTime()) / Q) * Q;
  const lag = date.getTime() - (newest.getTime() - off); // stamps drop the seconds, so the date trails by under a minute
  return lag >= 0 && lag < 60_000 && Math.abs(off) <= 14 * 3_600_000 ? off : undefined;
}

// All of Statuspage's stamped updates, as real instants. Stamps have no year, so take it from the item date
// and step back a year when that lands in the future (a Dec incident posted in Jan).
// ponytail: one offset per item, so an incident that spans a clock change is an hour out on one side
const STEP = new RegExp(`(${STAMP.source})\\s+([A-Za-z][A-Za-z ]{1,20}?)\\s+-\\s+`, "g");
const SUMMARY = 2000; // characters of a feed entry's text kept
export function steps(summary: string, date: Date): { at: Date; phase: string; text?: string }[] {
  const found = [...summary.matchAll(STEP)];
  const raw = found
    .map((m, k) => {
      const zone = / ([A-Z]{2,5})$/.exec(m[1])![1];
      let at = new Date(`${m[1].replace(/\s+,|,/g, "").slice(0, -zone.length - 1)} ${date.getUTCFullYear()} UTC`);
      if (at.getTime() > date.getTime() + 86_400_000 * 31) at = new Date(at.setUTCFullYear(at.getUTCFullYear() - 1));
      // Each update's text runs to the next stamp. The oldest runs to the end, which may be where the entry was cut: no text then.
      const to = found[k + 1]?.index ?? (summary.length < SUMMARY ? summary.length : -1);
      return { at, phase: m[2], zone, ...(to >= 0 && { text: summary.slice(m.index + m[0].length, to).trim() }) };
    })
    .filter((x) => !isNaN(x.at.getTime()));
  if (!raw.length) return [];
  const off = zoneOffset(raw[0].zone, raw[0].at, date);
  if (off === undefined) return []; // a zone we can't place: claim no times rather than wrong ones
  return raw.map((x) => ({ at: new Date(x.at.getTime() - off), phase: x.phase, ...(x.text !== undefined && { text: x.text }) })).reverse();
}

// Status.io (status.gitlab.com, CoreWeave, DreamHost…) lists updates OLDEST first, each stamped with its year:
// "December 11, 2026 8:40PM UTC Scheduled - text December 14, 2026 11:00AM UTC Active - text". The last one is
// where the event stands. Its links say which sort it is: status.io/pages/incident/… or /pages/maintenance/….
// Read from the whole entry, not the cut summary: oldest first means the cut would drop the newest update.
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const SIO = /([A-Z][a-z]{2,8}) (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2}) ?([AP]M)? ([A-Z]{2,5})\s+([A-Za-z][A-Za-z ]{1,20}?)\s+-\s+/g;
type Said = State | "scheduled";
export function statusIo(body: string, link: string, date: Date): { phase: string; update: string; said: Said; kind: Kind; steps: Item["steps"] } | null {
  const found = [...body.matchAll(SIO)].filter((m) => MONTHS.includes(m[1].toLowerCase()));
  if (!found.length || found[0].index !== 0) return null;
  const raw = found.map((m, k) => {
    const [, mon, d, y, h, min, ap, zone, phase] = m;
    const hour = (Number(h) % (ap ? 12 : 24)) + (ap === "PM" ? 12 : 0);
    const at = new Date(Date.UTC(Number(y), MONTHS.indexOf(mon.toLowerCase()), Number(d), hour, Number(min)));
    return { at, zone, phase, text: body.slice(m.index + m[0].length, found[k + 1]?.index ?? body.length).trim() };
  });
  const last = raw.at(-1)!;
  const off = zoneOffset(last.zone, last.at, date);
  const p = last.phase.toLowerCase();
  const kind: Kind = /\/pages\/maintenance\//.test(link) || (!/\/pages\/incident\//.test(link) && raw.some((x) => /^(scheduled|planned|active|in progress|completed?)$/i.test(x.phase))) ? "maintenance" : "incident";
  // Over when it says so; planned while only announced; any other word, known or not, means still open.
  // ponytail: the feed gives a window's times only in prose, so "Scheduled" stays planned until the page posts "Active".
  const said: Said = /^(resolved|completed?|cancell?ed)$/.test(p) ? "ok" : kind === "maintenance" && /^(scheduled|planned)$/.test(p) ? "scheduled" : kind;
  return {
    phase: last.phase,
    update: last.text,
    said,
    kind,
    // a zone we can't place: claim no times rather than wrong ones
    steps: off === undefined ? [] : raw.map((x) => ({ at: new Date(x.at.getTime() - off), phase: x.phase, text: x.text })),
  };
}

// Google Cloud: "Incident began at 2026-10-19 23:00 and ended at 2026-10-20 05:08 (all times are US/Pacific)".
function pacific(local: string): Date {
  const guess = new Date(`${local.replace(" ", "T")}:00Z`);
  const off = new Intl.DateTimeFormat("en", { timeZone: "America/Los_Angeles", timeZoneName: "shortOffset" })
    .formatToParts(guess)
    .find((p) => p.type === "timeZoneName")?.value; // "GMT-7"
  const h = Number(off?.replace("GMT", "") || 0);
  return new Date(guess.getTime() - h * 3_600_000);
}
export function googleSpan(summary: string): { start: Date; end?: Date } | null {
  const m = /began at (\d{4}-\d\d-\d\d \d\d:\d\d)(?: and ended at (\d{4}-\d\d-\d\d \d\d:\d\d))?/.exec(summary);
  return m ? { start: pacific(m[1]), end: m[2] ? pacific(m[2]) : undefined } : null;
}

// One feed entry before it is read: text fields only, the body already plain text.
type Raw = { id: string; title: string; link: string; date: string; body: string };

function build(title: string, raw: Raw[]): Feed {
  const items = raw.slice(0, 60).map((r): Item => {
    const title = r.title;
    const summary = r.body.slice(0, SUMMARY);
    const link = r.link;
    const date = new Date(r.date || 0);
    const sio = statusIo(r.body, link, date);
    const said = sio?.said ?? classify(title, summary);
    const { update, phase } = sio ?? splitUpdate(summary);
    // Statuspage uses "In progress" and "Completed" only for maintenance windows.
    const kind: Kind = sio ? sio.kind :
      said === "scheduled" || said === "maintenance" || /^(completed|in progress|scheduled)$/i.test(phase) ||
      /maintenance|scheduled/i.test(`${title} ${phase} ${update.slice(0, 200)}`)
        ? "maintenance"
        : /^\s*(notice|info|informational)\b/i.test(title)
          ? "notice"
          : "incident";
    // Maintenance is never an incident: a vague "update" ("Rescheduled: … has been delayed") is not an outage.
    // Only when "update" was the sole reason: any real incident word anywhere keeps it an incident.
    const vague = kind === "maintenance" && said === "incident" && !/\b(investigating|identified|monitoring|verifying|degraded|outage|disruption)\b/i.test(`${title} ${summary}`);
    const c = vague ? "ok" : said;
    const upcoming = c === "scheduled" || date.getTime() > Date.now(); // some pages date maintenance in the future
    let state: State = c === "scheduled" || upcoming ? "maintenance" : c;
    if (state !== "ok" && Date.now() - date.getTime() > STALE_MS) state = "ok";
    if (kind === "notice") state = "ok"; // announcements aren't outages
    const st = sio?.steps ?? steps(summary, date);
    const g = st.length ? null : googleSpan(summary);
    // ponytail: feeds with one stamp (incident.io, Slack) give a point in time, not a span
    // Maintenance is announced ("Scheduled") long before it starts; count from "In progress" (Status.io: "Active").
    const begun = kind === "maintenance" ? st.find((x) => /in progress|active/i.test(x.phase)) : undefined;
    const start = begun?.at ?? st[0]?.at ?? g?.start ?? date;
    const end = state !== "ok" ? undefined : (st.at(-1)?.at ?? g?.end ?? date);
    // ponytail: no impact or parts from a feed: Statuspage's names them only in prose ("This incident affected: …").
    // Read the vendor's summary JSON instead if statistics need them.
    return { id: r.id || link, title, link, date, summary, update, phase, state, kind, upcoming, start, end, steps: st };
  });
  items.sort((a, b) => b.date.getTime() - a.date.getTime());
  // StatusCast posts every update as its own entry under one link. Only the newest says where the event stands,
  // so an older "scheduled" or "investigating" entry whose event has since moved on is no longer planned or open.
  // ponytail: a link most entries share (a page that links everything to itself) is not one event, so it is left alone.
  const byLink = new Map<string, Item[]>();
  for (const i of items) if (i.link) byLink.set(i.link, [...(byLink.get(i.link) ?? []), i]);
  for (const group of byLink.values()) {
    if (group.length < 2 || (items.length >= 4 && group.length * 2 > items.length)) continue;
    for (const old of group.slice(1)) if (old.state !== "ok" || old.upcoming) Object.assign(old, { state: "ok" as State, upcoming: false, end: old.end ?? group[0].date });
  }
  return { title, items };
}

// In a browser: the platform's own XML parser.
export function parseFeed(xml: string): Feed {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("Could not parse feed");
  const text = (el: Element | null, sel: string) => el?.querySelector(sel)?.textContent?.trim() ?? "";
  const isAtom = !!doc.querySelector("feed > entry, feed");
  const nodes = Array.from(doc.querySelectorAll(isAtom ? "entry" : "item")).slice(0, 60);
  return build(
    text(doc.documentElement, "title"),
    nodes.map((n) => ({
      id: text(n, isAtom ? "id" : "guid"),
      title: text(n, "title"),
      body: stripHtml(text(n, isAtom ? "summary, content" : "description")),
      link: isAtom ? (n.querySelector("link")?.getAttribute("href") ?? "") : text(n, "link"),
      date: text(n, isAtom ? "updated, published" : "pubDate"),
    })),
  );
}

// Anywhere else (the reader runs in a worker or in Node, where there is no DOMParser).
// ponytail: pattern matching, not a real XML parser. Enough for RSS and Atom as status pages write them;
// swap in a parser library if a vendor's feed needs namespaces or nesting this can't see.
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (m, e: string) => {
    if (e[0] !== "#") return ENT[e.toLowerCase()] ?? m;
    const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
export const plain = (html: string) => decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
function inner(block: string, names: string[]): string {
  for (const n of names) {
    const m = new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)</${n}>`, "i").exec(block);
    if (!m) continue;
    const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(m[1]);
    return (cdata ? cdata[1] : decode(m[1])).trim();
  }
  return "";
}
export function readFeed(xml: string): Feed {
  const isAtom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml);
  if (!isAtom && !/<(rss|rdf:RDF)[\s>]/i.test(xml)) throw new Error("Not a feed"); // an error page served with 200
  const blocks = xml.match(isAtom ? /<entry[\s>][\s\S]*?<\/entry>/gi : /<item[\s>][\s\S]*?<\/item>/gi) ?? [];
  const first: string | undefined = blocks[0];
  const head = first ? xml.slice(0, xml.indexOf(first)) : xml;
  return build(
    plain(inner(head, ["title"])),
    blocks.slice(0, 60).map((b) => ({
      id: inner(b, isAtom ? ["id"] : ["guid"]),
      title: plain(inner(b, ["title"])),
      body: plain(inner(b, isAtom ? ["summary", "content"] : ["description"])),
      link: isAtom ? decode(/<link\b[^>]*\bhref="([^"]*)"/i.exec(b)?.[1] ?? "") : inner(b, ["link"]),
      date: inner(b, isAtom ? ["updated", "published"] : ["pubDate", "dc:date"]),
    })),
  );
}

// Worst current state across a feed's recent items.
export function currentState(feed: Feed): State {
  const now = feed.items.filter((i) => !i.upcoming);
  if (now.some((i) => i.state === "incident")) return "incident";
  if (now.some((i) => i.state === "maintenance")) return "maintenance";
  return "ok";
}

// Read directly when the status page allows it (CORS); otherwise go through our relay.
const needsRelay = new Set<string>();
export async function loadFeed(url: string, relay = false, read: (body: string) => Feed = parseFeed): Promise<Feed> {
  // The catalogue already knows which pages refuse browsers, so those skip the doomed direct attempt.
  if (!relay && !needsRelay.has(url)) {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (res.ok) return read(await res.text());
    } catch {
      // blocked by CORS or network: fall through to the relay
    }
    needsRelay.add(url);
  }
  const res = await fetch(`/api/feed?url=${encodeURIComponent(url)}`);
  if (!res.ok) throw new Error((await res.text()) || `Relay returned ${res.status}`);
  return read(await res.text());
}
