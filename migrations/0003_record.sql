-- What statistics need. Nothing here is published. Safe on a live database: new columns are NULL or 0 for rows
-- already there, the table and index are made only if missing, and nothing is dropped.

-- Each vendor's state over time: one row when it changes, none while it stays the same. A vendor is in the state of
-- its latest row from that row's `at` until the next row's. Before its first row nothing is known (not "ok"): the
-- first row is the state it was in when the log began, or when it was first read. `at` is milliseconds since 1970,
-- UTC, when the reader stored the change; rows with the same `at` happened in `seq` order.
CREATE TABLE IF NOT EXISTS vendor_log (
  seq INTEGER PRIMARY KEY,
  vendor TEXT NOT NULL, -- vendors.id
  at INTEGER NOT NULL,
  state TEXT NOT NULL, -- ok | incident | maintenance | unread (could not be read: the last read failed)
  reason TEXT -- why it could not be read, the first 200 characters; NULL unless state is unread
);
-- One vendor over a time range, and its latest row.
CREATE INDEX IF NOT EXISTS vendor_log_by_time ON vendor_log (vendor, at);

-- How bad, in the source's own word, and the components it names, as a JSON array of up to 20 names. NULL where
-- the source gives none ('[]' where it gives an empty list).
ALTER TABLE incidents ADD COLUMN impact TEXT;
ALTER TABLE incidents ADD COLUMN parts TEXT;
-- 1 when the end is the time the reader saw the incident gone from the source's list, not a time the source gave.
ALTER TABLE incidents ADD COLUMN end_inferred INTEGER NOT NULL DEFAULT 0;
-- Rows already closed that way. That path writes this phase, and sets the end and updated_at to the same instant
-- unless the row had an end already; nothing else writes that phase or moves updated_at on a closed row.
UPDATE incidents SET end_inferred = 1 WHERE phase = 'No longer listed' AND ended_at = updated_at;

-- Each step's own text, where the source gives it; NULL where it does not. `body` stays what it was.
ALTER TABLE incident_updates ADD COLUMN step_text TEXT;
