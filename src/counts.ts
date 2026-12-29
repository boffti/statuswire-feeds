// Usage counts in D1. First the MCP server's (migrations/0005_mcp_counts.sql): which tools are called and how often, never
// who calls. One upsert per counted request, written after the answer is built and never waited for. A request holds one
// JSON-RPC message (src/worker.ts refuses batches), so it makes at most one upsert.
import type { Count } from "../lib/mcp.ts";

export type Row = Count;
// The slice of D1 this file uses, so a check can stand in for it.
export type CountDb = { prepare(query: string): { bind(...values: unknown[]): { run(): Promise<unknown> } } };

export const UPSERT = `INSERT INTO mcp_counts (day, kind, name, outcome, vendor, list, count) VALUES (?, ?, ?, ?, ?, ?, 1)
ON CONFLICT (day, kind, name, outcome, vendor, list) DO UPDATE SET count = count + 1`;

// ponytail: rows are never deleted. Every key comes from a fixed list or the catalogue, so one day can hold at most
//   rows naming a vendor:  3 tools that record one (find_vendor, vendor_status, vendor_history) x 2 outcomes that can
//                          carry it (ok, error) x V catalogue vendors                                          = 6V
//   rows naming none:      current_problems x 3 outcomes x 5 list values ('', none, 1-10, 11-50, 51-200)       = 15
//                          the other 3 tools and "unknown" x 3 outcomes                                        = 12
//                          4 protocol methods x 2 outcomes (ok, refused)                                       =  8
// 6V + 35 in all: 6 x 1,062 + 35 = 6,407 with today's 1,062 vendors, whatever callers send. Prune by day if that ever matters.
export const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// Counts one request. Returns at once; `wait` (the worker's ctx.waitUntil) keeps the write alive after the answer has
// gone. A failed write is one log line, which names the kind of call and the error, never the caller.
export function counter(db: CountDb, wait: (p: Promise<unknown>) => void, now: () => number = Date.now, log: (line: string) => void = console.error) {
  return (row: Row) => {
    let write: Promise<unknown>;
    try {
      const vendor = "vendor" in row ? (row.vendor ?? "") : "";
      const list = "list" in row ? (row.list ?? "") : "";
      write = db.prepare(UPSERT).bind(day(now()), row.kind, row.name, row.outcome, vendor, list).run();
    } catch (e) {
      write = Promise.reject(e);
    }
    wait(write.catch((e) => log(`mcp: a ${row.kind} count could not be written: ${e instanceof Error ? e.message : e}`)));
  };
}

// The statuswire command's counts (migrations/0009_cli_counts.sql), one call per answered question (src/ask.ts): that a
// command ran, in CI or not, and from which country; and, in a table of its own, which catalogue vendors it named.
// ponytail: rows are never deleted. One day can hold at most
//   cli_runs:      2 commands x 2 (in CI or not) x 937 countries (the shapes COUNTRY allows, and '')  = 3,748
//                  (Cloudflare sends about 250 codes, so about 1,000 in practice)
//   cli_services:  2 commands x V catalogue vendors = 2,124 with today's 1,062
// whatever callers send. Prune by day if that ever matters.
// `may` asks COUNT_LIMIT (wrangler.jsonc): one run writes up to 51 rows, so one address is counted 10 times a minute and
// answered without counting past that. Totals are therefore a minimum.
export type Run = { command: "check" | "why"; ci: boolean; country: unknown; services: string[] };
export type RunDb = { prepare(query: string): { bind(...values: unknown[]): unknown }; batch(statements: never[]): Promise<unknown> };
const RUN = `INSERT INTO cli_runs (day, command, ci, country, count) VALUES (?, ?, ?, ?, 1)
ON CONFLICT (day, command, ci, country) DO UPDATE SET count = count + 1`;
const SERVICES = `INSERT INTO cli_services (day, command, service, count) SELECT ?, ?, value, 1 FROM json_each(?) WHERE true
ON CONFLICT (day, command, service) DO UPDATE SET count = count + 1`;
const COUNTRY = /^[A-Z][A-Z0-9]$/; // Cloudflare's codes: ISO's two letters, and T1 for Tor

export function countRun(db: RunDb, wait: (p: Promise<unknown>) => void, run: Run, may: () => Promise<{ success: boolean }>, now: () => number = Date.now, log: (line: string) => void = console.error) {
  const write = async () => {
    if (!(await may()).success) return;
    const today = day(now());
    const country = typeof run.country === "string" && COUNTRY.test(run.country) ? run.country : "";
    await db.batch([db.prepare(RUN).bind(today, run.command, run.ci ? 1 : 0, country), db.prepare(SERVICES).bind(today, run.command, JSON.stringify(run.services))] as never[]);
  };
  wait(write().catch((e) => log(`ask: a count could not be written: ${e instanceof Error ? e.message : e}`)));
}
