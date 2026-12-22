// Run: node --experimental-strip-types --no-warnings lib/profiles.check.ts
// Every catalogue vendor has a profile in profiles/, and every fact in it has a quote, a source address and the day it
// was read, or says it is unknown and why. Where .profiles-cache/ holds the text that was read (it does after
// pnpm profiles on this machine), each quote must also be found in it.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { POPULAR } from "./feeds.ts";
import { audienceOf, carry, category, listLink, mask, masked, listRows, llmsSummary, meta, nameAt, names, pageText, problems, type Profile, proseProviders, sitemapPick, text } from "./profile.ts";

// Text, tags and the summary line.
assert.equal(text("<p>A&amp;B<script>x()</script></p><p>c&#39;d&nbsp; e</p>"), "A&B c'd e");
const home = `<html><head><meta name="description" content="Stripe is financial infrastructure for businesses of every size."><script type="application/ld+json">{"@type":"SoftwareApplication","applicationCategory":"FinanceApplication"}</script></head><body><a href="/legal/subprocessors">Subprocessors</a></body></html>`;
assert.equal(meta(home, "description"), "Stripe is financial infrastructure for businesses of every size.");
assert.equal(category(home), "FinanceApplication");
assert.ok(pageText(home).includes("FinanceApplication"));
assert.equal(llmsSummary("# Linear\n\n> Linear is a tool\n> for teams.\n\n## Docs"), "Linear is a tool for teams.");
assert.equal(audienceOf(["We build things. Loved by developers everywhere."]), "Loved by developers everywhere.");
assert.equal(audienceOf(["We build things."]), undefined);
assert.equal(listLink([{ href: "https://stripe.com/legal/subprocessors", text: "Subprocessors" }, { href: "https://evil.example/sub-processors", text: "x" }], "stripe.com"), "https://stripe.com/legal/subprocessors");
assert.equal(listLink([{ href: "https://evil.example/sub-processors", text: "Sub-processors" }], "stripe.com"), undefined);
assert.equal(sitemapPick(["https://x.com/de-de/gdpr/subprocessors/", "https://x.com/gdpr/subprocessors/rss-feed/", "https://x.com/gdpr/subprocessors/"]), "https://x.com/gdpr/subprocessors/");

// Matching a row's entity to the catalogue: case and word boundary count.
const all = names([{ id: "cloudflare", name: "Cloudflare", category: "Hosting" }, { id: "box", name: "Box" }, { id: "stripe", name: "Stripe", category: "Payments" }]);
assert.equal(nameAt("Cloudflare, Inc.", all)?.id, "cloudflare");
assert.equal(nameAt("Boxed Ltd", all), undefined);
assert.equal(nameAt("Amazon Web Services, Inc.", all)?.name, "Amazon Web Services");
// Case 3: case and brackets. Names that cannot be ordinary words match in any case; a company name that does not say which
// product defers to the product in brackets, and stays unmatched without one. A short or one-word name keeps its case.
const wide = names([{ id: "hubspot", name: "HubSpot" }, { id: "github", name: "GitHub" }, { id: "azure", name: "Azure", category: "Cloud" }, { id: "box", name: "Box" }, { id: "render", name: "Render", category: "Hosting" }]);
assert.deepEqual(
  ["Hubspot, Inc.", "Github", "Amazon Web services (AWS)", "Microsoft (Azure)", "Microsoft Corporation (Microsoft Azure)", "Google LLC (Google Cloud Platform)", "Google LLC", "Microsoft Corporation", "box.com", "render farm"].map((e) => nameAt(e, wide)?.id),
  ["hubspot", "github", "aws", "azure", "azure", "gcp", undefined, undefined, undefined, undefined],
);

// A table with its columns named by the header; a row's quote is its own text, found in the page.
const table = `<table><tr><th>Sub-Processor</th><th>Activity</th><th>Location</th></tr><tr><td>Cloudflare, Inc.</td><td>CDN &amp; DNS</td><td>United States</td></tr><tr><td>Amazon Web Services, Inc.</td><td>Hosting</td><td>EU</td></tr></table>`;
const rows = listRows(table, all);
assert.equal(rows.length, 2);
assert.deepEqual(rows[0], { name: "Cloudflare, Inc.", catalog: "cloudflare", purpose: "CDN & DNS", location: "United States", from: "list", quote: "Cloudflare, Inc. CDN & DNS United States" });
assert.equal(rows[1].catalog, "aws"); // the long name lists use, mapped to the vendor id
// No table: list items that open with a known name or a legal name and say more; a bare nav item does not count.
const list = `<h1>Subprocessors</h1><ul><li>Stripe</li><li>Amazon Web Services, Inc. (USA): Third party hosting and sending provider</li><li>Liveblocks, Inc. (USA): In-app collaboration</li><li>Inngest Inc (USA): Background jobs</li></ul>`;
assert.deepEqual(listRows(list, all).map((r) => r.name), ["Amazon Web Services", "Liveblocks, Inc.", "Inngest Inc"]);
// One block per column: the name is read with the purpose after it.
const grid = `<h1>Subprocessors</h1>` + ["Modal Labs, Inc.", "Serverless compute", "Wiz, Inc.", "Security scanning", "Cloudflare, Inc.", "CDN"].map((c) => `<div>${c}</div>`).join("");
assert.deepEqual(listRows(grid, all).map((r) => r.quote), ["Modal Labs, Inc. Serverless compute", "Wiz, Inc. Security scanning", "Cloudflare, Inc. CDN"]);
// A single stray match is noise, not a list.
assert.deepEqual(listRows(`<h1>Subprocessors</h1><div>© Acme Inc — Privacy Settings</div>`, all), []);
// Without a title that calls the page a list, list items are not read (a trust centre's overview, a nav menu).
assert.deepEqual(listRows(list.replace("<h1>Subprocessors</h1>", "<h1>Trust Center</h1>"), all), []);
// A header written with <td>, and the vendor itself, are not providers.
const tdHead = `<table><tr><td>NAME</td><td>PURPOSE</td></tr><tr><td>Stripe, Inc.</td><td>Payments</td></tr><tr><td>Cloudflare, Inc.</td><td>CDN</td></tr></table>`;
assert.deepEqual(listRows(tdHead, all, { id: "stripe", name: "Stripe" }).map((r) => [r.name, r.purpose]), [["Cloudflare, Inc.", "CDN"]]);
// Case 1: tables that are not the list. A cookie table, a contract-notices table, and a serial-number column are not providers.
const cookies = `<h1>Subprocessors</h1><table><tr><th>Name</th><th>Purpose</th><th>Expiry</th></tr><tr><td>__cflb</td><td>Cloudflare load balancing</td><td>1 day</td></tr><tr><td>_gcl_au</td><td>Ads</td><td>90 days</td></tr><tr><td>slugid</td><td>Session</td><td>Session</td></tr></table>`;
assert.deepEqual(listRows(cookies, all), []);
const notices = `<table><tr><td>Legal Notices</td><td>512 S. Mangum St.</td></tr><tr><td>Notices of nonrenewal</td><td>Send per the Documentation</td></tr><tr><td>n/a</td><td>EU</td></tr></table>`;
assert.deepEqual(listRows(notices, all), []);
const serial = `<table><tr><th>S No</th><th>Affiliates</th><th>Location</th></tr><tr><td>1</td><td>Acme Pty Limited</td><td>Australia</td></tr><tr><td>2</td><td>Cloudflare, Inc.</td><td>EU</td></tr><tr><td>3</td><td>n/a</td><td>EU</td></tr></table>`;
assert.deepEqual(listRows(serial, all).map((r) => [r.name, r.location]), [["Acme Pty Limited", "Australia"], ["Cloudflare, Inc.", "EU"]]);
// A header written as a plain row, and rows that continue the one above (rowspan), are not providers.
const spanned = `<table><tr><td>S No</td><td>Affiliates</td><td>Location</td></tr><tr><td>1</td><td>Acme Pty Limited</td><td>Australia</td></tr><tr><td>2</td><td>Wiz, Inc.</td><td>USA</td></tr></table><table><tr><td>Sub-processor</td><td>Purpose</td><td>Location</td></tr><tr><td>Cloudflare, Inc.</td><td>CDN</td><td>USA</td></tr><tr><td>EU</td><td>Billing</td></tr><tr><td>Modal Labs, Inc.</td><td>Compute</td><td>USA</td></tr></table>`;
assert.deepEqual(listRows(spanned, all).map((r) => r.name), ["Acme Pty Limited", "Wiz, Inc.", "Cloudflare, Inc.", "Modal Labs, Inc."]);
// A table of the vendor's own products or affiliates is not a provider list, even with legal names in it.
const legal = `<table><tr><th>Product</th><th>Description</th></tr><tr><td>Acme Tax, Inc.</td><td>Tax</td></tr><tr><td>Acme Ledger Ltd</td><td>Books</td></tr><tr><td>AcmeCert</td><td>Certificates</td></tr></table><h2>Subprocessors</h2><table><tr><th>Name</th><th>Purpose</th></tr><tr><td>Cloudflare, Inc.</td><td>CDN</td></tr><tr><td>Wiz, Inc.</td><td>Security</td></tr></table><h2>Support</h2><table><tr><th>Name</th><th>Purpose</th></tr><tr><td>Modal Labs, Inc.</td><td>Compute</td></tr><tr><td>Stripe</td><td>Payments</td></tr></table>`;
assert.deepEqual(listRows(legal, all, { name: "Acme" }).map((r) => r.name), ["Cloudflare, Inc.", "Wiz, Inc.", "Modal Labs, Inc.", "Stripe"]);
// A column name repeated in a body row, and a bare region or legal suffix, are not providers.
const repeated = `<table><tr><th>Name</th><th>Purpose</th></tr><tr><td>Entity name</td><td>Purpose</td></tr><tr><td>EU</td><td>Hosting</td></tr><tr><td>AB</td><td>Sweden</td></tr><tr><td>See All services</td><td>Workflows</td></tr><tr><td>2. Name: Datadog, Inc.</td><td>Monitoring</td></tr><tr><td>Cloudflare, Inc.</td><td>CDN</td></tr></table>`;
assert.deepEqual(listRows(repeated, all).map((r) => r.name), ["Datadog, Inc.", "Cloudflare, Inc."]);
// A group company beside each product (Site24x7's list: "Zoho" in every row) is not the provider column.
const group = `<table><tr><th>Product</th><th>Company</th><th>Sub-processor</th></tr>` + Array.from({ length: 10 }, (_, i) => `<tr><td>Acme Tool ${i}</td><td>Cloudflare</td><td>Vendor${i} Inc.</td></tr>`).join("") + `</table>`;
assert.deepEqual(listRows(group, all).map((r) => r.name), Array.from({ length: 10 }, (_, i) => `Vendor${i} Inc.`));
const onlyGroup = `<table><tr><th>Product</th><th>Company</th></tr>` + Array.from({ length: 10 }, (_, i) => `<tr><td>Acme Tool ${i}</td><td>Cloudflare</td></tr>`).join("") + `</table>`;
assert.deepEqual(listRows(onlyGroup, all), []);
// Nested tables, each provider's services in a table of their own: one name fills the rows, so the list is unparsed.
const nested = `<h1>Subprocessors</h1>` + Array.from({ length: 12 }, (_, i) => `<div>Cloudflare Product ${i} delivers content</div>`).join("") + `<div>Wiz, Inc. Security</div>`;
assert.deepEqual(listRows(nested, all), []);
// Change-log rows say what changed, not what is used; "See ... below" points elsewhere.
const changes = `<table><tr><th>Date</th><th>Change</th></tr><tr><td>Added Anthropic, PBC as subprocessor</td><td>2025-01-02</td></tr><tr><td>Removed Looker Data Sciences, Inc. (Google)</td><td>2025-02-03</td></tr><tr><td>See “Product Analytics” section below</td><td>-</td></tr><tr><td>Cloudflare, Inc.</td><td>CDN</td></tr></table>`;
assert.deepEqual(listRows(changes, all).map((r) => r.name), ["Cloudflare, Inc."]);
// A header that names the sub-processor column keeps plain names no catalogue knows (Rapyd's card printers).
const plain = `<table><tr><th>Sub-Processor name</th><th>Processing Location</th></tr><tr><td>Allpay</td><td>UK</td></tr><tr><td>Idemia</td><td>EEA</td></tr><tr><td>Umslag</td><td>Iceland</td></tr></table>`;
assert.deepEqual(listRows(plain, all).map((r) => r.name), ["Allpay", "Idemia", "Umslag"]);
// A list laid out as one <ul> per row (Planful) is read as a table.
const rowsAsLists = `<h1>List of Sub-Processors</h1><ul><li>Company Name</li><li>Activities</li></ul><ul><li>Cloudflare, Inc.</li><li>CDN</li></ul><ul><li>Pendo Labs</li><li>Analytics</li></ul><ul><li>Umslag ehf.</li><li>Printing</li></ul>`;
assert.deepEqual(listRows(rowsAsLists, all).map((r) => r.name), ["Cloudflare, Inc.", "Pendo Labs", "Umslag ehf."]);
// Menus of many short lists are not a grid and are passed over at once (this took 13 s when items could span lists).
const menus = `<h1>Subprocessors</h1>${"<ul>" + "<li>x</li>".repeat(40) + "</ul>"}`.repeat(2);
const started = Date.now();
assert.deepEqual(listRows(menus, all), []);
assert.ok(Date.now() - started < 1000, "lists of menu items take too long to read");
// A name cell that goes on with the address is named by its first line (Parallels).
const lined = `<table><tr><th>Sub-processor</th><th>Purpose</th></tr><tr><td>Cloudflare, Inc. <br>101 Townsend Street<br>San Francisco</td><td>CDN</td></tr><tr><td>Modal Labs, Inc.*<p>*Only for customers who buy GPUs</p></td><td>Compute</td></tr><tr><td><p>Wiz, Inc.</p></td><td>Security</td></tr><tr><td>Google LLC<br>(Google Cloud Platform)</td><td>Hosting</td></tr></table>`;
assert.deepEqual(listRows(lined, all).map((r) => r.name), ["Cloudflare, Inc.", "Modal Labs, Inc.*", "Wiz, Inc.", "Google LLC (Google Cloud Platform)"]);
// The vendor's own group members (DocuSign) are not its providers, in the table or as list items.
const members = `<h1>Subprocessors</h1><table><tr><td>Acme Group Member</td><td>Country location(s)</td></tr><tr><td>Acme France SAS</td><td>France</td></tr><tr><td>Seal Software Egypt LLC</td><td>Egypt</td></tr><tr><td>Contract Analytics AB</td><td>Sweden</td></tr></table>`;
assert.deepEqual(listRows(members, all, { name: "Acme" }), []);
// A table of the vendor's own companies under a header that is not "group member" (Amplitude's "Acme Affiliates"), whose
// purpose column opens with a provider's name ("Remote access …"), gives no rows; the providers' table beside it does.
const affiliates = `<table><tr><th>Subprocessor</th><th>Purpose</th></tr><tr><td>Datadog, Inc.</td><td>Monitoring</td></tr></table><table><tr><th>Acme Affiliates</th><th>Purpose</th><th>Location</th></tr><tr><td>Acme Canada Limited</td><td>Remote access for support</td><td>Canada</td></tr><tr><td>Acme Analytics, B.V.</td><td>Remote access for support</td><td>Netherlands</td></tr></table>`;
const withRemote = names([{ id: "datadog", name: "Datadog" }, { id: "remote", name: "Remote" }]);
assert.deepEqual(listRows(affiliates, withRemote, { name: "Acme" }).map((r) => r.name), ["Datadog, Inc."]);
// Case 2: a label repeated before the name is not part of it.
const labelled = `<table><tr><th>Provider</th><th>Purpose</th></tr><tr><td>Provider Hubspot, Inc.</td><td>CRM</td></tr><tr><td>Entity Name: Amazon Web Services, Inc.</td><td>Hosting</td></tr></table>`;
assert.deepEqual(listRows(labelled, wide).map((r) => [r.name, r.catalog]), [["Hubspot, Inc.", "hubspot"], ["Amazon Web Services, Inc.", "aws"]]);
const addressed = `<h1>Subprocessors</h1><ul><li>Address: Anthropic, PBC, 548 Market Street</li><li>Address: Apple Inc., One Apple Park Way</li><li>Address: Axiom, Inc., 1390 Market Street</li></ul>`;
assert.deepEqual(listRows(addressed, all).map((r) => r.name), ["Anthropic", "Apple Inc.", "Axiom, Inc."]);
// Prose: only sentences about hosting, and only hosting or cloud providers.
const prose = `<p>We accept payments through Stripe. Our servers are hosted by Cloudflare in the EU. Hosted on Cloudflare</p><p>We are no longer using Cloudflare servers for email.</p><p>Neither will we store any data on Cloudflare servers.</p><p>Deploy in your own Cloudflare account in the US region on servers.</p><p>Run your workloads on Cloudflare servers.</p>`;
assert.deepEqual(proseProviders(prose, all).map((p) => [p.name, p.quote]), [["Cloudflare", "Our servers are hosted by Cloudflare in the EU."]]);

// The rules themselves: a fact with no source, or an unknown with no reason, fails.
const ids = new Set(["stripe", "cloudflare"]);
const good: Profile = {
  id: "stripe", domain: "stripe.com",
  sources: [{ url: "https://stripe.com/", read: "2026-12-21", sha256: "a".repeat(64), how: "home" }],
  does: { value: "Payments.", quote: "Payments.", source: 0 },
  audience: { unknown: "not-published", tried: ["https://stripe.com/"] },
  kind: { unknown: "not-published", tried: ["https://stripe.com/"] },
  providers: [{ name: "Cloudflare, Inc.", catalog: "cloudflare", from: "list", quote: "Cloudflare, Inc. CDN", source: 0 }],
  lists: {},
};
assert.deepEqual(problems(good, ids, "2026-12-21"), []);
// An email address in any stored text reads "[email]"; addresses of pages stay as they are, and masking twice changes nothing.
const mailed = mask({ ...good, does: { value: "Write to jo.smith@acme.co.uk.", quote: "Write to jo.smith@acme.co.uk or privacy@acme.com.", source: 0 }, providers: [{ name: "Acme", from: "list", quote: "Acme dpo@acme.io EU", source: 0 }] });
assert.equal((mailed.does as { quote: string }).quote, "Write to [email] or [email].");
assert.equal((mailed.providers as { quote: string }[])[0].quote, "Acme [email] EU");
assert.deepEqual(mailed.sources, good.sources);
assert.deepEqual(mask(mailed), mailed);
assert.ok(problems({ ...good, does: { value: "Payments.", quote: "", source: 0 } }, ids, "2026-12-21").some((p) => /no quote/.test(p)));
assert.ok(problems({ ...good, does: { value: "Payments.", quote: "Payments.", source: 3 } }, ids, "2026-12-21").some((p) => /no source/.test(p)));
assert.ok(problems({ ...good, kind: { unknown: "guess" as never, tried: ["x"] } }, ids, "2026-12-21").some((p) => /reason/.test(p)));
assert.ok(problems({ ...good, sources: [{ ...good.sources[0], url: "https://elsewhere.example/" }] }, ids, "2026-12-21").some((p) => /not on stripe.com/.test(p)));
assert.ok(problems({ ...good, sources: [{ ...good.sources[0], read: "2027-01-01" }] }, ids, "2026-12-21").some((p) => /past date/.test(p)));
assert.ok(problems(good, ids, "2026-12-21", () => false).some((p) => /not in the text/.test(p)));
// A re-read that failed for a reason that may pass keeps last run's facts, sources and dates; one that read the page and
// no longer found the fact, or that robots.txt now disallows, keeps nothing.
const lost: Profile = { ...good, sources: [], does: { unknown: "error", tried: ["https://stripe.com/"] }, providers: { unknown: "error", tried: ["https://stripe.com/"] } };
const keptRun = carry(lost, good, (u) => (u === "https://stripe.com/" ? "error" : undefined));
assert.deepEqual([keptRun.profile.does, keptRun.profile.providers, keptRun.profile.sources], [good.does, good.providers, good.sources]);
assert.equal(keptRun.kept.length, 2);
assert.deepEqual(problems(keptRun.profile, ids, "2026-12-21"), []);
const gone: Profile = { ...good, does: { unknown: "not-published", tried: ["https://stripe.com/"] }, providers: { unknown: "unparsed", tried: ["https://stripe.com/"] } };
assert.deepEqual(carry(gone, good, () => undefined).profile, gone); // read, and the facts are no longer there
assert.deepEqual(carry(lost, good, () => "robots").profile, lost); // robots.txt now says no

// The stored profiles.
const DIR = "profiles";
const today = new Date().toISOString().slice(0, 10);
const want = new Set(POPULAR.map((v) => v.id));
const cache = (sha: string, quote: string) => (existsSync(`.profiles-cache/${sha}.txt`) ? masked(readFileSync(`.profiles-cache/${sha}.txt`, "utf8")).includes(quote) : undefined);
const files = existsSync(DIR) ? readdirSync(DIR).filter((f) => f.endsWith(".json") && f !== "sources.json") : [];
const bad: string[] = [];
const have = new Set<string>();
for (const f of files) {
  const p = JSON.parse(readFileSync(`${DIR}/${f}`, "utf8")) as Profile;
  if (`${p.id}.json` !== f) bad.push(`${f}: holds id ${p.id}`);
  have.add(p.id);
  bad.push(...problems(p, want, today, cache));
  // Cheap guards over stored rows: one name filling a long list (a wrong column), and rows that are a change log or a pointer.
  if (Array.isArray(p.providers)) {
    const n = new Map<string, number>();
    for (const r of p.providers) n.set(r.name, (n.get(r.name) ?? 0) + 1);
    const [name, most] = [...n].sort((a, b) => b[1] - a[1])[0];
    if (p.providers.length >= 10 && most > p.providers.length / 2) bad.push(`${p.id}: "${name}" is ${most} of ${p.providers.length} provider rows`);
    for (const r of p.providers) if (/^(?:added|removed|see)\b/i.test(r.name)) bad.push(`${p.id}: provider "${r.name}" is not a provider`);
  }
  // No email address is stored, a person's or a shared one: each reads "[email]".
  if (masked(JSON.stringify(p)) !== JSON.stringify(p)) bad.push(`${p.id}: holds an email address; mask it with masked()`);
}
for (const id of want) if (!have.has(id)) bad.push(`${id}: has no profile; run pnpm profiles -- --only ${id}`);
for (const b of bad.slice(0, 50)) console.error(`profiles: ${b}`);
if (bad.length) {
  if (bad.length > 50) console.error(`profiles: and ${bad.length - 50} more`);
  process.exit(1);
}
console.log(`profiles: all checks passed (${have.size} profiles)`);
