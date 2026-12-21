-- A cap on active alert subscriptions per network (src/alerts.ts), so a few networks cannot fill a copy's ALERTS_MAX.
-- `net` is not the IP address: it is the first 4 hex characters (16 bits) of an HMAC, under ALERTS_KEY, of the network
-- (an IPv4 address, or an IPv6 address's /48). About 65,000 IPv4 addresses share each value, so even with the key a
-- value cannot name one address. Kept while the subscription exists; NULL on rows made before this migration.
ALTER TABLE alert_subs ADD COLUMN net TEXT;
CREATE INDEX IF NOT EXISTS alert_subs_by_net ON alert_subs (net);
