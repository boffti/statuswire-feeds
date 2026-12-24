-- How often the statuswire command (cli/) is used, asked at /v1/check and /v1/why: totals per UTC day, never who.
-- Two tables, so that no row says which country asked about which service. WITHOUT ROWID: rows are kept in key order,
-- not in the order they came, so the two cannot be matched by position either.
-- No address, user agent, run, repository or time finer than the day. Written only when the worker's MCP_COUNT is "on".
-- Safe on a live database: made only if missing, and nothing else is touched.
CREATE TABLE IF NOT EXISTS cli_runs (
  day TEXT NOT NULL, -- UTC, YYYY-MM-DD
  command TEXT NOT NULL, -- check | why
  ci INTEGER NOT NULL, -- 1 when the command said it ran in CI, else 0
  country TEXT NOT NULL DEFAULT '', -- the two-letter code Cloudflare gives the request; '' without one
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, command, ci, country)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS cli_services (
  day TEXT NOT NULL,
  command TEXT NOT NULL,
  service TEXT NOT NULL, -- a catalogue vendor id, never what was typed
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, command, service)
) WITHOUT ROWID;
