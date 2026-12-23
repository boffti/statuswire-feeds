// statuswire-feeds on a plain Node 24 host or in Docker (Dockerfile): src/worker.ts, unchanged, with Node standing in
// for what Cloudflare gives it. A SQLite file for D1, a folder for R2, logos/ for the static files, counts in memory for
// the rate limits, a timer for the once-a-minute cron. Two things Cloudflare does for the worker are done here instead:
// refusing outgoing connections to private addresses (`guarded`), and saying who the caller is (`clientIp`).
//   node src/node.ts            serve on PORT (8787), data in DATA_DIR (/data). Every setting: docs/run-your-own.md, "In Docker"
//   node src/node.ts backup     a consistent copy of the database, next to it, while the server runs
import { Resolver } from "node:dns/promises";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { Agent, buildConnector, fetch as undiciFetch } from "undici";

const ROOT = new URL("..", import.meta.url).pathname;
export type Env = Record<string, string | undefined>;

// ---------- settings ----------

// The worker's own variables (wrangler.jsonc), plus where to listen and keep data. A setting that would leave the copy
// unsafe or broken stops it before it listens. Nothing here has a default that points at the hosted service.
export function settings(env: Env) {
  const problems: string[] = [];
  const url = (name: string, https = false) => {
    const v = env[name]?.trim();
    if (!v) return undefined;
    try {
      const u = new URL(v);
      if (u.protocol !== "https:" && (https || u.protocol !== "http:")) problems.push(`${name} must start with ${https ? "https://" : "http:// or https://"}`);
      else if (u.username || u.password || u.search || u.hash) problems.push(`${name} must be a plain address, with no user name, password, ?query or #part`);
      else return v.replace(/\/+$/, "");
    } catch {
      problems.push(`${name} is not a web address`);
    }
    return undefined;
  };
  const key = env.ALERTS_KEY?.trim() || undefined;
  if (key && key.length < 32) problems.push("ALERTS_KEY is shorter than 32 characters. Make one with: openssl rand -base64 32");
  const app = url("ALERTS_APP_URL");
  if (key && !app && !problems.some((p) => p.startsWith("ALERTS_APP_URL"))) problems.push("ALERTS_KEY is set but ALERTS_APP_URL is not: alerts need the address of your dashboard, which their stop links open");
  // Slack and Discord fetch the logo themselves, so only a public https address is any use.
  const logos = url("ALERTS_LOGO_URL", true);
  const port = Number(env.PORT || 8787);
  if (!Number.isInteger(port) || port < 0 || port > 65535) problems.push("PORT must be a port number"); // 0: any free port
  const ipHeader = env.CLIENT_IP_HEADER?.trim().toLowerCase() || undefined;
  if (ipHeader && !/^[a-z0-9-]+$/.test(ipHeader)) problems.push("CLIENT_IP_HEADER must be a header name, like x-real-ip");
  if (problems.length) throw new Error(`statuswire-feeds will not start:\n- ${problems.join("\n- ")}`);
  return {
    port,
    data: env.DATA_DIR || "/data",
    ipHeader,
    // ALERTS_ALLOW_LOCAL: for automated tests only. It lets alerts go to 127.0.0.1 or ::1 on this machine (lib/alerts.ts address()).
    local: env.ALERTS_ALLOW_LOCAL === "on",
    // What the worker reads from its env. Unset stays unset: the worker treats that as off.
    vars: {
      MCP_COUNT: env.MCP_COUNT === "on" ? "on" : "off",
      ALERTS_KEY: key,
      ALERTS_APP_URL: app,
      ALERTS_LOGO_URL: logos,
      ALERTS_MAX: env.ALERTS_MAX,
      ALERTS_ALLOW_LOCAL: env.ALERTS_ALLOW_LOCAL === "on" ? "on" : undefined,
      SLACK_CLIENT_ID: env.SLACK_CLIENT_ID,
      SLACK_CLIENT_SECRET: env.SLACK_CLIENT_SECRET,
      DISCORD_CLIENT_ID: env.DISCORD_CLIENT_ID,
      DISCORD_CLIENT_SECRET: env.DISCORD_CLIENT_SECRET,
    },
  };
}

// ---------- the database: D1's surface over one SQLite file ----------

// The slice of D1 that src/ uses: prepare().bind().all()/run()/first(), and batch() as one transaction. node:sqlite
// runs each statement to completion before anything else can, so a batch is never interleaved with another query.
export function sqlite(db: DatabaseSync) {
  const cache = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
  const get = (q: string) => cache.get(q) ?? (cache.set(q, db.prepare(q)), cache.get(q)!);
  const stmt = (q: string, v: SQLInputValue[] = []) => ({
    q,
    v,
    bind: (...values: unknown[]) => stmt(q, values as SQLInputValue[]),
    all: async <T,>() => ({ results: get(q).all(...v) as T[] }),
    run: async () => ({ meta: { changes: Number(get(q).run(...v).changes) } }),
    first: async <T,>() => (get(q).get(...v) ?? null) as T | null,
  });
  type Stmt = ReturnType<typeof stmt>;
  return {
    prepare: (q: string) => stmt(q),
    batch: async (list: Stmt[]) => {
      db.exec("BEGIN");
      try {
        const out = list.map((s) => ({ results: get(s.q).all(...s.v) }));
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

// The migrations in migrations/, each in its own transaction, recorded in the table and under the names Wrangler uses,
// so a database moved to D1 (or from it) knows what it already has. A migration that fails stops the start.
export function migrate(db: DatabaseSync, dir = join(ROOT, "migrations")): string[] {
  db.exec("CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)");
  const done = new Set((db.prepare("SELECT name FROM d1_migrations").all() as { name: string }[]).map((r) => r.name));
  const applied: string[] = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(name)) continue;
    db.exec("BEGIN");
    try {
      db.exec(readFileSync(join(dir, name), "utf8"));
      db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(name);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw new Error(`migration ${name} failed: ${e instanceof Error ? e.message : e}`);
    }
    applied.push(name);
  }
  return applied;
}

export function open(file: string): DatabaseSync {
  const db = new DatabaseSync(file, { timeout: 5000 });
  db.exec("PRAGMA journal_mode = WAL");
  return db;
}

// ---------- files: R2's get and put over a folder; the logos as the worker's LOGOS binding ----------

const inside = (root: string, path: string) => {
  const full = resolve(root, path);
  const rel = relative(root, full);
  if (!rel || rel.startsWith("..") || rel.startsWith(sep)) throw new Error("path outside the folder");
  return full;
};
export function folder(root: string) {
  return {
    get: async (path: string) => {
      try {
        const text = await readFile(inside(root, path), "utf8");
        return { text: async () => text };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw e;
      }
    },
    // Written aside and renamed into place, so a reader never sees half a file.
    put: async (path: string, body: string) => {
      const full = inside(root, path);
      await mkdir(resolve(full, ".."), { recursive: true });
      await writeFile(`${full}.tmp`, body);
      await rename(`${full}.tmp`, full);
    },
  };
}
export const logos = (root = join(ROOT, "logos")) => ({
  fetch: async (input: URL | string) => {
    try {
      return new Response(await readFile(inside(root, decodeURIComponent(new URL(input).pathname).slice(1))));
    } catch {
      return new Response(null, { status: 404 });
    }
  },
});

// ---------- rate limits: the worker's LIMIT and ALERT_LIMIT, counted in memory ----------

// A fixed one-minute window per key, as approximate as Cloudflare's. Counts reset on restart; old keys are dropped.
export function limiter(limit: number, now = Date.now) {
  let window = 0;
  let counts = new Map<string, number>();
  return {
    limit: async ({ key }: { key: string }) => {
      const w = Math.floor(now() / 60_000);
      if (w !== window) [window, counts] = [w, new Map()];
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return { success: n <= limit };
    },
  };
}

// ---------- outgoing requests: no private addresses ----------

// Copied from the dashboard's feed relay (app/api/feed/relay.ts in boffti/statuswire), which runs the same check.
// IPv4: every special-purpose block that isn't the public internet (RFC 6890 and friends).
const V4 = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) V4.addSubnet(net, bits, "ipv4");
V4.addAddress("168.63.129.16"); // Azure's host endpoint: a public address only reachable from inside Azure
// IPv6: only global unicast (2000::/3). That alone refuses ::, ::1, IPv4-mapped and -compatible forms, NAT64,
// unique-local, link-local and multicast. Then the parts of 2000::/3 that tunnel to or stand in for something else.
const GLOBAL6 = new BlockList();
GLOBAL6.addSubnet("2000::", 3, "ipv6");
const V6 = new BlockList();
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) V6.addSubnet(net, bits, "ipv6");
export function isBlockedAddress(ip: string): boolean {
  try {
    const v = isIP(ip);
    if (v === 4) return V4.check(ip, "ipv4");
    if (v === 6) return !GLOBAL6.check(ip, "ipv6") || V6.check(ip, "ipv6");
  } catch {
    // unparseable (a zone id, say): refuse
  }
  return true;
}

export type Resolve = (host: string) => Promise<{ address: string; family: number }[]>;
// Names are asked of the DNS servers directly (c-ares, A and AAAA together), not through getaddrinfo, as the relay
// does: /etc/hosts and Docker's service names are not consulted, and a name with no public answer does not resolve.
export function dnsResolve(timeoutMs = 5000): Resolve {
  return async (host) => {
    const resolver = new Resolver({ timeout: timeoutMs, tries: 1 });
    const none = (e: NodeJS.ErrnoException) => {
      if (e.code === "ENODATA" || e.code === "ENOTFOUND") return [];
      throw e;
    };
    try {
      const [v4, v6] = await Promise.all([resolver.resolve4(host).catch(none), resolver.resolve6(host).catch(none)]);
      return [...v4.map((address) => ({ address, family: 4 })), ...v6.map((address) => ({ address, family: 6 }))];
    } finally {
      resolver.cancel();
    }
  };
}
// The socket's own lookup: resolve once, refuse the host if any of its addresses is off limits, and hand the socket only
// addresses that were checked. There is no second resolution for a DNS server to answer differently.
export function guardedLookup(resolve: Resolve, blocked: (ip: string) => boolean): LookupFunction {
  return (host, options, callback) => {
    resolve(host)
      .then((all) => {
        if (all.some((a) => blocked(a.address))) throw Object.assign(new Error(`${host} is on a private network`), { code: "EPRIVATE" });
        const fam = options.family === 4 || options.family === "IPv4" ? 4 : options.family === 6 || options.family === "IPv6" ? 6 : 0;
        const ok = fam ? all.filter((a) => a.family === fam) : all;
        if (!ok.length) throw Object.assign(new Error(`${host} did not resolve`), { code: "ENOTFOUND" });
        if (options.all) callback(null, ok);
        else callback(null, ok[0].address, ok[0].family);
      })
      .catch((err: NodeJS.ErrnoException) => callback(err, "", 0));
  };
}
// fetch for everything the worker sends: vendor reads, webhook alerts, the Add to Slack and Discord code exchange.
// Every connection, redirects included, goes through the guard: an address written as an IP is checked before
// connecting (the socket does no lookup for one), a name inside the lookup. `local` (ALERTS_ALLOW_LOCAL) lets this
// machine's own loopback through, for the automated tests.
export function guarded(resolve: Resolve = dnsResolve(), local = false): typeof fetch {
  const blocked = (ip: string) => isBlockedAddress(ip) && !(local && (ip === "::1" || ip.startsWith("127.")));
  const connect = buildConnector({ lookup: guardedLookup(resolve, blocked), timeout: 10_000 });
  const agent = new Agent({
    connect: (opts, callback) => {
      const host = opts.hostname.replace(/^\[|\]$/g, "");
      if (isIP(host) && blocked(host)) return callback(Object.assign(new Error(`${host} is on a private network`), { code: "EPRIVATE" }), null);
      return connect(opts, callback);
    },
  });
  return ((input: Parameters<typeof fetch>[0], init?: RequestInit) => undiciFetch(input as never, { ...(init as object), dispatcher: agent })) as unknown as typeof fetch;
}

// ---------- requests in ----------

// Who is asking, as the worker expects it in cf-connecting-ip. Whatever a visitor sent in that header is dropped, unless
// CLIENT_IP_HEADER is cf-connecting-ip itself: behind Cloudflare (a Tunnel), Cloudflare sets it and replaces any the
// visitor sent, which holds only while nothing but the tunnel can reach the port. With
// CLIENT_IP_HEADER (a header a reverse proxy sets itself, replacing any the visitor sent) its right-most entry, the one
// the nearest proxy added; otherwise, or when the header is missing, the connection's own address.
export function clientIp(headers: IncomingMessage["headers"], socket: string | undefined, ipHeader?: string): string {
  const sent = ipHeader ? headers[ipHeader] : undefined;
  const last = (Array.isArray(sent) ? sent.join(",") : sent)?.split(",").pop()?.trim();
  const ip = last && isIP(last) ? last : (socket ?? "");
  return ip.startsWith("::ffff:") && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
}
export function toRequest(req: IncomingMessage, ipHeader?: string): Request {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && k !== "cf-connecting-ip") for (const one of Array.isArray(v) ? v : [v]) headers.append(k, one);
  headers.set("cf-connecting-ip", clientIp(req.headers, req.socket.remoteAddress, ipHeader));
  // Behind a proxy (CLIENT_IP_HEADER set), the address it was asked on: the MCP server names it in its links.
  const https = ipHeader && req.headers["x-forwarded-proto"] === "https";
  const url = `${https ? "https" : "http"}://${req.headers.host ?? "localhost"}${req.url ?? "/"}`;
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : (Readable.toWeb(req) as ReadableStream);
  return new Request(url, { method: req.method, headers, body, duplex: "half" } as RequestInit);
}
async function reply(res: ServerResponse, r: Response, head: boolean) {
  const headers: Record<string, string | string[]> = {};
  r.headers.forEach((v, k) => (headers[k] = v));
  const cookies = r.headers.getSetCookie();
  if (cookies.length) headers["set-cookie"] = cookies;
  res.writeHead(r.status, headers);
  if (head || !r.body) return void res.end(await r.body?.cancel());
  await pipeline(Readable.fromWeb(r.body as never), res);
}

// ---------- the server ----------

export async function start(env: Env = process.env, options: { resolve?: Resolve; log?: (line: string) => void } = {}) {
  const log = options.log ?? console.log;
  const cfg = settings(env);
  const files = join(cfg.data, "files");
  mkdirSync(files, { recursive: true });
  const db = open(join(cfg.data, "feeds.db"));
  const applied = migrate(db);
  // One process owns the file, so a pass lock left here was left by a run that is gone (killed, or the machine stopped).
  // Without this the next passes would wait out its 15 minutes (LOCK_MS in src/d1.ts).
  const stale = Number(db.prepare("DELETE FROM pass_lock").run().changes);
  // The worker reads the global fetch (src/worker.ts, `send`): every request it makes goes through the guard.
  globalThis.fetch = guarded(options.resolve, cfg.local);
  const worker = (await import("./worker.ts")).default;
  const pending = new Set<Promise<unknown>>();
  const keep = (p: Promise<unknown>) => {
    const t = p.catch((e) => console.error(`background work failed: ${e instanceof Error ? e.message : e}`)).finally(() => pending.delete(t));
    pending.add(t);
  };
  const ctx = { waitUntil: keep, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  const bindings = { DB: sqlite(db), FILES: folder(files), LOGOS: logos(), LIMIT: limiter(300), ALERT_LIMIT: limiter(10), ...cfg.vars } as never;

  const server = createServer(async (req, res) => {
    try {
      await reply(res, await worker.fetch!(toRequest(req, cfg.ipHeader) as never, bindings, ctx), req.method === "HEAD");
    } catch (e) {
      console.error(`request failed: ${e instanceof Error ? e.message : e}`);
      if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
      res.end("Something went wrong");
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;

  // One pass at the start of each minute, as the cron does. A pass still running when the next is due makes it skip
  // (the lock, `alone` in src/d1.ts).
  let running: Promise<unknown> | undefined;
  let timer: NodeJS.Timeout | undefined;
  const pass = () => {
    const p = worker.scheduled!({ cron: "* * * * *", scheduledTime: Date.now(), noRetry() {} } as never, bindings).catch((e) => console.error(`pass failed: ${e instanceof Error ? e.message : e}`));
    running = Promise.all([running, p]);
  };
  const next = () => (timer = setTimeout(() => (pass(), next()), 60_000 - (Date.now() % 60_000)));

  await new Promise<void>((ok) => server.listen(cfg.port, ok));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : cfg.port;
  log(`statuswire-feeds listening on port ${port}, data in ${cfg.data}; migrations applied: ${applied.length ? applied.join(", ") : "none"}${stale ? "; cleared a pass lock left by an earlier run" : ""}; alerts ${cfg.vars.ALERTS_KEY ? "on" : "off"}; MCP counts ${cfg.vars.MCP_COUNT}`);
  if (env.FIRST_PASS !== "off") pass();
  next();

  // SIGTERM (docker stop): take no new requests, let a running pass and open requests finish for up to `grace` ms,
  // then close the database. A pass cut short loses nothing: its writes are transactions, and the lock is cleared next start.
  let stopping: Promise<void> | undefined;
  const stop = (grace = 25_000) =>
    (stopping ??= (async () => {
      clearTimeout(timer);
      const closed = new Promise<void>((ok) => server.close(() => ok()));
      server.closeIdleConnections();
      const done = await Promise.race([Promise.all([closed, running, Promise.allSettled([...pending])]).then(() => true), new Promise<false>((ok) => setTimeout(ok, grace, false).unref())]);
      server.closeAllConnections();
      if (done) db.close();
      log(done ? "statuswire-feeds stopped" : "statuswire-feeds stopped with a pass still running; it is read again next start");
    })());
  return { port, db, stop, pass: () => (pass(), running) };
}

// `node src/node.ts backup [file]`: VACUUM INTO a new file, a consistent copy even while the server writes.
export function backup(data: string, to = join(data, `backup-${new Date().toISOString().replace(/[:.]/g, "-")}.db`)) {
  const db = open(join(data, "feeds.db"));
  try {
    db.prepare("VACUUM INTO ?").run(to);
  } finally {
    db.close();
  }
  return to;
}

if (import.meta.main) {
  if (process.argv[2] === "backup") {
    console.log(`backed up to ${backup(process.env.DATA_DIR || "/data", process.argv[3])}`);
  } else {
    try {
      const app = await start();
      for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => void app.stop().then(() => process.exit(0)));
    } catch (e) {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    }
  }
}
