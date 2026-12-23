# Write an adapter

An adapter is one pure function in [`lib/adapters.ts`](../lib/adapters.ts): the vendor's raw answer in, a list of `Item`s out. It makes no request of its own; the reader does that. `Item` is in [`lib/parse.ts`](../lib/parse.ts). This is the one for Algolia, whose file gives one word per service:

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

1. Read the [reading rules](../CONTRIBUTING.md#reading-rules) and check that the address may be read.
2. Save one real answer in `lib/samples/`, and replace any person's name or address in it:

   ```bash
   curl -A "statuswire/0.1 (+status feed reader)" -o lib/samples/example.json https://status.example.com/incidents.json
   ```

3. In `lib/adapters.ts`, write the function, add its name to `Via`, and add a line to `ADAPTERS` with the `accept` header to send.
4. In `lib/feeds.ts`, point the vendor at it. A new vendor gets a line in `HAND` with `via` set to that name, a number, a logo and a profile ([Add a vendor](../CONTRIBUTING.md#add-a-vendor), steps 2 to 4). One already in the catalogue needs only a line in `DATA`.
5. In `lib/reader.check.ts`, check the function against the sample, against the sample edited to hold an open incident, and against an answer that is not the vendor's file, which must throw. The Algolia checks there do all three.
6. Run `pnpm check`.

The dashboard reads vendors in the browser with its own copies of `lib/adapters.ts` and `lib/feeds.ts`, so open a matching pull request in [statuswire](https://github.com/boffti/statuswire).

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
