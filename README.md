<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/boffti/statuswire/main/docs/statuswire-horizontal-dark.svg">
  <img alt="statuswire" src="https://raw.githubusercontent.com/boffti/statuswire/main/docs/statuswire-horizontal-light.svg" height="64">
</picture>

# statuswire-feeds

### One reader for every vendor's status page

The data service behind [statuswire](https://github.com/boffti/statuswire). It reads each vendor once, turns the answer into one common shape, and publishes it as plain files anyone can use.

[![License: MIT](https://img.shields.io/badge/license-MIT-34c77b?style=flat-square)](LICENSE)
![Self-hostable](https://img.shields.io/badge/self--hostable-yes-34c77b?style=flat-square)
![PRs welcome](https://img.shields.io/badge/PRs-welcome-171717?style=flat-square)

[What it publishes](#what-it-publishes) · [How it works](#how-it-works) · [Write an adapter](#write-an-adapter) · [Run your own](#run-your-own) · [Trust](TRUST.md)

</div>

<br />

## Why

Status pages come in a dozen formats. Some publish RSS, some Atom, some their own JSON, and a few publish nothing a program can read. Every tool that wants this data solves the same problem again.

statuswire-feeds solves it once, in the open. Each vendor gets a small adapter. A reader runs them on a timer and publishes clean, identical feeds.

## What it publishes

| Address | Contents |
| --- | --- |
| `/v1/current.json` | Every vendor's state right now, in one small file |
| `/v1/vendors.json` | The catalogue: name, category, status page and permanent number of every vendor covered, and `logo: true` for each one with a logo |
| `/v1/vendors/<id>.json` | One vendor in full: its state and about 30 days of incidents, each with its updates |
| `/v1/health.json` | How well each vendor's status page is being read: working, failing or stale, why the last read failed, when the last failure was, and the share of the last 7 days the page could be read. Built from the reader's own state log on request. Limits below |
| `/v1/dependencies.json` | The dependency map: for AWS, Azure, Google Cloud, Cloudflare, Fastly and Akamai, each catalogue vendor whose own subprocessor list (or own sentence about hosting) names it, with the address that says so, the day it was read, the kind of source (`list` beats `prose`) and the vendor's own words. Built from `profiles/`, deployed with the code. See [Dependency map](#dependency-map) |
| `/v1/graph.json` | The vendor graph: the same, for every catalogue vendor that any vendor's profile names, not only six providers. A provider nobody lists is left out. What the dashboard's map draws. See [Dependency map](#dependency-map) |
| `/v1/badge/<id>.svg` | A small status badge for one vendor, drawn from `/v1/current.json`: a rounded pill with the vendor's logo, its name, a coloured dot and one word, "Operational", "Incident", "Maintenance" or "Unknown". "Unknown" when the vendor has never been read or its last read failed. An id not in the catalogue gets a "statuswire" badge saying "Unknown", with status 404. Options below. |
| `/v1/logo/<id>` | The vendor's logo: a square PNG (128 pixels, or 64 where the site only had a small icon) or a small SVG. `404` for a vendor without one. |
| `/v1/alerts` | Webhook alerts: a Slack, Discord or any HTTPS webhook address gets a message when a vendor it picked opens, updates or resolves an incident. No account. Off unless the copy has an `ALERTS_KEY` secret. See [Webhook alerts](#webhook-alerts) |
| `/mcp` | An MCP server for AI assistants, over the same data: find a vendor, one vendor's status, every vendor reporting a problem right now (or on a list of ids), one vendor's history. It counts which tools are called and how often, per day, in its own database, never who calls. See [docs/mcp.md](docs/mcp.md). |

The hosted copy is at `https://feeds.statuswire.foo`. Any website may read it; there is no key and no sign-up.

- Answers are kept at Cloudflare's edge for 30 seconds, badges for 60, and logos for a week, so asking more often gets the same answer.
- A failure is never kept.
- A query string is not part of an address: the service redirects to the plain one. The one exception is a badge's `style` and `theme`, below; any other query on a badge redirects to the plain badge, or to the one with those options. `/mcp` ignores it.
- One address may cause about 300 storage reads a minute in each Cloudflare location. Past that the answer is `429` with `retry-after`. Cloudflare's count is approximate, so some more can pass. Cached answers do not count. Each request to `/mcp` counts as one, except one refused for its `Origin` (another site's page), which reads and writes nothing. For `/mcp` an IPv6 address is counted by its /64, apart from its file requests.

To show a badge in a README:

```markdown
[![GitHub status](https://feeds.statuswire.foo/v1/badge/github.svg)](https://www.githubstatus.com)
```

The badge is a pill 24 pixels tall: the vendor's logo on a small white chip, its name, a divider, a dot and the state word. Only the dot has colour: green operational, red incident, blue maintenance, grey unknown. During an incident a ring pulses out of the dot, except for viewers who ask their system for less motion. The logo is inside the SVG, so showing a badge loads nothing else; a vendor without a logo gets the pill without one.

| Option | Effect |
| --- | --- |
| none | The pill, light or dark to match the viewer's own setting (`prefers-color-scheme`) |
| `?theme=light`, `?theme=dark` | The pill in that theme only, whatever the viewer's setting |
| `?style=flat` | The flat two-box badge, "<name> \| operational", "incident", "maintenance" or "unknown", on a dark and a coloured box. `theme` does not apply to it. |

Any other `style` or `theme` value gets the plain pill.

No key and no sign-up. Files are cached for 30 seconds, so please read them as often as you like.

The `v1` in the path is a promise: the shape of these files will not change under you.

### The shapes

Times are ISO 8601, UTC. A field that is not set is left out rather than sent empty.

```ts
// An event, as /v1/current.json gives it. `at` is when it started, or for `last`, when it ended.
type Event = { title: string; link: string; kind: "incident" | "maintenance" | "notice"; phase: string; at: string };

// /v1/current.json. A vendor that has never been read is left out.
type Current = {
  v: 1;
  at: string; // when this was published; written at least every 5 minutes, so an old `at` means the reader has stopped
  vendors: Record<string, {
    state: "ok" | "incident" | "maintenance";
    unread?: string; // the last read failed, and why. `state` and the rest are then the last good read: do not show it as fine
    open?: Event[]; // happening now, newest first
    planned?: Event[]; // announced, soonest first
    last?: Event; // the most recent finished incident
  }>;
};

// /v1/vendors.json
// `number` belongs to that vendor for good: it never changes and is never given to another vendor. Shared wall links hold it.
type Vendors = { v: 1; vendors: { id: string; number: number; name: string; category: string; page: string; domain?: string }[] };

// /v1/vendors/<id>.json, for any id in /v1/vendors.json. Built from the reader's history on request.
type Detail = {
  v: 1;
  at: string; // when this answer was built, not when the vendor was last read (for that, see /v1/current.json's `at`)
  id: string;
  state?: "ok" | "incident" | "maintenance"; // absent until the reader has read this vendor successfully
  unread?: string; // as above; also set when the vendor has never been read
  incidents: { // newest `at` first: anything open or planned, and whatever finished in the last 30 days
    id: string; // the source's own id, stable across reads
    title: string;
    link: string;
    kind: "incident" | "maintenance" | "notice";
    state: "ok" | "incident" | "maintenance"; // "ok" once finished
    phase: string; // the newest status word, as the vendor wrote it
    start: string; // for a source that stamps no times, the first update the reader saw
    end?: string; // when it finished; absent while open
    upcoming?: true; // announced and not begun
    at: string; // its latest update, never older than the newest in `updates` (for planned maintenance, when the window starts)
    updates: { at: string; phase: string; text?: string; unstamped?: true }[]; // oldest first
  }[];
};

// /v1/health.json. Every vendor in /v1/vendors.json, built from the reader's state log on request.
type Health = {
  v: 1;
  at: string; // when this answer was built
  days: 7;
  published?: string; // when the reader last published /v1/current.json. Published at least every 5 minutes; much older means the reader has stopped, and with it every vendor's reading
  totals: { working: number; failing: number; stale: number };
  vendors: Record<string, {
    status: "working" | "failing" | "stale"; // working: the last read worked. failing: it did not, for under an hour. stale: an hour or more, or never read
    never_read?: true;
    reason?: string; // why the last read failed
    failing_since?: string; // when its reads started failing; the last good read was the one before
    last_failure?: { at: string; reason: string }; // the newest failure, over or not
    readable?: number; // 0 to 1: the share of the time from `since` to now its page could be read
    since?: string; // 7 days ago, or when the log first saw the vendor if later
  }>;
};
```

In a detail, `updates` is every step the reader has seen. `text` is there for the steps that were newest when read; history kept from before updates were stored has none. An update marked `unstamped` was not given a time by the vendor: `at` is the incident's date when the reader saw it, so treat it as "by then", not as the moment it happened. The vendor's components ("parts") are not published.

The state log has a row when a vendor's state changes, not one per read. So `/v1/health.json` knows when reads started and stopped failing, to the minute of the read that changed it, but not when a working vendor was last read: that is every 1 to 4 minutes while the reader runs, which `published` shows. `readable` is a share of time, not of reads. The log started with migration 0003, so a copy younger than 7 days covers less, as `since` says.

## Webhook alerts

The dashboard's Alerts page uses these; any client may. Every answer is JSON, never cached, with `access-control-allow-origin: *`. An error is `{ "error": "<a sentence for a person>" }`. Without the `ALERTS_KEY` secret every address here answers `404` "Alerts are off on this copy".

| Call | Does |
| --- | --- |
| `GET /v1/alerts` | `{ "on": true }`, plus `slack` and `discord` client ids where the copy has that app set up |
| `POST /v1/alerts` | `{ "vendors": [ids], "url": "<webhook address>" }`, or `{ "vendors", "provider": "slack" \| "discord", "code", "redirect_uri" }` after Add to Slack or Add to Discord. Sends a test message and stores the subscription only if it gets a 2xx answer. `201` `{ id, manage, hint, kind, channel?, secret? }`: `manage` is shown this once; `secret` (`whsec_…`) comes for a generic address only. `400` a refused body or address, `409` the address already has alerts, `422` the test failed (the error says why), `429` too many changes, or this network already has 10 active subscriptions, `503` the copy is full |
| `GET /v1/alerts/<id>` | With `Authorization: Bearer <manage>`: `{ id, hint, kind, channel, vendors, paused, last, dropped, created_at }` |
| `PATCH /v1/alerts/<id>` | With the manage key, `{ "vendors": [ids] }`: changes the vendor list. The address cannot be changed: delete and add again |
| `POST /v1/alerts/<id>/test` | With the manage key: sends the test again, at most 5 an hour. A 2xx answer turns a paused subscription back on, unless its network already has 10 active ones (`429`) |
| `DELETE /v1/alerts/<id>` | With the manage key, or the stop key from any alert's stop link: deletes it, its send records and its Discord message ids. `204` |

What it sends and how:

- **When.** After each reader pass, for each incident (not maintenance) a vendor opens, moves to a new stage, resolves or stops listing. Several changes to one incident waiting at once become one message with its stage now.
- **What a message holds.** The vendor and its logo, the stage as a word and a colour (Investigating red, Identified orange, Monitoring blue, Resolved green, any other stage word grey), the incident's title linked to the vendor's page, the newest update, the impact, start time and components the vendor gives (the duration once it ends), each stage with its time, a line when another vendor on the same subscription names the same provider (Cloudflare, AWS and the like) in an open incident that started within an hour, links to the vendor's status page and the dashboard, and the stop link. Missing facts are left out.
- **Formats.** Slack (`hooks.slack.com/services/…`): a plain `text` for notifications, and the message in one attachment with a colour bar; a new message for each stage, since Slack webhooks cannot edit; link previews off. Discord (`discord.com/api/webhooks/…`): one embed with link buttons, with mentions turned off. The first message for an incident is posted with `?wait=true&with_components=true` and its id kept; later stages edit it (`PATCH …/messages/<id>`); when it ends a short new message is also posted, so the channel is notified; if the first message was deleted, a new one is posted instead. Any other address: JSON with `type` (`incident.opened`, `incident.updated`, `incident.resolved` or `test`), `text`, `vendor`, `incident` (with `impact`, `components` and `status`, the stage word above), `related` (`[{ vendor, name, provider }]`), `at` and `stop`, signed with [Standard Webhooks](https://www.standardwebhooks.com) headers (`webhook-id`, the same on every retry; `webhook-timestamp`; `webhook-signature`). Messages say what the vendor reports, never who is at fault.
- **Limits.** 10 changes a minute per network; 10 active (not paused) subscriptions added from one network, an IPv4 address or an IPv6 /48; 20 messages an hour per subscription, past which they are dropped and counted; 5 a pass, a second apart; one subscription per address; at most 100 vendors each; `ALERTS_MAX` subscriptions per copy (10,000 when unset).
- **Failures.** No answer, `429` or `5xx` is tried again after 1, 5, 15 and 60 minutes, or after `Retry-After` when longer. `404` or `410`, `401` or `403` from Discord, or 3 failed sends in a row pause the subscription. Redirects are not followed.
- **Alerts you did not ask for.** Anyone can paste any HTTPS address, so an address may get alerts its owner never set up. Every message, the test included, carries a stop link that deletes the subscription; answering `404` or `410` pauses it at once. Messages hold only public vendor data, at most 20 an hour.

[TRUST.md](TRUST.md#alerts-v1alerts-only-when-the-copy-has-an-alerts_key-secret) says what is stored and for how long.

## How it works

```mermaid
flowchart LR
    V[Vendor status pages] -->|every 1 to 5 min| R[Reader]
    R -->|changes only| H[(History database)]
    R -->|snapshot| F[(Published files)]
    F --> C[Cache]
    C --> D[Dashboards and your tools]
```

- **The reader** asks each vendor only for what changed since last time. Vendors with an open incident are read every minute; quiet ones every few minutes.
- **One pass at a time.** A pass that starts while the last one is still running does nothing, so an older read can never overwrite a newer one. A pass that is killed holds the next ones off for at most 15 minutes.
- **A quiet cycle writes nothing.** Only real changes reach the database and the published files. A few vendors change their caching headers on every read; their row is saved each time, and nothing else is.
- **A failed read is never shown as "all clear".** If an adapter breaks, that vendor is marked "could not read" in the same cycle.
- **Some of what it stores is for statistics and is not published.** A log of each vendor's changes of state, "could not read" and why included; each incident's impact and components as the source gives them, and whether its end was inferred; and each update's own text. A vendor removed from the catalogue keeps its last logged state, so statistics use the catalogue to decide which vendors count. None of it changes the files above. See [TRUST.md](TRUST.md#what-it-stores).
- **The MCP server counts its use.** Per UTC day: each tool and protocol request, how it ended, the catalogue vendor it was about, and for `current_problems` only how many ids it was given. Nothing about the caller. `pnpm mcp:counts` prints them; `MCP_COUNT` in `wrangler.jsonc` turns them off. See [docs/mcp.md](docs/mcp.md#usage-counts).

## Three kinds of vendor

| Kind | What it needs | Examples |
| --- | --- | --- |
| Publishes a feed | One line in the vendor list | GitHub, Stripe, Cloudflare |
| Publishes standard JSON, feed switched off | Nothing; one shared adapter covers them | Shopify, Airtable, Miro |
| Publishes its own JSON | A small adapter | Salesforce, Microsoft 365, Apple |

Vendors that block automated readers and offer no official data are left out. statuswire does not work around a site's protections.

### Microsoft

Microsoft publishes three public sources, each read as one vendor. Checked in December 2026.

| Vendor | Source | What it holds |
| --- | --- | --- |
| Microsoft 365 | `status.cloud.microsoft/api/posts/m365Consumer` | Ten consumer services, each "Operational" or carrying a post |
| Azure | `azure.status.microsoft/en-us/status/feed/` | An RSS feed of widespread Azure incidents in progress; empty when there are none |
| Azure DevOps | `status.dev.azure.com/_apis/status/health` | Seven services in eight geographies, each healthy, advisory, degraded or unhealthy, with one message for all |

What the public Microsoft 365 data covers, and what it does not:

- **Consumer services only.** The file lists Microsoft 365 (Consumer), Microsoft Copilot, Microsoft Lists, Microsoft Teams Free, Microsoft To-Do, Microsoft Whiteboard, Office for the web (Consumer), OneDrive, Outlook.com and Phone Link.
- **No work or school services.** Exchange Online, Teams, SharePoint Online and OneDrive for Business health is per tenant. It sits in the Microsoft 365 admin center and behind Microsoft Graph, which needs a tenant sign-in. That is out of scope here.
- **The enterprise card is not an incident feed.** The same page loads `/api/posts/mac`, which only says whether admins can reach Service health in the admin center. statuswire does not read it.
- **Words.** The page's own code knows "Operational", "Service degradation" and "Service restored". Any other word makes the vendor "could not read", never "all clear".
- **Separate parts.** Teams Free, Outlook.com and OneDrive each have their own row with their own status, so they could be shown as separate parts. Work Teams, Outlook (Exchange Online), SharePoint and OneDrive for Business cannot: there is no public data for them. A problem shows as one Microsoft 365 entry titled with the service's name, with that service as its part.

Azure DevOps reports "advisory" for maintenance as well as for warnings. It is read as maintenance when the message says maintenance, and as an incident otherwise.

### Suites

A suite is read as one vendor. Each event names the products it touches as its parts, as the source gives them. Checked in December 2026.

| Vendor | Source | What it holds |
| --- | --- | --- |
| Google Workspace | `www.google.com/appsstatus/dashboard/incidents.json` | Recent incidents in the same format as Google Cloud and Firebase, each naming its products (Gmail, Google Drive, Google Meet and others) |
| Salesforce | `api.status.salesforce.com/v1/incidents/active` | Open incidents, each naming its products and instances. Planned maintenance is a separate list that is not read |
| Apple services, Apple Developer | `www.apple.com/support/systemstatus/data/…` | Every service, each with its recent events. One event is listed under each service it touches |

Apple's words are the ones its page's code knows: "ongoing", "upcoming", "resolved" and "completed". Any other word makes the vendor "could not read", never "all clear".

## Write an adapter

An adapter is one pure function in [`lib/adapters.ts`](lib/adapters.ts): the vendor's raw answer in, a list of `Item`s out. It makes no request of its own; the reader does that. `Item` is in [`lib/parse.ts`](lib/parse.ts). This is the one for Algolia, whose file gives one word per service:

```ts
export function algoliaItems(body: string, page = ""): Item[] {
  const j = JSON.parse(body) as Record<string, { status?: string; downtime_periods?: { s?: number; e?: number }[] }>;
  if (!j || typeof j !== "object" || typeof j.global?.status !== "string") throw new Error("Not an Algolia status file");
  return newest(Object.entries(j).flatMap(([area, v]): Item[] => {
    if (!v || v.status === "operational") return [];
    const open = arr<{ s?: number; e?: number }>(v.downtime_periods).filter((d) => typeof d.s === "number" && !d.e);
    // The file gives no start of its own when no downtime is listed: the day keeps the entry steady between reads.
    const start = open.length ? new Date(Math.min(...open.map((d) => d.s!))) : new Date(new Date().toISOString().slice(0, 10));
    const name = area === "global" ? "Algolia" : area;
    const text = `The status page reports "${words(String(v.status))}"`;
    return [{ id: area, title: `${name}: ${words(String(v.status))}`, link: page, date: start, summary: text, update: text, phase: words(String(v.status)), state: "incident", kind: "incident", upcoming: false, start, steps: [], impact: String(v.status), ...(area !== "global" && { parts: [area] }) }];
  }));
}
```

Three rules for a new adapter:

- **Throw when the answer is not the file you expect.** The vendor is then shown as "could not read", never as fine.
- **Treat a status word you do not know as open, or throw.** Never read it as fine.
- **Take ids, times and words from the source.** Do not guess them.

To add one:

1. Read the [reading rules](CONTRIBUTING.md#reading-rules) and check that the address may be read.
2. Save one real answer in `lib/samples/`, and replace any person's name or address in it:

   ```bash
   curl -A "statuswire/0.1 (+status feed reader)" -o lib/samples/example.json https://status.example.com/incidents.json
   ```

3. In `lib/adapters.ts`, write the function, add its name to `Via`, and add a line to `ADAPTERS` with the `accept` header to send.
4. In `lib/feeds.ts`, point the vendor at it. A new vendor gets a line in `HAND` with `via` set to that name, a number, a logo and a profile ([Add a vendor](CONTRIBUTING.md#add-a-vendor), steps 2 to 4). One already in the catalogue needs only a line in `DATA`.
5. In `lib/reader.check.ts`, check the function against the sample, against the sample edited to hold an open incident, and against an answer that is not the vendor's file, which must throw. The Algolia checks there do all three.
6. Run `pnpm check`.

The dashboard reads vendors in the browser with its own copies of `lib/adapters.ts` and `lib/feeds.ts`, so open a matching pull request in [statuswire](https://github.com/boffti/statuswire).

## Run your own

The reader logic contains no Cloudflare-specific calls. It talks to three small interfaces (database, file store, clock), and each environment supplies its own. `pnpm read` runs it on your machine with plain files.

To run it on your own Cloudflare account (the paid Workers plan, below), `wrangler.jsonc` needs your names in place of this project's. Wrangler comes with `pnpm install`: run each `wrangler` command below as `pnpm exec wrangler`.

1. `wrangler d1 create statuswire`, and put the `database_id` it prints in `wrangler.jsonc`.
2. `wrangler r2 bucket create statuswire-feeds`.
3. Change `routes` to your own domain, or delete it and set `workers_dev` to `true` for a `*.workers.dev` address.
4. Set `ALERTS_APP_URL` and `ALERTS_LOGO_URL` under `vars` to your dashboard and your copy, or delete them (they matter only with alerts, below). Set `MCP_COUNT` as you like ([TRUST.md](TRUST.md)).
5. `pnpm run deploy`.

`pnpm run deploy` applies the pending D1 migrations to the remote database, then deploys the worker with Wrangler, using `wrangler.jsonc`. This repo's own hosted service is deployed by `.github/workflows/ci.yml`: after the checks pass on a push to `main`, it lists the migrations it is about to apply, runs `pnpm run deploy`, writes the deployed version id and the rollback command to the run's summary, and checks that feeds.statuswire.foo answers. It deploys only when the repo's `production` environment holds `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`; without them, as on a fork, the deploy job does nothing. [docs/deploy.md](docs/deploy.md) covers database changes, a failed deploy and rolling back.

To run webhook alerts on your copy:

1. Set the key: `openssl rand -base64 32 | wrangler secret put ALERTS_KEY`. Losing or changing it makes stored addresses unreadable.
2. Set `ALERTS_APP_URL` in `wrangler.jsonc` to your dashboard: stop links open its `/alerts` page, and "Open your wall" its root. Set `ALERTS_LOGO_URL` to your copy's public address: Slack and Discord fetch vendor logos from its `/v1/logo/<id>`. `""` sends no logos. Use your own `namespace_id` for `ALERT_LIMIT` if 1002 is taken in your account.
3. `pnpm run deploy` applies the migrations (`0006_alerts.sql`, `0007_alert_messages.sql`, `0008_alert_network.sql`) and deploys.
4. For Add to Slack: a Slack app with incoming webhooks on, the redirect URL set to your dashboard's `/alerts`, and its id and secret set with `wrangler secret put SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET`. For Add to Discord: a Discord application with the same redirect URL, and `DISCORD_CLIENT_ID` and `DISCORD_CLIENT_SECRET`. Without them the buttons are hidden and pasting an address works as before.

Alerts send from the same once-a-minute run as the reader, so they also need the paid Workers plan.

On the paid plan, requests and CPU time are billed by use. With the cache on, as `wrangler.jsonc` has it, a request answered from the cache is billed at the same rate as one that runs the worker; it saves only the CPU time ([Docs](https://developers.cloudflare.com/workers/cache/)). So a flood of requests costs money, cached or not. The worker's own limits (`LIMIT`, `ALERT_LIMIT`) answer `429`, but each refused request still runs the worker.

Before you share your copy's address, set a spend limit and a rate limiting rule in Cloudflare's dashboard. Nothing in this repo sets them for you:

- **Billing > Spend Management:** a monthly limit on Workers usage charges. When it is reached, Cloudflare blocks new invocations of every Worker in the account (HTTP visitors get error `1103`; cron runs stop too) until you raise it or the next billing period starts. Blocking is not instant, so the bill can pass the limit a little. It does not cover D1, R2 or the subscription fee. [Docs](https://developers.cloudflare.com/workers/platform/spend-management/)
- **Billing > Billable Usage > Budget alerts:** an email when the account's usage spend for the period crosses an amount. It blocks nothing and is checked once a day. [Docs](https://developers.cloudflare.com/billing/manage/budget-alerts/)
- **Security > Security rules > Rate limiting rules,** on the zone the worker's domain is in: counts per IP address at Cloudflare's edge, before the worker runs, so blocked requests are not Worker invocations. A Free zone gets 1 rule with a 10-second period; Pro gets 2. [Docs](https://developers.cloudflare.com/waf/rate-limiting-rules/#availability)

## Run in Docker

`src/node.ts` runs the same worker on Node 24, without Cloudflare: a SQLite file and a folder in `/data` stand in for D1 and R2, and a timer runs the pass each minute. It refuses to connect to private, loopback and link-local addresses, as Cloudflare does.

```bash
docker build -t statuswire-feeds .
docker run -d --name statuswire-feeds -p 127.0.0.1:8787:8787 -v statuswire-feeds:/data statuswire-feeds
curl http://127.0.0.1:8787/v1/current.json   # after the first pass, about a minute
```

It runs as a non-root user and writes only to `/data`. Alerts and MCP counts are off unless set. `docker stop` lets a running pass finish (up to 25 seconds). Back up the database with `docker exec statuswire-feeds node --no-warnings src/node.ts backup /data/backup.db`. Settings are environment variables: `PORT`, `DATA_DIR`, `MCP_COUNT`, `ALERTS_KEY`, `ALERTS_APP_URL`, `ALERTS_LOGO_URL`, the Slack and Discord ids and secrets, and `CLIENT_IP_HEADER` (the header your reverse proxy sets to the visitor's address, such as `x-real-ip`, or `cf-connecting-ip` behind a Cloudflare Tunnel; without it, limits count per connecting address). A bad setting stops it at startup with the reason. The dashboard repo's `compose.yaml` runs it with the dashboard ([docs/self-host.md](https://github.com/boffti/statuswire/blob/main/docs/self-host.md)).

## Run it on your machine

You need Node 24 and pnpm.

On Cloudflare the worker needs the paid Workers plan. A pass reads up to 250 vendors, and the free plan allows 50 outgoing requests per run.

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

Where things are:

| Path | What it holds |
| --- | --- |
| `lib/reader.ts` | The reader: who is due, what changed, when to publish. No platform calls |
| `lib/adapters.ts` | One pure function per publishing format |
| `lib/feeds.ts`, `lib/catalog.json` | The vendor catalogue |
| `lib/numbers.json` | Each vendor's permanent number. Only ever grows: a new vendor takes the next number, a removed one keeps its line. `scripts/numbers.check.ts` holds it to that. The dashboard keeps a copy |
| `lib/samples/` | Saved real answers the checks run against |
| `src/worker.ts`, `src/d1.ts` | The Cloudflare side: timer, D1, R2 and the public addresses |
| `lib/mcp.ts`, `scripts/mcp.ts` | The MCP server's tools, and the same server over stdio on your machine ([docs/mcp.md](docs/mcp.md)) |
| `lib/alerts.ts`, `src/alerts.ts` | Webhook alerts: what is worth one and what is sent (no platform calls), then the API, storage and sending on Cloudflare |
| `src/counts.ts`, `scripts/mcp-counts.ts` | The MCP server's usage counts, and the script that prints them |
| `migrations/` | The database schema |

## Logos

Each vendor's logo is the icon its own website gives browsers: the `apple-touch-icon`, a web manifest icon, a `<link rel="icon">`, or `/favicon.ico`, from the vendor's own domain or, failing that, its status page. The marks belong to their owners; they are shown only to say which service is which, as a browser tab or bookmark does. The MIT license does not cover them ([License](#license)).

They are collected once, by a maintainer, and kept in this repo, so a copy you run has them too:

```bash
pnpm logos                       # reads only vendors that have no logo yet
pnpm logos -- --only github,npm  # reads these again
pnpm logos -- --again            # reads every vendor again
```

The script follows the [good manners](#good-manners) below and the reading rules: one request at a time per site with a pause, `robots.txt` obeyed for pages and the usual icon addresses, and an icon the page itself links read even where `robots.txt` does not allow it, as the reading rules permit. It stops at a bot check or sign-in and never retries. It keeps a square icon of 64 pixels or more where there is one, scales it to 128 pixels (a smaller one to 64), and stores it as `logos/<id>.png`; a small plain SVG is kept as `logos/<id>.svg` when there is no such icon. A hosting platform's default icon (see `GENERIC` in `lib/icon.ts`) is never used. A mark drawn only in white on a clear background is redrawn in near-black, so it shows on the wall's light chip. `lib/logos.json` lists each logo, where it came from, and its tone. At the end it prints how many vendors have one and which do not. Vendors it could not get a logo for are listed in `lib/logos-missing.json`; `pnpm check` fails for a catalogue vendor that has neither a logo nor a place on that list, and for a listed vendor that has a logo.

The badge carries its logo inside the SVG, so it uses small copies kept in `logos/small/`: each PNG scaled to 48 pixels, and each SVG as it is. An SVG over 6 KB has no copy, and its vendor's badge shows no logo. After `pnpm logos`, run `pnpm logos:small` to make them again; `pnpm check` fails if a copy is missing or out of date.

## Dependency map

`lib/dependencies.json`, served as `/v1/dependencies.json`, lists who names which of six providers (AWS, Azure, Google Cloud, Cloudflare, Fastly, Akamai) in its own profile. One link per vendor and provider, a published list before a sentence, the first row of a list when it names the provider more than once:

```json
{ "v": 1, "providers": { "aws": [{ "vendor": "calcom", "source": "list", "url": "https://cal.com/…", "checked": "2026-12-21", "says": "Database, object storage …" }] } }
```

`lib/graph.json`, served as `/v1/graph.json`, has the same shape and rules for every catalogue vendor any profile names (Stripe, OpenAI, Slack and so on), leaving out vendors nobody lists.

A link says the vendor lists the provider; it says nothing about which region or product, or about any incident. Rebuild both after `pnpm profiles` with `pnpm dependencies`; `pnpm check` fails when either is out of date, and for a link with no source address, no date, an unknown kind, or words that are not a row of that vendor's profile.

## Vendor profiles

`profiles/<id>.json` says, for each vendor, what it does and who for, and which providers it names, in its own words. Each fact is a quote cut from one of the vendor's own public pages, with that page's address and the day it was read, and any email address in it replaced by `[email]`; anything its pages do not say is marked unknown, with why (`robots`, `js-only`, `pdf`, `not-published` and so on). Nothing is filled in by hand or from memory. Providers come from the vendor's published subprocessor list, each row with its own purpose and location where the list gives them, or from a sentence in which the vendor says where it hosts. They are collected by a maintainer, like logos:

```bash
pnpm profiles                       # reads every vendor
pnpm profiles -- --only stripe,linear
```

It follows the same [good manners](#good-manners) and obeys `robots.txt` for every page. A page whose text has not changed keeps its old date and facts, so a re-run changes a file only where a vendor's page changed. A page that could not be read this time (an error, a refusal, a bot check, a `robots.txt` that could not be read, or a page that now needs JavaScript) keeps the facts it backed with their old dates, and the run says so; a page that was read and no longer says something, or that `robots.txt` now disallows, loses those facts. When the reader cannot find a vendor's list, a maintainer can add its address to `profiles/sources.json`; it is then read under the same rules. A maintainer can also mark an address there as not the vendor's own list (`notList`, for a list of another product the vendor owns); the reader then passes over it. `pnpm check` fails for a vendor with no profile, and for a fact with no quote, no source address or no date.

## Describe a wall in a file

A firm's whole wall (services, custom feeds, pinned parts, order, alert destinations) can be written down in one `statuswire.yaml` in its own repository. The file is only checked: it does not set up a wall, and neither the dashboard nor this service reads it. `pnpm wall:check path/to/statuswire.yaml` checks it against the catalogue, offline, and refuses any secret written into it. See [docs/statuswire-yaml.md](docs/statuswire-yaml.md) and [examples/statuswire.yaml](examples/statuswire.yaml). Agents writing one for a project: read [AGENTS.md](AGENTS.md).

## Good manners

- The reader identifies itself as statuswire in every request.
- It asks for changes only, so a quiet vendor pays almost nothing to be read.
- If you run a status page and want it read differently, or not at all, open an issue.

## Contributing

The most useful contribution is an adapter for a vendor that is missing or broken. [CONTRIBUTING.md](CONTRIBUTING.md) says how to run the checks, add a vendor and stay within the reading rules. Report a security problem privately, as [SECURITY.md](SECURITY.md) says.

## License

[MIT](LICENSE). It covers this project's code. Code copied from another project keeps its own license: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

It does not cover vendor names, logos, or the vendors' own text quoted in this repo (in `profiles/`, `lib/samples/` and the files built from them). Those belong to their owners. statuswire is not affiliated with any of them, and showing a name, logo or quote does not mean its owner endorses statuswire. If one is yours and you want it changed or removed, [open an issue](https://github.com/boffti/statuswire-feeds/issues/new/choose).
