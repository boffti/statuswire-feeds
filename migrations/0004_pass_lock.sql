-- Held while a reader pass runs, so a pass that starts before the last one finished does nothing. One row at most.
-- `expires` is milliseconds since 1970, UTC: past it the lock is free whether or not its holder let go, so a pass
-- that was killed blocks the next ones only until then. Safe on a live database: made only if missing.
CREATE TABLE IF NOT EXISTS pass_lock (
  name TEXT PRIMARY KEY, -- 'pass'
  holder TEXT NOT NULL, -- a random id for the pass holding it
  expires INTEGER NOT NULL
);
