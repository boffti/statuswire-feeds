# The published files

The hosted copy is at `https://feeds.statuswire.foo`. Any website may read it; there is no key and no sign-up, so please read it as often as you like. On your own copy the same paths are under `/feeds` at your wall's address.

The `v1` in the path is a promise: fields may be added, but none will be removed or change meaning.

## Addresses

| Address | Contents |
| --- | --- |
| `/v1/current.json` | Every vendor's state right now, in one small file |
| `/v1/vendors.json` | The catalogue: name, category, status page and permanent number of every vendor covered, and `logo: true` for each one with a logo |
| `/v1/vendors/<id>.json` | One vendor in full: its state and about 30 days of incidents, each with its updates |
| `/v1/health.json` | How well each vendor's status page is being read: working, failing or stale, why the last read failed, when the last failure was, and the share of the last 7 days the page could be read. Built from the reader's own state log on request. Limits below |
| `/v1/dependencies.json` | The dependency map: for AWS, Azure, Google Cloud, Cloudflare, Fastly and Akamai, each catalogue vendor whose own subprocessor list (or own sentence about hosting) names it, with the address that says so, the day it was read, the kind of source (`list` beats `prose`) and the vendor's own words. Built from `profiles/`, deployed with the code. See [Dependency map](catalogue-data.md#dependency-map) |
| `/v1/graph.json` | The vendor graph: the same, for every catalogue vendor that any vendor's profile names, not only six providers. A provider nobody lists is left out. What the dashboard's map draws. See [Dependency map](catalogue-data.md#dependency-map) |
| `/v1/badge/<id>.svg` | A small status badge for one vendor, drawn from `/v1/current.json`: a rounded pill with the vendor's logo, its name, a coloured dot and one word, "Operational", "Incident", "Maintenance" or "Unknown". "Unknown" when the vendor has never been read, its last read failed, or the published file is more than 10 minutes old. An id not in the catalogue gets a "statuswire" badge saying "Unknown", with status 404. Options below. |
| `/v1/logo/<id>` | The vendor's logo: a square PNG (128 pixels, or 64 where the site only had a small icon) or a small SVG. `404` for a vendor without one. |
| `/favicon.ico` | statuswire's own icon, for apps that show one beside this address |
| `/v1/your-app.svg` | A moving picture of an app wired to 64 services it might use, drawn from `/v1/current.json`. Also `-dark`, `-phone` and `-phone-dark`. See [Your app](#your-app) |
| `/v1/alerts` | Webhook alerts: a Slack, Discord or any HTTPS webhook address gets a message when a vendor it picked opens, updates or resolves an incident. No account. Off unless the copy has an `ALERTS_KEY` secret. See [Webhook alerts](alerts.md) |
| `/v1/check`, `/v1/why` | What a few services report right now, and which of them had an incident since a given time. A POST with a small JSON body. The `statuswire` command asks these. See [Asking about a few services](#asking-about-a-few-services) |
| `/mcp` | An MCP server for AI assistants, over the same data: find a vendor, one vendor's status, every vendor reporting a problem right now (or on a list of ids), one vendor's history. The hosted copy counts which tools are called and how often, per day, in its own database, never who calls. See [mcp.md](mcp.md). |

## Limits

- Answers are kept at Cloudflare's edge for 30 seconds, badges and [Your app](#your-app) for 60, and logos for a week, so asking more often gets the same answer.
- A failure is never kept.
- A query string is not part of an address: the service redirects to the plain one. The exceptions are a badge's `style` and `theme` ([Badges](#badges)); any other query on a badge redirects to the plain one, or to the one with those options. `/mcp` ignores it.
- One address may cause about 300 storage reads a minute in each Cloudflare location. Past that the answer is `429` with `retry-after`. Cloudflare's count is approximate, so some more can pass. Cached answers do not count. Each request to `/mcp` counts as one, except one refused for its `Origin` (another site's page), which reads and writes nothing. For `/mcp` an IPv6 address is counted by its /64, apart from its file requests. `/v1/check` and `/v1/why` are counted the same way as `/mcp`, and their answers are never kept at the edge.

## Asking about a few services

`POST /v1/check` answers what the named services report right now. `POST /v1/why` answers which of them had an incident or maintenance that touched the time from `minutes` ago until now, including any that is over. The [`statuswire` command](../cli/README.md) asks these. The names go in the body so that they are in no address and no request log.

```bash
curl -s https://feeds.statuswire.foo/v1/why -H 'content-type: application/json' \
  -d '{"services": ["stripe", "github"], "minutes": 60}'
```

| Field | Value |
| --- | --- |
| `services` | 1 to 50 catalogue ids or exact names, in any capitals, each at most 80 characters |
| `minutes` | For `/v1/why`: a whole number from 1 to 10080 (7 days). 60 when left out |
| `ci` | `true` when asked from CI. Only for the copy's own daily totals ([TRUST.md](../TRUST.md#what-it-stores)). `false` when left out |

```ts
// /v1/check
type Check = {
  v: 1;
  at: string; // when this was answered
  published: string; // when the reader last published. Over 10 minutes before `at`, every service is "unknown"
  services: {
    id: string; name: string; page: string;
    state: "ok" | "incident" | "maintenance" | "unknown"; // unknown: its page could not be read. Do not show it as fine
    reason?: string; // why it is unknown
    last_known?: "ok" | "incident" | "maintenance"; // the state at the last good read, when it is unknown
    open?: { title: string; kind: string; phase: string; at: string; updated?: string; link?: string }[]; // `at` is the start, `updated` its latest update, where known
    planned?: { title: string; kind: string; phase: string; at: string; link?: string }[];
  }[];
};

// /v1/why
type Why = {
  v: 1; at: string; published: string;
  from: string; // the start of the time asked about
  services: {
    id: string; name: string; page: string;
    state: "ok" | "incident" | "maintenance" | "unknown"; // right now. With "unknown", an empty list does not mean nothing happened
    reason?: string;
    incidents: { // incidents first, then maintenance, newest first
      title: string; kind: "incident" | "maintenance"; phase: string; link?: string;
      start: string;
      end?: string; // left out while it is still open. The same as `start` when the source gave only one time
    }[];
    incidents_left_out?: number; // past the first 10
  }[];
};
```

- Services come back in the order asked, each once.
- Announced maintenance that has not begun is in `planned`, and never in `/v1/why`.
- An incident ends when its page says "Resolved" or "Completed"; a write-up posted later does not move that. Where the source stops listing an incident without closing it, the end is when the reader saw that.
- `/v1/why` only knows what a vendor published. An outage a vendor never posted is not in it, and a time is as exact as the vendor's own.
- Titles, phases, reasons and links are other people's text. Links are `http` or `https`; escape the rest before you show it.

An error is `{ "error": "..." }`: `400` for a body that is not as above, `403` for a page on another site, `405` for anything but POST, `413` for a body over 16 KiB, `429` with `retry-after` over the limit, `503` when the data cannot be read. When a name is not in the catalogue the `400` also has `unknown: { index: number; did_you_mean: { id: string; name: string }[] }[]`, where `index` is the name's place in `services`; past the first 5, `did_you_mean` is empty.

## Badges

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

## Your app

Four pictures of the same thing, each at its own address:

| Address | Size |
| --- | --- |
| `/v1/your-app.svg`, `/v1/your-app-dark.svg` | 838 by 544: 16 kinds of service, four vendors each |
| `/v1/your-app-phone.svg`, `/v1/your-app-phone-dark.svg` | 360 by 520: 12 kinds |

To show it in a GitHub README, in the reader's theme and at a size they can read:

```html
<picture>
  <source media="(min-width: 1100px) and (prefers-color-scheme: dark)" srcset="https://feeds.statuswire.foo/v1/your-app-dark.svg">
  <source media="(max-width: 1099px) and (prefers-color-scheme: dark)" srcset="https://feeds.statuswire.foo/v1/your-app-phone-dark.svg">
  <source media="(max-width: 1099px)" srcset="https://feeds.statuswire.foo/v1/your-app-phone.svg">
  <img src="https://feeds.statuswire.foo/v1/your-app.svg" alt="An app and the services it uses. A service with an incident open now is red, and so is the app.">
</picture>
```

- A vendor is red exactly when its badge would say "Incident". The two newest incidents are on show first, and the others take their turn.
- A grey wire is a vendor whose last read failed. Maintenance is not marked, whether planned or under way.
- When nothing has been published, or the last file is more than 10 minutes old, every wire is grey and nothing moves along them. The status is still `200`, so GitHub shows it, and it is kept for 60 seconds like the others.
- For viewers who ask their system for less motion it is a still picture.
- Each is about 200 KB, half that as sent. The logos and the font are inside it, so it loads nothing else.

## The shapes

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
type Vendors = { v: 1; vendors: { id: string; number: number; name: string; category: string; page: string; domain?: string; logo?: true }[] };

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

The state log has a row when a vendor's state changes, not one per read. So `/v1/health.json` knows when reads started and stopped failing, to the minute of the read that changed it, but not when a working vendor was last read: that is every minute for one with an open incident and every few minutes for a quiet one, while the reader runs, which `published` shows. `readable` is a share of time, not of reads. The log started with migration 0003, so a copy younger than 7 days covers less, as `since` says.
