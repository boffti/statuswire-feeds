// Run: node --experimental-strip-types src/counts.check.ts
// The MCP usage counts: driven through the worker's fetch handler as a remote client would, stored by the real
// migration and statement in SQLite in memory standing in for D1, as in d1.check.ts.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "./worker.ts";
import { POPULAR } from "../lib/feeds.ts";
import { day } from "./counts.ts";

const db = new DatabaseSync(":memory:");
const migrations = new URL("../migrations/", import.meta.url);
for (const f of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) db.exec(readFileSync(new URL(f, migrations), "utf8"));
const over = (base: DatabaseSync) => ({
  prepare: (q: string) => ({
    bind: (...v: unknown[]) => ({
      run: async () => base.prepare(q).run(...(v as never[])),
      all: async () => ({ results: base.prepare(q).all(...(v as never[])) }),
    }),
  }),
});
// Every count write goes through here, so a check can see how many one request made.
let upserts = 0;
const DB = { prepare: (q: string) => (q.includes("mcp_counts") && upserts++, over(db).prepare(q)) };

const SNAP = JSON.stringify({ v: 1, at: "2026-12-18T12:00:00.000Z", vendors: { github: { state: "ok" }, stripe: { state: "ok" } } });
const FILES = { get: async () => ({ text: async () => SNAP }) };
const lines: string[] = [];
for (const k of ["log", "error", "warn", "info", "debug"] as const) console[k] = (...a: unknown[]) => void lines.push(a.join(" "));

// Distinctive strings a caller sends. None of them may reach the table.
const IP = "198.51.100.77";
const UA = "CanaryAgent/9.9 (canary-ua-7731)";
const CANARIES = [IP, "198.51.100", "canary", "Canary", "githb", "secret", "sk_live", "4242"];

const MODERN = "2026-07-28";
const meta = { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {} };
let waits: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException() {} };
const flush = async () => { await Promise.all(waits); waits = []; };

async function post(body: Record<string, unknown>, env: Record<string, unknown> = {}, legacy = false) {
  const params = body.params as { name?: string } | undefined;
  const req = new Request("https://feeds.example/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream", "cf-connecting-ip": IP, "user-agent": UA,
      ...(!legacy && { "mcp-method": String(body.method), "mcp-protocol-version": MODERN, ...(params?.name && { "mcp-name": params.name }) }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
  });
  return worker.fetch(req as never, { FILES, DB, MCP_COUNT: "on", ...env } as never, ctx as never);
}
const read = async (res: Response) => {
  const text = await res.text();
  return JSON.parse(text.startsWith("event:") ? text.split("\n").find((l) => l.startsWith("data: "))!.slice(6) : text);
};
async function call(name: string, args: Record<string, unknown>, env?: Record<string, unknown>) {
  const res = await post({ method: "tools/call", params: { name, arguments: args, _meta: meta } }, env);
  assert.equal(res.status, 200);
  const out = await read(res);
  await flush();
  return out;
}
type R = { day: string; kind: string; name: string; outcome: string; vendor: string; list: string; count: number };
const rows = () => db.prepare("SELECT * FROM mcp_counts ORDER BY kind, name, outcome, vendor, list").all().map((r) => ({ ...r }) as R);
const n = (kind: string, name: string, outcome: string, vendor = "", list = "") =>
  (db.prepare("SELECT count FROM mcp_counts WHERE kind = ? AND name = ? AND outcome = ? AND vendor = ? AND list = ?").get(kind, name, outcome, vendor, list) as { count: number } | undefined)?.count ?? 0;
const today = day(Date.now());

// The table holds exactly these columns: nothing else can be stored.
assert.deepEqual(db.prepare("PRAGMA table_info(mcp_counts)").all().map((c) => c.name), ["day", "kind", "name", "outcome", "vendor", "list", "count"]);

// A call adds one to its row: the tool, how it ended, and the catalogue vendor it was about. Twice is 2, not two rows.
{
  await call("vendor_status", { vendor: "github" });
  await call("vendor_status", { vendor: "GitHub" }); // by name: counted under its id
  assert.equal(n("tool", "vendor_status", "ok", "github"), 2);
  assert.deepEqual(rows().map((r) => [r.day, r.kind, r.name, r.outcome, r.vendor, r.list, r.count]), [[today, "tool", "vendor_status", "ok", "github", "", 2]]);
  await call("find_vendor", { query: "stripe" }); // exactly one vendor's id
  await call("vendor_history", { id: "github" });
  assert.deepEqual([n("tool", "find_vendor", "ok", "stripe"), n("tool", "vendor_history", "ok", "github")], [1, 1]);
}

// A typo, an unknown id or free text stores no vendor: the count has the tool and outcome only.
{
  const before = rows().length;
  const typo = await call("vendor_status", { vendor: "githb" });
  assert.equal(typo.result.structuredContent.found, false);
  await call("find_vendor", { query: "canary secret sk_live_4242" });
  await call("find_vendor", { query: "git" }); // a partial name matches several: no vendor either
  await call("vendor_history", { id: "canary-4242" }); // valid shape, not in the catalogue: refused by the tool
  assert.deepEqual([n("tool", "vendor_status", "ok"), n("tool", "find_vendor", "ok"), n("tool", "vendor_history", "refused")], [1, 2, 1]);
  assert.equal(rows().length, before + 3);
  assert.ok(rows().every((r) => r.vendor === "" || POPULAR.some((v) => v.id === r.vendor)), JSON.stringify(rows()));
}

// current_problems: whether a list was passed and its size, never the ids in it.
{
  await call("current_problems", {});
  await call("current_problems", { ids: ["github", "stripe", "github"] }); // two distinct ids
  await call("current_problems", { ids: POPULAR.slice(0, 60).map((v) => v.id) });
  await call("current_problems", { ids: ["canary-wall-one", "canary-wall-two"] });
  assert.deepEqual([n("tool", "current_problems", "ok", "", "none"), n("tool", "current_problems", "ok", "", "1-10"), n("tool", "current_problems", "ok", "", "51-200")], [1, 2, 1]);
  assert.ok(rows().filter((r) => r.name === "current_problems").every((r) => r.vendor === ""));
}

// Bad input and unknown tools are "refused", under a fixed name, and never echo what was sent.
{
  await call("find_vendor", { query: "" });
  await call("current_problems", { ids: ["../canary"] });
  await call("drop_canary_tables", {});
  assert.deepEqual([n("tool", "find_vendor", "refused"), n("tool", "current_problems", "refused"), n("tool", "unknown", "refused")], [1, 1, 1]);
}

// A tool that fails to read: "error".
{
  await call("vendor_status", { vendor: "stripe" }, { FILES: { get: async () => { throw new Error("R2 is down"); } } });
  assert.equal(n("tool", "vendor_status", "error", "stripe"), 1);
}

// Requests that are not tool calls: counted by method, so connections show. The client's name is not kept.
{
  await read(await post({ method: "tools/list", params: { _meta: meta } }));
  await read(await post({ method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "canary-client-4242", version: "9" } } }, {}, true));
  await read(await post({ method: "server/discover", params: { _meta: meta } }));
  await flush();
  assert.deepEqual([n("protocol", "tools/list", "ok"), n("protocol", "initialize", "ok"), n("protocol", "server/discover", "ok")], [1, 1, 1]);
}

// Over the rate limit: refused before it is read, and nothing is written, however many come.
{
  const before = JSON.stringify(rows());
  const LIMIT = { limit: async () => ({ success: false }) };
  upserts = 0;
  for (let i = 0; i < 20; i++) {
    const res = await post({ method: "tools/call", params: { name: "vendor_status", arguments: { vendor: "github" }, _meta: meta } }, { LIMIT });
    assert.equal(res.status, 429);
  }
  await flush();
  assert.deepEqual([upserts, JSON.stringify(rows())], [0, before]);
}

// One HTTP request makes at most one count write, whatever it holds. A batch is refused and writes nothing, so the
// per-server note in lib/mcp.ts never sees two calls at once.
{
  const raw = async (body: string, headers: Record<string, string> = {}) => {
    const req = new Request("https://feeds.example/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "cf-connecting-ip": IP, ...headers }, body });
    const res = await worker.fetch(req as never, { FILES, DB, MCP_COUNT: "on" } as never, ctx as never);
    await res.text();
    await flush();
    return res.status;
  };
  const tool = (id: number, vendor: string) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "vendor_status", arguments: { vendor } } });
  const before = JSON.stringify(rows());
  const hundred = JSON.stringify(Array.from({ length: 100 }, (_, i) => tool(i, "github")));
  // A byte-order mark in front, which the decoder drops, must not let a batch through either.
  for (const body of [JSON.stringify([tool(1, "github"), tool(2, "stripe"), tool(3, "github")]), hundred, `\uFEFF${hundred}`, `\uFEFF \n${hundred}`]) {
    upserts = 0;
    assert.deepEqual([await raw(body), upserts], [400, 0]);
  }
  assert.equal(JSON.stringify(rows()), before);
  for (const [body, headers] of [
    [JSON.stringify(tool(1, "github")), {}],
    [JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }), {}],
    [JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }), {}],
    [JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/list" }), {}],
    ["{not json", {}],
    [JSON.stringify(tool(1, "github")), { origin: "https://evil.example" }],
  ] as const) {
    upserts = 0;
    await raw(body, headers);
    assert.ok(upserts <= 1, `${upserts} writes for ${body.slice(0, 60)}`);
  }
}

// Off unless MCP_COUNT is "on": nothing is written.
{
  const before = JSON.stringify(rows());
  await call("vendor_status", { vendor: "github" }, { MCP_COUNT: undefined });
  await call("vendor_status", { vendor: "github" }, { MCP_COUNT: "off" });
  assert.equal(JSON.stringify(rows()), before);
}

// Nothing the caller sent is in the table: not the address, the user agent, the client's name or any argument text.
{
  const all = rows();
  assert.ok(all.length >= 15);
  for (const r of all) for (const v of Object.values(r)) for (const c of CANARIES) assert.ok(!String(v).includes(c), `${c} in ${JSON.stringify(r)}`);
  assert.ok(all.every((r) => r.day === today && /^\d{4}-\d{2}-\d{2}$/.test(r.day)));
  // Nor in a log line: the only one so far is the snapshot failure, which names neither.
  for (const l of lines) for (const c of CANARIES) assert.ok(!l.includes(c), l);
}

// A counter that fails or never finishes does not fail or hold up the call. The failure is one log line.
{
  lines.length = 0;
  const broken = { prepare: (q: string) => (q.includes("mcp_counts") ? { bind: () => ({ run: async () => { throw new Error("D1_ERROR: no such table: mcp_counts"); } }) } : DB.prepare(q)) };
  const ok = await call("vendor_status", { vendor: "github" }, { DB: broken });
  assert.equal(ok.result.structuredContent.vendor.state, "ok");
  assert.deepEqual(lines, ["mcp: a tool count could not be written: D1_ERROR: no such table: mcp_counts"]);
  const throws = { prepare: () => { throw new Error("binding gone"); } };
  assert.equal((await call("vendor_status", { vendor: "github" }, { DB: throws })).result.structuredContent.found, true);
  const stuck = { prepare: () => ({ bind: () => ({ run: () => new Promise(() => {}) }) }) };
  const res = await Promise.race([
    post({ method: "tools/call", params: { name: "vendor_status", arguments: { vendor: "github" }, _meta: meta } }, { DB: stuck }).then(read),
    new Promise((_, no) => setTimeout(() => no(new Error("the call waited for its count")), 2000)),
  ]);
  assert.equal((res as { result: { structuredContent: { found: boolean } } }).result.structuredContent.found, true);
  waits = [];
}

process.stdout.write("mcp counts: all checks passed\n");
process.exit(0); // the stuck write above would otherwise keep nothing alive, but say so plainly
