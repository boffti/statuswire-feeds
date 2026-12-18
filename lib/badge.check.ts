// Run: node --experimental-strip-types lib/badge.check.ts
// The status badge: what each snapshot entry means for it, its colours, and that no text can break out of the SVG.
import assert from "node:assert/strict";
import { badge, badgeState } from "./badge.ts";

assert.deepEqual(
  [badgeState({ state: "ok" }), badgeState({ state: "incident" }), badgeState({ state: "maintenance" }), badgeState(undefined), badgeState({ state: "ok", unread: "timed out" }), badgeState({ state: "odd" })],
  ["operational", "incident", "maintenance", "unknown", "unknown", "unknown"], // a failed last read or no entry is never shown as fine
);
const fill = (svg: string) => [...svg.matchAll(/<rect x="\d+" width="\d+" height="20" rx="3" fill="(#[0-9a-f]{6})"/g)][0][1];
assert.deepEqual(
  (["operational", "incident", "maintenance", "unknown"] as const).map((s) => fill(badge("GitHub", s))),
  ["#4cc38a", "#e5484d", "#5b8def", "#8b8b8b"], // the wall's own colours
);
const ok = badge("GitHub", "operational");
assert.ok(ok.startsWith('<svg xmlns="http://www.w3.org/2000/svg"') && ok.includes(">GitHub</text>") && ok.includes(">operational</text>") && ok.includes("<title>GitHub: operational</title>"));
// Every bit of text is escaped, in the body and in attributes.
const evil = badge(`A&B <script>alert("x")</script> 'q'`, "incident");
assert.ok(!evil.includes("<script") && !/aria-label="[^"]*"[^ >]/.test(evil) && evil.includes("A&#38;B &#60;script&#62;alert(&#34;x&#34;)"));
// The box grows with the name, and a very long one is cut short.
const w = (s: string) => Number(/width="(\d+)"/.exec(s)![1]);
assert.ok(w(badge("Cloudflare Workers", "operational")) > w(ok));
assert.equal(w(badge("x".repeat(500), "unknown")), w(badge("x".repeat(60), "unknown")));
console.log("badge: all checks passed");
