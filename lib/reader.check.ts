// Run: node --experimental-strip-types lib/reader.check.ts
import assert from "node:assert/strict";
import { classify } from "./parse.ts";

assert.equal(classify("Incident with Webhooks", "Dec 13, 21:00 UTC Resolved - On December 13 ..."), "ok");
assert.equal(classify("Errors sending notifications", "Dec 15, 19:30 UTC Investigating - We are looking into it"), "incident");
assert.equal(classify("Some plugins may not load", "Status: Identified We are aware of an issue"), "incident");
assert.equal(classify("RESOLVED: Multiple services degraded", "Incident began at ..."), "ok");
assert.equal(classify("IAD (Ashburn) on 2027-01-26", "Dec 4, 10:11 UTC Scheduled - We will be performing scheduled maintenance"), "scheduled");
assert.equal(classify("Database upgrade", "In progress - Maintenance is under way"), "maintenance");
assert.equal(classify("Notice: rollout", "Our phased rollout continues."), "ok");
console.log("classify: all checks passed");

import { splitUpdate } from "./parse.ts";
assert.deepEqual(
  splitUpdate("Dec 13 , 21:00 UTC Resolved - Webhooks are fine now. Dec 13 , 19:47 UTC Update - We failed over."),
  { phase: "Resolved", update: "Webhooks are fine now." },
);
assert.deepEqual(
  splitUpdate("Status: Identified We are aware of an issue. Affected components Plugins (Degraded performance)"),
  { phase: "Identified", update: "We are aware of an issue." },
);
assert.deepEqual(splitUpdate("Dec 15 , 10:26 PST Identified - Root cause found. Dec 15 , 09:00 PST Investigating - Looking."), { phase: "Identified", update: "Root cause found." });
console.log("splitUpdate: all checks passed");

import { steps, googleSpan } from "./parse.ts";
const s = steps(
  "Dec 13 , 21:00 UTC Resolved - Fine. Dec 13 , 19:47 UTC Update - Failed over. Dec 13 , 18:01 UTC Investigating - Looking.",
  new Date("2026-12-13T21:05:00Z"),
);
assert.deepEqual(s.map((x) => [x.phase, x.at.toISOString()]), [
  ["Investigating", "2026-12-13T18:01:00.000Z"],
  ["Update", "2026-12-13T19:47:00.000Z"],
  ["Resolved", "2026-12-13T21:00:00.000Z"],
]);
assert.deepEqual(s.map((x) => x.text), ["Looking.", "Failed over.", "Fine."]); // each update's own text
// An entry cut at its length limit may have cut the oldest update short: that one gets no text, not part of one.
const cut = steps(`Dec 13 , 21:00 UTC Resolved - Fine. Dec 13 , 18:01 UTC Investigating - ${"x".repeat(2000)}`.slice(0, 2000), new Date("2026-12-13T21:05:00Z"));
assert.deepEqual(cut.map((x) => x.text), [undefined, "Fine."]);
// December stamps on a January post belong to the previous year
assert.equal(steps("Dec 31 , 23:50 UTC Investigating - x", new Date("2027-01-01T01:00:00Z"))[0].at.toISOString(), "2026-12-31T23:50:00.000Z");
// Local-time stamps become real instants. Apify stamps in CET: 16:04 CET is 15:04 UTC.
const cet = steps("Dec 9, 20:51 CET Resolved - done Dec 9, 16:04 CET Identified - x", new Date("2026-12-09T19:51:11Z"));
assert.deepEqual(cet.map((x) => x.at.toISOString()), ["2026-12-09T15:04:00.000Z", "2026-12-09T19:51:00.000Z"]);
// An abbreviation with two meanings is settled by the item's own date: here CST is China (+8), not US Central.
const cst = steps("Mar 3, 18:30 CST Resolved - done Mar 3, 17:00 CST Investigating - x", new Date("2026-03-03T10:30:40Z"));
assert.deepEqual(cst.map((x) => x.at.toISOString()), ["2026-03-03T09:00:00.000Z", "2026-03-03T10:30:00.000Z"]);
// ...and when the date can't settle it, no times are claimed.
assert.deepEqual(steps("Mar 3, 18:30 CST Resolved - done", new Date("2026-03-05T11:07:00Z")), []);

const g = googleSpan("Incident began at 2026-10-19 23:00 and ended at 2026-10-20 05:08 (all times are US/Pacific )")!;
assert.equal(g.start.toISOString(), "2026-10-20T06:00:00.000Z"); // PDT, UTC-7
assert.equal(g.end!.toISOString(), "2026-10-20T12:08:00.000Z");
console.log("steps + googleSpan: all checks passed");

// The reader: who is due, the failed-read case, and that a quiet cycle writes nothing.
import { cycle, due, dueList, type Env, type Row } from "./reader.ts";
import { readFeed, currentState } from "./parse.ts";
{
  const ok: Row = { id: "a", state: "ok", open: [], planned: [] };
  const busy: Row = { ...ok, id: "b", state: "incident" };
  const turns = (r: Row | undefined, id: string) => [0, 1, 2, 3, 4, 5, 6, 7].filter((m) => due({ id, url: "" }, r, m)).length;
  assert.equal(turns(undefined, "new"), 8); // never read: every minute until it has been
  assert.equal(turns(busy, "b"), 8); // open incident: every minute
  assert.equal(turns(ok, "a"), 2); // quiet: once every four minutes
  assert.equal(turns({ ...ok, unread: "x", fails: 1 }, "a"), 8); // one failure: try again next minute
  assert.equal(turns({ ...ok, unread: "x", fails: 2 }, "a"), 2); // keeps failing: back off to the quiet pace
  assert.equal(turns({ ...ok, planned: [{ title: "", link: "", kind: "maintenance", phase: "", at: "" }] }, "a"), 2); // planned work is not urgent
  const order = dueList([{ id: "a", url: "" }, { id: "b", url: "" }, { id: "new", url: "" }], new Map([["a", ok], ["b", busy]]), 0);
  assert.deepEqual(order.slice(0, 2).map((v) => v.id), ["new", "b"]); // a cap drops the quiet ones first

  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toUTCString();
  const feed = (state: string) =>
    `<rss><channel><title>T &amp; Co</title><item><title>API errors</title><link>https://x.test/i/1</link><pubDate>${day(0.01)}</pubDate>` +
    `<description><![CDATA[<p><strong>${state}</strong> - We are on it &amp; will update.</p>]]></description></item>` +
    `<item><title>Old one</title><link>https://x.test/i/0</link><pubDate>${day(9)}</pubDate><description>&lt;strong&gt;Resolved&lt;/strong&gt; - Fixed.</description></item></channel></rss>`;
  const parsed = readFeed(feed("Investigating"));
  assert.equal(parsed.title, "T & Co");
  assert.deepEqual(parsed.items.map((i) => [i.title, i.state, i.link]), [["API errors", "incident", "https://x.test/i/1"], ["Old one", "ok", "https://x.test/i/0"]]);
  assert.equal(parsed.items[0].summary, "Investigating - We are on it & will update.");
  assert.throws(() => readFeed("<html><body>Access denied</body></html>"));

  // A tiny world: one vendor, an in-memory database and file store, a clock we move by hand.
  const rows = new Map<string, Row>();
  const puts: string[] = [];
  let saves = 0, minute = 1, answer: () => Response = () => new Response(feed("Resolved"), { headers: { etag: "1" } });
  const sent: (string | null)[] = [];
  const env: Env = {
    db: { rows: async () => [...rows.values()], save: async (r) => void (saves++, r.forEach((x) => rows.set(x.id, x))), record: async () => {} },
    files: { put: async (_p, body) => void puts.push(body) },
    clock: { now: () => minute * 60_000 },
    fetch: (async (_u: string, init?: RequestInit) => (sent.push(new Headers(init?.headers).get("if-none-match")), answer())) as typeof fetch,
  };
  const v = [{ id: "a", url: "https://x.test/feed" }];
  const seen = () => JSON.parse(puts.at(-1)!).vendors.a;

  // A first read that fails leaves a row marked as never read well; the next good read replaces it.
  answer = () => new Response("nope", { status: 503 });
  await cycle(env, v);
  assert.deepEqual([rows.get("a")!.blind, rows.get("a")!.unread], [true, "The status page answered 503"]);
  answer = () => new Response(feed("Resolved"), { headers: { etag: "1" } });
  rows.clear(), puts.length = 0, sent.length = 0, saves = 0;

  assert.deepEqual(await cycle(env, v), { read: 1, changed: 1, published: true }); // first read
  assert.equal(seen().state, "ok");
  assert.equal(seen().last.title, "API errors");

  // Quiet: asks "anything new?" with the etag, hears no, and writes nothing at all.
  answer = () => new Response(null, { status: 304 });
  const before = [saves, puts.length];
  for (minute = 6; minute <= 9; minute++) await cycle(env, v); // minute 5 and 10 are heartbeats; stay between them
  assert.deepEqual([saves, puts.length], before);
  assert.deepEqual(sent.slice(1), ["1"]); // read once in four minutes, conditionally

  // The page stops answering: marked unread in that same cycle, and the last known state is kept.
  answer = () => new Response("nope", { status: 503 });
  for (minute = 11; !rows.get("a")!.unread; minute++) await cycle(env, v);
  assert.equal(seen().unread, "The status page answered 503");
  assert.equal(seen().state, "ok");

  // It comes back with an open incident: unread clears, state flips, and it is now read every minute.
  answer = () => new Response(feed("Investigating"), { headers: { etag: "2" } });
  while (rows.get("a")!.unread) await cycle(env, v), minute++;
  assert.equal(seen().unread, undefined);
  assert.equal(seen().state, "incident");
  assert.equal(seen().open[0].title, "API errors");
  const n = sent.length;
  await cycle(env, v), minute++, await cycle(env, v);
  assert.equal(sent.length, n + 2);
  assert.equal(sent.at(-1), null); // and never conditionally while something is open

  // A read that fails with no message at all (an Error without one, or a thrown "") is still a failed read.
  for (const thrown of [new Error(""), ""]) {
    answer = () => { throw thrown; };
    await cycle(env, v), minute++;
    assert.deepEqual([seen().unread, seen().state], ["The status page could not be read", "incident"]); // last known state, said to be stale
    assert.equal(turns(rows.get("a"), "a"), 8); // and paced as a failure: tried again next minute
    answer = () => new Response(feed("Investigating"), { headers: { etag: "2" } });
    await cycle(env, v), minute++;
    assert.equal(seen().unread, undefined);
  }
  console.log("reader: all checks passed");
}

// The Statuspage adapter, against a saved real answer (OpenAI's incidents, two Cloudflare maintenance windows).
import { readFileSync } from "node:fs";
import { statuspageItems } from "./adapters.ts";
import { named, rowFrom } from "./reader.ts";
{
  const items = statuspageItems(readFileSync(new URL("./samples/statuspage-summary.json", import.meta.url), "utf8"));
  const by = (t: string) => items.find((i) => i.title.startsWith(t))!;
  assert.equal(items.length, 4);
  const plugin = by("Some private plugin skills");
  assert.deepEqual([plugin.state, plugin.kind, plugin.phase, plugin.upcoming, plugin.end], ["incident", "incident", "Identified", false, undefined]);
  assert.equal(plugin.steps.length, 2);
  assert.ok(plugin.steps[0].at < plugin.steps[1].at); // oldest first
  assert.equal(plugin.start.toISOString(), "2026-12-15T20:25:28.000Z"); // no started_at here, so when it was opened
  assert.ok(plugin.update.length > 20 && plugin.link.startsWith("https://"));
  // An older update whose body is not text is still read, not taken for a page that could not be read.
  const odd = JSON.parse(readFileSync(new URL("./samples/statuspage-summary.json", import.meta.url), "utf8"));
  odd.incidents[0].incident_updates.at(-1).body = 42;
  odd.incidents[1].incident_updates.at(-1).body = { html: "x" };
  const oddText = (k: number) => statuspageItems(JSON.stringify(odd)).find((i) => i.id === odd.incidents[k].id)!.steps[0].text;
  assert.deepEqual([oddText(0), oddText(1)], ["42", "[object Object]"]);
  const lhr = by("LHR"), ewr = by("EWR");
  assert.deepEqual([lhr.state, lhr.kind, lhr.phase, lhr.upcoming], ["maintenance", "maintenance", "In progress", false]);
  assert.deepEqual([ewr.kind, ewr.upcoming, ewr.start.toISOString()], ["maintenance", true, "2026-12-16T07:00:00.000Z"]); // starts when scheduled, not when announced
  const row = rowFrom("x", items);
  assert.deepEqual([row.state, row.open.length, row.planned.map((p) => p.title)], ["incident", 3, ["EWR (Newark) on 2026-12-16"]]);
  assert.throws(() => statuspageItems("<html>Access denied</html>"));
  assert.throws(() => statuspageItems('{"error":"not found"}'));
  console.log("statuspage adapter: all checks passed");
}

// The Better Stack adapter, against a saved real answer (three finished Modal reports), then the same
// answer edited to cover what a quiet day's sample can't show: an open incident and a future window.
import { betterstackItems } from "./adapters.ts";
{
  const raw = readFileSync(new URL("./samples/betterstack-index.json", import.meta.url), "utf8");
  const items = betterstackItems(raw);
  assert.deepEqual(items.map((i) => [i.title, i.kind, i.state, i.phase]), [
    ["Control plane maintenance", "maintenance", "ok", "Completed"],
    ["Image pulls from Dockerhub rate limited", "incident", "ok", "Resolved"],
    ["Volume V1 and Deployment Degradation", "incident", "ok", "Resolved"],
  ]);
  assert.equal(items[0].link, "https://status.modal.com/incident/1150795");
  assert.equal(items[0].end!.toISOString(), "2026-12-13T15:50:55.428Z");
  assert.ok(items[1].end! > items[1].start && items[1].update.length > 20); // no end given: the last update closes it
  const quiet = rowFrom("modal", items);
  assert.deepEqual([quiet.state, quiet.open.length, quiet.last?.title], ["ok", 0, "Image pulls from Dockerhub rate limited"]);

  const j = JSON.parse(raw);
  const report = (id: string) => j.included.find((x: { id: string; type: string }) => x.type === "status_report" && x.id === id).attributes;
  report("1150460").aggregate_state = "some new word"; // wording never seen before must not read as fine
  Object.assign(report("1150795"), { starts_at: new Date(Date.now() + 86_400_000).toISOString(), ends_at: new Date(Date.now() + 90_000_000).toISOString(), aggregate_state: "maintenance" });
  const live = rowFrom("modal", betterstackItems(JSON.stringify(j)));
  assert.deepEqual([live.state, live.open.map((o) => o.title), live.planned.map((p) => p.title)], ["incident", ["Image pulls from Dockerhub rate limited"], ["Control plane maintenance"]]);
  assert.throws(() => betterstackItems('{"data":{}}'));
  console.log("better stack adapter: all checks passed");
}

// A real open Better Stack incident (Apollo, December 2026): the page calls it "degraded", not resolved.
{
  const row = rowFrom("apollo", betterstackItems(readFileSync(new URL("./samples/betterstack-open.json", import.meta.url), "utf8")));
  assert.deepEqual([row.state, row.open.map((o) => [o.title, o.phase])], ["incident", [["Upstream Integrations Provider Outage", "Degraded"]]]);
  console.log("better stack open incident: all checks passed");
}

// The adapters from the December 2026 survey, each against a saved real answer.
import { googleItems, herokuItems, ohdearItems, posthogItems, slackItems } from "./adapters.ts";
{
  const sample = (name: string) => readFileSync(new URL(`./samples/${name}`, import.meta.url), "utf8");
  const edit = (name: string, change: (j: any) => void) => { const j = JSON.parse(sample(name)); change(j); return JSON.stringify(j); }; // eslint-disable-line @typescript-eslint/no-explicit-any
  const notJson = (read: (b: string) => unknown) => { assert.throws(() => read("<html>Access denied</html>")); assert.throws(() => read('{"error":"nope"}')); };

  // PostHog: two finished incidents and a finished maintenance window; then one made active.
  const ph = posthogItems(sample("posthog-status.json"), "https://www.posthogstatus.com");
  assert.deepEqual(ph.map((i) => [i.kind, i.state, i.phase]), [["incident", "ok", "Resolved"], ["incident", "ok", "Resolved"], ["maintenance", "ok", "Complete"]]);
  assert.equal(ph[0].title, "Application: elevated failure of /query API and Endpoints queries");
  assert.deepEqual([ph[0].start.toISOString(), ph[0].end!.toISOString(), ph[0].steps.map((s) => s.phase)], ["2026-12-15T15:59:26.914Z", "2026-12-15T16:24:30.962Z", ["Identified", "Resolved"]]);
  assert.ok(!ph[0].update.includes("<") && ph[0].update.startsWith("We’ve resolved")); // HTML stripped, newest update
  const phLive = rowFrom("posthog", posthogItems(edit("posthog-status.json", (j) => { const e = j.recent_incidents[0]; e.status = "identified"; e.updates.pop(); j.active_incidents = [e]; })));
  assert.deepEqual([phLive.state, phLive.open.length, phLive.open[0].phase], ["incident", 1, "Identified"]); // listed as both active and recent, counted once
  notJson(posthogItems);

  // Oh Dear: a past maintenance notice and two warnings that each recovered.
  const od = ohdearItems(sample("ohdear.json"), "https://status.laravel.com");
  assert.deepEqual(od.map((i) => [i.kind, i.state, i.phase]), [["incident", "ok", "Resolved"], ["incident", "ok", "Resolved"], ["maintenance", "ok", "Completed"]]);
  assert.equal(od[0].end!.getTime() - od[0].start.getTime(), 59_000); // closed by the recovery that followed it
  assert.equal(rowFrom("forge", od).state, "ok");
  const odOpen = rowFrom("forge", ohdearItems(edit("ohdear.json", (j) => { for (const d of Object.values<any>(j.updatesPerDay)) for (const u of Object.values<any>(d)) if (u.time === 1797072542) u.severity = "warning"; }))); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(odOpen.state, "incident"); // the last word is a warning
  const odDown = rowFrom("forge", ohdearItems(edit("ohdear.json", (j) => { j.monitors.ungrouped[0].status = "down"; j.summarizedStatus = "down"; })));
  assert.deepEqual([odDown.state, odDown.open[0].title], ["incident", "laravel.com is down"]); // nothing posted, but a monitor is down
  // "Down" has no id of its own: history keys it by page and day, so a later outage is a new row, not the old one overwritten.
  const down = named(ohdearItems(edit("ohdear.json", (j) => { j.monitors.ungrouped[0].status = "down"; j.summarizedStatus = "down"; }), "https://status.laravel.com")).find((i) => i.phase === "Down")!;
  assert.equal(down.id, `https://status.laravel.com#${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
  notJson(ohdearItems);
  // A resolved entry whose text is not text still closes its incident.
  assert.equal(ohdearItems(edit("ohdear.json", (j) => { for (const d of Object.values<any>(j.updatesPerDay)) for (const u of Object.values<any>(d)) if (u.severity === "resolved") u.text = 7; })).length, od.length); // eslint-disable-line @typescript-eslint/no-explicit-any

  // Google's format (Firebase): finished incidents; one with its end removed is open.
  const go = googleItems(sample("google-incidents.json"), "https://status.firebase.google.com");
  assert.deepEqual([go[0].state, go[0].phase, go[0].link], ["ok", "Resolved", "https://status.firebase.google.com/incidents/QQmQonpc4qppYhymd5rT"]);
  assert.ok(go[0].title.startsWith("Cloud Messaging: Safari users") && go[0].title.length <= 160);
  assert.deepEqual([go[0].start.toISOString(), go[0].end!.toISOString()], ["2026-11-26T14:57:00.000Z", "2026-11-26T17:31:00.000Z"]);
  const goOpen = rowFrom("firebase", googleItems(edit("google-incidents.json", (j) => { delete j[0].end; j[0].updates = j[0].updates.map((u: any) => ({ ...u, status: "SERVICE_DISRUPTION" })); }))); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual([goOpen.state, goOpen.open[0].phase], ["incident", "Disruption"]);
  notJson(googleItems);

  // Slack: an active notice is an announcement, not an outage; finished incidents keep their times.
  const sl = slackItems(sample("slack-history.json"), "https://slack-status.com");
  assert.deepEqual(sl.map((i) => [i.kind, i.state, i.phase]), [["notice", "ok", "Notice"], ["incident", "ok", "Resolved"], ["incident", "ok", "Resolved"]]);
  assert.ok(sl[0].link.startsWith("https://slack-status.com/2026-12/") && !sl[0].update.includes("<p>"));
  assert.equal(rowFrom("slack", sl).state, "ok");
  const slOpen = rowFrom("slack", slackItems(edit("slack-history.json", (j) => { j[1].status = "active"; j[1].type = "outage"; })));
  assert.deepEqual([slOpen.state, slOpen.open.map((o) => o.phase)], ["incident", ["Outage"]]);
  notJson(slackItems);

  // Heroku: maintenance told apart from incidents; the end is the "resolved" update, not later edits.
  const he = herokuItems(sample("heroku-incidents.json"), "https://status.heroku.com");
  assert.deepEqual(he.map((i) => [i.title, i.kind, i.state, i.phase]), [
    ["Heroku Platform Maintenance", "maintenance", "ok", "Completed"],
    ["Heroku Service Degradation", "incident", "ok", "Resolved"],
    ["Heroku Feature Degradation", "incident", "ok", "Resolved"],
  ]);
  assert.deepEqual([he[2].end!.toISOString().slice(0, 16), he[2].link], ["2026-10-28T14:21", "https://status.heroku.com/incidents/" + he[2].link.split("/").pop()]);
  const heOpen = rowFrom("heroku", herokuItems(edit("heroku-incidents.json", (j) => { j[1].state = "open"; j[1].updates = j[1].updates.filter((u: any) => u.update_type !== "resolved"); }))); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual([heOpen.state, heOpen.open.map((o) => o.title)], ["incident", ["Heroku Service Degradation"]]);
  notJson(herokuItems);

  // The Statuspage shape from other hosts: xAI's incident file, Webex's index file, incident.io's history.
  const xai = statuspageItems(sample("xai-incidents.json"), "https://status.x.ai");
  assert.deepEqual([xai[0].title, xai[0].state, xai[0].link, xai[0].steps.map((s) => s.phase)], ["Some Grok Bot messages not getting a reply", "ok", "https://status.x.ai", ["Investigating", "Resolved"]]);
  const webex = rowFrom("webex", statuspageItems(sample("webex-index.json"), "https://status.webex.com"));
  assert.deepEqual([webex.state, webex.open.length, webex.planned.length], ["ok", 0, 2]);
  assert.equal(statuspageItems(sample("webex-index.json"))[0].start.toISOString().slice(11, 16), "12:00"); // start_at, not when it was announced
  const fin = statuspageItems(sample("incidentio-incidents.json"));
  assert.deepEqual([fin[0].title, fin[0].state, fin[0].link.startsWith("https://www.finstatus.com/incidents/")], ["WhatsApp Conversations Failing", "ok", true]);
  console.log("survey adapters: all checks passed");
}

// A vendor's detail never shows it as fine when it could not be read: a failed last read says why and keeps the
// last known state; a vendor never read has no state at all.
import { detail } from "./reader.ts";
{
  const blind = detail("x", { id: "x", state: "ok", unread: "The status page answered 503", fails: 2, open: [], planned: [], etag: "e" }, [], 0);
  assert.deepEqual(blind, { v: 1, at: "1970-01-01T00:00:00.000Z", id: "x", state: "ok", unread: "The status page answered 503", incidents: [] }); // and no counters or caching headers
  const never = detail("y", undefined, [], 0);
  assert.ok(!("state" in never) && never.unread);
  // A vendor whose very first read failed has a row, but its "ok" is a placeholder: no state either.
  const first = detail("z", { id: "z", state: "ok", unread: "The status page answered 503", fails: 1, open: [], planned: [], blind: true }, [], 0);
  assert.ok(!("state" in first) && first.unread === "The status page answered 503");
  console.log("vendor detail: all checks passed");
}

// Microsoft's three public sources, each against a saved real answer (December 2026), then edited to
// show what a quiet day can't: an open problem, and wording never seen before, which must not read as fine.
import { azureDevopsItems, azureItems, m365Items } from "./adapters.ts";
{
  const sample = (name: string) => readFileSync(new URL(`./samples/${name}`, import.meta.url), "utf8");
  const edit = (name: string, change: (j: any) => void) => { const j = JSON.parse(sample(name)); change(j); return JSON.stringify(j); }; // eslint-disable-line @typescript-eslint/no-explicit-any

  // Microsoft 365: ten consumer services, all "Operational".
  assert.deepEqual(m365Items(sample("m365-consumer.json")), []);
  const msOpen = m365Items(edit("m365-consumer.json", (j) => Object.assign(j.find((s: any) => s.ServiceWorkloadName === "Outlook.com"), { Id: "EX123", Status: "Service degradation", Title: "Can't send mail", Message: "<div>We're investigating.</div>", AuthoredDateTime: "2026-12-16T18:00:00+00:00" }))); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual(msOpen.map((i) => [i.id, i.title, i.state, i.update, i.start.toISOString()]), [["EX123", "Outlook.com: Can't send mail", "incident", "We're investigating.", "2026-12-16T18:00:00.000Z"]]);
  assert.equal(rowFrom("m365", msOpen).state, "incident");
  const msDone = m365Items(edit("m365-consumer.json", (j) => Object.assign(j[0], { Status: "Service restored", AuthoredDateTime: "2026-12-16T18:00:00+00:00" })));
  assert.deepEqual([msDone[0].state, rowFrom("m365", msDone).state], ["ok", "ok"]);
  assert.throws(() => m365Items(edit("m365-consumer.json", (j) => (j[3].Status = "Something new"))), /Something new/);
  assert.throws(() => m365Items("<html>Access denied</html>"));
  assert.throws(() => m365Items('{"error":"nope"}'));

  // Azure: today's feed is empty, so all clear; an entry in it is open unless it says it is over.
  assert.deepEqual(azureItems(sample("azure-feed.xml")), []);
  const entry = (title: string) => sample("azure-feed.xml").replace("</channel>", `<item><title>${title}</title><link>https://azure.status.microsoft/en-us/status/</link><pubDate>${new Date().toUTCString()}</pubDate><description>Starting at 18:00 UTC customers may see errors.</description></item></channel>`);
  assert.deepEqual(azureItems(entry("Azure Front Door - Connectivity issues")).map((i) => [i.state, i.kind, i.end]), [["incident", "incident", undefined]]);
  assert.deepEqual(azureItems(entry("Mitigated - Azure Front Door - Connectivity issues")).map((i) => i.state), ["ok"]);
  assert.throws(() => azureItems("<html>Access denied</html>"));

  // Azure DevOps: maintenance "in effect" for Pipelines in India on the day the sample was saved.
  const ado = azureDevopsItems(sample("azuredevops-health.json"), "https://status.dev.azure.com");
  assert.deepEqual(ado.map((i) => [i.title, i.kind, i.state, i.phase, i.update]), [["Pipelines in India", "maintenance", "maintenance", "Advisory", "Service maintenance is in effect"]]);
  assert.equal(rowFrom("azuredevops", ado).state, "maintenance");
  const adoDown = azureDevopsItems(edit("azuredevops-health.json", (j) => { j.status = { health: "unhealthy", message: "Users may see failures" }; j.services[2].geographies[3].health = "unhealthy"; }));
  assert.deepEqual([rowFrom("azuredevops", adoDown).state, adoDown.map((i) => i.title)], ["incident", ["Repos in Europe", "Pipelines in India"]]);
  const adoGreen = edit("azuredevops-health.json", (j) => { for (const s of j.services) for (const g of s.geographies) g.health = "healthy"; });
  assert.equal(rowFrom("azuredevops", azureDevopsItems(adoGreen)).state, "maintenance"); // the headline still says advisory: not shown as green
  assert.throws(() => azureDevopsItems(edit("azuredevops-health.json", (j) => (j.services[0].geographies[0].health = "wobbly"))), /wobbly/);
  assert.throws(() => azureDevopsItems('{"error":"nope"}'));
  console.log("microsoft adapters: all checks passed");

}

// Fastly (StatusCast): plain sentences, one feed entry per update, no status word in front. HIG-362.
{
  assert.equal(classify("Rome (FCO) Maintenance", "The scheduled maintenance has been completed."), "ok"); // "scheduled" inside a finished notice
  assert.equal(classify("Rescheduled: Upcoming change", "Our vendor has delayed the update we announced earlier."), "incident"); // classify alone still says so; the kind decides below
  const real = Date.now;
  Date.now = () => Date.parse("2026-12-16T19:00:00Z"); // the sample is a December 2026 read
  try {
    const items = readFeed(readFileSync(new URL("./samples/fastly-statuscast.xml", import.meta.url), "utf8")).items;
    const row = rowFrom("fastly", items);
    assert.equal(row.state, "ok"); // was "incident": the only open entry is a rescheduled maintenance notice
    assert.deepEqual(row.open, []);
    assert.deepEqual(row.planned, []); // was five finished maintenance windows, dated Nov 17 to Dec 2
  } finally {
    Date.now = real;
  }
  console.log("fastly maintenance: all checks passed");
}

// Maintenance wording must never hide a real outage.
{
  const rss = (items: [string, string, string, string][]) =>
    `<rss version="2.0"><channel><title>t</title>${items.map(([t, d, l, p]) => `<item><title>${t}</title><description>${d}</description><link>${l}</link><guid>${l}#${p}</guid><pubDate>${p}</pubDate></item>`).join("")}</channel></rss>`;
  const real = Date.now;
  Date.now = () => Date.parse("2026-12-16T19:00:00Z");
  try {
    const at = "Wed, 16 Dec 2026 18:00:00 +0000";
    const read = (items: [string, string, string, string][]) => readFeed(rss(items));
    // (a)
    assert.equal(currentState(read([["Outage following scheduled maintenance", "Investigating - We are investigating elevated error rates", "https://x/1", at]])), "incident");
    // (b)
    assert.equal(currentState(read([["API errors after database maintenance", "Identified - The cause was found", "https://x/2", at]])), "incident");
    // (c)
    const fx = readFeed(readFileSync(new URL("./samples/fastly-statuscast.xml", import.meta.url), "utf8"));
    const fr = rowFrom("fastly", fx.items);
    assert.deepEqual([fr.state, fr.open, fr.planned], ["ok", [], []]);
    // (d)
    assert.equal(classify("Errors", "We are investigating. An earlier incident has been resolved."), "incident");
    assert.equal(classify("Errors", "We are investigating, an earlier incident has been resolved"), "incident");
    // a newer open incident under the same link keeps the group an incident, and the older update is not also listed
    const grp = read([
      ["Network trouble", "We are investigating elevated errors", "https://x/3", at],
      ["Network trouble", "Fastly will be performing scheduled maintenance on the network", "https://x/3", "Wed, 16 Dec 2026 12:00:00 +0000"],
    ]);
    assert.equal(currentState(grp), "incident");
    assert.deepEqual(rowFrom("g", grp.items).open.map((o) => o.kind), ["incident"]);
  } finally {
    Date.now = real;
  }
  console.log("maintenance never hides an outage: all checks passed");
}
