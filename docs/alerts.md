# Webhook alerts

The dashboard's Alerts page uses these; any client may. Every answer is JSON, never cached, with `access-control-allow-origin: *`. An error is `{ "error": "<a sentence for a person>" }`. Without the `ALERTS_KEY` secret every address here answers `404` "Alerts are off on this copy"; [Run your own](run-your-own.md#webhook-alerts) has the steps to turn them on.

## Calls

| Call | Does |
| --- | --- |
| `GET /v1/alerts` | `{ "on": true }`, plus `slack` and `discord` client ids where the copy has that app set up |
| `POST /v1/alerts` | `{ "vendors": [ids], "url": "<webhook address>" }`, or `{ "vendors", "provider": "slack" \| "discord", "code", "redirect_uri" }` after Add to Slack or Add to Discord. Sends a test message and stores the subscription only if it gets a 2xx answer. `201` `{ id, manage, hint, kind, channel?, secret? }`: `manage` is shown this once; `secret` (`whsec_…`) comes for a generic address only. `400` a refused body or address, `409` the address already has alerts, `422` the test failed (the error says why), `429` too many changes, or this network already has 10 active subscriptions, `503` the copy is full |
| `GET /v1/alerts/<id>` | With `Authorization: Bearer <manage>`: `{ id, hint, kind, channel, vendors, paused, last, dropped, created_at }` |
| `PATCH /v1/alerts/<id>` | With the manage key, `{ "vendors": [ids] }`: changes the vendor list. The address cannot be changed: delete and add again |
| `POST /v1/alerts/<id>/test` | With the manage key: sends the test again, at most 5 an hour. A 2xx answer turns a paused subscription back on, unless its network already has 10 active ones (`429`) |
| `DELETE /v1/alerts/<id>` | With the manage key, or the stop key from any alert's stop link: deletes it, its send records and its Discord message ids. `204` |

## What it sends and how

- **When.** After each reader pass, for each incident (not maintenance) a vendor opens, moves to a new stage, resolves or stops listing. Several changes to one incident waiting at once become one message with its stage now.
- **What a message holds.** The vendor and its logo, the stage as a word and a colour (Investigating red, Identified orange, Monitoring blue, Resolved green, any other stage word grey), the incident's title linked to the vendor's page, the newest update, the impact, start time and components the vendor gives (the duration once it ends), each stage with its time, a line when another vendor on the same subscription names the same provider (Cloudflare, AWS and the like) in an open incident that started within an hour, links to the vendor's status page and the dashboard, and the stop link. Missing facts are left out.
- **Formats.** Slack (`hooks.slack.com/services/…`): a plain `text` for notifications, and the message in one attachment with a colour bar; a new message for each stage, since Slack webhooks cannot edit; link previews off. Discord (`discord.com/api/webhooks/…`): one embed with link buttons, with mentions turned off. The first message for an incident is posted with `?wait=true&with_components=true` and its id kept; later stages edit it (`PATCH …/messages/<id>`); when it ends a short new message is also posted, so the channel is notified; if the first message was deleted, a new one is posted instead. Any other address: JSON with `type` (`incident.opened`, `incident.updated`, `incident.resolved` or `test`), `text`, `vendor`, `incident` (with `impact`, `components` and `status`, the stage word above), `related` (`[{ vendor, name, provider }]`), `at` and `stop`, signed with [Standard Webhooks](https://www.standardwebhooks.com) headers (`webhook-id`, the same on every retry; `webhook-timestamp`; `webhook-signature`). Messages say what the vendor reports, never who is at fault.
- **Limits.** 10 changes a minute per network; 10 active (not paused) subscriptions added from one network, an IPv4 address or an IPv6 /48; 20 messages an hour per subscription, past which they are dropped and counted; 5 a pass, a second apart; one subscription per address; at most 100 vendors each; `ALERTS_MAX` subscriptions per copy (10,000 when unset). In Docker without `CLIENT_IP_HEADER` there is no cap per network, and the copy takes 100 when `ALERTS_MAX` is unset ([why](run-your-own.md#settings)).
- **Failures.** No answer, `429` or `5xx` is tried again after 1, 5, 15 and 60 minutes, or after `Retry-After` when longer. `404` or `410`, `401` or `403` from Discord, or 3 failed sends in a row pause the subscription. Redirects are not followed.
- **Alerts you did not ask for.** Anyone can paste any HTTPS address, so an address may get alerts its owner never set up. Every message, the test included, carries a stop link that deletes the subscription; answering `404` or `410` pauses it at once. Messages hold only public vendor data, at most 20 an hour.

[TRUST.md](../TRUST.md#alerts-v1alerts-only-when-the-copy-has-an-alerts_key-secret) says what is stored and for how long.
