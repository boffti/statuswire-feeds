# Run your own

The reader logic contains no Cloudflare-specific calls. It talks to three small interfaces (database, file store, clock), and each environment supplies its own.

| Way | What you need |
| --- | --- |
| [On your machine](#on-your-machine) | Node 24 and pnpm |
| [In Docker](#in-docker) | Docker |
| [On Cloudflare](#on-cloudflare) | The paid Workers plan |

To run it together with the dashboard, use the dashboard repo's [self-hosting guide](https://github.com/boffti/statuswire/blob/main/docs/self-host.md).

## On your machine

You need Node 24 and pnpm.

```bash
pnpm install
pnpm check            # every adapter against its saved sample, the storage SQL, and types
pnpm read             # one reader pass, using a .reader/ folder as database and file store
```

To run the Cloudflare worker locally, with a local D1 database and R2 bucket:

```bash
pnpm migrate:local
pnpm dev
curl "http://localhost:8787/cdn-cgi/local/scheduled?cron=*+*+*+*+*"   # one pass, as the timer would
curl http://localhost:8787/v1/current.json
curl http://localhost:8787/v1/vendors/github.json
```

For webhook alerts locally, put test values in `.dev.vars` (git ignores it): `ALERTS_KEY` (any random string) and `ALERTS_ALLOW_LOCAL="on"`, which lets alerts go to `http://127.0.0.1:<port>/…` or `http://localhost:<port>/…` on this machine. The path picks the format: `/services/…` is Slack's, `/api/webhooks/…` Discord's, anything else the generic JSON. Never set it on a deployed copy.

## In Docker

`src/node.ts` runs the same worker on Node 24, without Cloudflare. A SQLite file and a folder in `/data` stand in for D1 and R2, and a timer runs the pass each minute. It refuses to connect to private, loopback and link-local addresses, as Cloudflare does.

```bash
docker run -d --name statuswire-feeds --restart unless-stopped \
  -p 127.0.0.1:8787:8787 -v statuswire-feeds:/data \
  ghcr.io/boffti/statuswire-feeds:0
```

Then open <http://127.0.0.1:8787/v1/current.json>. It answers after the first pass, in about a minute. A pass reads up to 250 vendors, so the first full round of the catalogue takes about 4 to 5 minutes. Until then the vendors still to come are missing from it.

It runs as a non-root user and writes only to `/data`. `docker stop -t 30 statuswire-feeds` lets a running pass finish, which takes up to 25 seconds.

To build the image from a checkout of this repo instead: `docker build -t statuswire-feeds .`

### Settings

Environment variables, passed with `-e`. All are optional. A bad one stops it at startup with the reason.

| Setting | Without it | What it is |
| --- | --- | --- |
| `WALL_URL` | not set | Your dashboard's address, when the dashboard serves this service at `/feeds`. It stands in for the two alert addresses below. |
| `ALERTS_KEY` | alerts are off | Turns webhook alerts on, and encrypts the addresses people add. Make it with `openssl rand -base64 32`, and keep it: without it the stored addresses cannot be read. |
| `ALERTS_MAX` | `100`, or `10000` with `CLIENT_IP_HEADER` set | The most alerts this copy takes. |
| `ALERTS_APP_URL` | `WALL_URL` | Your dashboard's address, for the links in alerts. Alerts need this or `WALL_URL`. |
| `ALERTS_LOGO_URL` | `WALL_URL` and `/feeds`, if that is `https` | This service's public `https` address. Slack and Discord fetch vendor logos from it. |
| `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` | no Add to Slack button | Your own Slack app. |
| `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` | no Add to Discord button | Your own Discord application. |
| `CLIENT_IP_HEADER` | limits count each connecting address | The header your reverse proxy sets to the visitor's address, such as `x-real-ip`, or `cf-connecting-ip` behind a Cloudflare Tunnel. The proxy must replace what the visitor sent. |
| `MCP_COUNT` | `off` | `on` counts MCP tool calls and uses of the `statuswire` command by day, in your own database. |
| `PORT` | `8787` | The port inside the container. |
| `DATA_DIR` | `/data` | The folder for the database and files. |

Set `CLIENT_IP_HEADER` before you let others add alerts. With it, one network can have 10. Without it, a proxy makes every visitor look like one, so one person can use up all of `ALERTS_MAX`.

With `CLIENT_IP_HEADER` set, an `x-forwarded-prefix` header from your proxy, such as `/feeds`, is put in front of the paths in redirects and MCP answers.

### Back up and restore

Back up while it runs. The copy is consistent, and the command can be repeated:

```bash
docker exec statuswire-feeds node --no-warnings src/node.ts backup - > statuswire-feeds-new.db &&
  mv statuswire-feeds-new.db "statuswire-feeds-$(date +%F).db"
```

A backup that fails says why and leaves the last good file as it was. It needs free space in the volume for one more copy of the database while it runs.

To restore, stop it, put the copy back, and start it. Use the name of your own backup file:

```bash
docker stop -t 30 statuswire-feeds
docker run --rm -i -v statuswire-feeds:/data ghcr.io/boffti/statuswire-feeds:0 \
  node --no-warnings src/node.ts restore < statuswire-feeds-2026-01-31.db
docker start statuswire-feeds
```

The restore checks the copy first and changes nothing if it is not a backup, or if the service is still running. Do not copy the file into the volume yourself: the old database's `-wal` file would break it.

The database it replaced is kept in the volume as `feeds.db.before-restore`. It takes as much space as that database did. The next restore renames it to `feeds.db.before-restore.1`, and so on. None deletes it. To go back to it, use this as the second command above:

```bash
docker run --rm -v statuswire-feeds:/data ghcr.io/boffti/statuswire-feeds:0 \
  sh -c "node --no-warnings src/node.ts restore < /data/feeds.db.before-restore"
```

To delete it (each numbered copy, `.1`, `.2` and so on, needs its own delete):

```bash
docker exec statuswire-feeds rm /data/feeds.db.before-restore
```

A backup holds alert addresses in encrypted form. Keep `ALERTS_KEY` with your other secrets, not beside the backup.

## On Cloudflare

On Cloudflare the worker needs the paid Workers plan. A pass reads up to 250 vendors, and the free plan allows 50 outgoing requests per run.

To run it on your own Cloudflare account (the paid Workers plan), `wrangler.jsonc` needs your names in place of this project's. Wrangler comes with `pnpm install`: run each `wrangler` command below as `pnpm exec wrangler`.

1. `wrangler d1 create statuswire`, and put the `database_id` it prints in `wrangler.jsonc`.
2. `wrangler r2 bucket create statuswire-feeds`.
3. Change `routes` to your own domain, or delete it and set `workers_dev` to `true` for a `*.workers.dev` address.
4. Set `ALERTS_APP_URL` and `ALERTS_LOGO_URL` under `vars` to your dashboard and your copy, or delete them (they matter only with alerts, below). `MCP_COUNT` is `off`; set it to `on` to count how your copy is used ([TRUST.md](../TRUST.md)).
5. `pnpm run deploy`.

`pnpm run deploy` applies the pending D1 migrations to the remote database, then deploys the worker with Wrangler, using `wrangler.jsonc`. The project's own copy is deployed from GitHub: [deploy.md](deploy.md) says how, and covers database changes, a failed deploy and rolling back.

### Webhook alerts

1. Set the key: `openssl rand -base64 32 | wrangler secret put ALERTS_KEY`. Losing or changing it makes stored addresses unreadable.
2. Set `ALERTS_APP_URL` in `wrangler.jsonc` to your dashboard: stop links open its `/alerts` page, and "Open your wall" its root. Set `ALERTS_LOGO_URL` to your copy's public address: Slack and Discord fetch vendor logos from its `/v1/logo/<id>`. `""` sends no logos. Use your own `namespace_id` for `ALERT_LIMIT` if 1002 is taken in your account.
3. `pnpm run deploy` applies the migrations (`0006_alerts.sql`, `0007_alert_messages.sql`, `0008_alert_network.sql`) and deploys.
4. For Add to Slack: a Slack app with incoming webhooks on, the redirect URL set to your dashboard's `/alerts`, and its id and secret set with `wrangler secret put SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET`. For Add to Discord: a Discord application with the same redirect URL, and `DISCORD_CLIENT_ID` and `DISCORD_CLIENT_SECRET`. Without them the buttons are hidden and pasting an address works as before.

Alerts send from the same once-a-minute run as the reader, so they also need the paid Workers plan.

### What it can cost

On the paid plan, requests and CPU time are billed by use. With the cache on, as `wrangler.jsonc` has it, a request answered from the cache is billed at the same rate as one that runs the worker; it saves only the CPU time ([Docs](https://developers.cloudflare.com/workers/cache/)). So a flood of requests costs money, cached or not. The worker's own limits (`LIMIT`, `ALERT_LIMIT`) answer `429`, but each refused request still runs the worker.

Before you share your copy's address, set a spend limit and a rate limiting rule in Cloudflare's dashboard. Nothing in this repo sets them for you:

- **Billing > Spend Management:** a monthly limit on Workers usage charges. When it is reached, Cloudflare blocks new invocations of every Worker in the account (HTTP visitors get error `1103`; cron runs stop too) until you raise it or the next billing period starts. Blocking is not instant, so the bill can pass the limit a little. It does not cover D1, R2 or the subscription fee. [Docs](https://developers.cloudflare.com/workers/platform/spend-management/)
- **Billing > Billable Usage > Budget alerts:** an email when the account's usage spend for the period crosses an amount. It blocks nothing and is checked once a day. [Docs](https://developers.cloudflare.com/billing/manage/budget-alerts/)
- **Security > Security rules > Rate limiting rules,** on the zone the worker's domain is in: counts per IP address at Cloudflare's edge, before the worker runs, so blocked requests are not Worker invocations. A Free zone gets 1 rule with a 10-second period; Pro gets 2. [Docs](https://developers.cloudflare.com/waf/rate-limiting-rules/#availability)
