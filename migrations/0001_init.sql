-- What the reader knows about each vendor right now. `row` is the reader's Row as JSON: it is read and
-- written whole, once a minute, and never queried by field.
CREATE TABLE vendors (
  id TEXT PRIMARY KEY,
  row TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Every incident and maintenance window the reader has seen, kept after it leaves the vendor's own page.
-- Times are milliseconds since 1970, UTC.
CREATE TABLE incidents (
  vendor TEXT NOT NULL,
  link TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,   -- incident | maintenance | notice
  state TEXT NOT NULL,  -- ok (finished) | incident | maintenance
  phase TEXT NOT NULL,
  ended_at INTEGER,
  updated_at INTEGER NOT NULL,
  -- Some formats give every incident the same link (the status page itself), so the start time is part of the key.
  PRIMARY KEY (vendor, link, started_at)
);
CREATE INDEX incidents_by_vendor ON incidents (vendor, started_at DESC);
