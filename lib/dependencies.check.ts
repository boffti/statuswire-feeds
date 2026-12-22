// Run: node --experimental-strip-types --no-warnings lib/dependencies.check.ts
// The dependency map: every link has a source address, a checked day, a known kind and words from its vendor's profile,
// and lib/dependencies.json is what profiles/ gives today (`pnpm dependencies` writes it).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build, type Dependencies, PROVIDERS, problems } from "./dependencies.ts";
import type { Profile } from "./profile.ts";
import { CATALOG, read, render } from "../scripts/dependencies.ts";

const src = (url: string, read = "2026-12-21") => ({ url, read, sha256: "0".repeat(64), how: "link" as const });
const acme: Profile = {
  id: "acme",
  domain: "acme.com",
  sources: [src("https://acme.com/subprocessors"), src("https://acme.com/security", "2026-12-20")],
  does: { unknown: "not-published", tried: ["https://acme.com/"] },
  audience: { unknown: "not-published", tried: ["https://acme.com/"] },
  kind: { unknown: "not-published", tried: ["https://acme.com/"] },
  providers: [
    { name: "We host on AWS", catalog: "aws", from: "prose", quote: "We host on AWS.", source: 1 },
    { name: "Amazon Web Services, Inc.", catalog: "aws", purpose: "Hosting", from: "list", quote: "Amazon Web Services, Inc. Hosting USA", source: 0 },
    { name: "Amazon Web Services, Inc.", catalog: "aws", purpose: "Backups", from: "list", quote: "Amazon Web Services, Inc. Backups USA", source: 0 },
    { name: "Cloudflare, Inc.", catalog: "cloudflare", from: "list", quote: "Cloudflare, Inc. USA", source: 0 },
    { name: "Slack", catalog: "slack", purpose: "Chat", from: "list", quote: "Slack Chat", source: 0 },
    { name: "Acme Cloud", catalog: "acme", from: "list", quote: "Acme Cloud", source: 0 },
  ],
  lists: { subprocessors: "https://acme.com/subprocessors" },
};
const deps = build([acme]);
// A list beats prose; the first row of a kind wins; no purpose means the row itself is the words; Slack is not a provider
// the map covers; a vendor is never its own provider.
assert.deepEqual(deps.providers.aws, [{ vendor: "acme", source: "list", url: "https://acme.com/subprocessors", checked: "2026-12-21", says: "Hosting" }]);
assert.deepEqual(deps.providers.cloudflare.map((l) => l.says), ["Cloudflare, Inc. USA"]);
assert.deepEqual(Object.keys(deps.providers), [...PROVIDERS]);
assert.equal(Object.values(deps.providers).flat().length, 2);
const known = new Map([["acme", acme]]);
assert.deepEqual(problems(deps, known), []);

// A link without a source, a date, a known kind, or words from the profile fails.
const one = (change: object): Dependencies => ({ v: 1, providers: { aws: [{ ...deps.providers.aws[0], ...change }] } });
assert.match(problems(one({ url: "" }), known).join("\n"), /no source address/);
assert.match(problems(one({ url: undefined }), known).join("\n"), /no source address/);
assert.match(problems(one({ checked: "" }), known).join("\n"), /no checked date/);
assert.match(problems(one({ source: "memory" }), known).join("\n"), /source "memory" is not known/);
assert.match(problems(one({ says: "Runs everything on AWS" }), known).join("\n"), /words are not a list row/);
assert.match(problems(one({ vendor: "nobody" }), known).join("\n"), /profiles\/nobody\.json/);
assert.match(problems({ v: 1, providers: { slack: [] } }, known).join("\n"), /slack: not a provider/);

// The vendor graph covers any catalogue vendor and leaves out one nobody lists.
const graph = build([acme], ["aws", "cloudflare", "slack", "zoom"]);
assert.deepEqual(Object.keys(graph.providers), ["aws", "cloudflare", "slack"]);
assert.deepEqual(graph.providers.slack, [{ vendor: "acme", source: "list", url: "https://acme.com/subprocessors", checked: "2026-12-21", says: "Chat" }]);
assert.deepEqual(problems(graph, known, ["aws", "cloudflare", "slack"]), []);
assert.match(problems(graph, known, ["aws", "cloudflare"]).join("\n"), /slack: not a provider/);

// The committed map is what profiles/ gives, and every link in it passes.
const profiles = read();
const committed = readFileSync("lib/dependencies.json", "utf8");
assert.equal(committed, render(profiles), "lib/dependencies.json is out of date: run pnpm dependencies");
const bad = problems(JSON.parse(committed) as Dependencies, new Map(profiles.map((p) => [p.id, p])));
assert.deepEqual(bad, [], bad.slice(0, 20).join("\n"));

// So is the committed graph, over the whole catalogue.
const committedGraph = readFileSync("lib/graph.json", "utf8");
assert.equal(committedGraph, render(profiles, CATALOG), "lib/graph.json is out of date: run pnpm dependencies");
const badGraph = problems(JSON.parse(committedGraph) as Dependencies, new Map(profiles.map((p) => [p.id, p])), CATALOG);
assert.deepEqual(badGraph, [], badGraph.slice(0, 20).join("\n"));

console.log("dependencies: all checks passed");
