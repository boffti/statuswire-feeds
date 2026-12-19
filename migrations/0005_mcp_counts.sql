-- How often the MCP server at /mcp is used: one row per UTC day and kind of call, with how many times it happened.
-- Nothing about who called: no address, user agent, client name, arguments, request id or time finer than the day.
-- Every text column holds a value from a fixed list in lib/mcp.ts or a catalogue vendor id, never what a caller typed.
-- '' where a column does not apply, so the primary key can match it (SQLite treats every NULL as different).
-- Written only when the worker's MCP_COUNT is "on" (wrangler.jsonc). Safe on a live database: made only if missing.
CREATE TABLE IF NOT EXISTS mcp_counts (
  day TEXT NOT NULL, -- UTC, YYYY-MM-DD
  kind TEXT NOT NULL, -- tool | protocol | http
  name TEXT NOT NULL, -- a tool's name, or "unknown"; a protocol method (initialize, tools/list...); for http, "rate_limited"
  outcome TEXT NOT NULL, -- ok | error | refused
  vendor TEXT NOT NULL DEFAULT '', -- the catalogue vendor the call was about, once found there; '' otherwise
  list TEXT NOT NULL DEFAULT '', -- current_problems only: none | 1-10 | 11-50 | 51-200, the number of ids passed; '' otherwise
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind, name, outcome, vendor, list)
);
