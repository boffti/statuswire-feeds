// Webhook alerts, the part that knows nothing about Cloudflare: which reads are worth an alert, which addresses may
// get one, and what each kind of receiver is sent. src/alerts.ts stores, sends and serves the API.
// Wording follows HIG-419: say what the vendor reports, never who is at fault. Our own words never say "down",
// "outage" or "likely"; the vendor's text is passed on as the vendor wrote it, cut to 500 characters.
import { METADATA } from "./adapters.ts";
import { type Related, relatedLine } from "./correlate.ts";
import LOGO_INDEX from "./logos.json" with { type: "json" };
import type { Item } from "./parse.ts";

export type Kind = "slack" | "discord" | "json";
export type Change = "opened" | "updated" | "resolved";
// The phase src/d1.ts writes when an open incident drops off the vendor's list.
export const UNLISTED = "No longer listed";
export const TEXT_MAX = 500;

// An open incident as stored before this read (src/d1.ts reads them), and an event as stored in alert_events.
export type Open = { id: string; phase: string; title: string; link: string; started_at: number };
export type AlertEvent = { incident: string; kind: Change; phase: string; title: string; link: string; text: string; start: number | null; end: number | null };

const ms = (d?: Date) => (d && !Number.isNaN(d.getTime()) ? d.getTime() : null);
const cut = (s: unknown, n: number) => String(s ?? "").slice(0, n);

// What changed between the open incidents stored before this read and everything the vendor lists now. Ids and
// lengths are cut as src/d1.ts cuts them, so the two agree on what an incident is. Only kind "incident": planned
// maintenance and notices are not alerted. An incident first seen already resolved is history, not news.
export function changes(open: Open[], items: Item[]): AlertEvent[] {
  const was = new Map(open.map((o) => [o.id, o]));
  const listed = new Set(items.map((i) => cut(i.id, 300)));
  const out: AlertEvent[] = [];
  for (const i of items) {
    const start = ms(i.start);
    if (start === null || i.kind !== "incident" || i.upcoming) continue; // no start, no row in incidents
    const id = cut(i.id, 300);
    const phase = cut(i.phase, 100);
    const before = was.get(id);
    const event = (kind: Change): AlertEvent => ({ incident: id, kind, phase, title: cut(i.title, 300), link: cut(i.link, 500), text: cut(i.update, TEXT_MAX), start, end: ms(i.end) });
    if (i.state !== "ok") {
      if (!before) out.push(event("opened")); // new, or a closed one open again
      else if (before.phase !== phase) out.push(event("updated"));
    } else if (before) out.push(event("resolved"));
  }
  // Open before and gone from the list now: src/d1.ts closes it. The vendor gave no end, so none is claimed.
  // One an older build stored that was only a page's own data (METADATA) closes without a word: it never was an incident.
  for (const o of open) if (!listed.has(o.id) && !METADATA.test(o.title)) out.push({ incident: o.id, kind: "resolved", phase: UNLISTED, title: o.title, link: o.link, text: "", start: o.started_at, end: null });
  return out;
}

// Which addresses may get alerts. HTTPS on its usual port, a host name rather than an IP address, nothing that names
// a private network, no user name or password. The kind follows the address: a Slack incoming webhook
// (https://hooks.slack.com/services/…) or a Discord one (discord.com or discordapp.com, /api/webhooks/…); anything
// else gets the generic signed JSON. A public name that resolves to a private address (such as *.nip.io) is not caught
// here: a deployed worker's fetch refuses names resolving to 0/8, 10/8, 127/8, 169.254/16, 172.16/12, 192.168/16,
// ::1, fc00::/7 and fe80::/10 (530, error 1016) and to Cloudflare's own addresses (409, error 1024), whatever the
// compatibility flags. https://developers.cloudflare.com/workers/runtime-apis/fetch/#outbound-fetch-ip-protections
// (read 2026-12-21). That protection is not in local workerd (`wrangler dev`). In Docker, src/node.ts checks the
// resolved address of every connection, redirects included.
// `local` is ALERTS_ALLOW_LOCAL, set only in .dev.vars: plain HTTP to this machine on a named port, kind by path.
export function address(raw: unknown, local = false): { url: string; kind: Kind } | { error: string } {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 500) return { error: "Paste a webhook address of at most 500 characters" };
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { error: "That is not a web address" };
  }
  if (u.username || u.password) return { error: "The address may not hold a user name or password" };
  u.hash = "";
  const host = u.hostname.replace(/\.$/, "").toLowerCase();
  const path = u.pathname;
  if (local && u.protocol === "http:" && (host === "127.0.0.1" || host === "localhost") && u.port) {
    return { url: u.href, kind: path.startsWith("/services/") ? "slack" : path.startsWith("/api/webhooks/") ? "discord" : "json" };
  }
  if (u.protocol !== "https:") return { error: "The address must start with https://" };
  if (u.port) return { error: "The address must use the usual port, 443" }; // the URL parser drops an explicit :443
  if (host.startsWith("[") || /^[\d.]+$/.test(host)) return { error: "Use a name, not an IP address" }; // the parser turns 0x7f.1 and the like into dotted form
  if (!host.includes(".") || /(^|\.)(localhost|local|internal)$/.test(host)) return { error: "That address is on a private network" };
  const kind: Kind = host === "hooks.slack.com" && path.startsWith("/services/") ? "slack" : (host === "discord.com" || host === "discordapp.com") && path.startsWith("/api/webhooks/") ? "discord" : "json";
  return { url: u.href, kind };
}

// What the API and the page show of an address: its host and last 4 characters. The address itself is a secret.
export const hint = (url: string) => `${new URL(url).hostname} …${url.slice(-4)}`;

export type Vendor = { id: string; name: string; page: string };
// What the database adds at send time (src/alerts.ts): the incident's impact word, the components it names, each
// stage it went through with its time, and other followed vendors naming the same provider. Missing stays missing.
export type Detail = { impact?: string | null; parts?: string[]; timeline?: { phase: string; at: number }[]; related?: Related[] };
export type Sendable = AlertEvent & Detail & { vendor: string; at: number };
// Where a message links: the stop link, the dashboard root (the wall lives in the browser), and the feed service the
// logo is fetched from by Slack's and Discord's servers ("" or undefined: no logos).
export type Links = { stop: string; wall: string; logos?: string };

export function headline(name: string, e: Pick<AlertEvent, "kind" | "phase">): string {
  if (e.kind === "opened") return `${name} is reporting an incident`;
  if (e.kind === "updated") return `${name} updated an incident: ${e.phase}`;
  return e.phase === UNLISTED ? `${name} no longer lists this incident` : `${name} marked an incident resolved`;
}

// The stage as one word and a colour. The word is always shown, never the colour alone. A stage word we do not know
// is shown as the vendor wrote it, in a neutral grey; a resolve with an unknown word says Resolved.
const STATES: [RegExp, string, number][] = [
  [/^investigating$/i, "Investigating", 0xd92d20],
  [/^identified$/i, "Identified", 0xdc6803],
  [/^monitoring$/i, "Monitoring", 0x2e90fa],
  [/^resolved$/i, "Resolved", 0x079455],
];
const NEUTRAL = 0x667085;
const GREY = 0x98a2b3;
export function state(e: Pick<AlertEvent, "kind" | "phase">): { word: string; color: number } {
  if (e.phase === UNLISTED) return { word: UNLISTED, color: GREY };
  const hit = STATES.find(([re]) => re.test(e.phase.trim()));
  if (hit) return { word: hit[1], color: hit[2] };
  if (e.kind === "resolved") return { word: "Resolved", color: 0x079455 };
  return { word: e.phase.trim() || "Incident", color: NEUTRAL };
}
const hexColor = (n: number) => `#${n.toString(16).toUpperCase().padStart(6, "0")}`;

// "45 min", "1 h 12 min", "2 d 3 h": from start to end, at least a minute.
export function duration(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  if (m < 24 * 60) return [`${Math.floor(m / 60)} h`, m % 60 ? `${m % 60} min` : ""].filter(Boolean).join(" ");
  const h = Math.floor(m / 60);
  return [`${Math.floor(h / 24)} d`, h % 24 ? `${h % 24} h` : ""].filter(Boolean).join(" ");
}

// The vendor's logo on the feed service, only where it is a PNG, JPEG or WebP: Slack and Discord do not show SVG.
const LOGOS = LOGO_INDEX as Record<string, { ext: string }>;
export function logo(base: string | undefined, vendor: string): string | undefined {
  const ext = Object.hasOwn(LOGOS, vendor) ? LOGOS[vendor].ext : "";
  return base && /^(png|jpe?g|webp)$/.test(ext) ? `${base.replace(/\/+$/, "")}/v1/logo/${vendor}` : undefined;
}

// Slack's formatting rules: &, < and > are escaped in text; a link is <url|label>, so its address may not hold | or >.
// Escaping < also means vendor text cannot write <!everyone> or <@U123>: Slack pings only through those.
const slackText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// Discord renders Markdown in embeds: every character that acts as markup is escaped, so vendor text cannot make links.
const discordText = (s: string) => s.replace(/[\\*_~`|[\]()<>#]/g, "\\$&");
// A vendor link is used only when it is a web address; parsing percent-encodes spaces, < and >.
function web(s: string): string | undefined {
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href.replace(/\|/g, "%7C") : undefined;
  } catch {
    return undefined;
  }
}
// The same, safe inside a Markdown link's parentheses.
const mdLink = (s: string) => s.replace(/\(/g, "%28").replace(/\)/g, "%29");
const source = (name: string) => `From ${name}'s status page · statuswire`;
const iso = (t: number | null) => (t == null ? null : new Date(t).toISOString());
const sec = (t: number) => Math.floor(t / 1000);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const hm = (d: Date) => `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
// Slack shows these in the reader's own time zone; the text after | is for clients that cannot.
const slackDate = (t: number) => { const d = new Date(t); return `<!date^${sec(t)}^{date_short_pretty} at {time}|${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} at ${hm(d)} UTC>`; };
const slackTime = (t: number) => `<!date^${sec(t)}^{time}|${hm(new Date(t))} UTC>`;
const parts = (e: Detail) => (e.parts ?? []).filter((p) => typeof p === "string" && p.trim()).map((p) => cut(p.trim(), 100));
// Discord's limits on an embed, cut to rather than refused: https://docs.discord.com/developers/resources/message
const EMBED = { title: 256, description: 4096, name: 256, value: 1024, footer: 2048, author: 256, total: 6000 };
type Field = { name: string; value: string; inline?: boolean };
type Embed = { author?: { name: string; icon_url?: string; url?: string }; title?: string; url?: string; description?: string; color: number; fields?: Field[]; footer?: { text: string }; timestamp?: string };
function fit(e: Embed): Embed {
  const fields = (e.fields ?? []).filter((f) => f.value).map((f) => ({ ...f, name: cut(f.name, EMBED.name), value: cut(f.value, EMBED.value) }));
  const out: Embed = { ...e, ...(e.title && { title: cut(e.title, EMBED.title) }), ...(e.description && { description: cut(e.description, EMBED.description) }), ...(e.author && { author: { ...e.author, name: cut(e.author.name, EMBED.author) } }), fields };
  const size = () => [out.title, out.description, out.author?.name, out.footer?.text, ...out.fields!.flatMap((f) => [f.name, f.value])].reduce((n, s) => n + (s?.length ?? 0), 0);
  while (size() > EMBED.total && out.fields!.length) out.fields!.pop(); // the last fields go first
  if (size() > EMBED.total) out.description = cut(out.description, Math.max(0, (out.description?.length ?? 0) - (size() - EMBED.total)));
  if (!out.fields!.length) delete out.fields;
  return out;
}

// One alert, as the body to send. Slack gets a new message per stage (its webhooks cannot edit); Discord's first
// message for an incident is edited as it changes (src/alerts.ts), so this is also the body of that edit.
export function alertBody(kind: Kind, v: Vendor, e: Sendable, links: Links): string {
  const head = headline(v.name, e);
  const title = cut(e.title, 300);
  const text = cut(e.text, TEXT_MAX);
  const link = web(e.link);
  const page = web(v.page) ?? link;
  const wall = web(links.wall);
  const { word, color } = state(e);
  const icon = logo(links.logos, v.id);
  const impact = e.impact?.trim() ? cut(e.impact.trim(), 50) : "";
  const shown = impact && impact[0].toUpperCase() + impact.slice(1); // "minor" as "Minor"
  const components = parts(e);
  const affected = components.join(", ");
  const ended = e.end != null && e.start != null && e.end >= e.start ? duration(e.end - e.start) : "";
  const timeline = (e.timeline ?? []).map((s) => ({ ...s, word: state({ kind: "updated", phase: s.phase }).word }));
  const together = relatedLine(e.related ?? []);
  if (kind === "slack") {
    const fields = [
      shown && `*Impact*\n${slackText(shown)}`,
      e.start != null && `*Started*\n${slackDate(e.start)}`,
      ended ? `*Duration*\n${ended}` : affected && `*Affected*\n${slackText(cut(affected, 1000))}`,
    ].filter((f): f is string => !!f).map((text) => ({ type: "mrkdwn", text }));
    const line = [timeline.map((s) => `${slackText(s.word)} ${slackTime(s.at)}`).join("  →  "), slackText(together)].filter(Boolean).join("  ·  ");
    const foot = [page && `<${slackText(page)}|${slackText(v.name)} status page>`, wall && `<${slackText(wall)}|Open your wall>`, slackText(source(v.name)), `<${slackText(links.stop)}|Stop these alerts>`].filter(Boolean).join("  ·  ");
    // At most 5 blocks, so Slack does not fold the message behind "Show more".
    const blocks = [
      { type: "context", elements: [...(icon ? [{ type: "image", image_url: icon, alt_text: v.name }] : []), { type: "mrkdwn", text: `*${slackText(v.name)}*  ·  ${slackText(word)}` }] },
      { type: "section", text: { type: "mrkdwn", text: [link ? `*<${slackText(link)}|${slackText(title)}>*` : `*${slackText(title)}*`, slackText(text)].filter(Boolean).join("\n") } },
      ...(fields.length ? [{ type: "section", fields }] : []),
      ...(line ? [{ type: "context", elements: [{ type: "mrkdwn", text: cut(line, 3000) }] }] : []),
      { type: "context", elements: [{ type: "mrkdwn", text: foot }] },
    ];
    return JSON.stringify({ text: slackText(`${head}: ${title}`), unfurl_links: false, unfurl_media: false, attachments: [{ color: hexColor(color), blocks }] });
  }
  if (kind === "discord") {
    const start = e.start != null ? sec(e.start) : null;
    const embed = fit({
      author: { name: `${v.name} · ${word}`, ...(icon && { icon_url: icon }), ...(page && { url: page }) },
      title: discordText(title), ...(link && { url: link }),
      description: [discordText(text), `[Stop these alerts](${mdLink(links.stop)})`].filter(Boolean).join("\n\n"),
      color,
      fields: [
        { name: "Status", value: discordText(word), inline: true },
        { name: "Impact", value: discordText(shown), inline: true },
        { name: "Started", value: start != null ? `<t:${start}:f> (<t:${start}:R>)` : "", inline: true },
        { name: "Duration", value: ended, inline: true },
        { name: "Affected", value: discordText(affected), inline: false },
        { name: "Timeline", value: timeline.map((s) => `${discordText(s.word)} <t:${sec(s.at)}:t>`).join("  →  "), inline: false },
        { name: "Also named", value: discordText(together), inline: false },
      ],
      footer: { text: source(v.name) }, timestamp: new Date(e.at).toISOString(),
    });
    const buttons = [page && { type: 2, style: 5, label: cut(`${v.name} status page`, 80), url: page }, wall && { type: 2, style: 5, label: "Open your wall", url: wall }].filter((b) => b && b.url.length <= 512);
    return JSON.stringify({
      embeds: [embed], ...(buttons.length && { components: [{ type: 1, components: buttons }] }),
      allowed_mentions: { parse: [] }, // vendor text such as @everyone pings nobody
    });
  }
  return JSON.stringify({
    type: `incident.${e.kind}`, text: `${head}: ${title}`,
    vendor: { id: v.id, name: v.name, page: v.page },
    incident: { id: e.incident, title, link: link ?? "", phase: e.phase, update: text, started_at: iso(e.start), ended_at: iso(e.end), impact: impact || null, components, status: word },
    at: new Date(e.at).toISOString(), stop: links.stop, related: e.related ?? [],
  });
}

// Discord only: the short new message posted when an incident ends, beside the edit of the first one, so the
// channel hears that it ended (an edit notifies nobody).
export function endedBody(v: Vendor, e: Sendable): string {
  const link = web(e.link);
  const title = discordText(cut(e.title, 300));
  return JSON.stringify({
    embeds: [fit({ title: headline(v.name, e), description: link ? `[${title}](${mdLink(link)})` : title, color: state(e).color, footer: { text: source(v.name) }, timestamp: new Date(e.at).toISOString() })],
    allowed_mentions: { parse: [] },
  });
}

// The message sent when an address is added, and when its owner asks for one.
export function testBody(kind: Kind, vendors: Vendor[], stop: string, at: number): string {
  const head = `statuswire test: alerts for ${vendors.length} ${vendors.length === 1 ? "service" : "services"} will be posted here`;
  const names = vendors.map((v) => v.name).join(", ");
  if (kind === "slack") {
    return JSON.stringify({
      text: slackText(head),
      blocks: [
        { type: "section", text: { type: "mrkdwn", text: `*${slackText(head)}*\n${slackText(names)}` } },
        { type: "context", elements: [{ type: "mrkdwn", text: `statuswire · <${slackText(stop)}|Stop these alerts>` }] },
      ],
    });
  }
  if (kind === "discord") {
    return JSON.stringify({ embeds: [{ title: head, description: `${discordText(names)}\n[Stop these alerts](${stop})`, color: 0x079455, footer: { text: "statuswire" }, timestamp: new Date(at).toISOString() }], allowed_mentions: { parse: [] } });
  }
  return JSON.stringify({ type: "test", text: head, vendors: vendors.map(({ id, name }) => ({ id, name })), at: new Date(at).toISOString(), stop });
}

export const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

// Standard Webhooks signing, for the generic kind: the signature is base64 HMAC-SHA256 of "id.timestamp.body" under
// the secret's bytes, and the secret is shown once as whsec_<base64>. The id stays the same on every retry, so a
// receiver can drop a repeat. Spec: https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
export const whsec = (secret: Uint8Array) => `whsec_${b64(secret)}`;
export async function signed(secret: Uint8Array, id: string, at: number, body: string): Promise<Record<string, string>> {
  const ts = String(Math.floor(at / 1000));
  const key = await crypto.subtle.importKey("raw", secret as Uint8Array<ArrayBuffer>, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${ts}.${body}`));
  return { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${b64(new Uint8Array(mac))}` };
}
