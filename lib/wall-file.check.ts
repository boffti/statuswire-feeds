// Run: node --experimental-strip-types lib/wall-file.check.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { POPULAR } from "./feeds.ts";
import { checkWall, secretIn, suggest, type Vendor } from "./wall-file.ts";

const CAT: Vendor[] = [
  { id: "github", name: "GitHub", domain: "github.com", page: "https://www.githubstatus.com" },
  { id: "stripe", name: "Stripe", domain: "stripe.com", page: "https://status.stripe.com" },
  { id: "gcp", name: "Google Cloud", page: "https://status.cloud.google.com" },
  { id: "aws", name: "AWS", domain: "amazon.com", page: "https://health.aws.amazon.com/health/status" },
];
const wall = (body: string) => checkWall(`version: 1\n${body}`, CAT);
// The error on a given line, for checks that care where it was found.
const on = (r: ReturnType<typeof checkWall>, line: number) => r.errors.filter((e) => e.line === line).map((e) => e.message).join(" | ");

// The shipped example is valid against the real catalogue, and comes out in the dashboard's shape.
{
  const r = checkWall(readFileSync(new URL("../examples/statuswire.yaml", import.meta.url), "utf8"), POPULAR);
  assert.deepEqual(r.errors, []);
  assert.ok(r.ok && r.wall);
  assert.deepEqual(r.wall.services, ["github", "stripe", "aws", "cloudflare", "openai", "twilio"]);
  assert.deepEqual(r.wall.order, ["stripe", "aws", "github", "custom:https://status.example-payroll.com/history.rss"]);
  assert.deepEqual(r.wall.pins.github, ["Actions", "Webhooks"]);
  assert.deepEqual(r.wall.alerts[0], { type: "slack", services: ["stripe", "aws"], maintenance: true, secret_env: "STATUSWIRE_SLACK_WEBHOOK" });
  assert.deepEqual(r.wall.alerts[1], { type: "email", to: ["oncall@example.com"], services: "all", maintenance: false });
}

// An unknown service: an error on its line, with the closest catalogue entries.
{
  const r = wall("services:\n  - github\n  - stripe-payments\n");
  assert.equal(r.ok, false);
  assert.match(on(r, 4), /"stripe-payments" is not in the catalogue\. Closest: stripe \(Stripe\)/);
  assert.deepEqual(r.unmatched, [{ written: "stripe-payments", line: 4, suggestions: [{ id: "stripe", name: "Stripe" }] }]);
  assert.deepEqual(r.matched.map((m) => m.id), ["github"]);
  assert.deepEqual(suggest("gihtub", CAT), [{ id: "github", name: "GitHub" }]); // a typo still finds it
}

// A name or domain is accepted with a nudge to the id; written twice, it is a duplicate.
{
  const r = wall("services:\n  - Google Cloud\n  - github\n  - GitHub\n");
  assert.match(on(r, 5), /GitHub \(github\) is listed twice/);
  assert.match(r.warnings[0].message, /write it as its id, gcp/);
}

// Duplicate keys, custom names, order entries and pins.
{
  assert.match(on(wall("services: [github]\nservices: [stripe]\n"), 3), /appears twice/);
  const r = wall(
    "services: [github]\ncustom:\n  - name: CDN\n    url: https://a.example/feed\n  - name: cdn\n    url: https://b.example/feed\norder: [github, github]\npins:\n  github: [API, API]\n",
  );
  assert.match(on(r, 6), /the name "cdn" is used twice/);
  assert.match(on(r, 8), /"github" is listed twice/);
  assert.match(on(r, 10), /"API" is listed twice/);
}

// Bad addresses for custom feeds.
{
  const r = wall("custom:\n  - name: A\n    url: not a url\n  - name: B\n    url: ftp://x.example/feed\n  - name: C\n");
  assert.match(on(r, 4), /not a web address/);
  assert.match(on(r, 6), /must use an https:\/\/ address/);
  assert.match(on(r, 7), /url is missing/);
}

// Inline secrets anywhere are refused, and the value is never repeated back.
{
  const hook = "https://hooks.slack.com/services/T0000/B0000/abcdefghijklmnopqrstuvwx";
  const r = wall(`services: [github]\nalerts:\n  - type: slack\n    secret_env: ${hook}\n`);
  assert.match(on(r, 5), /looks like a Slack webhook address/);
  assert.ok(!JSON.stringify(r).includes("abcdefghijklmnop"));
  // A key that is not allowed is refused even when its value is harmless; a token-carrying url is called out.
  const t = wall("services: [github]\nalerts:\n  - type: webhook\n    url: https://ops.example/hook?token=abc\n");
  assert.match(on(t, 5), /carrying a "token" parameter/);
  assert.match(on(t, 5), /unknown key "url"/);
  assert.match(on(t, 4), /needs secret_env/);
  assert.match(on(wall("services: [github]\nalerts:\n  - type: slack\n    secret_env: slack hook\n"), 5), /names an environment variable/);
  assert.equal(secretIn("ghp_0123456789abcdefghijABCDEFGHIJ0123"), "a GitHub token");
  assert.equal(secretIn("AKIAIOSFODNN7EXAMPLE"), "an AWS access key");
  assert.equal(secretIn("https://user:pw@status.example.com/feed"), "an address with a user name or password in it");
  // Ordinary values are not mistaken for secrets.
  for (const ok of ["STATUSWIRE_SLACK_WEBHOOK", "Europe / Frankfurt, Germany - (FRA)", "https://status.gitlab.com/pages/5b36dc6502d06804c08349f7/rss", "oncall@example.com"])
    assert.equal(secretIn(ok), null, ok);
}

// The rest of the shape: version, unknown keys, alerts naming services not on the wall, inbound.
{
  assert.match(checkWall("services: [github]\n", CAT).errors[0].message, /version: 1 is missing/);
  assert.match(checkWall("version: 2\nservices: [github]\n", CAT).errors[0].message, /version must be 1/);
  assert.match(checkWall("", CAT).errors[0].message, /empty/);
  assert.match(on(wall("services: [github]\ntheme: dark\n"), 3), /unknown key "theme"/);
  const r = wall("services: [github]\nalerts:\n  - type: pager\n  - type: email\n    to: [x@y.co]\n    services: [stripe]\n    maintenance: yes\ninbound:\n  - name: core\n  - name: core\n");
  assert.match(on(r, 4), /"pager" is not one of/);
  assert.match(on(r, 7), /"stripe" is not on this wall/);
  assert.match(on(r, 8), /true or false/);
  assert.match(on(r, 11), /"core" is listed twice/);
  assert.match(on(wall("services: [github]\npins:\n  stripe: [API]\n"), 4), /not on this wall/);
}
console.log("wall-file: all checks passed");
