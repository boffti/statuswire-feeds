// Run: node --experimental-strip-types lib/your-app.check.ts
// "Your app": that every vendor in it is the one meant, that a red card, a broken wire and a red app always come together,
// that a snapshot nobody can trust shows neither red nor green, that nothing a vendor wrote reaches the picture, and how
// the addresses answer (src/worker.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";
import { badgeState } from "./badge.ts";
import LOGOS from "./logos.json" with { type: "json" };
import { alarms, FLIP, glitches, HOLD, known, LAYOUT, LOOP, NAME, needs, plan, type Snapshot, yourApp } from "./your-app.ts";

type Vendors = NonNullable<Snapshot["vendors"]>;
const now = Date.now(), at = new Date(now).toISOString(), SHAPES = ["wide", "phone"] as const, THEMES = ["light", "dark"] as const;
const ids = needs("wide").flatMap((n) => n.vendors);
const ok: Vendors = Object.fromEntries(ids.map((id) => [id, { state: "ok" }]));
const down = (since: string) => ({ state: "incident", open: [{ at: since }] });
const allDown: Vendors = Object.fromEntries(ids.map((id) => [id, down(at)]));
const some: Vendors = { ...ok, bunny: down("2026-01-01"), front: down("2026-01-03"), square: down("2026-01-02"), neon: down("2025-01-01"), planetscale: down("2025-01-02") };

// The vendors, by the names they go by. An id can belong to another product than its name suggests ("gemini" is the crypto
// exchange), so a vendor that is swapped, renamed or gone stops here. All of it is ASCII, which is what the font has.
assert.equal(
  ids.map((id) => NAME.get(id)).join(", "),
  "AWS, Google Cloud, Azure, DigitalOcean, Vercel, Netlify, Render, Heroku, Cloudflare, Fastly, Akamai, Bunny, GitHub, GitLab, Bitbucket, CircleCI, " +
    "Auth0, Clerk, WorkOS, Stytch, Supabase, MongoDB, Neon, PlanetScale, Algolia, Elastic, Meilisearch, Pinecone, LaunchDarkly, Statsig, ConfigCat, Flagsmith, " +
    "OpenAI, Claude, Perplexity, Mistral, Stripe, Square, PayPal, Paddle, Intercom, Zendesk, Front, Help Scout, Cloudinary, Mux, Imgix, Uploadcare, " +
    "Resend, Mailgun, Brevo, Customer.io, Twilio, Sinch, MessageBird, Telnyx, PostHog, Mixpanel, Amplitude, Segment, Datadog, Sentry, New Relic, Honeycomb",
);
assert.deepEqual(ids.filter((id) => !Object.hasOwn(LOGOS, id)), []);
assert.equal(new Set(ids).size, 64);
for (const shape of SHAPES) {
  const list = needs(shape), { w, h, card, order, spot } = LAYOUT[shape];
  assert.ok(list.every((n) => n.vendors.length === 4));
  assert.deepEqual([...order].sort((a, b) => a - b), list.map((_, i) => i));
  // Every card is inside the picture and no two overlap.
  const spots = list.map((_, i) => spot.call(LAYOUT[shape], i));
  assert.ok(spots.every((s) => s.x >= 0 && s.y >= 0 && s.x + card.w <= w && s.y + card.h <= h));
  for (const [i, a] of spots.entries()) for (const b of spots.slice(i + 1)) assert.ok(Math.abs(a.x - b.x) >= card.w || Math.abs(a.y - b.y) >= card.h);
}

// What the drawing says at a moment of its loop, read back from the text of the SVG.
const showing = (start: number, t: number) => [t, t - LOOP].some((x) => x >= start + FLIP / 2 && x < start + HOLD);
const reds = (svg: string, group: RegExp, t: number) => [...svg.matchAll(group)].filter(([, delay]) => showing(Number(delay), t)).length;
const CARDS = /<g class="s f bad[^"]*" style="animation-delay:([-\d.]+)s"/g, WIRES = /<g class="s w[^"]*" style="animation-delay:([-\d.]+)s"><path class="bad"/g;
function appIsRed(svg: string, t: number): boolean {
  const steps = [.../@keyframes b\{((?:[^{}]*\{[^{}]*\})*)\}/.exec(svg)?.[1].matchAll(/([\d.]+)%\{opacity:([01])\}/g) ?? []];
  return steps.filter(([, p]) => (Number(p) / 100) * LOOP <= t).at(-1)?.[2] === "1";
}
const draw = (vendors: Vendors | undefined, shape: (typeof SHAPES)[number] = "wide") => yourApp(shape, "dark", vendors).join("");
for (const shape of SHAPES) {
  for (const vendors of [some, allDown, { ...ok, elastic: down(at), openai: down(at) }]) {
    const svg = draw(vendors, shape);
    let red = 0;
    // Off the round numbers, so no moment falls on the edge of a flip.
    for (let t = 0.013; t < LOOP; t += 0.25) {
      const cards = reds(svg, CARDS, t);
      assert.equal(reds(svg, WIRES, t), cards);
      assert.equal(appIsRed(svg, t), cards > 0, `${shape} at ${t}s: ${cards} red cards`);
      if (cards) red++;
    }
    assert.ok(red > 0 && (vendors === allDown || red < 256));
    // The still picture has the first card of each need, and a red app only if one of those is red.
    assert.equal((svg.match(/class="s f(?: bad)? one"/g) ?? []).length, needs(shape).length);
    assert.equal(svg.includes('class="b on"'), svg.includes('class="s f bad one"'));
  }
  // No incident: nothing red but the rule for it, nothing that moves the app, a pulse on every wire.
  const calm = draw(ok, shape), n = needs(shape).length * 4;
  assert.deepEqual([(calm.match(/class="p/g) ?? []).length, /class="(b|g|s f bad|bad)/.test(calm), /@keyframes [abg]\{/.test(calm)], [n, false, false]);
  // All 64 down: every card red, no pulse.
  assert.deepEqual([(draw(allDown, shape).match(CARDS) ?? []).length, draw(allDown, shape).includes('class="p')], [n, false]);
  // Nothing known: neither red nor green, and it says so.
  const grey = draw(undefined, shape);
  assert.deepEqual([(grey.match(/<path class="dim"/g) ?? []).length, /<path class="(ok|p|bad)|class="(b|g|s f bad)/.test(grey), grey.includes("not known"), calm.includes("not known")], [n, false, true, false]);
}
assert.match(draw(some), /@media\(prefers-reduced-motion:reduce\)\{\.s,\.a,\.b,\.g\{animation:none\}\.s,\.p\{display:none\}\.one\{display:inline\}/);

// The two newest incidents are on show first, the others are not, and one more waits its turn in the same need.
assert.deepEqual(plan("wide", some).filter((c) => c.first && c.state === "incident").map((c) => c.id), ["square", "front"]);
assert.deepEqual(plan("wide", { ...ok, aws: down("2020-01-01"), square: down(at), front: down(at) }).filter((c) => c.need === 0).map((c) => c.id), ["gcp", "azure", "digitalocean", "aws"]);
// Red is exactly what the badge calls an incident; a vendor whose last read failed, or with no entry, has a grey wire.
for (const e of [{ state: "ok" }, { state: "incident" }, { state: "maintenance" }, { state: "incident", unread: "x" }, { state: "odd" }, {}]) {
  const svg = draw({ ...ok, github: e });
  assert.deepEqual([(svg.match(CARDS) ?? []).length === 1, svg.includes('<path class="dim"')], [badgeState(e) === "incident", badgeState(e) === "unknown"]);
}

// A name with markup in it is written out as text.
NAME.set("github", `<b>&"`);
assert.ok(draw(ok).includes(">&#60;b&#62;&#38;&#34;</text>") && !draw(ok).includes("<b>"));
NAME.set("github", "GitHub");

// Flashing stays under WCAG 2.3.1's limits at the worst, every vendor down: at most two glitches start in any second, and the
// whole box is smaller than a quarter of 341 by 256 pixels, the size below which it sets no limit.
for (const shape of SHAPES) {
  const { box } = LAYOUT[shape];
  assert.ok(box.w * box.h < (341 * 256) / 4);
  for (const v of [some, allDown]) {
    const starts = glitches(plan(shape, v)).map(([x]) => x), loop = [...starts, starts[0] + LOOP];
    assert.ok(loop.slice(1).every((x, i) => x - loop[i] >= 0.69));
  }
}
assert.deepEqual(alarms(plan("wide", ok)), []);

// Six minutes old is still now; eleven, no time, or no file is not.
const say = (vendors: Vendors, minutes = 0) => ({ at: new Date(now - minutes * 60_000).toISOString(), vendors });
assert.deepEqual([say(ok), say(ok, 6), say(ok, 11), { vendors: ok }, { at }, { at: "soon", vendors: ok }, undefined].map((s) => !!known(s, now)), [true, true, false, false, false, false, false]);

// The addresses.
const bucket = (body?: string) => ({ get: async () => (body === undefined ? null : { text: async () => body }) });
const FILES = { fetch: async (u: URL) => new Response(readFileSync(new URL(`../logos${u.pathname}`, import.meta.url))) };
const ask = (path: string, files: unknown, init: RequestInit = {}, logos: unknown = FILES) => worker.fetch(new Request(`https://feeds.example${path}`, init) as never, { FILES: files, LOGOS: logos } as never, { waitUntil() {}, passThroughOnException() {} } as never);
const path = (shape: string, theme: string) => `/v1/your-app${shape === "phone" ? "-phone" : ""}${theme === "dark" ? "-dark" : ""}.svg`;
const evil = "<script>alert(1)</script>";
const live = bucket(JSON.stringify(say({ ...some, github: { ...down(evil), title: evil, unread: undefined } as never, [evil]: down(evil) })));
const seen = new Set<string>();
for (const shape of SHAPES) for (const theme of THEMES) {
  const res = await ask(path(shape, theme), live), body = await res.text(), { w, h } = LAYOUT[shape];
  assert.equal(res.status, 200);
  assert.deepEqual(["content-type", "cache-control", "access-control-allow-origin", "x-content-type-options", "content-security-policy"].map((k) => res.headers.get(k)), ["image/svg+xml; charset=utf-8", "public, max-age=60", "*", "nosniff", "default-src 'none'; font-src data:; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'"]);
  assert.ok(body.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"`) && body.endsWith("</svg>") && !/script|alert\(/.test(body));
  // Well-formed: every tag is closed by its own, in order, and every & and < is part of the markup.
  const open: string[] = [];
  for (const [, close, tag, self] of body.replace(/<style[^>]*>[^<&]*<\/style>/g, "").matchAll(/<(\/?)([a-zA-Z]+)(?:\s[\w:-]+="[^"<&]*")*\s*(\/?)>|[<&](?!#\d+;)/g)) {
    assert.ok(tag, "a stray < or &");
    if (close) assert.equal(open.pop(), tag);
    else if (!self) open.push(tag);
  }
  assert.deepEqual(open, []);
  // Everything it shows travels inside it, each logo once, and it asks for nothing outside itself.
  const used = [...body.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]), images = [...body.matchAll(/<image id="([^"]+)" [^>]*href="data:image\/webp;base64,/g)].map((m) => m[1]);
  assert.deepEqual([...used].sort(), [...images].sort());
  assert.equal(images.length, needs(shape).length * 4);
  assert.ok(!/(?:href="|url\()(?!#|data:)/.test(body));
  seen.add(body);
}
assert.equal(seen.size, 4);
for (const shape of SHAPES) {
  const size = (await (await ask(path(shape, "dark"), bucket(JSON.stringify(say(allDown))))).arrayBuffer()).byteLength;
  assert.ok(size < 250_000, `${shape} is ${size} bytes with everything down`);
}
// The same picture is not sent twice; a different one is.
const tag = (await ask("/v1/your-app.svg", live)).headers.get("etag")!;
const same = await ask("/v1/your-app.svg", live, { headers: { "if-none-match": tag } });
assert.deepEqual([same.status, same.headers.get("etag"), same.headers.get("cache-control"), await same.text()], [304, tag, "public, max-age=60", ""]);
for (const [p, files] of [["/v1/your-app.svg", bucket(JSON.stringify(say(ok)))], ["/v1/your-app-dark.svg", live], ["/v1/your-app-phone.svg", live]] as const) assert.equal((await ask(p, files, { headers: { "if-none-match": tag } })).status, 200);
assert.equal((await ask("/v1/your-app.svg", live, { method: "HEAD" })).status, 200);
assert.equal((await ask("/v1/your-app.svg", live, { method: "POST" })).status, 405);
// Nothing published, or nothing for more than 10 minutes: the grey picture, sent as a good answer so GitHub shows it, kept
// a minute at most, and never "the same" as a good one, in either direction.
for (const files of [bucket(), bucket(JSON.stringify(say(allDown, 11)))]) {
  const res = await ask("/v1/your-app.svg", files, { headers: { "if-none-match": tag } }), body = await res.text();
  assert.deepEqual([res.status, res.headers.get("cache-control"), res.headers.get("content-type")], [200, "public, max-age=60", "image/svg+xml; charset=utf-8"]);
  const grey = res.headers.get("etag")!;
  assert.ok(grey && grey !== tag);
  for (const good of [live, bucket(JSON.stringify(say(ok)))]) assert.equal((await ask("/v1/your-app.svg", good, { headers: { "if-none-match": grey } })).status, 200);
  assert.ok(body.includes("not known") && !/class="(ok|p|bad|b|g|s f bad)/.test(body));
}
// No file of logos: no picture.
for (const none of [null, { fetch: async () => new Response(null, { status: 404 }) }, { fetch: async () => { throw new Error("down"); } }]) {
  const res = await ask("/v1/your-app.svg", live, {}, none);
  assert.deepEqual([res.status, res.headers.get("cache-control")], [503, "no-store"]);
}
// A query goes to the plain address, so it cannot make new cache entries. Other names are not pictures.
const moved = await ask("/v1/your-app-dark.svg?x=1", live);
assert.deepEqual([moved.status, moved.headers.get("location")], [308, "/v1/your-app-dark.svg"]);
for (const p of ["/v1/your-app-dark-phone.svg", "/v1/your-app-light.svg", "/v1/logos.svg"]) assert.equal((await ask(p, live)).status, 404);
console.log("your app: all checks passed");
