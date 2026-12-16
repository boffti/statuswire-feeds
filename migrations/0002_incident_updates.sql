-- Every update the reader has seen for each incident, so a vendor's detail can tell the whole story after
-- the vendor's own page has moved on. `at` is milliseconds since 1970, UTC. `body` is the update's text where
-- it was the newest update when read (sources give only the newest one's text); '' otherwise.
CREATE TABLE incident_updates (
  vendor TEXT NOT NULL,
  incident TEXT NOT NULL, -- incidents.id
  at INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 0, -- order among updates stamped the same instant (many pages stamp to the minute), from 0
  phase TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  stamped INTEGER NOT NULL DEFAULT 1, -- 0: the source gave no time; `at` is the incident's date as the reader saw it
  PRIMARY KEY (vendor, incident, at, n)
);

-- Announced but not begun (planned maintenance). 1 or 0.
ALTER TABLE incidents ADD COLUMN upcoming INTEGER NOT NULL DEFAULT 0;
