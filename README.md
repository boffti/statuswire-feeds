<div align="center">

<img src="https://raw.githubusercontent.com/boffti/statuswire/main/docs/logo.svg" alt="statuswire" width="260" />

# statuswire-feeds

### One reader for every vendor's status page

The data service behind [statuswire](https://github.com/boffti/statuswire). It reads each vendor once, turns the answer into one common shape, and publishes it as plain files anyone can use.

[![License: MIT](https://img.shields.io/badge/license-MIT-34c77b?style=flat-square)](LICENSE)
![Status: runs locally](https://img.shields.io/badge/status-runs%20locally-e0a030?style=flat-square)
![Self-hostable](https://img.shields.io/badge/self--hostable-yes-34c77b?style=flat-square)
![PRs welcome](https://img.shields.io/badge/PRs-welcome-171717?style=flat-square)

[What it publishes](#what-it-publishes) · [How it works](#how-it-works) · [Write an adapter](#write-an-adapter) · [Run your own](#run-your-own)

</div>

<br />

> [!NOTE]
> The reader, its adapters and the Cloudflare worker exist and run locally. It is not deployed yet, so there is no public address. `/v1/current.json`, `/v1/vendors.json` and `/v1/vendors/<id>.json` work today; the per-vendor Atom feeds and alerts are still to be built.

## Why

Status pages come in a dozen formats. Some publish RSS, some Atom, some their own JSON, and a few publish nothing a program can read. Every tool that wants this data solves the same problem again.

statuswire-feeds solves it once, in the open. Each vendor gets a small adapter. A reader runs them on a timer and publishes clean, identical feeds.

## What it publishes

| Address | Contents |
| --- | --- |
| `/v1/current.json` | Every vendor's state right now, in one small file |
| `/v1/vendors.json` | The catalogue: name, category and status page of every vendor covered |
| `/v1/vendors/<id>.json` | One vendor in full: its state and about 30 days of incidents, each with its updates |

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
type Vendors = { v: 1; vendors: { id: string; name: string; category: string; page: string; domain?: string }[] };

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
```

In a detail, `updates` is every step the reader has seen. Vendors give the text of the newest update only, so `text` is there for the steps that were newest when read; history kept from before updates were stored has none. An update marked `unstamped` was not given a time by the vendor: `at` is the incident's date when the reader saw it, so treat it as "by then", not as the moment it happened. The vendor's components ("parts") are not published yet.

## How it works

```mermaid
flowchart LR
    V[Vendor status pages] -->|every 1 to 5 min| R[Reader]
    R -->|changes only| H[(History database)]
    R -->|snapshot and feeds| F[(Published files)]
    F --> C[Cache]
    C --> D[Dashboards and your tools]
    H --> A[Alerts]
    A --> E[Email]
    A --> W[Chat webhooks]
    V -.->|once a night| N[Adapter check]
```

- **The reader** asks each vendor only for what changed since last time. Vendors with an open incident are read every minute; quiet ones every few minutes.
- **A quiet cycle writes nothing.** Only real changes reach the database and the published files. A few vendors change their caching headers on every read; their row is saved each time, and nothing else is.
- **A failed read is never shown as "all clear".** If an adapter breaks, that vendor is marked "could not read" in the same cycle.
- **The nightly check** runs every adapter against the live page and opens an issue when one stops making sense.

## Three kinds of vendor

| Kind | What it needs | Examples |
| --- | --- | --- |
| Publishes a feed | One line in the vendor list | GitHub, Stripe, Cloudflare |
| Publishes standard JSON, feed switched off | Nothing; one shared adapter covers them | Shopify, Airtable, Miro |
| Publishes its own JSON | A small adapter | Salesforce, Microsoft 365, Adobe, Apple |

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
- **Separate parts.** Teams Free, Outlook.com and OneDrive each have their own row with their own status, so they could be shown as separate parts. Work Teams, Outlook (Exchange Online), SharePoint and OneDrive for Business cannot: there is no public data for them. Today the common shape has no parts, so a problem shows as one Microsoft 365 entry titled with the service's name.

Azure DevOps reports "advisory" for maintenance as well as for warnings. It is read as maintenance when the message says maintenance, and as an incident otherwise.

## Write an adapter

An adapter is one function: fetch the vendor's data, return incidents in the common shape. This sketch shows the intended form; the final interface may differ.

```ts
import type { Adapter } from "../types";

export const example: Adapter = {
  id: "example",
  url: "https://status.example.com/api/incidents",
  parse(json) {
    return json.incidents.map((i) => ({
      id: String(i.id),
      title: i.title,
      state: i.resolved_at ? "resolved" : "open",
      startedAt: i.created_at,
      resolvedAt: i.resolved_at ?? null,
      updates: i.updates.map((u) => ({ at: u.posted_at, stage: u.status, body: u.text })),
    }));
  },
};
```

Each adapter ships with a saved sample of the vendor's real answer and a test against it, so you can fix one without touching anything else.

## Run your own

Every part has a self-hosted equivalent. A firm can run the whole service on its own machines.

| Part | Hosted version | Your own install |
| --- | --- | --- |
| Reader and alerts | Cloudflare Workers | The same code in a container |
| Timer | Cloudflare cron trigger | Built-in scheduler |
| History database | Cloudflare D1 | SQLite file, or Postgres |
| Published files | Cloudflare R2 | Local folder, or any S3-style store |
| Email | Amazon SES | Your own SMTP server |
| Chat alerts | Addresses users paste in | Your own Slack, Teams or Discord |

The reader logic contains no Cloudflare-specific calls. It talks to four small interfaces (database, file store, mail, timer), and each environment supplies its own.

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

Where things are:

| Path | What it holds |
| --- | --- |
| `lib/reader.ts` | The reader: who is due, what changed, when to publish. No platform calls |
| `lib/adapters.ts` | One pure function per publishing format |
| `lib/feeds.ts`, `lib/catalog.json` | The vendor catalogue |
| `lib/samples/` | Saved real answers the checks run against |
| `src/worker.ts`, `src/d1.ts` | The Cloudflare side: timer, D1, R2 and the public addresses |
| `migrations/` | The database schema |

## Describe a wall in a file

A firm's whole wall (services, custom feeds, pinned parts, order, alert destinations) can live in one `statuswire.yaml` in its own repository. `pnpm wall:check path/to/statuswire.yaml` checks it against the catalogue, offline, and refuses any secret written into it. See [docs/statuswire-yaml.md](docs/statuswire-yaml.md) and [examples/statuswire.yaml](examples/statuswire.yaml). Agents setting one up for a project: read [AGENTS.md](AGENTS.md).

## Good manners

- The reader identifies itself as statuswire in every request.
- It asks for changes only, so a quiet vendor pays almost nothing to be read.
- If you run a status page and want it read differently, or not at all, open an issue.

## Contributing

The most useful contribution is an adapter for a vendor that is missing or broken. Issues opened by the nightly check are labelled and ready to pick up.

## License

[MIT](LICENSE).

Vendor names belong to their owners. statuswire is not affiliated with any of them.
