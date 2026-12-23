// "Your app" (/v1/your-app.svg): a moving picture of an app wired to the services it might use. One card for each need,
// flipping through four vendors. A vendor with an open incident is a red card on a broken wire, and the app shakes when it
// lands and stays red while it shows. Pure: the worker hands it the snapshot and puts the logos and the font between the
// two strings it returns (logos/your-app/, made by scripts/your-app.ts). CSS moves it and nothing in it runs, so it plays
// inside an <img>.
import { badgeState, escape, type BadgeState } from "./badge.ts";
import { POPULAR } from "./feeds.ts";

export type Shape = "wide" | "phone";
export type Theme = "light" | "dark";
export type Snapshot = { at?: string; vendors?: Record<string, { state?: string; unread?: string; open?: { at?: string }[] }> };

// The first half of a shape's list sends to the app and the second half is sent to. The phone has no room for four of them.
const NEEDS: [need: string, vendors: string, only?: "wide"][] = [
  ["Cloud", "aws gcp azure digitalocean"], ["Hosting", "vercel netlify render heroku"], ["Network", "cloudflare fastly akamai bunny"], ["Code", "github gitlab bitbucket circleci"],
  ["Sign-in", "auth0 clerk workos stytch"], ["Database", "supabase mongodb neon planetscale"], ["Search", "algolia elastic meilisearch pinecone", "wide"], ["Feature flags", "launchdarkly statsig configcat flagsmith", "wide"],
  ["AI", "openai anthropic perplexity mistral"], ["Payments", "stripe square paypal paddle"], ["Support", "intercom zendesk front helpscout"], ["Images and video", "cloudinary mux imgix uploadcare", "wide"],
  ["Email", "resend mailgun brevo customerio"], ["Text messages", "twilio sinch messagebird telnyx", "wide"], ["Analytics", "posthog mixpanel amplitude segment"], ["Monitoring", "datadog sentry newrelic honeycomb"],
];
export const needs = (shape: Shape) => NEEDS.filter(([, , only]) => !only || only === shape).map(([need, vendors]) => ({ need, vendors: vendors.split(" ") }));
export const NAME = new Map(POPULAR.map((v) => [v.id, v.name]));

type Spot = { x: number; y: number; wire: string };
// `order`: the cards flip one at a time, in this order. `logo`, `text`, `lines`: where a card's parts sit inside it.
type Layout = {
  w: number; h: number; box: { x: number; y: number; w: number; h: number; size: number };
  card: { w: number; h: number; logo: number; pad: number; text: number; lines: [number, number]; sizes: [number, number] };
  order: number[]; spot: (i: number) => Spot;
};
export const LAYOUT: Record<Shape, Layout> = {
  // Four cards on each side of the app: top, left, right, bottom.
  wide: {
    w: 838, h: 544, box: { x: 334, y: 230, w: 170, h: 84, size: 24 },
    card: { w: 184, h: 62, logo: 38, pad: 12, text: 61, lines: [29, 47], sizes: [17.5, 13.5] },
    order: [1, 10, 6, 13, 3, 8, 5, 14, 0, 11, 4, 15, 2, 9, 7, 12],
    spot(i) {
      const { box, card } = this, k = i % 4, side = i >> 2;
      if (side === 0 || side === 3) {
        const x = 26 + k * 201, y = side ? 458 : 24, s = side ? -1 : 1;
        const from = [k === 0 ? x + card.w - 12 : k === 3 ? x + 12 : x + card.w / 2, side ? y : y + card.h], to = [box.x + 34 + k * 34, side ? box.y + box.h : box.y];
        return { x, y, wire: `M${from}C${from[0]} ${from[1] + s * 62} ${to[0]} ${to[1] - s * 88} ${to}` };
      }
      const x = side === 1 ? 26 : 628, y = 126 + k * 76, s = side === 1 ? 1 : -1;
      const from = [side === 1 ? x + card.w : x, y + card.h / 2], to = [side === 1 ? box.x : box.x + box.w, box.y + 15 + k * 18];
      return { x, y, wire: `M${from}C${from[0] + s * 62} ${from[1]} ${to[0] - s * 62} ${to[1]} ${to}` };
    },
  },
  // Two columns, three rows above the app and three below. The wires run down the gap between the columns, the nearest
  // row's on the outside, so none cross. GitHub gives a README 294 pixels on a 360-pixel phone: names are 13 pixels there.
  phone: {
    w: 360, h: 520, box: { x: 105, y: 228, w: 150, h: 64, size: 22 },
    card: { w: 154, h: 52, logo: 32, pad: 8, text: 48, lines: [23.5, 41], sizes: [16, 13] },
    order: [1, 6, 9, 4, 11, 2, 7, 0, 10, 5, 8, 3],
    spot(i) {
      const { w, h, box, card } = this, right = i % 2, row = i >> 1, below = row > 2, near = below ? row - 3 : 2 - row;
      const x = right ? w - 6 - card.w : 6, y = below ? 340 + (row - 3) * 60 : 8 + row * 60;
      // Drawn for a card above and to the left, then mirrored.
      const X = (n: number) => (right ? w - n : n), Y = (n: number) => (below ? h - n : n);
      const cy = 8 + (2 - near) * 60 + card.h / 2, lane = [166, 171, 176][near], end = [128, 146, 164][near];
      const p = (...n: number[]) => n.map((v, j) => (j % 2 ? Y(v) : X(v))).join(" ");
      return { x, y, wire: `M${p(6 + card.w, cy)}C${p(lane, cy, lane, cy, lane, cy + 14)}L${p(lane, 180)}C${p(lane, 208, end, 200, end, box.y)}` };
    },
  },
};

// Seconds: how long a card shows, how long a flip takes, and the whole loop.
export const HOLD = 16, FLIP = 0.32, LOOP = HOLD * 4;

// The reader publishes at least every 5 minutes (BEAT in lib/reader.ts). Older than this and it has stopped, so what the
// file says is no longer now.
const OLD_MS = 10 * 60_000;
export const known = (s: Snapshot | undefined, now: number) => (s?.vendors && now - Date.parse(s.at ?? "") < OLD_MS ? s.vendors : undefined);

export type Card = { id: string; need: number; start: number; first: boolean; state: BadgeState };
// Which card shows when: from `start` for HOLD seconds, again every LOOP. The two newest incidents are on show first; any
// other waits its turn. Each state is the badge's own (`badgeState`), so the two never disagree about a vendor.
export function plan(shape: Shape, vendors: Snapshot["vendors"]): Card[] {
  const list = needs(shape), { order } = LAYOUT[shape];
  const entry = (id: string) => (vendors && Object.hasOwn(vendors, id) ? vendors[id] : undefined);
  const state = new Map(list.flatMap((n) => n.vendors).map((id) => [id, badgeState(entry(id))]));
  const since = (id: string) => String(entry(id)?.open?.[0]?.at ?? "");
  const newest = [...state.keys()].filter((id) => state.get(id) === "incident").sort((a, b) => (since(a) < since(b) ? 1 : since(a) > since(b) ? -1 : 0)).slice(0, 2);
  return list.flatMap(({ vendors: ids }, need) => {
    const lead = ids.findIndex((id) => newest.includes(id)), from = lead >= 0 ? lead : state.get(ids[0]) === "incident" ? 1 : 0;
    const start = ((order.indexOf(need) + 1) * HOLD) / list.length - HOLD;
    return ids.map((_, k) => ids[(from + k) % ids.length]).map((id, k) => ({ id, need, start: start + k * HOLD, first: k === 0, state: state.get(id)! }));
  });
}

// When a red card is on show, as [from, to] in the loop: a card counts from the middle of its flip in.
export function alarms(cards: Card[]): [number, number][] {
  const out: [number, number][] = [];
  const spans = cards.filter((c) => c.state === "incident").map((c) => [c.start + FLIP / 2, c.start + HOLD]);
  for (const [a, b] of spans.flatMap(([a, b]) => (a < 0 ? [[0, b], [a + LOOP, LOOP]] : [[a, b]])).sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

// When the app glitches, and how hard: fully as a red card lands, then lightly every few seconds while one is on show.
// Never two starts within 0.7 seconds, so at most two in a second. Within one, the shaking letters pass over a pixel more
// than three times, but over about 3,000 square pixels at most (measured in Chrome with every vendor down): WCAG 2.3.1
// counts only flashes over 21,824.
export function glitches(cards: Card[]): [at: number, force: number][] {
  const red = alarms(cards), hot = (x: number) => red.some(([a, b]) => x >= a && x < b);
  const hits = cards.filter((c) => c.state === "incident").map((c) => (c.start + FLIP / 2 + LOOP) % LOOP);
  const out = hits.map((x): [number, number] => [x, 1]);
  for (let x = 0.8; x < LOOP - 1.2; x += 2.6) if (hot(x) && hot(x + 0.5) && !hits.some((h) => x > h - 0.7 && x < h + 1.3)) out.push([x, 0.45]);
  return out.sort((a, b) => a[0] - b[0]);
}
const SHAKE = [[0, 0], [-7, 2], [6, -2], [-5, -1], [4, 2], [-2, 0], [0, 0]];

const THEME = {
  dark: { page: "#141414", card: "#1b1b1b", line: "#2e2e2e", text: "#ededed", quiet: "#8f8f8f", red: "#e5484d", green: "#34c77b", redcard: "#2b1719" },
  light: { page: "#ffffff", card: "#fafafa", line: "#e0e0e0", text: "#171717", quiet: "#6f6f6f", red: "#d92d33", green: "#1f9d5c", redcard: "#fdf0f0" },
};
const pc = (s: number) => `${+((s / LOOP) * 100).toFixed(3)}%`;

// What comes before and after the logos and the font. With nothing known (`vendors` undefined) every wire is grey, nothing
// travels along them and the app is calm, so it can be read neither as an incident nor as "all fine". The only words are
// the fixed ones here and names from the catalogue.
export function yourApp(shape: Shape, theme: Theme, vendors: Snapshot["vendors"]): [before: string, after: string] {
  const { w, h, box, card, spot } = LAYOUT[shape], c = THEME[theme], list = needs(shape), cards = plan(shape, vendors);
  let wires = "", faces = "", at = -1;
  for (const { id, need, start, first, state } of cards) {
    const { x, y, wire } = spot.call(LAYOUT[shape], need), when = `${first ? " one" : ""}" style="animation-delay:${+start.toFixed(2)}s"`;
    const kind = state === "incident" ? "bad" : state === "unknown" ? "dim" : "ok"; // maintenance is not an incident
    wires += `<g class="s w${when}><path class="${kind}" d="${wire}"/>${kind === "ok" ? `<path class="p${need < list.length / 2 ? "" : " o"}" pathLength="100" d="${wire}" style="animation-delay:${(-need * 0.7).toFixed(1)}s"/>` : ""}</g>`;
    if (need !== at) faces += `${at < 0 ? "" : "</g>"}<g transform="translate(${x} ${y})">`;
    at = need;
    faces += `<g class="s f${kind === "bad" ? " bad" : ""}${when}><rect class="c" width="${card.w}" height="${card.h}" rx="10"/><use href="#l-${id}" x="${card.pad}" y="${(card.h - card.logo) / 2}"/><text class="n" x="${card.text}" y="${card.lines[0]}">${escape(NAME.get(id) ?? id)}</text><text class="k" x="${card.text}" y="${card.lines[1]}">${list[need].need}</text></g>`;
  }

  const red = alarms(cards), rect = `x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="10"`;
  const word = (attrs: string) => `<text class="t" x="${box.x + box.w / 2}" y="${box.y + box.h / 2 + box.size / 3}" ${attrs}>Your app</text>`;
  let moves = "", alarm = "", ghosts = "";
  if (red.length) {
    let a = "", g = "";
    for (const [x, force] of glitches(cards)) {
      const step = force === 1 ? 0.09 : 0.065, end = x + SHAKE.length * step;
      SHAKE.forEach(([dx, dy], k) => (a += `${pc(x + k * step)}{transform:translate(${+(dx * force).toFixed(1)}px,${+(dy * force).toFixed(1)}px)}`));
      g += `${pc(x)}{opacity:0}${pc(x + 0.02)},${pc(end - 0.1)}{opacity:.9}${pc(end)}{opacity:0}`;
    }
    const b = red.map(([from, to]) => `${pc(from)}{opacity:1}${to < LOOP ? `${pc(to)}{opacity:0}` : ""}`).join("");
    moves =
      `.a{animation:a ${LOOP}s linear infinite}.b{animation:b ${LOOP}s step-end infinite}.g{animation:g ${LOOP}s linear infinite}` +
      `@keyframes a{0%,to{transform:none}${a}}@keyframes b{0%{opacity:0}${b}}@keyframes g{0%,to{opacity:0}${g}}`;
    alarm = `<rect class="b${cards.some((d) => d.first && d.state === "incident") ? " on" : ""}" ${rect} fill="${c.redcard}" stroke="${c.red}" stroke-width="2"/>`;
    ghosts = `<g class="g">${word(`fill="${c.red}" transform="translate(-4 1)"`)}${word(`fill="#2bb8d6" transform="translate(4 -1)"`)}</g>`;
  }

  const label = `Your app, wired to services it might use. ${vendors ? "Those with an incident open now are red." : "Their status is not known right now."}`;
  // Asked for less motion: a still picture of the first card of each need.
  const style =
    `.s{animation:${LOOP}s infinite both}.f{transform-box:fill-box;transform-origin:center;animation-name:f}.w{animation-name:w}` +
    `@keyframes f{0%{transform:scaleY(0);animation-timing-function:ease-out}${pc(FLIP)}{transform:scaleY(1)}${pc(HOLD - FLIP)}{transform:scaleY(1);animation-timing-function:ease-in}${pc(HOLD)},to{transform:scaleY(0)}}` +
    `@keyframes w{0%{opacity:0}${pc(FLIP)},${pc(HOLD - FLIP)}{opacity:1}${pc(HOLD)},to{opacity:0}}` +
    `.ok{stroke:${c.green};stroke-width:2;opacity:.45}.dim{stroke:${c.quiet};stroke-width:2;opacity:.45}path.bad{stroke:${c.red};stroke-width:3.5;stroke-dasharray:7 7}` +
    `.p{stroke:${c.green};stroke-width:3;stroke-linecap:round;stroke-dasharray:7 113;stroke-dashoffset:7;animation:p 3.6s linear infinite}.o{animation-name:o}` +
    `@keyframes p{0%{stroke-dashoffset:7}70%,to{stroke-dashoffset:-100}}@keyframes o{0%{stroke-dashoffset:-100}70%,to{stroke-dashoffset:7}}` +
    `.c{fill:${c.card};stroke:${c.line}}.bad .c{fill:${c.redcard};stroke:${c.red};stroke-width:2}` +
    `text{font-family:Geist,-apple-system,"Segoe UI",Helvetica,Arial,sans-serif}.n,.t{font-weight:500}.n{font-size:${card.sizes[0]}px;fill:${c.text}}.k{font-size:${card.sizes[1]}px;fill:${c.quiet}}.bad .k{fill:${c.red}}.t{font-size:${box.size}px;text-anchor:middle}` +
    moves +
    `@media(prefers-reduced-motion:reduce){.s,.a,.b,.g{animation:none}.s,.p{display:none}.one{display:inline}.b,.g{opacity:0}.on{opacity:1}}`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" fill="none" role="img" aria-label="${label}"><title>${label}</title><style>${style}</style>`,
    `<rect x=".5" y=".5" width="${w - 1}" height="${h - 1}" fill="${c.page}" stroke="${c.line}"/>${wires}` +
      `<g class="a"><rect ${rect} fill="${c.card}" stroke="${c.quiet}"/>${alarm}${ghosts}${word(`fill="${c.text}"`)}</g>${faces}</g></svg>`,
  ];
}
