// Run: node --experimental-strip-types lib/badge.check.ts
// The status badge: what each snapshot entry means for it, its colours, and that no text can break out of the SVG.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { badge, badgeState, base64, look, lookQuery, pill } from "./badge.ts";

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

// The flat badge is exactly what it was before the pill came, byte for byte.
assert.equal(
  badge("GitHub", "operational"),
  '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="20" role="img" aria-label="GitHub: operational"><title>GitHub: operational</title><rect width="128" height="20" rx="3" fill="#19191b"/><rect x="50" width="78" height="20" rx="3" fill="#4cc38a"/><rect x="50" width="4" height="20" fill="#4cc38a"/><g font-family="Verdana,DejaVu Sans,Geneva,sans-serif" font-size="11"><text x="6" y="14" fill="#fff" textLength="38" lengthAdjust="spacingAndGlyphs">GitHub</text><text x="56" y="14" fill="#141415" textLength="66" lengthAdjust="spacingAndGlyphs">operational</text></g></svg>',
);
const before = [badge("GitHub", "operational"), badge("Stripe", "incident"), badge("Fastly", "maintenance"), badge("statuswire", "unknown"), badge(`A&B <x> "q" 's`, "incident"), badge("x".repeat(500), "unknown")];
assert.equal(createHash("sha256").update(before.join("\n")).digest("hex"), "0f897a6cfc6c7c01ea97b91de676281f4bb1af6cbc7502fb2afb3392d531f87a");

// The pill. Each state has its word and its dot colour; only the dot has colour.
const PNG = base64(Uint8Array.from([0x89, 0x50, 0x4e, 0x47])); // stands in for a logo; the pill does not read it
const dotFill = (svg: string) => /\.c\{fill:(#[0-9a-f]{6})\}/.exec(svg)![1];
const word = (svg: string) => [...svg.matchAll(/>([^<>]+)<\/text>/g)].map((m) => m[1]);
assert.deepEqual(
  (["operational", "incident", "maintenance", "unknown"] as const).map((s) => [word(pill("GitHub", s, "light")), dotFill(pill("GitHub", s, "light")), dotFill(pill("GitHub", s, "dark"))]),
  [[["GitHub", "Operational"], "#16a34a", "#4cc38a"], [["GitHub", "Incident"], "#dc2626", "#e5484d"], [["GitHub", "Maintenance"], "#5b8def", "#5b8def"], [["GitHub", "Unknown"], "#8b8b8b", "#8b8b8b"]],
);
// Only an incident moves, and not for people who ask for less motion.
assert.ok(pill("GitHub", "incident").includes("<animate") && pill("GitHub", "incident").includes("@media (prefers-reduced-motion:reduce){.p{display:none}}"));
assert.ok((["operational", "maintenance", "unknown"] as const).every((s) => !pill("GitHub", s).includes("<animate")));
// No theme: both, switched by the viewer's setting. A pinned theme: that one only.
const auto = pill("GitHub", "operational");
assert.ok(auto.includes(".s{fill:#ffffff") && auto.includes("@media (prefers-color-scheme:dark){.s{fill:#19191b"));
assert.ok(pill("GitHub", "operational", "dark").includes(".s{fill:#19191b") && !pill("GitHub", "operational", "dark").includes("prefers-color-scheme"));
assert.ok(pill("GitHub", "operational", "light").includes(".s{fill:#ffffff") && !pill("GitHub", "operational", "light").includes("prefers-color-scheme"));
// The logo travels inside, on a white chip. Without one, the name starts near the edge and the pill is narrower by the logo.
const pw = (s: string) => Number(/ width="([\d.]+)"/.exec(s)![1]);
const withLogo = pill("GitHub", "operational", undefined, { type: "png", data: PNG });
assert.ok(withLogo.includes(`<image href="data:image/png;base64,${PNG}"`) && withLogo.includes('fill="#fff"'));
assert.ok(pill("Doppler", "operational", undefined, { type: "svg", data: "PHN2Zz4=" }).includes('href="data:image/svg+xml;base64,PHN2Zz4="'));
assert.ok(!auto.includes("<image") && auto.includes('<text class="f" x="10"') && withLogo.includes('<text class="f" x="25"'));
assert.equal(pw(withLogo) - pw(auto), 15);
assert.ok(!/(?:href|src)="(?!data:)/.test(withLogo)); // nothing outside the file is ever asked for
// Text never runs past its box: each text is given the width it was measured at, the divider sits after the name,
// and the pill ends after the word.
for (const name of ["GitHub", "Cloudflare Workers", "WWWWWWWWWW", "東京電力", "Ünïcödé ✓"]) {
  const svg = pill(name, "maintenance", "light", { type: "png", data: PNG });
  const [n, w] = [...svg.matchAll(/<text class="f" x="([\d.]+)"[^>]* textLength="([\d.]+)"/g)].map((m) => [Number(m[1]), Number(m[2])]);
  const rule = Number(/<line class="r" x1="([\d.]+)"/.exec(svg)![1]);
  assert.ok(n[0] + n[1] < rule && rule < w[0] && w[0] + w[1] < pw(svg), name);
}
// Every bit of text is escaped, in the body and in attributes, and characters XML forbids are dropped.
const evilPill = pill(`A&B <script>alert("x")</script> 'q'\u0000\u0007\ud800`, "incident");
assert.ok(!evilPill.includes("<script") && !/\u0000|\u0007|\ud800/.test(evilPill) && evilPill.includes("A&#38;B &#60;script&#62;alert(&#34;x&#34;)&#60;/script&#62; &#39;q&#39;</text>"));
assert.ok([...evilPill.matchAll(/="([^"]*)"/g)].every((m) => !/[<>]/.test(m[1])));
// A very long name is cut at 60 letters, ending in an ellipsis, so the pill stops growing.
assert.ok(pw(pill("x".repeat(30), "unknown")) < pw(pill("x".repeat(60), "unknown")));
assert.equal(pw(pill("x".repeat(500), "unknown")), pw(pill("x".repeat(61), "unknown")));
assert.ok(pill("x".repeat(500), "unknown").includes(`>${"x".repeat(59)}…</text>`) && pill("x".repeat(60), "unknown").includes(`>${"x".repeat(60)}</text>`));

// The query string: `style=flat`, or a theme for the pill. Anything else is the plain pill, never an error.
const q = (s: string) => look(new URLSearchParams(s));
assert.deepEqual(
  ["", "style=flat", "style=flat&theme=dark", "theme=dark", "theme=light", "theme=blue", "style=pill", "style=<x>", "style=FLAT", "style=flat&style=pill"].map((s) => lookQuery(q(s))),
  ["", "?style=flat", "?style=flat", "?theme=dark", "?theme=light", "", "", "", "", "?style=flat"],
);
console.log("badge: all checks passed");
