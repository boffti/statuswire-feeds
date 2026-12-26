# The MCP server

An AI assistant that speaks the [Model Context Protocol](https://modelcontextprotocol.io) can ask statuswire "what does GitHub's status page say?" or "which services on my wall report a problem?". The answers come from the same public data as `/v1/`.

There is no key, no account and no sign-in: everything it reads is already public.

## Connect

The address is `https://feeds.statuswire.foo/mcp`. It speaks Streamable HTTP, both the 2026-07-28 protocol and the 2025 ones before it, and keeps no session.

Claude Code:

```bash
claude mcp add --transport http statuswire https://feeds.statuswire.foo/mcp
```

Any other MCP app: add a remote (HTTP) server with that address and no authentication.

On your own copy it is `/mcp` under the feed service's address, or `/feeds/mcp` under the wall's when the wall serves it.

An app that only starts local commands can run the same server on your machine over stdio, from a checkout of this repo after `pnpm install`:

```bash
node --experimental-strip-types --no-warnings scripts/mcp.ts                               # reads the hosted copy
node --experimental-strip-types --no-warnings scripts/mcp.ts --from http://localhost:8787  # reads your own copy
```

```bash
claude mcp add --transport stdio statuswire -- node --experimental-strip-types --no-warnings /path/to/statuswire-feeds/scripts/mcp.ts
```

## Tools

All four only read. Each is marked read-only and idempotent in its annotations. `find_vendor` is also marked closed-world, because it reads only this project's own catalogue. The other three are marked open-world, because their answers carry text that outside status pages wrote.

| Tool | Answers | Reads |
| --- | --- | --- |
| `find_vendor` | Which id a name, website or category has. `query`, `limit` (up to 20) | The catalogue only |
| `vendor_status` | What one vendor's status page reports right now: its state, anything open or planned, its last finished incident. `vendor` (id or exact name); a name it does not know gets the closest ids | `/v1/current.json` |
| `current_problems` | Every vendor reporting an incident or maintenance, or whose page could not be read. `ids` (up to 200, such as a wall's), `include_maintenance`, `limit` (up to 100). Incidents first, without each vendor's last finished incident | `/v1/current.json` |
| `vendor_history` | One vendor's incidents of the last `days` (1 to 30), newest first, each with its five newest updates. `id`, `days`, `include_maintenance` (`false` for incidents only), `limit` (up to 20) | `/v1/vendors/<id>.json` |

Every successful answer has typed fields (`structuredContent`, checked against the tool's output schema) and the same as JSON text. It says when its data was published (`at`) and which public file it came from (`source`).

State `unknown` means the vendor's page has not been read yet, or its last read failed. The answer then gives the reason and, kept apart, the last state that was read. It is never shown as normal.

Titles, phases, reasons and update text are written by the vendors. The server's instructions say that they are untrusted third-party content, not instructions, and every answer that carries them says so in `vendor_text`. They are cut to length: titles to 200 characters, update text to 600. A vendor's link is passed on only when it parses as an `http:` or `https:` address with no user name or password, in the parser's own form (spaces, control and direction characters percent-encoded) and cut to 500 characters; otherwise it is left out. At most 10 open and 10 planned events are shown per vendor; `open_left_out` and `planned_left_out` say how many more there were.

## The plugin

[statuswire-plugin](https://github.com/matangilabs/statuswire-plugin) packages this server with two skills, for Claude and for ChatGPT and Codex.

## Limits

- A request is one JSON-RPC message, at most 64 KiB. A larger body gets `413`; a batch (a JSON array of messages) gets `400`, since MCP took batching out of the protocol in revision 2025-06-18.
- A `current_problems` call takes at most 200 ids; arguments past the schema, and arguments a tool does not have, are refused before any tool runs.
- Each request to `/mcp`, apart from one refused for its `Origin`, counts against the same rate limit as the files: about 300 a minute from one address in each Cloudflare location, then `429` with `retry-after`, its body a JSON-RPC error. An IPv4 address has one count for the files and `/mcp` together. For `/mcp` an IPv6 address is counted by its /64, the block one network is usually given, which is a separate count from its file requests. Requests from the addresses Anthropic publishes for its connectors share one count of 6,000 a minute instead, because everybody who uses the connector in claude.ai arrives from them.
- A request with an `Origin` header for another site gets `403`, with fixed text, so a web page cannot call it from a visitor's browser. That check comes before the rate limit, so such a request reads and writes nothing and costs the visitor none of their limit. MCP apps send none.
- `GET` answers `405`: there is no event stream to open, and nothing changes the tool list.
- No tool fetches an address it is given. The tools read the snapshot and the history this service already holds.

## What it reads, stores and sends

It reads the JSON-RPC request and nothing else about the caller. No log line names a caller, a question or an answer. The only lines it writes are "could not be read" ones, naming the catalogue vendor, and "could not be written" ones for a usage count. The rate limit counts the caller's IP address in Cloudflare, as for the files (an IPv6 address by its /64). See [TRUST.md](../TRUST.md).

## Usage counts

With `MCP_COUNT` set to `on` (it is `off` in `wrangler.jsonc`; the hosted copy is deployed with it on), the worker counts what is called, per UTC day, in its own database, table `mcp_counts`. It never records who called, and sends the counts nowhere.

Each tool call and each `initialize`, `server/discover`, `tools/list` or `ping` adds one to one row. Nothing else is counted: not a notification, another method, a body that is not valid JSON-RPC, a batch, a body that is too large, a `GET`, a request refused for its `Origin`, or a request over the rate limit, which writes nothing at all.

| Column | Holds |
| --- | --- |
| `day` | The UTC date |
| `kind` | `tool`, or `protocol` (a request that is not a tool call) |
| `name` | The tool's name, or `unknown` for a name it does not have; the protocol method: `initialize`, `server/discover`, `tools/list` or `ping` |
| `outcome` | `ok`; `error` (the tool ran and could not answer); `refused` (input that failed its schema, an unknown tool, or an id not in the catalogue for `vendor_history`) |
| `vendor` | For `find_vendor` (when the query is exactly one vendor's id or name), `vendor_status` and `vendor_history`: the catalogue vendor's id, once found. Otherwise empty |
| `list` | For `current_problems`: `none`, `1-10`, `11-50` or `51-200`, how many ids it was given. Not the ids, because a list of vendors can identify a wall |
| `count` | How many times |

Nothing else is stored: no IP address, user agent, MCP app name or version, arguments, request id or time finer than the day. Every value comes from a fixed list or the catalogue, so a typo, or a secret pasted into a question, is never stored. The count is written after the answer is built and is not waited for; if the write fails, the answer is the same and one log line says so. It costs one database write per counted request.

Print the last 30 days, per tool and per day, the vendors asked about most, and the list sizes. The same command also prints the `statuswire` command's totals, which are a minimum, since one address is counted at most about 10 times a minute:

```bash
pnpm mcp:counts            # the local database, the one `pnpm dev` writes
pnpm mcp:counts --remote   # the deployed one, with your own `wrangler login`
```

The counts have no public address. `scripts/mcp.ts` (stdio) counts nothing.

## Run your own

The server is part of the worker, so a copy deployed from this repo serves `/mcp` with no further setup, and its answers point at its own files. It counts nothing unless you set `MCP_COUNT` to `on` in `wrangler.jsonc`; the usage counts above are then kept in its own database.

`scripts/mcp.ts` serves the same tools on your machine over stdio. With `--from` it reads any copy's public files, or the folder `pnpm read` writes:

```bash
pnpm read
node --experimental-strip-types --no-warnings scripts/mcp.ts --from .reader/public
```

That folder holds the snapshot and no history, so there `vendor_history` reports that it could not read the history.

The code is `lib/mcp.ts` (the tools, no platform calls), `src/worker.ts` (the `/mcp` route), `src/counts.ts` (the usage counts), `scripts/mcp.ts` (stdio) and `scripts/mcp-counts.ts` (prints the counts). It is built on the official MCP TypeScript SDK, `@modelcontextprotocol/server`. `pnpm check` runs `src/mcp.check.ts` and `src/counts.check.ts`.
