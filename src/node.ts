// statuswire-feeds on a plain Node 24 host or in Docker (Dockerfile): src/worker.ts, unchanged, with Node standing in
// for what Cloudflare gives it. A SQLite file for D1, a folder for R2, logos/ for the static files, counts in memory for
// the rate limits, a timer for the once-a-minute cron. Two things Cloudflare does for the worker are done here instead:
// refusing outgoing connections to private addresses (`guarded`), and saying who the caller is (`clientIp`).
//   node src/node.ts            serve on PORT (8787), data in DATA_DIR (/data). Every setting: docs/run-your-own.md, "In Docker"
//   node src/node.ts backup     a consistent copy of the database, while the server runs: to a file, or `-` for standard output
//   node src/node.ts restore    put a backup back, read from standard input, while the server is stopped
import { Resolver } from "node:dns/promises";
import { closeSync, copyFileSync, createReadStream, createWriteStream, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { join, relative, resolve, sep } from "node:path";
import { Readable, type Writable } from "node:stream";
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
  // An env file's `ALERTS_KEY=   # a comment` can arrive as the comment: long enough, and known to anyone who read the docs.
  if (key?.startsWith("#")) problems.push("ALERTS_KEY starts with #, so it is a comment, not a key. Put comments on their own line, and make a key with: openssl rand -base64 32");
  // WALL_URL: the dashboard's address, when it serves this feed service at /feeds (the dashboard repo's compose.yaml). It
  // stands in for the two alert addresses, each of which can still be set on its own.
  const wall = url("WALL_URL");
  const app = url("ALERTS_APP_URL") ?? wall;
  if (key && !app && !problems.some((p) => /^(ALERTS_APP|WALL)_URL/.test(p))) problems.push("ALERTS_KEY is set but WALL_URL is not (nor ALERTS_APP_URL): alerts need the address of your dashboard, which their stop links open");
  // Slack and Discord fetch the logo themselves, so only a public https address is any use.
  const logos = url("ALERTS_LOGO_URL", true) ?? (wall?.startsWith("https://") ? `${wall}/feeds` : undefined);
  const port = Number(env.PORT || 8787);
  if (!Number.isInteger(port) || port < 0 || port > 65535) problems.push("PORT must be a port number"); // 0: any free port
  const most = env.ALERTS_MAX?.trim() || undefined;
  if (most && !(/^\d+$/.test(most) && Number(most) > 0)) problems.push("ALERTS_MAX must be a whole number above 0, digits only, like 500");
  const ipHeader = env.CLIENT_IP_HEADER?.trim().toLowerCase() || undefined;
  if (ipHeader && !/^[a-z0-9-]+$/.test(ipHeader)) problems.push("CLIENT_IP_HEADER must be a header name, like x-real-ip");
  // Without a header, a copy behind a proxy sees every visitor at the proxy's address, and a cap per network would be one
  // cap for the whole install. A copy that visitors reach directly sees each one's own address, and the cap would be
  // right there, but the two look the same from in here. So it is off without a header, and the total is low instead.
  // The dashboard repo's compose.yaml always names the header the wall uses, and passes on the wall's own setting as
  // well: set but empty, the wall was told of no header and sends no address.
  const oneNetwork = !ipHeader || env.RELAY_CLIENT_IP_HEADER?.trim() === "";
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
      ALERTS_MAX: most ?? (oneNetwork ? "100" : undefined), // unset: 10,000 (src/alerts.ts)
      ALERTS_PER_NETWORK: oneNetwork ? "off" : undefined,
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

// ---------- rate limits: the worker's LIMIT, ALERT_LIMIT and COUNT_LIMIT, counted in memory ----------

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
// The path a proxy serves this feed service under, when it says so (x-forwarded-prefix, such as /feeds): links and
// redirects written here start with it. Believed only from the proxy that CLIENT_IP_HEADER vouches for.
export function prefix(headers: IncomingMessage["headers"], ipHeader?: string): string {
  const sent = ipHeader ? headers["x-forwarded-prefix"] : undefined;
  return typeof sent === "string" && /^(\/[a-z0-9_-]+)+$/i.test(sent) ? sent : "";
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
  const bindings = { DB: sqlite(db), FILES: folder(files), LOGOS: logos(), LIMIT: limiter(300), ALERT_LIMIT: limiter(10), COUNT_LIMIT: limiter(10), ...cfg.vars };

  const server = createServer(async (req, res) => {
    try {
      await reply(res, await worker.fetch!(toRequest(req, cfg.ipHeader) as never, { ...bindings, PREFIX: prefix(req.headers, cfg.ipHeader) } as never, ctx), req.method === "HEAD");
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
    const p = worker.scheduled!({ cron: "* * * * *", scheduledTime: Date.now(), noRetry() {} } as never, bindings as never).catch((e) => console.error(`pass failed: ${e instanceof Error ? e.message : e}`));
    running = Promise.all([running, p]);
  };
  const next = () => (timer = setTimeout(() => (pass(), next()), 60_000 - (Date.now() % 60_000)));

  await new Promise<void>((ok) => server.listen(cfg.port, ok));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : cfg.port;
  log(`statuswire-feeds listening on port ${port}, data in ${cfg.data}; migrations applied: ${applied.length ? applied.join(", ") : "none"}${stale ? "; cleared a pass lock left by an earlier run" : ""}; alerts ${cfg.vars.ALERTS_KEY ? "on" : "off"}; usage counts ${cfg.vars.MCP_COUNT}`);
  // FIRST_PASS: internal, not a setting. The checks and the release workflow turn the pass at the start off.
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

// `node src/node.ts backup [file]`: a consistent copy even while the server writes. VACUUM INTO refuses a file that is
// there, so it is written aside and renamed into place: the same command works every day. One that fails, on a full disk
// say, takes what it had written with it.
export function backup(data: string, to = join(data, `backup-${new Date().toISOString().replace(/[:.]/g, "-")}.db`)) {
  const file = join(data, "feeds.db");
  if (!existsSync(file)) throw new Error(`No backup was made. There is no database in ${data}`); // opening it would make one
  const aside = `${to}.tmp`;
  const clear = () => ["", "-journal"].forEach((end) => rmSync(aside + end, { force: true }));
  try {
    const db = open(file);
    try {
      if (!db.prepare("SELECT count(*) AS n FROM d1_migrations").get()!.n) throw new Error("the database is empty");
      clear();
      db.prepare("VACUUM INTO ?").run(aside);
      renameSync(aside, to);
    } finally {
      db.close();
    }
  } catch (e) {
    throw new Error(`No backup was made: ${e instanceof Error ? e.message : e}`);
  } finally {
    clear();
  }
  return to;
}
// `backup -`: the copy goes to standard output, and nothing is left in the data folder.
export async function backupTo(data: string, out: Writable) {
  const file = backup(data, join(data, `backup-${process.pid}.out`));
  try {
    await pipeline(createReadStream(file), out);
  } finally {
    rmSync(file, { force: true });
  }
}

// `node src/node.ts restore < backup.db`, with the server stopped. The backup is written by this process, so the server
// can write to it, and checked before anything is replaced. The old database is kept beside the new one: the wrong
// file can be a sound backup. A copy kept by an earlier restore gets a number, and no restore ever deletes one.
//
// It can be killed at any moment. feeds.db is there throughout, the old one or the new one, never missing: a start
// without it would make an empty database. The old one gets its second name first, then the new one takes its place in
// one rename. src/node.check.ts kills it before and after every step.
const KEPT = "feeds.db.before-restore";
const flush = (path: string) => {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
};
// Whether a database holds anything a person would miss. One that has only been set up does not, nor an empty file.
const holds = (db: DatabaseSync) =>
  db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT IN ('d1_migrations', 'pass_lock') AND name NOT LIKE 'sqlite%'")
    .all()
    .some(({ name }) => db.prepare(`SELECT 1 FROM "${name}" LIMIT 1`).get());

export async function restore(data: string, from: Readable) {
  mkdirSync(data, { recursive: true });
  const file = join(data, "feeds.db");
  const next = `${file}.restore`;
  const kept = join(data, KEPT);
  const naming = `${kept}.new`;
  const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
  try {
    await pipeline(from, createWriteStream(next)).catch((e) => {
      throw new Error(`Nothing was restored: ${why(e)}`); // a full disk, or a backup cut short on its way in
    });
    let subs: number;
    try {
      const db = new DatabaseSync(next, { readOnly: true });
      try {
        if (db.prepare("PRAGMA integrity_check").get()!.integrity_check !== "ok") throw new Error("it is damaged");
        if (!db.prepare("SELECT count(*) AS n FROM d1_migrations").get()!.n) throw new Error("it is empty");
        subs = Number(db.prepare("SELECT count(*) AS n FROM alert_subs").get()!.n);
      } finally {
        db.close();
      }
    } catch (e) {
      throw new Error(`Nothing was restored. That is not a statuswire-feeds backup: ${why(e)}`);
    }

    // Leaving WAL mode writes the last changes from the -wal into the database and removes it. It needs the database to
    // itself, so it fails while a server has it open. A damaged database is what a restore is for, so that is passed
    // over; any other failure stops here, with everything still in place.
    let keep = existsSync(file);
    if (keep) {
      let old: DatabaseSync | undefined;
      try {
        old = new DatabaseSync(file);
        old.exec("PRAGMA journal_mode = DELETE");
        keep = holds(old);
      } catch (e) {
        const code = Number((e as { errcode?: number }).errcode) & 0xff; // SQLite's: 5 busy, 6 locked, 11 corrupt, 26 not a database
        if (code === 5 || code === 6) throw new Error("Nothing was restored. The feed service is still running: stop it first");
        if (code !== 11 && code !== 26) throw new Error(`Nothing was restored: ${why(e)}`);
      } finally {
        old?.close();
      }
    }
    flush(next); // a power cut after the renames must not leave a file whose contents never reached the disk
    let moved: string | undefined;
    if (keep) {
      rmSync(naming, { force: true });
      try {
        linkSync(file, naming);
      } catch {
        // A file system without hard links.
        try {
          copyFileSync(file, naming);
          flush(naming);
        } catch (e) {
          throw new Error(`Nothing was restored: the database there could not be kept: ${why(e)}`);
        }
      }
      let n = 1;
      while (["", "-wal"].some((end) => existsSync(`${kept}.${n}${end}`))) n++;
      for (const end of ["", "-wal"])
        if (existsSync(kept + end)) {
          renameSync(kept + end, `${kept}.${n}${end}`);
          moved = `${KEPT}.${n}`;
        }
      renameSync(naming, kept);
      // SQLite has written the -wal into the database by now. One it could not goes along, for whoever repairs it.
      if (existsSync(`${file}-wal`)) renameSync(`${file}-wal`, `${kept}-wal`);
      flush(data);
    }
    for (const end of ["-wal", "-shm"]) rmSync(file + end, { force: true });
    renameSync(next, file);
    flush(data);
    return { subs, kept: keep, moved };
  } finally {
    for (const end of ["", "-wal", "-shm"]) rmSync(next + end, { force: true });
    rmSync(naming, { force: true });
  }
}

if (import.meta.main) {
  const [, , command, file] = process.argv;
  const data = process.env.DATA_DIR || "/data";
  try {
    if (command === "backup" && file === "-") {
      await backupTo(data, process.stdout);
    } else if (command === "backup") {
      console.log(`backed up to ${backup(data, file)}`);
    } else if (command === "restore") {
      const { subs, kept, moved } = await restore(data, process.stdin);
      console.log(`restored; alerts in it: ${subs}.${kept ? ` The database it replaced is kept as ${KEPT}.` : ""}${moved ? ` The one kept before is now ${moved}.` : ""} Start the feed service again.`);
      process.exit(0);
    } else {
      const app = await start();
      for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => void app.stop().then(() => process.exit(0)));
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
