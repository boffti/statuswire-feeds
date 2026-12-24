// Webhook alerts on Cloudflare: the API at /v1/alerts and drain(), which the once-a-minute pass runs after the reader,
// inside the same lock. What is worth an alert and what is sent live in lib/alerts.ts. Everything here is off until
// the copy has an ALERTS_KEY secret (`wrangler secret put ALERTS_KEY`): the API then answers 404 and drain() is not run.
// Secrets: ALERTS_KEY encrypts stored addresses (AES-GCM, key derived with HKDF), keys their HMAC (one subscription per
// address) and the network value behind the cap of PER_NETWORK, and derives each subscription's stop key. A manage key is random, shown once, and stored only as a SHA-256
// hash. Nothing here logs an address, a key, a token or a request; the only log lines are counts and database errors.
import { address, alertBody, b64, type Detail, endedBody, hint, type Kind, type Links, type Sendable, signed, testBody, type Vendor, whsec } from "../lib/alerts.ts";
import { related } from "../lib/correlate.ts";
import { POPULAR } from "../lib/feeds.ts";
import { capped } from "./body.ts";
import type { Sql } from "./d1.ts";
import { limitKey } from "./ip.ts";

export type AlertEnv = {
  ALERTS_KEY?: string;
  ALERT_LIMIT?: RateLimit; // writes: 10 a minute per address (wrangler.jsonc)
  LIMIT?: RateLimit; // reads of one subscription share the files' limit
  ALERTS_APP_URL?: string; // where stop links point: the dashboard. Required with ALERTS_KEY (`unset`)
  ALERTS_LOGO_URL?: string; // the feed service Slack and Discord fetch vendor logos from; unset or "" for no logos
  ALERTS_MAX?: string; // subscriptions this copy takes, 10,000 when unset
  ALERTS_PER_NETWORK?: string; // "off": no cap per network. Only src/node.ts sets it, on a copy that cannot tell visitors apart
  ALERTS_ALLOW_LOCAL?: string; // "on" only in .dev.vars: plain HTTP to this machine, for local testing
  SLACK_CLIENT_ID?: string;
  SLACK_CLIENT_SECRET?: string;
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
};
export type Io = { sql: Sql; fetch: typeof fetch; now: () => number; sleep?: (ms: number) => Promise<void> };

const CATALOG = new Map<string, Vendor>(POPULAR.map((v) => [v.id, { id: v.id, name: v.name, page: v.page }]));
const UA = "statuswire/0.1 (+webhook alerts)";
const MAX_VENDORS = 100;
const TESTS_PER_HOUR = 5;
const PER_HOUR = 20; // messages per subscription per rolling hour; more are dropped
const PER_PASS = 5; // messages per subscription per pass, 1 second apart
const PASS_MAX = 300; // messages per pass
const LANES = 6; // subscriptions sent to at once (Cloudflare's limit on open connections)
const RETRY_MIN = [1, 5, 15, 60]; // minutes before tries 2 to 5; then the send has failed
const PAUSE_AFTER = 3; // failed sends in a row
const PER_NETWORK = 10; // active (not paused) subscriptions made from one network
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const enc = new TextEncoder();
const b64url = (b: Uint8Array) => b64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const sha256 = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));
async function hmac(key: string, text: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(text)));
}
// Compares in time that does not depend on where the bytes differ. Both sides are SHA-256 hashes, so equal in length.
function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}
// The stop key is never stored: base64url(HMAC-SHA256(ALERTS_KEY, "stop:" + id)), worked out again when needed.
export const stopKey = async (key: string, id: string) => b64url(await hmac(key, `stop:${id}`));
// Every alert carries a stop link to the dashboard, so alerts need ALERTS_APP_URL as well as ALERTS_KEY. A copy with the
// key and no dashboard says so (the API answers 503 with this text, and each pass logs it) and records and sends nothing,
// rather than send links to someone else's dashboard. No address here ever defaults to the hosted service.
export const unset = (env: AlertEnv) => (env.ALERTS_KEY && !env.ALERTS_APP_URL?.trim() ? "Alerts are not set up on this copy: ALERTS_APP_URL, the dashboard that stop links open, is not set" : undefined);
const app = (env: AlertEnv) => env.ALERTS_APP_URL!.trim().replace(/\/+$/, "");
const stopLink = async (env: AlertEnv, id: string) => `${app(env)}/alerts#stop=${id}.${await stopKey(env.ALERTS_KEY!, id)}`;
// Unset or "" ALERTS_LOGO_URL: messages carry no logo.
const links = async (env: AlertEnv, id: string): Promise<Links> => ({ stop: await stopLink(env, id), wall: `${app(env)}/`, logos: env.ALERTS_LOGO_URL || undefined });
// AES-GCM with a key derived from ALERTS_KEY by HKDF. The row's id is the additional data, so a value copied into
// another row does not decrypt.
async function aes(key: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", enc.encode(key), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: enc.encode("statuswire alerts: stored addresses") }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function seal(key: CryptoKey, id: string, plain: Uint8Array): Promise<string> {
  const iv = random(12);
  return `${b64(iv)}.${b64(new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(id) }, key, plain as Uint8Array<ArrayBuffer>)))}`;
}
async function unseal(key: CryptoKey, id: string, sealed: string): Promise<Uint8Array> {
  const [iv, ct] = sealed.split(".").map(unb64);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: enc.encode(id) }, key, ct));
}

// Every answer: any page may call it, with no cookies; never kept; data, never a page.
const HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "strict-transport-security": "max-age=31536000",
};
const answer = (status: number, body?: unknown, extra: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { ...HEADERS, ...(body !== undefined && { "content-type": "application/json; charset=utf-8" }), ...extra } });
const no = (status: number, error: string, extra?: Record<string, string>) => answer(status, { error }, extra);

// One send's outcome: the status code (0 for no answer), and for Slack and Discord the first 100 characters of an
// error body, to say why. Nothing else of the answer is kept, except, when `read` asks, the id of the message Discord
// made (wait=true), so it can be edited later. Redirects are not followed: a 3xx is a failure.
type Sent = { status: number; reason?: string; wait?: number; message?: string };
const ok = (s: Sent) => s.status >= 200 && s.status < 300;
function retryAfter(h: string | null, now: number): number {
  if (!h) return 0;
  const n = Number(h);
  const wait = Number.isFinite(n) ? n * 1000 : Date.parse(h) - now;
  return Number.isFinite(wait) ? Math.min(Math.max(wait, 0), DAY) : 0; // ponytail: a day at most, whatever is asked
}
async function post(io: Io, kind: Kind, url: string, body: string, sign: Uint8Array | undefined, id: string, method = "POST", read = false): Promise<Sent> {
  try {
    const headers = { "content-type": "application/json", "user-agent": UA, ...(sign && (await signed(sign, id, io.now(), body))) };
    const res = await io.fetch(url, { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(8000) });
    let reason: string | undefined;
    let message: string | undefined;
    if (!(res.status >= 200 && res.status < 300) && kind !== "json") reason = (await res.text()).slice(0, 100).replace(/[\u0000-\u001f]+/g, " ").trim() || undefined;
    else if (read) {
      const got = (await res.json().catch(() => undefined)) as { id?: unknown } | undefined;
      if (typeof got?.id === "string" && /^\d{1,30}$/.test(got.id)) message = got.id; // a Discord id, safe in a path
    } else await res.body?.cancel();
    return { status: res.status, ...(reason && { reason }), ...(message && { message }), wait: retryAfter(res.headers.get("retry-after"), io.now()) };
  } catch {
    return { status: 0 };
  }
}
const LABEL: Record<Kind, string> = { slack: "Slack", discord: "Discord", json: "The address" };
function why(kind: Kind, s: Sent): string {
  if (s.status === 0) return `${LABEL[kind]} did not answer: check the address`;
  if (s.status >= 300 && s.status < 400) return `${LABEL[kind]} answered ${s.status}, a redirect, which alerts do not follow: use the address it points to`;
  return `${LABEL[kind]} answered ${s.status}${s.reason ? ` (${s.reason})` : ""}: check the address`;
}

// Add to Slack and Add to Discord: the one-time code from the consent page is exchanged, with the app's client
// secret, for the channel's webhook address. Only that address (and Slack's channel name) is kept; the access token,
// refresh token and workspace, server and user ids in the answer are dropped here and never stored or logged.
// Slack: oauth.v2.access, POST, application/x-www-form-urlencoded, with `code` and `redirect_uri`; the client id and
// secret by HTTP Basic, as Slack recommends. https://docs.slack.dev/reference/methods/oauth.v2.access (read 2026-12-21).
// The answer's `incoming_webhook.url` and `.channel`: https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks
// Discord: POST to /api/oauth2/token, form-encoded only, grant_type=authorization_code, code, redirect_uri, client_id
// and client_secret; the answer's `webhook.url`. https://docs.discord.com/developers/topics/oauth2 (read 2026-12-21).
const TOKEN = { slack: "https://slack.com/api/oauth.v2.access", discord: "https://discord.com/api/oauth2/token" };
export const apps = (env: AlertEnv) => ({
  ...(env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET && { slack: env.SLACK_CLIENT_ID }),
  ...(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET && { discord: env.DISCORD_CLIENT_ID }),
});
async function exchange(io: Io, env: AlertEnv, provider: "slack" | "discord", code: string, redirect: string): Promise<{ url: string; channel?: string } | { error: string }> {
  const name = provider === "slack" ? "Slack" : "Discord";
  const [id, secret] = provider === "slack" ? [env.SLACK_CLIENT_ID, env.SLACK_CLIENT_SECRET] : [env.DISCORD_CLIENT_ID, env.DISCORD_CLIENT_SECRET];
  if (!id || !secret) return { error: `Add to ${name} is not set up on this copy. Paste a webhook address instead.` };
  const form = new URLSearchParams(provider === "slack" ? { code, redirect_uri: redirect } : { grant_type: "authorization_code", code, redirect_uri: redirect, client_id: id, client_secret: secret });
  let got: unknown;
  try {
    const res = await io.fetch(TOKEN[provider], {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(8000), body: form,
      headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": UA, ...(provider === "slack" && { authorization: `Basic ${btoa(`${id}:${secret}`)}` }) },
    });
    got = res.ok ? await res.json() : (await res.body?.cancel(), undefined);
  } catch {
    got = undefined;
  }
  const a = got as { ok?: boolean; incoming_webhook?: { url?: unknown; channel?: unknown }; webhook?: { url?: unknown } } | undefined;
  const url = provider === "slack" ? (a?.ok === true ? a.incoming_webhook?.url : undefined) : a?.webhook?.url;
  if (typeof url !== "string") return { error: `${name} did not accept the sign-in, try again` };
  const channel = provider === "slack" && typeof a?.incoming_webhook?.channel === "string" ? a.incoming_webhook.channel.slice(0, 100) : undefined;
  return { url, ...(channel && { channel }) };
}

function pick(v: unknown): string[] | string {
  if (!Array.isArray(v) || !v.length) return "Pick at least one vendor";
  if (v.length > MAX_VENDORS) return `Pick at most ${MAX_VENDORS} vendors`;
  if (!v.every((x) => typeof x === "string" && CATALOG.has(x))) return "One of the vendors is not in the catalogue"; // not echoed back
  return [...new Set(v as string[])];
}
const names = (ids: string[]) => ids.map((id) => CATALOG.get(id) ?? { id, name: id, page: "" });

type SubRow = { id: string; url_enc: string; hint: string; kind: Kind; channel: string | null; vendors: string; sign_enc: string | null; manage_hash: string; created_at: number; paused: string | null; net: string | null; last: string | null; dropped: number };
const LOAD = `SELECT id, url_enc, hint, kind, channel, vendors, sign_enc, manage_hash, created_at, paused, net,
  (SELECT json_array(at, status) FROM alert_sends WHERE sub = s.id AND at IS NOT NULL ORDER BY at DESC LIMIT 1) AS last,
  (SELECT COUNT(*) FROM alert_sends WHERE sub = s.id AND state = 'dropped') AS dropped
FROM alert_subs s WHERE id = ?`;
const view = (r: SubRow) => {
  const last = r.last ? (JSON.parse(r.last) as [number, number]) : undefined;
  return { id: r.id, hint: r.hint, kind: r.kind, channel: r.channel, vendors: JSON.parse(r.vendors) as string[], paused: r.paused, last: last ? { at: new Date(last[0]).toISOString(), status: last[1] } : null, dropped: r.dropped, created_at: new Date(r.created_at).toISOString() };
};
const bearer = (request: Request) => /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(request.headers.get("authorization") ?? "")?.[1];
// A test message, counted against TESTS_PER_HOUR in one statement: no row back means over the limit.
const TEST = `UPDATE alert_subs SET tests = CASE WHEN tests_from <= ?1 THEN 1 ELSE tests + 1 END, tests_from = CASE WHEN tests_from <= ?1 THEN ?2 ELSE tests_from END
WHERE id = ?3 AND (tests_from <= ?1 OR tests < ${TESTS_PER_HOUR}) RETURNING id`;

// Whether a network has all the active subscriptions it may, on adding one and on turning one back on.
const crowded = async (env: AlertEnv, io: Io, net: string) =>
  env.ALERTS_PER_NETWORK !== "off" && (await io.sql.prepare("SELECT COUNT(*) AS n FROM alert_subs WHERE net = ? AND paused IS NULL").bind(net).all<{ n: number }>()).results[0].n >= PER_NETWORK;
const full = `This network already has ${PER_NETWORK} alert subscriptions. Stop one before adding another.`;

async function body(request: Request): Promise<Record<string, unknown> | undefined> {
  const raw = await capped(request, 16 * 1024);
  try {
    const v = raw && JSON.parse(new TextDecoder().decode(raw));
    return v && typeof v === "object" && !Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

// /v1/alerts and below. docs/alerts.md documents the API; the dashboard's Alerts page (lib/alerts.ts there) is its client.
export async function alerts(request: Request, env: AlertEnv, io: Io): Promise<Response> {
  if (request.method === "OPTIONS") return answer(204);
  const key = env.ALERTS_KEY;
  if (!key) return no(404, "Alerts are off on this copy");
  const missing = unset(env);
  if (missing) return no(503, missing);
  const m = /^\/v1\/alerts(?:\/([0-9a-f-]{36})(\/test)?)?\/?$/.exec(new URL(request.url).pathname);
  if (!m) return no(404, "Not found. Try /v1/alerts");
  const [, id, test] = m;
  const method = request.method;
  if (!id && method === "GET") return answer(200, { on: true, ...apps(env) });
  if (!(id ? (test ? ["POST"] : ["GET", "PATCH", "DELETE"]) : ["POST"]).includes(method)) return no(405, "That method is not used here");
  // Changes count against ALERT_LIMIT, 10 a minute; reading one subscription against the files' limit. Keyed as /mcp
  // is (src/ip.ts); the key is not stored or logged.
  const limit = method === "GET" ? env.LIMIT : env.ALERT_LIMIT;
  if (limit && !(await limit.limit({ key: limitKey(request.headers.get("cf-connecting-ip")) })).success) return no(429, "Too many changes from this network. Try again in a minute.", { "retry-after": "60" });
  try {
    if (!id) return await create(request, env, io, key);
    const [row] = (await io.sql.prepare(LOAD).bind(id).all<SubRow>()).results;
    if (!row) return no(404, "No alerts with that id. They may have been stopped.");
    const given = bearer(request);
    const hash = given && (await sha256(given));
    const manager = !!hash && same(hash, unhex(row.manage_hash));
    if (method === "DELETE") {
      if (!manager && !(hash && same(hash, await sha256(await stopKey(key, id))))) return no(401, "That key does not open these alerts");
      await io.sql.batch(["alert_sends", "alert_messages"].map((t) => io.sql.prepare(`DELETE FROM ${t} WHERE sub = ?`).bind(id)).concat(io.sql.prepare("DELETE FROM alert_subs WHERE id = ?").bind(id)));
      return answer(204);
    }
    if (!manager) return no(401, "That key does not open these alerts");
    if (method === "GET") return answer(200, view(row));
    if (method === "PATCH") {
      const vendors = pick((await body(request))?.vendors);
      if (typeof vendors === "string") return no(400, vendors);
      await io.sql.prepare("UPDATE alert_subs SET vendors = ? WHERE id = ?").bind(JSON.stringify(vendors), id).all();
      return answer(200, view({ ...row, vendors: JSON.stringify(vendors) }));
    }
    // POST /v1/alerts/:id/test. A 2xx turns a paused subscription back on, but not past its network's cap.
    if (row.paused && row.net && (await crowded(env, io, row.net))) return no(429, full);
    const now = io.now();
    if (!(await io.sql.prepare(TEST).bind(now - HOUR, now, id).all()).results.length) return no(429, `At most ${TESTS_PER_HOUR} test messages an hour. Try again later.`, { "retry-after": "3600" });
    const aesKey = await aes(key);
    const url = new TextDecoder().decode(await unseal(aesKey, id, row.url_enc));
    const sign = row.sign_enc ? await unseal(aesKey, id, row.sign_enc) : undefined;
    const sent = await post(io, row.kind, url, testBody(row.kind, names(JSON.parse(row.vendors)), await stopLink(env, id), now), sign, `test_${b64url(random(12))}`);
    if (!ok(sent)) return no(422, why(row.kind, sent));
    await io.sql.prepare("UPDATE alert_subs SET paused = NULL, paused_at = NULL, fails = 0 WHERE id = ?").bind(id).all();
    return answer(200, { ok: true });
  } catch (e) {
    console.error(`alerts: a request failed: ${e instanceof Error ? e.message : e}`);
    return no(503, "Alerts could not be reached just now. Try again in a minute.", { "retry-after": "60" });
  }
}

async function create(request: Request, env: AlertEnv, io: Io, key: string): Promise<Response> {
  const b = await body(request);
  if (!b) return no(400, "Send a JSON object");
  const vendors = pick(b.vendors);
  if (typeof vendors === "string") return no(400, vendors);
  const set = Number.parseInt(env.ALERTS_MAX ?? "", 10);
  const max = set > 0 ? set : 10_000;
  const [{ n }] = (await io.sql.prepare("SELECT COUNT(*) AS n FROM alert_subs").all<{ n: number }>()).results;
  if (n >= max) return no(503, "This copy has as many alert subscriptions as it can take");
  // At most PER_NETWORK active subscriptions per network, so a few networks cannot fill ALERTS_MAX with addresses of
  // their own. Stored as 16 bits of an HMAC of the network (IPv4, or IPv6 by /48), never the IP address: a value is
  // shared by about 65,000 IPv4 addresses. ponytail: counted before the test send, so requests racing in the same
  // second can pass the cap by a few; ALERT_LIMIT (10 a minute) bounds that.
  const net = hex(await hmac(key, `net:${limitKey(request.headers.get("cf-connecting-ip"), 48)}`)).slice(0, 4);
  if (await crowded(env, io, net)) return no(429, full);
  let raw: unknown = b.url;
  let channel: string | undefined;
  if (raw === undefined) {
    const { provider, code, redirect_uri } = b;
    if ((provider !== "slack" && provider !== "discord") || typeof code !== "string" || !code || code.length > 500 || typeof redirect_uri !== "string" || !/^https?:\/\//.test(redirect_uri) || redirect_uri.length > 500) {
      return no(400, "Send a webhook address, or a provider with its code and redirect_uri");
    }
    const got = await exchange(io, env, provider, code, redirect_uri);
    if ("error" in got) return no(400, got.error);
    ({ url: raw, channel } = got);
  }
  const checked = address(raw, env.ALERTS_ALLOW_LOCAL === "on");
  if ("error" in checked) return no(400, checked.error);
  const { url, kind } = checked;
  const mac = hex(await hmac(key, `url:${url}`));
  const taken = "This address already has alerts. Change them from the browser that added them, or stop them with the link in any alert.";
  if ((await io.sql.prepare("SELECT 1 FROM alert_subs WHERE url_mac = ?").bind(mac).all()).results.length) return no(409, taken);
  const id = crypto.randomUUID();
  const manage = b64url(random(32));
  const sign = kind === "json" ? random(32) : undefined;
  const now = io.now();
  // Nothing is stored unless the test gets a 2xx answer.
  const sent = await post(io, kind, url, testBody(kind, names(vendors), await stopLink(env, id), now), sign, `test_${b64url(random(12))}`);
  if (!ok(sent)) return no(422, why(kind, sent));
  const aesKey = await aes(key);
  try {
    await io.sql.prepare(`INSERT INTO alert_subs (id, url_enc, url_mac, hint, kind, channel, vendors, sign_enc, manage_hash, created_at, tests, tests_from, net) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
      .bind(id, await seal(aesKey, id, enc.encode(url)), mac, hint(url), kind, channel ?? null, JSON.stringify(vendors), sign ? await seal(aesKey, id, sign) : null, hex(await sha256(manage)), now, now, net).all();
  } catch (e) {
    if (String(e instanceof Error ? e.message : e).includes("UNIQUE")) return no(409, taken); // added twice at once
    throw e;
  }
  return answer(201, { id, manage, hint: hint(url), kind, ...(channel && { channel }), ...(sign && { secret: whsec(sign) }) });
}

// ---- drain(): after each reader pass, inside the pass lock ----

// Fan out each event not yet handled to every subscription that lists its vendor, is not paused and was made before
// the event; then move the cursor past them. Merge: of several due sends for one incident, only the newest goes, the
// rest become `merged`, so the message shows the incident's stage now. Purge: events and sends after 30 days, a paused
// subscription 90 days after it was paused; Discord message ids (alert_messages) with them. All in one batch, so one
// transaction.
const FAN_OUT = `INSERT OR IGNORE INTO alert_sends (sub, event, state, tries, next_at, made)
SELECT s.id, e.seq, 'due', 0, ?1, ?1 FROM alert_events e JOIN alert_subs s ON s.paused IS NULL AND s.created_at <= e.at
  AND EXISTS (SELECT 1 FROM json_each(s.vendors) WHERE value = e.vendor)
WHERE e.seq > COALESCE((SELECT seq FROM alert_cursor WHERE name = 'fanout'), 0)`;
const CURSOR = `INSERT INTO alert_cursor (name, seq) SELECT 'fanout', seq FROM (SELECT MAX(seq) AS seq FROM alert_events) WHERE seq IS NOT NULL
ON CONFLICT (name) DO UPDATE SET seq = excluded.seq`;
const MERGE = `UPDATE alert_sends SET state = 'merged' WHERE state = 'due' AND EXISTS (
  SELECT 1 FROM alert_sends n JOIN alert_events ne ON ne.seq = n.event JOIN alert_events oe ON oe.seq = alert_sends.event
  WHERE n.sub = alert_sends.sub AND n.state = 'due' AND n.event > alert_sends.event AND ne.vendor = oe.vendor AND ne.incident = oe.incident)`;
const PURGE = [
  "DELETE FROM alert_sends WHERE sub IN (SELECT id FROM alert_subs WHERE paused_at < ?1)",
  "DELETE FROM alert_messages WHERE sub IN (SELECT id FROM alert_subs WHERE paused_at < ?1)",
  "DELETE FROM alert_subs WHERE paused_at < ?1",
  "DELETE FROM alert_sends WHERE made < ?1",
  "DELETE FROM alert_messages WHERE made < ?1",
  "DELETE FROM alert_events WHERE at < ?",
  "DELETE FROM alert_sends WHERE event NOT IN (SELECT seq FROM alert_events)",
];
type Due = { sub: string; event: number; tries: number; kind: Kind; url_enc: string; sign_enc: string | null; vendors: string; recent: number; vendor: string; incident: string; change: Sendable["kind"]; phase: string; title: string; link: string; text: string; started_at: number | null; ended_at: number | null; at: number };
const DUE = `SELECT d.sub, d.event, d.tries, s.kind, s.url_enc, s.sign_enc, s.vendors,
  (SELECT COUNT(*) FROM alert_sends x WHERE x.sub = d.sub AND x.state = 'sent' AND x.at > ?1) AS recent,
  e.vendor, e.incident, e.kind AS change, e.phase, e.title, e.link, e.text, e.started_at, e.ended_at, e.at
FROM alert_sends d JOIN alert_subs s ON s.id = d.sub JOIN alert_events e ON e.seq = d.event
WHERE d.state = 'due' AND d.next_at <= ?2 AND s.paused IS NULL ORDER BY d.sub, d.event LIMIT 5000`;

// What a message adds to the event, read at send time: the incident's impact and components, its stages (each change
// of stage with its first time), and the open incidents of the subscription's other vendors that started within an
// hour of it, with their text, to find a provider both name (lib/correlate.ts). Nothing is said that is not stored.
const INCIDENT = `SELECT impact, parts, title, (SELECT json_group_array(json_array(at, n, phase, body, step_text)) FROM incident_updates u
  WHERE u.vendor = i.vendor AND u.incident = i.id) AS steps FROM incidents i WHERE vendor = ? AND id = ?`;
const OTHERS = `SELECT vendor, title, started_at, (SELECT group_concat(body || ' ' || COALESCE(step_text, ''), ' ') FROM incident_updates u
  WHERE u.vendor = i.vendor AND u.incident = i.id) AS text
FROM incidents i WHERE vendor IN (SELECT value FROM json_each(?1)) AND vendor != ?2 AND kind = 'incident' AND state != 'ok' AND upcoming = 0
  AND started_at BETWEEN ?3 AND ?4 LIMIT 200`;
async function detail(sql: Sql, d: Due): Promise<Detail> {
  const [row] = (await sql.prepare(INCIDENT).bind(d.vendor, d.incident).all<{ impact: string | null; parts: string | null; title: string; steps: string }>()).results;
  if (!row) return {};
  const steps = (JSON.parse(row.steps) as [number, number, string, string, string | null][]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const timeline = steps.filter((s, k) => s[2] && (!k || s[2].toLowerCase() !== steps[k - 1][2].toLowerCase())).map(([at, , phase]) => ({ phase, at }));
  let parts: string[] | undefined;
  try {
    const p = row.parts ? JSON.parse(row.parts) : undefined;
    parts = Array.isArray(p) ? p.filter((x) => typeof x === "string") : undefined;
  } catch {
    parts = undefined;
  }
  const start = d.started_at ?? 0;
  const others = d.started_at == null ? [] : (await sql.prepare(OTHERS).bind(d.vendors, d.vendor, start - 3_600_000, start + 3_600_000).all<{ vendor: string; title: string; started_at: number; text: string | null }>()).results;
  const text = [row.title, d.text, ...steps.flatMap((s) => [s[3], s[4] ?? ""])].join(" ");
  return {
    impact: row.impact, ...(parts && { parts }), timeline: timeline.slice(-8),
    related: related({ vendor: d.vendor, text, start }, others.map((o) => ({ vendor: o.vendor, name: CATALOG.get(o.vendor)?.name ?? o.vendor, text: `${o.title} ${o.text ?? ""}`, start: o.started_at }))),
  };
}

// Discord: one message per incident, edited as it changes. The first send POSTs with wait=true and keeps the message's
// id; later ones PATCH that message (an edit notifies nobody); the end also POSTs a short new message, so the channel
// hears it. If the PATCH answers 404 (the message was deleted) a new full message is posted instead, and its id kept:
// that 404 neither fails the send nor pauses the subscription. Only the POST's answer can do that.
// https://docs.discord.com/developers/resources/webhook (Execute Webhook, Edit Webhook Message; read 2026-12-21)
function discordUrl(url: string, message?: string): string {
  const u = new URL(url);
  if (message) u.pathname = `${u.pathname.replace(/\/+$/, "")}/messages/${message}`;
  else u.searchParams.set("wait", "true");
  u.searchParams.set("with_components", "true"); // link buttons from a webhook no application owns
  return u.href;
}
const KEEP = `INSERT INTO alert_messages (sub, vendor, incident, message_id, made) VALUES (?, ?, ?, ?, ?)
ON CONFLICT (sub, vendor, incident) DO UPDATE SET message_id = excluded.message_id, made = excluded.made`;
async function discord(io: Io, url: string, d: Due, v: Vendor, e: Sendable, l: Links): Promise<Sent> {
  const body = alertBody("discord", v, e, l);
  const fresh = async () => {
    const s = await post(io, "discord", discordUrl(url), body, undefined, "", "POST", true);
    if (ok(s) && s.message) await io.sql.prepare(KEEP).bind(d.sub, d.vendor, d.incident, s.message, io.now()).all();
    return s;
  };
  const [kept] = (await io.sql.prepare("SELECT message_id FROM alert_messages WHERE sub = ? AND vendor = ? AND incident = ?").bind(d.sub, d.vendor, d.incident).all<{ message_id: string }>()).results;
  if (e.kind === "opened" || !kept) return fresh();
  const s = await post(io, "discord", discordUrl(url, kept.message_id), body, undefined, "", "PATCH");
  if (s.status === 404) return fresh();
  if (!ok(s) || e.kind !== "resolved") return s;
  return post(io, "discord", url, endedBody(v, e), undefined, "");
}

// Paused at once: the address is gone (404, 410), or Discord refuses it (401, 403). Discord's rate-limit docs say not
// to use a webhook again after a 404, and count 401, 403 and 429 against a ban of the worker's address.
const gone = (kind: Kind, status: number) => status === 404 || status === 410 || (kind === "discord" && (status === 401 || status === 403));
// Tried again later: no answer, 429 or 5xx. Any other failure (a redirect, another 4xx) would fail the same way again.
const retry = (status: number) => status === 0 || status === 429 || status >= 500;

export type Drained = { sent: number; retrying: number; failed: number; paused: number; dropped: number };

export async function drain(io: Io, env: AlertEnv): Promise<Drained> {
  const key = env.ALERTS_KEY!;
  const sql = io.sql;
  const sleep = io.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = io.now();
  await sql.batch([
    ...PURGE.slice(0, 3).map((q) => sql.prepare(q).bind(now - 90 * DAY)), ...PURGE.slice(3, 6).map((q) => sql.prepare(q).bind(now - 30 * DAY)), sql.prepare(PURGE[6]),
    sql.prepare(FAN_OUT).bind(now), sql.prepare(CURSOR), sql.prepare(MERGE),
  ]);
  const due = (await sql.prepare(DUE).bind(now - HOUR, now).all<Due>()).results;
  const out: Drained = { sent: 0, retrying: 0, failed: 0, paused: 0, dropped: 0 };
  // Per subscription: what the hourly cap leaves room for, PER_PASS of it now, the rest of the room on later passes;
  // past the room, dropped. PASS_MAX across all of them; what is left over waits for the next pass.
  const bySub = new Map<string, Due[]>();
  for (const d of due) bySub.set(d.sub, [...(bySub.get(d.sub) ?? []), d]);
  const plan: Due[][] = [];
  const drop: Due[] = [];
  let budget = PASS_MAX;
  for (const list of bySub.values()) {
    const room = Math.max(0, PER_HOUR - list[0].recent);
    drop.push(...list.slice(room));
    const go = list.slice(0, Math.min(room, PER_PASS, budget));
    budget -= go.length;
    if (go.length) plan.push(go);
  }
  if (drop.length) await sql.batch(drop.map((d) => sql.prepare("UPDATE alert_sends SET state = 'dropped' WHERE sub = ? AND event = ?").bind(d.sub, d.event)));
  out.dropped = drop.length;
  const aesKey = plan.length ? await aes(key) : undefined;

  const pause = async (sub: string, why: string) => {
    out.paused++;
    await sql.batch([
      sql.prepare("UPDATE alert_subs SET paused = ?, paused_at = ? WHERE id = ?").bind(why, io.now(), sub),
      sql.prepare("UPDATE alert_sends SET state = 'failed' WHERE sub = ? AND state = 'due'").bind(sub),
    ]);
  };
  // One subscription's sends, one at a time, a second apart. Stops when it is paused.
  const one = async (list: Due[]) => {
    const first = list[0];
    const url = new TextDecoder().decode(await unseal(aesKey!, first.sub, first.url_enc));
    const sign = first.sign_enc ? await unseal(aesKey!, first.sub, first.sign_enc) : undefined;
    const l = await links(env, first.sub);
    for (const [k, d] of list.entries()) {
      if (k) await sleep(1000);
      const v = CATALOG.get(d.vendor) ?? { id: d.vendor, name: d.vendor, page: "" };
      const e: Sendable = { vendor: d.vendor, incident: d.incident, kind: d.change, phase: d.phase, title: d.title, link: d.link, text: d.text, start: d.started_at, end: d.ended_at, at: d.at, ...(await detail(sql, d)) };
      const s = d.kind === "discord" ? await discord(io, url, d, v, e, l) : await post(io, d.kind, url, alertBody(d.kind, v, e, l), sign, `msg_${d.sub}_${d.event}`);
      const at = io.now();
      const tries = d.tries + 1;
      const mark = (state: string, next = at) => sql.prepare("UPDATE alert_sends SET state = ?, tries = ?, status = ?, at = ?, next_at = ? WHERE sub = ? AND event = ?").bind(state, tries, s.status, at, next, d.sub, d.event);
      if (ok(s)) {
        out.sent++;
        await sql.batch([mark("sent"), sql.prepare("UPDATE alert_subs SET fails = 0 WHERE id = ?").bind(d.sub)]);
      } else if (gone(d.kind, s.status)) {
        out.failed++;
        await sql.batch([mark("failed")]);
        await pause(d.sub, `the address no longer exists (${why(d.kind, s).replace(/: check the address$/, "")})`);
        return;
      } else if (retry(s.status) && tries < 5) {
        out.retrying++;
        await sql.batch([mark("due", at + Math.max(RETRY_MIN[tries - 1] * 60_000, s.wait ?? 0))]);
      } else {
        out.failed++;
        await sql.batch([mark("failed")]);
        const [{ fails }] = (await sql.prepare("UPDATE alert_subs SET fails = fails + 1 WHERE id = ? RETURNING fails").bind(d.sub).all<{ fails: number }>()).results;
        if (fails >= PAUSE_AFTER) return void (await pause(d.sub, `stopped answering (${why(d.kind, s).replace(/: check the address$/, "")})`));
      }
    }
  };
  // LANES subscriptions at once. One that throws (a row that will not decrypt) costs only its own sends this pass.
  await Promise.all(Array.from({ length: LANES }, async () => {
    for (let list = plan.shift(); list; list = plan.shift()) await one(list).catch((e) => console.error(`alerts: sends for one subscription stopped: ${e instanceof Error ? e.message : e}`));
  }));
  return out;
}
