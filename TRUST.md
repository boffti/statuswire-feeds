# Trust

This page says what statuswire-feeds reads, stores and sends. It is for the person who has to approve it.

It describes only what the code in this repo does. If the code and this page disagree, the code is right and the page has a bug. Please open an issue.

The rules both repos follow are written once, in the dashboard repo: [statuswire/TRUST.md](https://github.com/boffti/statuswire/blob/main/TRUST.md). This page holds this service's facts.

## What it reads

- **Vendor status pages.** Only the pages in the vendor list (`lib/feeds.ts` and `lib/catalog.json`). It asks for each page's public feed or data file with a plain GET request.
- **By the reading rules** written in the dashboard repo: [How vendor pages are read](https://github.com/boffti/statuswire/blob/main/TRUST.md#how-vendor-pages-are-read). It sends its own user agent, reads at a polite pace, and does not get past a bot check, a CAPTCHA or a sign-in. It does not read `robots.txt` itself; it reads only the addresses in the vendor list.
- **Two kinds of address that `robots.txt` disallows**, because the vendor itself documents or links them for machine reading. Atlassian Statuspage's JSON files at `/api/v2/`, which each Statuspage site documents on its own `/api` page, while its `robots.txt` says `Disallow: /api/`. A status.io page's own RSS feed at `/pages/<id>/rss`, which the page links for feed readers, while its `robots.txt` says `Disallow: /pages/*`. GitLab's feed is one of these.
- **Vendor websites, once, by hand, for logos.** `pnpm logos` (scripts/logos.ts) is run by a maintainer, never by the worker. For each vendor it reads the home page of the vendor's own domain, and its status page when that gave no good icon, then the icons those pages link and `/apple-touch-icon.png` and `/favicon.ico`. It sends the same user agent, asks one site one thing at a time with a pause, obeys `robots.txt` for pages and those two usual addresses, and reads an icon the page itself links even where `robots.txt` does not allow it, since the vendor points readers at it. It stops at a bot check or sign-in and does not retry. The files it keeps are decoded and checked as images before they are stored; nothing it reads is run.
- **Nothing you type, apart from questions to the MCP server.** The files, badges and logos accept only GET and HEAD, and read no request body. `/mcp` (the MCP server, [docs/mcp.md](docs/mcp.md)) also accepts POST and reads its body: one JSON-RPC message of at most 64 KiB, such as a tool's name and its arguments (a vendor name or id, a list of ids, a number of days). It stops reading once more than 64 KiB has arrived (at most the piece of the stream that crossed it) and refuses the body. The body is then parsed as JSON, and a batch of several messages is refused before any tool runs. It uses what it reads to answer and keeps none of it. With `MCP_COUNT` on it adds one to a daily count, which names the catalogue vendor a tool found but never the text that was sent (see below).
- **Nothing secret.** The worker has no passwords, keys or tokens. Its only bindings are the database, the file bucket, the rate limit and the logo files. `/mcp` needs no sign-in, because everything it reads is already public.

## What it stores

| Where | What | How long |
| --- | --- | --- |
| Database, table `vendors` | One row per vendor: its current state, its open and planned events, the last finished incident, the page's cache headers, and the last error if the page could not be read | Replaced on each change |
| Database, table `vendor_log` | Each change in a vendor's state (ok, incident, maintenance, or could not be read, with why), and when it was stored. One row per change; none while nothing changes | Kept with no limit. The code never deletes a row. |
| Database, table `incidents` | Every incident and maintenance window seen: vendor, link, title, kind, state, start and end. Also its impact and the components it touched, as the source gives them, and whether its end was inferred because the source stopped listing it | Kept with no limit. The code never deletes a row. |
| Database, table `incident_updates` | Each update a vendor posted on an incident: its time, its status word, its text as published, and its own text where the source gives each update's | Kept with no limit. The code never deletes a row. |
| Database, table `mcp_counts`, only when `MCP_COUNT` is `on` | How often the MCP server is used, one row per UTC day and kind of call with a count: the tool's name (or `unknown`), or the protocol method (`initialize`, `server/discover`, `tools/list`, `ping`); whether it ended `ok`, `error` or `refused`; for `vendor_status` and `vendor_history`, the catalogue vendor it was about, once found in the catalogue, and for `find_vendor` only when the query is exactly one vendor's id or name; for `current_problems`, only how many ids it was given (none, 1–10, 11–50, 51–200) | Kept with no limit. The code never deletes a row. A day holds at most 6 rows per catalogue vendor plus 35 (4,769 with today's 789 vendors), since every value comes from a fixed list or the catalogue. A request refused before it reaches a tool (over the rate limit, too large, a batch, another site's page) writes nothing |
| Database, table `pass_lock` | While a reader pass runs, one row: a random id for that pass and when the row lapses (15 minutes on) | Deleted when the pass ends; ignored once it lapses |
| File bucket, `v1/current.json` | The published snapshot of every vendor's state | Overwritten. Only the latest is kept. |
| This repo, `logos/` and `lib/logos.json` | One small PNG or SVG per vendor that has a logo, and where each came from, plus the smaller copies the badge carries inside it (`logos/small/`). Deployed with the worker as static files | Until a maintainer runs `pnpm logos` again |
| A local folder `.reader/`, only with `pnpm read` | The same, as files, on your machine | Until you delete it |

Apart from `mcp_counts`, all of this is public vendor data. None of it comes from people, and the code does not record who reads the published files, who loads a badge, or who asks the MCP server what.

The MCP server stores only `mcp_counts`: what was called, how it ended and how many times a day, never who called. It does not store an IP address, a user agent, the MCP app's name or version (which an MCP app sends when it connects), the arguments, a request id, or any time finer than the day. A vendor is stored only as a catalogue id the tool found, so a typo or anything else a caller typed never reaches the table, and the ids passed to `current_problems` are not stored, because a list of vendors can identify a wall. The count is written after the answer is built and is not waited for; if it fails, the answer is the same. `pnpm mcp:counts` prints the counts; they have no public address. `scripts/mcp.ts`, the MCP server over stdio, counts nothing. A badge shown on a page is loaded by each viewer's browser, or by whatever displays that page, and reaches the worker like any other request. The badge carries its vendor's logo inside it, so it makes no second request, to the worker or anywhere else.

The impact, the components, the inferred-end mark and each update's own text are stored for statistics and are not published. `vendor_log` is published only in summary, at `/v1/health.json`: per vendor, when its reads started failing, its most recent failure and why, and the share of the last 7 days its page could be read. It is built from the table on each request and adds no read of any page.

## What it sends, and to where

| From | To | What |
| --- | --- | --- |
| The worker, once a minute | Each vendor that is due | A GET request with `user-agent: statuswire/0.1 (+status feed reader)`. The vendor sees the worker's address and nothing about you. |
| The public addresses | Whoever asks | The published files, the badges drawn from them, and the vendor logos. Any website may read them or show a badge or logo. A wall that shows logos asks for one per vendor on it, so the worker's host sees which catalogue vendors that wall shows; the code does not store or log it. |
| `pnpm logos`, on a maintainer's machine, when run | Each vendor's own website and status page | GET requests for the home page and its icons, with the same user agent. The vendor sees that machine's address. |
| `/mcp`, the MCP server | Whoever asks | The answer to that one request: vendor states, events and history from the snapshot and the database, the vendors' own text in them cut to length, and links to the public files. Nothing else is sent anywhere: no tool fetches an address it is given. |
| `scripts/mcp.ts`, the MCP server over stdio, on your machine when an MCP app starts it | `feeds.statuswire.foo`, or the copy named with `--from` (a folder needs no request) | GET requests for `/v1/current.json` and `/v1/vendors/<id>.json`, with `user-agent: statuswire-mcp/1.0 (+local)`. That copy sees your machine's address and which vendor's history was asked for. |

Cloudflare keeps each answer at its edge for 30 seconds (a logo for a week) and serves it without running the worker. When an answer has to be read from storage, the worker counts the caller's IP address against a limit of 300 a minute. Cloudflare holds that count; the code does not store the address or write it to a log line.

Each request to `/mcp` counts against the same limit of 300 a minute, whether or not it reads storage, except one refused for its `Origin` header: a request from another site's page gets `403` before the limit is asked, and reads and writes nothing, so a site cannot use its visitors' browsers to spend their share. An IPv4 address has one count for the files and `/mcp` together. For `/mcp` an IPv6 address is counted by its /64 (`src/ip.ts`), the block one network is usually given, which is a separate count from its file requests; the key is not stored or logged either.

The MCP usage counts are sent nowhere. They stay in the database of the copy that kept them.

The worker makes no other outbound request. [`outbound.json`](outbound.json) lists every outside address written in the source apart from the vendor list, and `pnpm check` fails if the source names one that is not on it.

## Logs

`wrangler.jsonc` keeps Cloudflare's Workers Logs on (`observability.logs.enabled`) for the worker's own lines, and turns off the record Cloudflare would otherwise write for every request (`observability.logs.invocation_logs: false`). ([Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/#observability))

What is kept is what the code writes with `console.log` and `console.error`, plus errors the worker does not catch:

- Each once-a-minute run: how many vendors it read and changed, and whether it published.
- When something fails: which vendor's history or detail could not be read or written, and why, or that the change log could not be written. The MCP server writes the same kind of line, starting `mcp:`, when the snapshot or a vendor's history could not be read for a tool, naming the catalogue vendor and the error. When a usage count could not be written, one line starting `mcp:` names the kind of count (tool or protocol) and the error. The MCP library's own diagnostics are switched off (`logger: {}` in `src/worker.ts` and `lib/mcp.ts`).

None of these lines contains a caller's address, headers or IP address. An `mcp:` line names the catalogue vendor a tool was reading, and nothing else about the question. The request record, which holds the request's address, headers (including `CF-Connecting-IP`, the caller's IP address) and Cloudflare's facts about the caller such as country, is not written. ([Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#invocation-logs))

The logs are stored in the Cloudflare account that runs the worker, for seven days, and whoever runs the worker can read them. ([Observability pricing](https://developers.cloudflare.com/observability/pricing/)) Set `observability.logs.enabled` to `false` to keep no logs at all.

## Code from others in the worker

The worker runs four npm packages besides this repo's own code, all for the MCP server: `@modelcontextprotocol/server` and `@modelcontextprotocol/core` (the official MCP TypeScript SDK, Apache-2.0), `zod` (MIT, which checks each tool's input and output) and `@opentelemetry/api` (Apache-2.0, a dependency of the SDK; the worker registers no tracer, so it records and sends nothing). Their versions are pinned in `pnpm-lock.yaml`. With them the worker is 958 KiB (195 KiB compressed), against 213 KiB (46 KiB) without the MCP server, as `wrangler deploy --dry-run` reports its total upload. The rest of the lockfile is build and test tooling.

## Running your own copy

The database and the bucket are created in your own Cloudflare account, and the project has no access to them. The `database_id` in `wrangler.jsonc` is the project's database: create your own and replace it. Your worker sends requests to vendors and nowhere else.

`wrangler.jsonc` sets `MCP_COUNT` to `on`, so your copy keeps the same MCP usage counts in your own database, and sends them nowhere. Set it to `off`, or delete the line, to count nothing; the worker counts nothing when it is unset.

`wrangler` itself sends usage data about each command to Cloudflare unless told not to. `pnpm dev`, `pnpm migrate`, `pnpm migrate:local`, `pnpm deploy` and the release workflow set `WRANGLER_SEND_METRICS=false`. If you run `wrangler` yourself, set it too. ([Wrangler telemetry](https://github.com/cloudflare/workers-sdk/blob/main/packages/wrangler/telemetry.md)) `wrangler deploy` would also send Cloudflare the names and versions of this project's npm packages; `wrangler.jsonc` turns that off (`dependencies_instrumentation`). ([Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/)) `pnpm install` downloads packages from the npm registry.

## Reporting a problem

See [SECURITY.md](SECURITY.md).
