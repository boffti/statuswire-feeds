// The MCP server's usage counts in D1 (migrations/0005_mcp_counts.sql): which tools are called and how often, never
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
// 6V + 35 in all: 6 x 970 + 35 = 5,855 with today's 970 vendors, whatever callers send. Prune by day if that ever matters.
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
