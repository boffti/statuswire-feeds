-- What the reader knows about each vendor right now. `row` is the reader's Row as JSON: it is read and
-- written whole, once a minute, and never queried by field.
CREATE TABLE vendors (
  id TEXT PRIMARY KEY,
  row TEXT NOT NULL
);

-- Every incident and maintenance window the reader has seen, kept after it leaves the vendor's own page.
-- Times are milliseconds since 1970, UTC.
CREATE TABLE incidents (
  vendor TEXT NOT NULL,
  id TEXT NOT NULL,     -- the source's own id for the event (see `named` in lib/reader.ts)
  link TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,   -- incident | maintenance | notice
  state TEXT NOT NULL,  -- ok (finished) | incident | maintenance
  phase TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (vendor, id)
);
