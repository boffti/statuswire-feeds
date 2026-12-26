// statuswire-feeds on Cloudflare. A cron trigger runs one reader pass a minute; the fetch handler serves
// what the reader published. All the logic lives in lib/, which knows nothing about Cloudflare.
import { POPULAR } from "../lib/feeds.ts";
import { cycle, DETAIL_DAYS, detail, SNAPSHOT } from "../lib/reader.ts";
import { alone, d1, r2 } from "./d1.ts";
import { HEALTH, HEALTH_DAYS, health } from "../lib/health.ts";
import NUMBERS from "../lib/numbers.json" with { type: "json" };
import { badge, badgeState, base64, type Logo, type Look, look, lookQuery, pill } from "../lib/badge.ts";
import { known, type Shape, type Snapshot, type Theme, yourApp } from "../lib/your-app.ts";
import LOGO_INDEX from "../lib/logos.json" with { type: "json" };
import DEPENDENCIES from "../lib/dependencies.json" with { type: "json" };
import GRAPH from "../lib/graph.json" with { type: "json" };
import { createMcpHandler, originValidationResponse } from "@modelcontextprotocol/server";
import { mcpServer, type Current } from "../lib/mcp.ts";
import { counter } from "./counts.ts";
import { fromClaude, limitKey } from "./ip.ts";
import { capped } from "./body.ts";
import { type AlertEnv, alerts, drain, unset } from "./alerts.ts";
import { ask } from "./ask.ts";

// LIMIT is optional: a copy deployed without the rate-limit binding simply has no limit. LOGOS is the logos/ folder,
// served as static files through this code (wrangler.jsonc, `assets`).
// MCP_COUNT "on" keeps usage counts for /mcp and the statuswire command in the database (src/counts.ts); anything else, or unset, counts nothing.
// OPENAI_APPS_CHALLENGE is the token OpenAI gives to prove who runs this domain, before it lists the MCP server. Public once served; unset, its address is a 404.
// AlertEnv (src/alerts.ts) is webhook alerts: off unless the ALERTS_KEY secret is set.
// PREFIX is set per request by src/node.ts, and only there: the path a proxy serves this copy under, such as /feeds.
type Bindings = { DB: D1Database; FILES: R2Bucket; LIMIT?: RateLimit; CLAUDE_LIMIT?: RateLimit; COUNT_LIMIT?: RateLimit; LOGOS?: Fetcher; MCP_COUNT?: string; OPENAI_APPS_CHALLENGE?: string; PREFIX?: string } & AlertEnv;
// The runtime's fetch has to be called as a plain function, so it is wrapped and not handed over as is.
const send: typeof fetch = (input, init) => fetch(input, init);

// Sent with every answer but those from /mcp, which carry their own (below). Public data: any site may read it, and nobody need ask more than twice a minute.
// The answers are data, never a page: nothing in them may run, be framed, or be guessed to be another type.
const SAFE = {
  "access-control-allow-origin": "*",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "strict-transport-security": "max-age=31536000",
  "cross-origin-resource-policy": "cross-origin",
};
// With `cache.enabled` in wrangler.jsonc, Cloudflare keeps an answer for max-age and serves it without running
// this code, so storage is read about twice a minute per address however many people ask.
const PUBLIC = { ...SAFE, "cache-control": "public, max-age=30" };
// A failure is never kept: the next caller should get a fresh try.
const fail = (status: number, text: string, wait: number) => new Response(text, { status, headers: { ...SAFE, "cache-control": "no-store", "retry-after": String(wait) } });
// A badge is kept a minute, as often as the reader runs. One that could not be drawn from the snapshot is not kept.
const svg = (body: BodyInit | null, status = 200, extra = {}) => new Response(body, { status, headers: { "content-type": "image/svg+xml; charset=utf-8", ...SAFE, ...extra, "cache-control": status === 200 || status === 304 ? "public, max-age=60" : "no-store" } });
// The pill styles itself with an inline <style> and carries its logo as a data: image, so its policy allows those two
// and nothing else: still no script, no outside address, no framing. Opened on its own in a tab it then draws as it does
// through <img>. The flat badge keeps the shared policy.
const PILL = { "content-security-policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'" };
const policy = (want: Look) => (want.style === "flat" ? {} : PILL);
// A logo changes only when a maintainer runs scripts/logos.ts and deploys, so it is kept a week. The sandbox keeps an
// SVG opened on its own from running anything, on top of the content-security-policy every answer has.
const IMAGE = { png: "image/png", svg: "image/svg+xml", ico: "image/x-icon" };
const image = (body: ReadableStream | null, ext: keyof typeof IMAGE) => new Response(body, { headers: { "content-type": IMAGE[ext], ...SAFE, "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox", "cache-control": "public, max-age=604800" } });
const json = (body: string) => new Response(body, { headers: { "content-type": "application/json; charset=utf-8", ...PUBLIC } });

// The catalogue, as the world sees it: who is covered and where their status page is. Not how we read them.
// `number` is the vendor's permanent number (lib/numbers.json), the one shared wall links hold.
const KNOWN = new Set(POPULAR.map((v) => v.id));
const NAME = new Map(POPULAR.map((v) => [v.id, v.name]));
const NUMBER = NUMBERS as Record<string, number>;
// Which vendors have a logo, and its file type. Collected by hand with scripts/logos.ts; see logos/.
const LOGO = LOGO_INDEX as Record<string, { ext: "png" | "svg" }>;
// The pill carries the vendor's logo inside it: the small copy in logos/small/ (scripts/badge-logos.ts), read from the
// files deployed with this code, never from the network. No copy, no LOGOS binding, or a read that fails for any
// reason is a pill without a logo, never a failed badge.
async function badgeLogo(id: string, url: URL, files?: Fetcher): Promise<Logo | undefined> {
  const entry = Object.hasOwn(LOGO, id) ? LOGO[id] : undefined;
  if (!entry || !files) return undefined;
  try {
    const file = await files.fetch(new URL(`/small/${id}.${entry.ext}`, url));
    return file.ok ? { type: entry.ext, data: base64(new Uint8Array(await file.arrayBuffer())) } : undefined;
  } catch {
    return undefined;
  }
}
// "Your app" (lib/your-app.ts), drawn from the snapshot like a badge. Its logos and font are a file deployed with this code,
// already in base64, so a request only joins strings. A browser that has this very picture is told so and is not sent it
// again. With no snapshot, or one too old, it is the grey picture, still with status 200: GitHub's image proxy drops a
// picture sent with an error. The ETag is made from the picture itself, so the grey one never passes for a good one.
const APP = { "content-security-policy": "default-src 'none'; font-src data:; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'" };
async function yourAppSvg(request: Request, env: Bindings, url: URL, shape: Shape, theme: Theme): Promise<Response> {
  const [file, art] = await Promise.all([env.FILES.get(SNAPSHOT), env.LOGOS?.fetch(new URL(`/your-app/${shape}.txt`, url)).catch(() => undefined)]);
  if (!art?.ok) return fail(503, "The logos could not be read just now", 60);
  const vendors = known(file ? (JSON.parse(await file.text()) as Snapshot) : undefined, Date.now());
  const [before, after] = yourApp(shape, theme, vendors);
  const body = new TextEncoder().encode(before + (await art.text()) + after);
  const tag = base64(new Uint8Array(await crypto.subtle.digest("SHA-256", body))).slice(0, 22), headers = { ...APP, etag: `W/"${tag}"` };
  // Compared without the W/ and the quotes: Cloudflare or a proxy may have changed those.
  return request.headers.get("if-none-match")?.includes(tag) ? svg(null, 304, headers) : svg(body, 200, headers);
}
const VENDORS = JSON.stringify({ v: 1, vendors: POPULAR.map(({ id, name, category, page, domain }) => ({ id, number: NUMBER[id], name, category, page, ...(domain && { domain }), ...(LOGO[id] && { logo: true }) })) });

// The dependency map (lib/dependencies.ts): which vendor lists which cloud or CDN provider, each link with its source.
// Built from profiles/ by a maintainer and deployed with the code, so it costs no storage read.
const DEPS = JSON.stringify(DEPENDENCIES);
// The same for every catalogue vendor any vendor lists: the vendor graph the dashboard's map draws.
const GRAPH_JSON = JSON.stringify(GRAPH);

// One vendor's state and recent history, built from the database: /v1/vendors/<id>.json and the MCP's vendor_history.
async function vendorDetail(env: Bindings, id: string) {
  const now = Date.now();
  const { row, incidents } = await d1(env.DB, () => now).history(id, now - DETAIL_DAYS * 86_400_000);
  return detail(id, row, incidents, now);
}

// The MCP server (lib/mcp.ts) at /mcp: Streamable HTTP, stateless, no sign-in, because everything it reads is already
// public. A fresh server answers each request and nothing is kept between them. It uses the same rate limit as the files:
// an IPv4 address shares one count with its file requests, an IPv6 one is counted by its /64 (src/ip.ts), apart from
// its file requests, which count the full address. A request is one JSON-RPC message of at most 64 KiB. The SDK's
// own diagnostics are not logged (`logger: {}`); the only lines are the tools' "could not be read" ones, which name a
// catalogue vendor and nothing about the caller.
// With MCP_COUNT on, each tool call and each protocol request in lib/mcp.ts's PROTOCOL list adds one to a daily count,
// written after the answer is built. A request refused here (origin, rate limit, size, bad JSON, batch) is not counted.
const MCP_BODY = 64 * 1024;
// Every answer from /mcp, the SDK's and the refusals below alike, is never kept and never sniffed as another type.
function sealed(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
// A refusal in JSON-RPC's own shape, with fixed text: nothing the caller sent is echoed back.
const refuse = (status: number, code: number, message: string) =>
  sealed(new Response(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }), { status, headers: { "content-type": "application/json" } }));
async function mcp(request: Request, env: Bindings, url: URL, ctx?: ExecutionContext): Promise<Response> {
  const count = env.MCP_COUNT === "on" && ctx ? counter(env.DB, (p) => ctx.waitUntil(p)) : undefined;
  // A page in a browser may not call it: an Origin header that is not this host's own gets a 403 (the spec's guard
  // against DNS rebinding). MCP apps send none. The text is fixed: the Origin is not echoed back. Checked before the
  // rate limit, so a site cannot spend its visitors' share of the limit by having their browsers post here: a 403
  // reads and writes nothing.
  if (originValidationResponse(request, [url.hostname])) return refuse(403, -32000, "Forbidden: a page on another site may not call this server");
  // Every other request counts against the limit. Nothing is written for one over it.
  // Everybody who uses the connector in claude.ai arrives from Anthropic's few addresses, so those share one larger
  // count (CLAUDE_LIMIT). Without that binding they are counted like anybody else.
  const ip = request.headers.get("cf-connecting-ip");
  const [limit, key] = env.CLAUDE_LIMIT && fromClaude(ip) ? [env.CLAUDE_LIMIT, "claude"] : [env.LIMIT, limitKey(ip)];
  if (limit && !(await limit.limit({ key })).success) {
    const res = refuse(429, -32000, "Too many requests. Answers change twice a minute at most.");
    res.headers.set("retry-after", "30");
    return res;
  }
  let parsedBody: unknown;
  if (request.method === "POST") {
    const body = await capped(request, MCP_BODY);
    if (!body) return refuse(413, -32000, `Payload Too Large: Request body must not exceed ${MCP_BODY} bytes`);
    // Decoded and parsed here, once, exactly as the SDK would (its readRequestBody: `new TextDecoder()`, which drops a
    // leading byte-order mark, then JSON.parse), and the parsed value is what the SDK gets (`parsedBody`, so it reads
    // and parses nothing itself). The worker and the SDK therefore judge the same value.
    const text = new TextDecoder().decode(body);
    if (!text) return refuse(400, -32700, "Parse error: the request body is empty");
    try {
      parsedBody = JSON.parse(text);
    } catch {
      return refuse(400, -32700, "Parse error: Invalid JSON");
    }
    // One message per request. A JSON-RPC batch (a top-level array) would run up to 100 calls, each with its own
    // storage read and count, for one request against the rate limit. MCP took batching out of the protocol in
    // revision 2025-06-18 ("Remove support for JSON-RPC batching", PR #416,
    // https://modelcontextprotocol.io/specification/2025-06-18/changelog, read 2026-12-18).
    if (Array.isArray(parsedBody)) return refuse(400, -32600, "Invalid Request: send one JSON-RPC message per request; batches are not accepted");
  }
  // The snapshot is read and parsed at most once per request, however the tools ask for it.
  let snapshot: Promise<Current | undefined> | undefined;
  const source = {
    current: () =>
      (snapshot ??= (async () => {
        const file = await env.FILES.get(SNAPSHOT);
        return file ? (JSON.parse(await file.text()) as Current) : undefined;
      })()),
    vendor: (id: string) => vendorDetail(env, id),
  };
  const handler = createMcpHandler(() => mcpServer(source, url.origin + (env.PREFIX ?? ""), console.error, count), { maxRequestBodySize: MCP_BODY, logger: {} });
  return sealed(await handler.fetch(request, parsedBody === undefined ? undefined : { parsedBody }));
}

export default {
  // A pass still running when the next minute's starts keeps it from running (see `alone` in d1.ts).
  // With ALERTS_KEY set, the reader also records alert events, and the alerts are sent after it, inside the same lock,
  // so two passes never send the same alert. An alerts failure costs only the alerts.
  async scheduled(_controller, env) {
    const start = Date.now();
    const missing = unset(env);
    if (missing) console.error(`alerts: ${missing}; nothing is recorded or sent`);
    const on = !!env.ALERTS_KEY && !missing;
    const out = await alone(env.DB, Date.now, async () => {
      const read = await cycle({ db: d1(env.DB, Date.now, on), files: r2(env.FILES), clock: { now: Date.now }, fetch: send }, POPULAR);
      const alerted = on
        ? await drain({ sql: env.DB, fetch: send, now: Date.now }, env).catch((e) => void console.error(`alerts: the pass's sends stopped: ${e instanceof Error ? e.message : e}`))
        : undefined;
      return { ...read, alerted };
    });
    const a = out?.alerted;
    // On Cloudflare the clock moves only at reads and writes, so this is the pass's time up to its last write.
    console.log(out ? `read ${out.read}, changed ${out.changed}, ${out.published ? "published" : "nothing to publish"}${a ? `, alerts sent ${a.sent}, retrying ${a.retrying}, failed ${a.failed}, paused ${a.paused}, dropped ${a.dropped}` : ""}, took ${Date.now() - start} ms` : "skipped: another pass is still running");
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") return mcp(request, env, url, ctx);
    // Webhook alerts take writes, so they are routed before the read-only rule (src/alerts.ts).
    if (url.pathname === "/v1/alerts" || url.pathname.startsWith("/v1/alerts/")) return alerts(request, env, { sql: env.DB, fetch: send, now: Date.now });
    // The statuswire command asks by POST, so that the services in the question are not in an address (src/ask.ts).
    if (url.pathname === "/v1/check" || url.pathname === "/v1/why") return ask(request, env, url, ctx);
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Read only", { status: 405, headers: { allow: "GET, HEAD" } });
    const path = url.pathname.replace(/^\/+/, "");
    // A badge's look comes from its query string (lib/badge.ts, `look`): `?style=flat` or `?theme=light|dark`.
    const asked = /^v1\/badge\/(.+)\.svg$/.exec(path)?.[1];
    const want = asked === undefined ? undefined : look(url.searchParams);
    // Any other query string changes nothing here, but it would make a new cache entry each time and reach storage on
    // every one. Send the caller to the plain address instead, or for a badge to the one way of asking for its look.
    // The address is rebuilt from `path`, which has no leading slashes, so it can never read as another site (`//host`).
    const query = want ? lookQuery(want) : "";
    if (url.search !== query) return new Response(null, { status: 308, headers: { ...PUBLIC, location: `${env.PREFIX ?? ""}/${path}${query}` } });
    // The exact token as plain text and nothing else (developers.openai.com/plugins/deploy/submission, read 2026-12-26). Never kept, so a new token shows at once.
    if (path === ".well-known/openai-apps-challenge" && env.OPENAI_APPS_CHALLENGE)
      return new Response(env.OPENAI_APPS_CHALLENGE.trim(), { headers: { "content-type": "text/plain; charset=utf-8", ...SAFE, "cache-control": "no-store" } });
    if (path === "v1/vendors.json") return json(VENDORS);
    if (path === "v1/dependencies.json") return json(DEPS);
    if (path === "v1/graph.json") return json(GRAPH_JSON);
    // This service's own icon, for the apps that show one beside its address (logos/favicon.ico, the landing page's file).
    if (path === "favicon.ico" && env.LOGOS) {
      const file = await env.LOGOS.fetch(new URL("/favicon.ico", url));
      if (file.ok) return image(file.body, "ico");
    }
    // A vendor's logo, from the files deployed with this code: no storage read, so not counted against the limit.
    // A vendor without one (or an id the catalogue does not know) gets a 404 the browser may keep an hour.
    const logo = /^v1\/logo\/([a-z0-9-]+)$/.exec(path)?.[1];
    if (path.startsWith("v1/logo/")) {
      const entry = logo && Object.hasOwn(LOGO, logo) && KNOWN.has(logo) ? LOGO[logo] : undefined;
      const file = entry && env.LOGOS ? await env.LOGOS.fetch(new URL(`/${logo}.${entry.ext}`, url)) : undefined;
      if (file?.ok) return image(file.body, entry!.ext);
      return new Response("No logo for this vendor", { status: 404, headers: { ...SAFE, "cache-control": "public, max-age=3600" } });
    }
    // An id the catalogue does not know gets a grey badge at once, without a storage read. Its text is not echoed back.
    if (asked !== undefined && !KNOWN.has(asked)) return svg(want!.style === "flat" ? badge("statuswire", "unknown") : pill("statuswire", "unknown", want!.theme), 404, policy(want!));
    // Past this point an answer costs a storage read, so one caller gets a fair share. Cached answers never get
    // here. ponytail: keyed by IP address, counted per Cloudflare location and approximate (their words); many
    // people behind one address share it. The address is used for the count and is not stored by this code.
    if (env.LIMIT && !(await env.LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "unknown" })).success) return fail(429, "Too many requests. Answers change twice a minute at most.", 30);
    const app = /^v1\/your-app(-phone)?(-dark)?\.svg$/.exec(path);
    if (app) return yourAppSvg(request, env, url, app[1] ? "phone" : "wide", app[2] ? "dark" : "light");
    // A status badge for one vendor, drawn from the snapshot the wall reads. When that is too old to be now, it is "Unknown".
    if (asked) {
      const [file, logo] = await Promise.all([env.FILES.get(SNAPSHOT), want!.style === "flat" ? undefined : badgeLogo(asked, url, env.LOGOS)]);
      const state = badgeState(known(file ? (JSON.parse(await file.text()) as Snapshot) : undefined, Date.now())?.[asked]);
      return svg(want!.style === "flat" ? badge(NAME.get(asked)!, state) : pill(NAME.get(asked)!, state, want!.theme, logo), file ? 200 : 503, policy(want!));
    }
    if (path === SNAPSHOT) {
      const file = await env.FILES.get(SNAPSHOT);
      return file ? json(await file.text()) : fail(503, "The reader has not published yet", 60);
    }
    // How well each vendor's page is being read, from the state log the reader already keeps (lib/health.ts).
    if (path === HEALTH) {
      try {
        const now = Date.now();
        const db = d1(env.DB, () => now);
        const [rows, log, file] = await Promise.all([db.rows(), db.healthLog(now - HEALTH_DAYS * 86_400_000), env.FILES.get(SNAPSHOT)]);
        const published = file ? (JSON.parse(await file.text()) as { at?: string }).at : undefined;
        return json(JSON.stringify(health({ now, ids: POPULAR.map((v) => v.id), rows, ...log, published })));
      } catch (e) {
        console.error(`health could not be read: ${e instanceof Error ? e.message : e}`);
        return fail(503, "The reading record could not be read just now", 60);
      }
    }
    // One vendor's state and recent history, built from the database on each request.
    const one = /^v1\/vendors\/(.+)\.json$/.exec(path)?.[1];
    if (one && KNOWN.has(one)) {
      try {
        return json(JSON.stringify(await vendorDetail(env, one)));
      } catch (e) {
        console.error(`detail for ${one} could not be read: ${e instanceof Error ? e.message : e}`);
        return fail(503, "The history could not be read just now", 60);
      }
    }
    return new Response("Not found. Try /v1/current.json, /v1/vendors.json, /v1/vendors/<id>.json, /v1/health.json, /v1/dependencies.json, /v1/graph.json, /v1/badge/<id>.svg, /v1/logo/<id>, /v1/your-app.svg, webhook alerts at /v1/alerts, the statuswire command's /v1/check and /v1/why, or the MCP server at /mcp", { status: 404, headers: PUBLIC });
  },
} satisfies ExportedHandler<Bindings>;
