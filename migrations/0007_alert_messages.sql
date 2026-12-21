-- Discord alerts edit one message per incident (src/alerts.ts): the id of that message, as Discord gave it, so later
-- stages can edit it. Deleted with its subscription, and 30 days after it was made. Safe on a live database.
CREATE TABLE IF NOT EXISTS alert_messages (
  sub TEXT NOT NULL, -- alert_subs.id
  vendor TEXT NOT NULL,
  incident TEXT NOT NULL, -- incidents.id
  message_id TEXT NOT NULL, -- Discord's id for the message the webhook posted
  made INTEGER NOT NULL, -- milliseconds since 1970, UTC
  PRIMARY KEY (sub, vendor, incident)
);
