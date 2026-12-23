// Run: node --experimental-strip-types --no-warnings lib/alerts.check.ts
// Which reads make an alert, which addresses may get one, and what each receiver is sent.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { address, alertBody, changes, duration, endedBody, headline, hint, logo, type Open, type Sendable, signed, state, testBody, UNLISTED, whsec } from "./alerts.ts";
import { related, relatedLine, upstreams } from "./correlate.ts";
import type { Item } from "./parse.ts";

const item = (over: Partial<Item>): Item => ({ id: "1", title: "API errors", link: "https://status.example.com/i/1", date: new Date(5_000), summary: "", update: "Looking into it", phase: "Investigating", state: "incident", kind: "incident", upcoming: false, start: new Date(4_000), steps: [], ...over });
const open = (over: Partial<Open> = {}): Open => ({ id: "1", phase: "Investigating", title: "API errors", link: "https://status.example.com/i/1", started_at: 4_000, ...over });
const kinds = (o: Open[], i: Item[]) => changes(o, i).map((e) => `${e.incident} ${e.kind} ${e.phase}`);

// changes(): new or reopened is opened; a stage change is updated; ok or gone is resolved; the rest is nothing.
assert.deepEqual(kinds([], [item({})]), ["1 opened Investigating"]);
assert.deepEqual(kinds([open()], [item({})]), []); // the same read again
assert.deepEqual(kinds([open()], [item({ update: "Still looking" })]), []); // new text, same stage
assert.deepEqual(kinds([open()], [item({ phase: "Identified" })]), ["1 updated Identified"]);
assert.deepEqual(kinds([open()], [item({ state: "ok", phase: "Resolved", end: new Date(9_000) })]), ["1 resolved Resolved"]);
assert.deepEqual(kinds([open()], []), [`1 resolved ${UNLISTED}`]);
assert.deepEqual(kinds([], [item({ state: "ok", phase: "Resolved" })]), []); // first seen already over: history
assert.deepEqual(kinds([], [item({ kind: "maintenance", state: "maintenance" }), item({ id: "n", kind: "notice" }), item({ id: "u", upcoming: true })]), []);
assert.deepEqual(kinds([], [item({ start: new Date(Number.NaN) })]), []); // no start, never stored, never alerted
assert.deepEqual(kinds([open({ id: "x".repeat(300) })], [item({ id: "x".repeat(400) })]), []); // ids cut as d1.ts cuts them
// A vendor's page data stored as open by an older build (lib/adapters.ts, METADATA) closes without a message; a real one beside it does not.
assert.deepEqual(kinds([open({ id: "data", title: "_system_metadata:eyJ1cHRpbWUiOiI5OS45OSJ9" }), open()], []), [`1 resolved ${UNLISTED}`]);
const unlisted = changes([open()], [])[0];
assert.deepEqual([unlisted.end, unlisted.title, unlisted.start], [null, "API errors", 4_000]); // no end claimed
assert.equal(changes([], [item({ update: "y".repeat(900) })])[0].text.length, 500);

// Addresses.
const ok = (u: string, local = false) => { const r = address(u, local); assert.ok("url" in r, `${u}: ${"error" in r && r.error}`); return r.kind; };
const no = (u: unknown, local = false) => assert.ok("error" in address(u, local), String(u));
assert.equal(ok("https://hooks.slack.com/services/T0/B0/x"), "slack");
assert.equal(ok("https://discord.com/api/webhooks/1/abc"), "discord");
assert.equal(ok("https://discordapp.com/api/webhooks/1/abc"), "discord");
assert.equal(ok("https://example.com/hook"), "json");
assert.equal(ok("https://example.com:443/hook"), "json");
assert.equal(ok("https://evil.example/services/x"), "json"); // the path alone never makes it Slack
for (const bad of ["http://example.com/hook", "https://127.0.0.1/hook", "https://0x7f.1/hook", "https://2130706433/", "https://[::1]/hook", "https://localhost/hook",
  "https://printer.local/x", "https://db.internal/x", "https://intranet/x", "https://localhost./x", "https://user:pw@example.com/x", "https://example.com:8443/x",
  `https://example.com/${"a".repeat(500)}`, "not an address", 42, "", "ftp://example.com/x"]) no(bad);
// The local escape: only with the flag, only plain HTTP to this machine on a named port, kind by path.
no("http://127.0.0.1:9000/services/x");
assert.equal(ok("http://127.0.0.1:9000/services/x", true), "slack");
assert.equal(ok("http://localhost:9000/api/webhooks/1/x", true), "discord");
assert.equal(ok("http://localhost:9000/hook", true), "json");
no("http://10.0.0.1:9000/hook", true);
no("http://127.0.0.1/hook", true);
assert.equal(hint("https://hooks.slack.com/services/T0/B0/abcdx9Qa"), "hooks.slack.com …x9Qa");

// Messages.
const vendor = { id: "github", name: "GitHub", page: "https://www.githubstatus.com" };
const ev = (over: Partial<Sendable> = {}): Sendable => ({ vendor: "github", incident: "i1", kind: "opened", phase: "Investigating", title: "Degraded <Actions> & Pages", link: "https://www.githubstatus.com/incidents/i1", text: "We are <looking> @everyone <!everyone> [click](https://evil.example)", start: 1_000, end: null, at: Date.parse("2026-12-21T17:00:00Z"), ...over });
const stop = "https://app.statuswire.foo/alerts#stop=abc.def";
const L = { stop, wall: "https://app.statuswire.foo/", logos: "https://feeds.statuswire.foo" };
const START = Date.parse("2026-12-21T14:02:00Z");
const full = (over: Partial<Sendable> = {}) => ev({ kind: "updated", phase: "identified", start: START, impact: "minor", parts: ["Actions <x>", "API & *Requests*"], timeline: [{ phase: "investigating", at: START }, { phase: "Identified", at: START + 29 * 60_000 }], related: [{ vendor: "vercel", name: "Vercel", provider: "Cloudflare" }], ...over });

// The stage word and colour: the word is always there; an unknown word is the vendor's, in grey.
assert.deepEqual(["Investigating", "identified", " MONITORING ", "Resolved"].map((phase) => state({ kind: "updated", phase })), [
  { word: "Investigating", color: 0xd92d20 }, { word: "Identified", color: 0xdc6803 }, { word: "Monitoring", color: 0x2e90fa }, { word: "Resolved", color: 0x079455 }]);
assert.deepEqual(state({ kind: "updated", phase: "Degraded performance" }), { word: "Degraded performance", color: 0x667085 });
assert.deepEqual(state({ kind: "resolved", phase: "Postmortem" }), { word: "Resolved", color: 0x079455 });
assert.deepEqual(state({ kind: "resolved", phase: UNLISTED }).word, "No longer listed");
assert.equal(state({ kind: "opened", phase: "" }).word, "Incident");

// Durations.
assert.deepEqual([45, 72, 120, 51 * 60, 0.2].map((m) => duration(m * 60_000)), ["45 min", "1 h 12 min", "2 h", "2 d 3 h", "1 min"]);
assert.equal(duration(2 * 86_400_000), "2 d");

// Logos: PNG, JPEG or WebP only, on the given feed service; none for SVG, an unknown vendor, or no base.
assert.equal(logo("https://feeds.statuswire.foo/", "github"), "https://feeds.statuswire.foo/v1/logo/github");
assert.equal(logo("https://feeds.statuswire.foo", "alchemy"), undefined); // SVG
assert.equal(logo("https://feeds.statuswire.foo", "no-such-vendor"), undefined);
assert.equal(logo("", "github"), undefined);
assert.equal(logo(undefined, "github"), undefined);

// Slack: a colour bar (attachment), the plain fallback, no unfurling, at most 5 blocks, no Status field.
const slack = JSON.parse(alertBody("slack", vendor, full(), L));
const sb = slack.attachments[0].blocks;
assert.deepEqual([slack.text, slack.unfurl_links, slack.unfurl_media, slack.attachments[0].color, slack.blocks], ["GitHub updated an incident: identified: Degraded &lt;Actions&gt; &amp; Pages", false, false, "#DC6803", undefined]);
assert.ok(sb.length <= 5, `${sb.length} blocks`);
assert.deepEqual(sb[0].elements, [{ type: "image", image_url: "https://feeds.statuswire.foo/v1/logo/github", alt_text: "GitHub" }, { type: "mrkdwn", text: "*GitHub*  ·  Identified" }]);
assert.equal(sb[1].text.text, "*<https://www.githubstatus.com/incidents/i1|Degraded &lt;Actions&gt; &amp; Pages>*\nWe are &lt;looking&gt; @everyone &lt;!everyone&gt; [click](https://evil.example)");
assert.deepEqual(sb[2].fields.map((f: { text: string }) => f.text), ["*Impact*\nMinor", "*Started*\n<!date^1797861720^{date_short_pretty} at {time}|Dec 21 at 14:02 UTC>", "*Affected*\nActions &lt;x&gt;, API &amp; *Requests*"]);
assert.ok(!JSON.stringify(sb).includes("*Status*"));
assert.equal(sb[3].elements[0].text, "Investigating <!date^1797861720^{time}|14:02 UTC>  →  Identified <!date^1797863460^{time}|14:31 UTC>  ·  Vercel's open incident also names Cloudflare.");
assert.equal(sb[4].elements[0].text, `<https://www.githubstatus.com/|GitHub status page>  ·  <https://app.statuswire.foo/|Open your wall>  ·  From GitHub's status page · statuswire  ·  <${stop}|Stop these alerts>`);
// Once ended: Duration in place of Affected. Nothing missing is printed as null or undefined; no logo, no image.
const ended = JSON.parse(alertBody("slack", vendor, full({ kind: "resolved", phase: "Resolved", end: START + 72 * 60_000 }), { ...L, logos: "" })).attachments[0];
assert.deepEqual([ended.color, ended.blocks[0].elements.length, ended.blocks[2].fields.at(-1).text], ["#079455", 1, "*Duration*\n1 h 12 min"]);
const bare = alertBody("slack", { id: "alchemy", name: "Alchemy", page: "" }, ev({ start: null, text: "" }), L);
assert.ok(!/null|undefined/.test(bare), bare);
assert.equal(JSON.parse(bare).attachments[0].blocks.length, 3); // header, title, footer
assert.equal(JSON.parse(bare).attachments[0].blocks[0].elements.length, 1); // SVG logo: no image
assert.ok(!JSON.parse(alertBody("slack", vendor, ev({ link: "https://x.example/a|b>c" }), L)).attachments[0].blocks[1].text.text.includes("a|b")); // a | in a link cannot end it early
assert.ok(!alertBody("slack", vendor, ev({ link: "javascript:alert(1)" }), L).includes("javascript")); // only web links

// Discord: escaped vendor text, no pings, link buttons, fields, limits.
const discord = JSON.parse(alertBody("discord", vendor, full(), L));
const em = discord.embeds[0];
assert.deepEqual(discord.allowed_mentions, { parse: [] });
assert.deepEqual(em.author, { name: "GitHub · Identified", icon_url: "https://feeds.statuswire.foo/v1/logo/github", url: "https://www.githubstatus.com/" });
assert.deepEqual([em.title, em.url, em.color, em.footer.text, em.timestamp], ["Degraded \\<Actions\\> & Pages", "https://www.githubstatus.com/incidents/i1", 0xdc6803, "From GitHub's status page · statuswire", "2026-12-21T17:00:00.000Z"]);
assert.equal(em.description, `We are \\<looking\\> @everyone \\<!everyone\\> \\[click\\]\\(https://evil.example\\)\n\n[Stop these alerts](${stop})`);
assert.deepEqual(em.fields.map((f: { name: string; value: string; inline: boolean }) => [f.name, f.value, f.inline]), [
  ["Status", "Identified", true], ["Impact", "Minor", true], ["Started", "<t:1797861720:f> (<t:1797861720:R>)", true],
  ["Affected", "Actions \\<x\\>, API & \\*Requests\\*", false], ["Timeline", "Investigating <t:1797861720:t>  →  Identified <t:1797863460:t>", false],
  ["Also named", "Vercel's open incident also names Cloudflare.", false]]);
assert.deepEqual(discord.components, [{ type: 1, components: [{ type: 2, style: 5, label: "GitHub status page", url: "https://www.githubstatus.com/" }, { type: 2, style: 5, label: "Open your wall", url: "https://app.statuswire.foo/" }] }]);
assert.equal(JSON.parse(alertBody("discord", vendor, ev({ phase: "Fixing _it_ **now**" }), L)).embeds[0].fields[0].value, "Fixing \\_it\\_ \\*\\*now\\*\\*"); // the stage word too
const done = JSON.parse(alertBody("discord", vendor, full({ kind: "resolved", phase: "Resolved", end: START + 45 * 60_000 }), { ...L, logos: "" })).embeds[0];
assert.deepEqual([done.color, done.author.icon_url, done.fields.find((f: { name: string }) => f.name === "Duration").value], [0x079455, undefined, "45 min"]);
assert.ok(!/null|undefined/.test(alertBody("discord", { id: "x", name: "X", page: "" }, ev({ start: null, text: "" }), L)));
// Limits: title 256, description 4096, field value 1024, all text 6000, whatever the vendor sends.
{
  const huge = JSON.parse(alertBody("discord", { ...vendor, name: "N".repeat(300) }, full({ title: "*".repeat(1000), text: "<".repeat(1000), phase: "_".repeat(600), parts: Array(40).fill("#".repeat(100)), timeline: Array(8).fill({ phase: "|".repeat(100), at: START }), related: Array(30).fill(0).map((_, k) => ({ vendor: `v${k}`, name: "(".repeat(50), provider: "AWS us-east-1" })) }), L)).embeds[0];
  const all = [huge.title, huge.description, huge.author.name, huge.footer.text, ...huge.fields.flatMap((f: { name: string; value: string }) => [f.name, f.value])];
  assert.ok(huge.title.length <= 256 && huge.description.length <= 4096 && huge.author.name.length <= 256, "title, description, author");
  assert.ok(huge.fields.every((f: { value: string }) => f.value.length <= 1024), "field values");
  assert.ok(all.join("").length <= 6000, `total ${all.join("").length}`);
  assert.ok(huge.description.endsWith(`[Stop these alerts](${stop})`)); // fields go before the stop link does
}
// The short message posted when an incident ends: the headline and the linked title, in the end's colour.
assert.deepEqual(JSON.parse(endedBody(vendor, ev({ kind: "resolved", phase: "Resolved" }))), {
  embeds: [{ title: "GitHub marked an incident resolved", description: "[Degraded \\<Actions\\> & Pages](https://www.githubstatus.com/incidents/i1)", color: 0x079455, footer: { text: "From GitHub's status page · statuswire" }, timestamp: "2026-12-21T17:00:00.000Z" }],
  allowed_mentions: { parse: [] },
});

// Generic JSON: every field it had, unchanged, and the new ones beside them.
const generic = JSON.parse(alertBody("json", vendor, full({ phase: "identified", start: 1_000 }), L));
const { impact, components, status, ...was } = generic.incident;
assert.deepEqual({ ...generic, incident: was, related: undefined }, {
  type: "incident.updated", text: "GitHub updated an incident: identified: Degraded <Actions> & Pages", vendor,
  incident: { id: "i1", title: "Degraded <Actions> & Pages", link: "https://www.githubstatus.com/incidents/i1", phase: "identified", update: "We are <looking> @everyone <!everyone> [click](https://evil.example)", started_at: "1970-01-01T00:00:01.000Z", ended_at: null },
  at: "2026-12-21T17:00:00.000Z", stop, related: undefined,
});
assert.deepEqual([impact, components, status, generic.related], ["minor", ["Actions <x>", "API & *Requests*"], "Identified", [{ vendor: "vercel", name: "Vercel", provider: "Cloudflare" }]]);
assert.deepEqual((({ impact, components, status }) => [impact, components, status])(JSON.parse(alertBody("json", vendor, ev(), L)).incident), [null, [], "Investigating"]);
assert.deepEqual(JSON.parse(alertBody("json", vendor, ev(), L)).related, []);
// Length caps: the vendor's text to 500 characters, the title to 300, whatever the receiver.
for (const kind of ["slack", "discord", "json"] as const) {
  const body = alertBody(kind, vendor, ev({ title: "t".repeat(1000), text: "u".repeat(1000) }), L);
  assert.ok(!body.includes("t".repeat(301)) && body.includes("u".repeat(500)) && !body.includes("u".repeat(501)), kind);
}

// What the vendor reports, never who is at fault. Our words never say down, outage or likely; calm copy, no
// exclamation marks.
const ours = [
  ...(["opened", "updated", "resolved"] as const).map((kind) => headline("GitHub", { kind, phase: "Identified" })),
  headline("GitHub", { kind: "resolved", phase: UNLISTED }),
  ...(["slack", "discord", "json"] as const).flatMap((k) => [alertBody(k, vendor, full({ title: "T", text: "", parts: [], related: [] }), L), testBody(k, [vendor], stop, 0)]),
  endedBody(vendor, ev({ kind: "resolved", phase: "Resolved", title: "T" })),
];
assert.deepEqual(ours.slice(0, 4), ["GitHub is reporting an incident", "GitHub updated an incident: Identified", "GitHub marked an incident resolved", "GitHub no longer lists this incident"]);
for (const s of ours) assert.ok(!/\b(down|outage|likely)\b|!(?!date\^)/i.test(s), s);

// Providers named in the vendors' own text (the dashboard's match in lib/correlate.ts): same subscription, within an hour.
assert.deepEqual(upstreams("Elevated errors from Cloudflare and AWS us-east-1"), ["AWS", "Cloudflare", "AWS us-east-1"]);
assert.deepEqual(upstreams("All good"), []);
{
  const me = { vendor: "github", text: "An upstream provider, Cloudflare, is degraded in us-east-1", start: START };
  const others = [
    { vendor: "vercel", name: "Vercel", text: "Cloudflare is having issues", start: START + 30 * 60_000 },
    { vendor: "npm", name: "npm", text: "Our CDN, Cloudflare, again", start: START + 61 * 60_000 }, // more than an hour apart
    { vendor: "github", name: "GitHub", text: "Cloudflare", start: START }, // itself
    { vendor: "slack", name: "Slack", text: "Nothing named", start: START },
    { vendor: "aws-user", name: "Netlify", text: "AWS us-east-1 errors", start: START - 10 * 60_000 },
    { vendor: "aws-user", name: "Netlify", text: "Cloudflare too", start: START }, // one entry per vendor, the most exact name
  ];
  assert.deepEqual(related(me, others), [{ vendor: "vercel", name: "Vercel", provider: "Cloudflare" }, { vendor: "aws-user", name: "Netlify", provider: "AWS us-east-1" }]);
  assert.deepEqual(related({ ...me, text: "No provider named" }, others), []);
  assert.equal(relatedLine(related(me, others)), "Vercel's open incident also names Cloudflare. Netlify's open incident also names AWS us-east-1.");
}

// The test message: how many services, which, and the stop link.
assert.equal(JSON.parse(testBody("json", [vendor, { id: "npm", name: "npm", page: "" }], stop, 0)).text, "statuswire test: alerts for 2 services will be posted here");
assert.match(JSON.parse(testBody("slack", [vendor], stop, 0)).blocks[0].text.text, /alerts for 1 service will be posted here\*\nGitHub$/);
assert.ok(JSON.parse(testBody("discord", [vendor], stop, 0)).embeds[0].description.endsWith(`[Stop these alerts](${stop})`));

// Standard Webhooks: the spec's own example (its test vector), and the same worked out with node:crypto.
const secret = Uint8Array.from(Buffer.from("MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "base64"));
assert.equal(whsec(secret), "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw");
const body = '{"test": 2432232314}';
const got = await signed(secret, "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330_000, body);
const expected = `v1,${createHmac("sha256", Buffer.from(secret)).update(`msg_p5jXN8AQM9LWM0D4loKWxJek.1614265330.${body}`).digest("base64")}`;
assert.deepEqual(got, { "webhook-id": "msg_p5jXN8AQM9LWM0D4loKWxJek", "webhook-timestamp": "1614265330", "webhook-signature": expected });
assert.equal(got["webhook-signature"], "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
console.log("alerts: all checks passed");
