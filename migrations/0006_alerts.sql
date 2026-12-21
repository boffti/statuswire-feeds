-- Webhook alerts (src/alerts.ts). Nothing about the person who made a subscription: no IP address, user agent, name
-- or email. Times are milliseconds since 1970, UTC. Safe on a live database: every table and index is made only if
-- missing, and nothing that exists is changed.

-- One webhook address and the vendors it wants alerts for. Deleted on request, or 90 days after it was paused.
CREATE TABLE IF NOT EXISTS alert_subs (
  id TEXT PRIMARY KEY, -- a random UUID
  url_enc TEXT NOT NULL, -- the address, AES-GCM encrypted with a key derived from ALERTS_KEY: base64(iv).base64(ciphertext)
  url_mac TEXT NOT NULL UNIQUE, -- HMAC of the address under ALERTS_KEY, so one address has one subscription
  hint TEXT NOT NULL, -- the address's host and last 4 characters, for display
  kind TEXT NOT NULL, -- slack | discord | json
  channel TEXT, -- the channel name Slack gave with Add to Slack; NULL otherwise
  vendors TEXT NOT NULL, -- JSON array of catalogue ids, at most 100
  sign_enc TEXT, -- the signing secret, kind json only, encrypted as url_enc is
  manage_hash TEXT NOT NULL, -- hex SHA-256 of the manage key the browser was given; the key itself is not kept
  created_at INTEGER NOT NULL,
  paused TEXT, -- NULL, or why it was paused
  paused_at INTEGER,
  fails INTEGER NOT NULL DEFAULT 0, -- failed sends in a row
  tests INTEGER NOT NULL DEFAULT 0, -- test messages sent since tests_from (at most 5 an hour)
  tests_from INTEGER NOT NULL DEFAULT 0
);

-- A vendor's incident opening, changing stage or resolving, as the reader saw it. Public vendor data, kept 30 days.
-- The unique key makes one event one row however often a read is retried.
CREATE TABLE IF NOT EXISTS alert_events (
  seq INTEGER PRIMARY KEY,
  vendor TEXT NOT NULL,
  incident TEXT NOT NULL, -- incidents.id
  kind TEXT NOT NULL, -- opened | updated | resolved
  phase TEXT NOT NULL, -- the vendor's stage word; 'No longer listed' when it stopped listing an open incident
  title TEXT NOT NULL,
  link TEXT NOT NULL,
  text TEXT NOT NULL, -- the vendor's newest update, the first 500 characters
  started_at INTEGER,
  ended_at INTEGER,
  at INTEGER NOT NULL, -- when the reader stored it
  UNIQUE (vendor, incident, kind, phase)
);
CREATE INDEX IF NOT EXISTS alert_events_by_time ON alert_events (at);

-- One event for one subscription. Kept 30 days, and deleted with its subscription. Only the HTTP status code of an
-- answer is kept, never its body.
CREATE TABLE IF NOT EXISTS alert_sends (
  sub TEXT NOT NULL, -- alert_subs.id
  event INTEGER NOT NULL, -- alert_events.seq
  state TEXT NOT NULL, -- due | sent | merged | dropped | failed
  tries INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL, -- not tried before this
  status INTEGER, -- the last answer's HTTP status code; 0 when there was none (timeout, network)
  at INTEGER, -- when it was last tried
  made INTEGER NOT NULL,
  PRIMARY KEY (sub, event)
);
CREATE INDEX IF NOT EXISTS alert_sends_due ON alert_sends (state, next_at);

-- The newest event already fanned out to subscriptions. One row.
CREATE TABLE IF NOT EXISTS alert_cursor (
  name TEXT PRIMARY KEY, -- 'fanout'
  seq INTEGER NOT NULL
);
