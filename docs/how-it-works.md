# How it works

```mermaid
flowchart LR
    V[Vendor status pages] -->|every few minutes| R[Reader]
    R -->|changes only| H[(History database)]
    R -->|snapshot| F[(Published files)]
    F --> C[Cache]
    C --> D[Dashboards and your tools]
```

- **The reader** asks each vendor only for what changed since last time, so a quiet vendor pays almost nothing to be read. A pass starts every minute and reads at most 250 vendors. Vendors with an open incident come first, every minute; a quiet one is due every 4 minutes. When more are due than one pass reads, they take turns, so a quiet vendor can wait 8 minutes or more while many others have incidents open.
- **One pass at a time.** A pass that starts while the last one is still running does nothing, so an older read can never overwrite a newer one. A pass that is killed holds the next ones off for at most 15 minutes.
- **History is written only when something changes.** The snapshot is published when what it shows changes, and at least every 5 minutes, so you can tell the reader is running. A few vendors change their caching headers on every read; their row is saved each time, and nothing else is.
- **A failed read is never shown as "all clear".** If an adapter breaks, that vendor is marked "could not read" in the same cycle.
- **Some of what it stores is for statistics and is not published.** A log of each vendor's changes of state, "could not read" and why included; each incident's impact and components as the source gives them, and whether its end was inferred; and each update's own text. A vendor removed from the catalogue keeps its last logged state, so statistics use the catalogue to decide which vendors count. None of it changes [the published files](api.md). See [TRUST.md](../TRUST.md#what-it-stores).
- **The MCP server and the command count their use, where the copy's owner turned it on.** The MCP server, per UTC day: each tool and protocol request, how it ended, the catalogue vendor it was about, and for `current_problems` only how many ids it was given. Nothing about the caller. The [command](../cli/README.md): how often each of its two questions was asked, in CI or not and from which country, and in a separate table which catalogue vendors were named. One address is counted at most about 10 times a minute, so these totals are a minimum. `pnpm mcp:counts` prints them all; `MCP_COUNT` turns them on. See [mcp.md](mcp.md#usage-counts) and [TRUST.md](../TRUST.md#what-it-stores).
