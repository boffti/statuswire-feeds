# Trust

This page says what statuswire-feeds reads, stores and sends. It is for the person who has to approve it.

It describes only what the code in this repo does. If the code and this page disagree, the code is right and the page has a bug. Please open an issue.

The rules both repos follow are written once, in the dashboard repo: [statuswire/TRUST.md](https://github.com/boffti/statuswire/blob/main/TRUST.md). This page holds this service's facts.

## What it reads

- **Vendor status pages.** Only the pages in the vendor list (`lib/feeds.ts` and `lib/catalog.json`). It asks for each page's public feed or data file with a plain GET request.
- **By the reading rules** written in the dashboard repo: [How vendor pages are read](https://github.com/boffti/statuswire/blob/main/TRUST.md#how-vendor-pages-are-read). It sends its own user agent, reads at a polite pace, and does not get past a bot check, a CAPTCHA or a sign-in. It does not read `robots.txt` itself; it reads only the addresses in the vendor list.
- **Two kinds of address that `robots.txt` disallows**, because the vendor itself documents or links them for machine reading. Atlassian Statuspage's JSON files at `/api/v2/`, which each Statuspage site documents on its own `/api` page, while its `robots.txt` says `Disallow: /api/`. A status.io page's own RSS feed at `/pages/<id>/rss`, which the page links for feed readers, while its `robots.txt` says `Disallow: /pages/*`. GitLab's feed is one of these.
- **Vendor websites, once, by hand, for logos.** `pnpm logos` (scripts/logos.ts) is run by a maintainer, never by the worker. For each vendor it reads the home page of the vendor's own domain, and its status page when that gave no good icon, then the icons those pages link and `/apple-touch-icon.png` and `/favicon.ico`. It sends the same user agent, asks one site one thing at a time with a pause, obeys `robots.txt` for pages and those two usual addresses, and reads an icon the page itself links even where `robots.txt` does not allow it, since the vendor points readers at it. It stops at a bot check or sign-in and does not retry. The files it keeps are decoded and checked as images before they are stored; nothing it reads is run.
- **Nothing you type.** The public addresses accept only GET and HEAD, and read no request body.
- **Nothing secret.** The worker has no passwords, keys or tokens. Its only bindings are the database, the file bucket, the rate limit and the logo files.

## What it stores

| Where | What | How long |
| --- | --- | --- |
| Database, table `vendors` | One row per vendor: its current state, its open and planned events, the last finished incident, the page's cache headers, and the last error if the page could not be read | Replaced on each change |
| Database, table `vendor_log` | Each change in a vendor's state (ok, incident, maintenance, or could not be read, with why), and when it was stored. One row per change; none while nothing changes | Kept with no limit. The code never deletes a row. |
| Database, table `incidents` | Every incident and maintenance window seen: vendor, link, title, kind, state, start and end. Also its impact and the components it touched, as the source gives them, and whether its end was inferred because the source stopped listing it | Kept with no limit. The code never deletes a row. |
| Database, table `incident_updates` | Each update a vendor posted on an incident: its time, its status word, its text as published, and its own text where the source gives each update's | Kept with no limit. The code never deletes a row. |
| Database, table `pass_lock` | While a reader pass runs, one row: a random id for that pass and when the row lapses (15 minutes on) | Deleted when the pass ends; ignored once it lapses |
| File bucket, `v1/current.json` | The published snapshot of every vendor's state | Overwritten. Only the latest is kept. |
| This repo, `logos/` and `lib/logos.json` | One small PNG or SVG per vendor that has a logo, and where each came from, plus the smaller copies the badge carries inside it (`logos/small/`). Deployed with the worker as static files | Until a maintainer runs `pnpm logos` again |
| A local folder `.reader/`, only with `pnpm read` | The same, as files, on your machine | Until you delete it |

All of this is public vendor data. None of it comes from people, and the code does not record who reads the published files or who loads a badge. A badge shown on a page is loaded by each viewer's browser, or by whatever displays that page, and reaches the worker like any other request. The badge carries its vendor's logo inside it, so it makes no second request, to the worker or anywhere else.

`vendor_log`, the impact, the components, the inferred-end mark and each update's own text are stored for statistics. None of them is published: the public addresses serve the same files with or without them.

## What it sends, and to where

| From | To | What |
| --- | --- | --- |
| The worker, once a minute | Each vendor that is due | A GET request with `user-agent: statuswire/0.1 (+status feed reader)`. The vendor sees the worker's address and nothing about you. |
| The public addresses | Whoever asks | The published files, the badges drawn from them, and the vendor logos. Any website may read them or show a badge or logo. A wall that shows logos asks for one per vendor on it, so the worker's host sees which catalogue vendors that wall shows; the code does not store or log it. |
| `pnpm logos`, on a maintainer's machine, when run | Each vendor's own website and status page | GET requests for the home page and its icons, with the same user agent. The vendor sees that machine's address. |

Cloudflare keeps each answer at its edge for 30 seconds (a logo for a week) and serves it without running the worker. When an answer has to be read from storage, the worker counts the caller's IP address against a limit of 300 a minute. Cloudflare holds that count; the code does not store the address or write it to a log line.

The worker makes no other outbound request. [`outbound.json`](outbound.json) lists every outside address written in the source apart from the vendor list, and `pnpm check` fails if the source names one that is not on it.

## Logs

`wrangler.jsonc` keeps Cloudflare's Workers Logs on (`observability.logs.enabled`) for the worker's own lines, and turns off the record Cloudflare would otherwise write for every request (`observability.logs.invocation_logs: false`). ([Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/#observability))

What is kept is what the code writes with `console.log` and `console.error`, plus errors the worker does not catch:

- Each once-a-minute run: how many vendors it read and changed, and whether it published.
- When something fails: which vendor's history or detail could not be read or written, and why, or that the change log could not be written.

None of these lines contains a caller's address, headers or IP address. The request record, which holds the request's address, headers (including `CF-Connecting-IP`, the caller's IP address) and Cloudflare's facts about the caller such as country, is not written. ([Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#invocation-logs))

The logs are stored in the Cloudflare account that runs the worker, for seven days, and whoever runs the worker can read them. ([Observability pricing](https://developers.cloudflare.com/observability/pricing/)) Set `observability.logs.enabled` to `false` to keep no logs at all.

## Running your own copy

The database and the bucket are created in your own Cloudflare account, and the project has no access to them. The `database_id` in `wrangler.jsonc` is the project's database: create your own and replace it. Your worker sends requests to vendors and nowhere else.

`wrangler` itself sends usage data about each command to Cloudflare unless told not to. `pnpm dev`, `pnpm migrate`, `pnpm migrate:local`, `pnpm deploy` and the release workflow set `WRANGLER_SEND_METRICS=false`. If you run `wrangler` yourself, set it too. ([Wrangler telemetry](https://github.com/cloudflare/workers-sdk/blob/main/packages/wrangler/telemetry.md)) `wrangler deploy` would also send Cloudflare the names and versions of this project's npm packages; `wrangler.jsonc` turns that off (`dependencies_instrumentation`). ([Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/)) `pnpm install` downloads packages from the npm registry.

## Reporting a problem

See [SECURITY.md](SECURITY.md).
