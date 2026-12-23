// A small status badge for one vendor, as an SVG for a README or a wiki page. Two looks: the pill (the default, at the
// end of this file) and the flat "<name> | <state>" tag below (`?style=flat`), which stays exactly as it was.
// Pure: the worker hands it the name, what the snapshot says and the logo, and serves the text it returns.
export type BadgeState = "operational" | "incident" | "maintenance" | "unknown";

// The wall's own colours for the same meanings: green fine, red incident, blue maintenance, grey unknown.
// The snapshot has no "degraded" state, so there is no amber here.
const COLOUR: Record<BadgeState, string> = { operational: "#4cc38a", incident: "#e5484d", maintenance: "#5b8def", unknown: "#8b8b8b" };

// What the snapshot's entry for a vendor (current.json `vendors[id]`) means for the badge. No entry, or a last read
// that failed, is "unknown": the badge never guesses.
export function badgeState(entry?: { state?: string; unread?: string }): BadgeState {
  if (!entry || entry.unread) return "unknown";
  return entry.state === "ok" ? "operational" : entry.state === "incident" || entry.state === "maintenance" ? entry.state : "unknown";
}

export const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// About how wide 11px Verdana draws the text. `textLength` then makes the drawn text exactly that wide, so a
// viewer with another font still fits it in the box.
// ponytail: a rough per-letter width, not measured from the font; very wide names look a little squeezed.
const width = (s: string) => Math.round([...s].reduce((w, c) => w + (/[iljI.,:;'|!]/.test(c) ? 3.5 : /[mwMW]/.test(c) ? 10 : /[A-Z0-9]/.test(c) ? 7.5 : 6.5), 0));

export function badge(name: string, state: BadgeState): string {
  const label = name.slice(0, 60);
  const lw = width(label) + 12;
  const sw = width(state) + 12;
  const w = lw + sw;
  const text = (x: number, t: string, tw: number, fill = "#fff") =>
    `<text x="${x}" y="14" fill="${fill}" textLength="${tw}" lengthAdjust="spacingAndGlyphs">${escape(t)}</text>`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${escape(`${label}: ${state}`)}">` +
    `<title>${escape(`${label}: ${state}`)}</title>` +
    `<rect width="${w}" height="20" rx="3" fill="#19191b"/>` +
    `<rect x="${lw}" width="${sw}" height="20" rx="3" fill="${COLOUR[state]}"/>` +
    `<rect x="${lw}" width="4" height="20" fill="${COLOUR[state]}"/>` +
    `<g font-family="Verdana,DejaVu Sans,Geneva,sans-serif" font-size="11">` +
    text(6, label, lw - 12) +
    // White on the light green is hard to read, so that one state gets the wall's dark text.
    text(lw + 6, state, sw - 12, state === "operational" ? "#141415" : "#fff") +
    `</g></svg>`
  );
}

// ---- The pill: the default badge ----
// A neutral rounded pill: the vendor's logo on a white chip, its name, a thin divider, a coloured dot and one word.
// Only the dot has colour. It follows the viewer's light or dark setting unless a theme is pinned.

// How the caller asked for it: `?style=flat` is the badge above; `?theme=light|dark` pins the pill's theme.
export type Look = { style: "pill" | "flat"; theme?: "light" | "dark" };
// Anything else in the query is ignored, so any `style` other than "flat" is the pill and any other `theme` is automatic.
export function look(query: URLSearchParams): Look {
  if (query.get("style") === "flat") return { style: "flat" };
  const theme = query.get("theme");
  return theme === "light" || theme === "dark" ? { style: "pill", theme } : { style: "pill" };
}
// The one query string that asks for a look, so every way of asking for it shares one cache entry.
export const lookQuery = (l: Look) => (l.style === "flat" ? "?style=flat" : l.theme ? `?theme=${l.theme}` : "");

// The logo, its bytes already in base64 (see `base64`). The worker reads a small copy from the deployed files: an
// SVG shown through <img> cannot load anything outside itself, so the logo travels inside it.
export type Logo = { type: "png" | "svg"; data: string };
export function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Helvetica / Arial advance widths per 1000 em (AFM). SF Pro, Segoe UI and Liberation Sans sit close to these.
const REG: Record<string, number> = {};
const BOLD: Record<string, number> = {};
const set = (t: Record<string, number>, s: string, w: number) => [...s].forEach((c) => (t[c] = w));
set(REG, " !,./:;I[\\]fijlt", 278); set(REG, "ijl", 222); set(REG, "0123456789abdeghnopqu_$#?", 556); set(REG, "cksvxyz", 500);
set(REG, "r()-`", 333); set(REG, "m", 833); set(REG, "ABEKPSVXY", 667); set(REG, "CDHNRUw", 722); set(REG, "FTZ", 611);
set(REG, "GOQ", 778); set(REG, "J", 500); set(REG, "L", 556); set(REG, "M", 833); set(REG, "W", 944); set(REG, "%", 889);
set(REG, "&", 667); set(REG, "'", 191); set(REG, "·", 278); set(REG, "–", 556); set(REG, "…", 1000); set(REG, "+=<>~", 584);
set(BOLD, " ,./I\\fjilt", 278); set(BOLD, "ft", 333); set(BOLD, " ", 278); set(BOLD, "!:;[]()-`", 333); set(BOLD, "0123456789aceksx_$#", 556);
set(BOLD, "bdghnopqu?", 611); set(BOLD, "r", 389); set(BOLD, "vy", 556); set(BOLD, "z", 500); set(BOLD, "m", 889); set(BOLD, "w", 778);
set(BOLD, "ABCDHKNRU&", 722); set(BOLD, "EPSVXY", 667); set(BOLD, "FTZL", 611); set(BOLD, "GOQ", 778); set(BOLD, "J", 556); set(BOLD, "M", 833);
set(BOLD, "W", 944); set(BOLD, "%", 889); set(BOLD, "'", 238); set(BOLD, "·", 278); set(BOLD, "–", 556); set(BOLD, "…", 1000);
// SF Pro Text draws a little wider than Helvetica at small sizes; these factors were checked against Chrome on macOS.
const FACTOR: Record<number, number> = { 500: 1.08, 600: 1.04 };
// A letter not in the table counts a full em, so a name in another script gets room to spare rather than too little.
// `textLength` then makes the drawn text exactly this wide, so a viewer with another font still fits it in the pill.
// ponytail: one table for every font; a font much wider or narrower than Helvetica is squeezed or stretched to fit.
const measure = (s: string, size: number, weight: 500 | 600) =>
  ([...s].reduce((w, c) => w + ((weight === 600 ? BOLD : REG)[c] ?? 1000), 0) / 1000) * size * FACTOR[weight];
const r1 = (n: number) => Math.round(n * 10) / 10;

// The wall's own tokens. Maintenance keeps the flat badge's blue and unknown a neutral grey, in both themes.
const THEME = {
  light: { surface: "#ffffff", border: "rgba(23,23,23,0.14)", fg: "#171717", rule: "rgba(23,23,23,0.12)", edge: "rgba(23,23,23,0.10)", operational: "#16a34a", incident: "#dc2626", maintenance: "#5b8def", unknown: "#8b8b8b" },
  dark: { surface: "#19191b", border: "rgba(237,237,237,0.14)", fg: "#ededed", rule: "rgba(237,237,237,0.12)", edge: "rgba(237,237,237,0.14)", operational: "#4cc38a", incident: "#e5484d", maintenance: "#5b8def", unknown: "#8b8b8b" },
};
const WORD: Record<BadgeState, string> = { operational: "Operational", incident: "Incident", maintenance: "Maintenance", unknown: "Unknown" };
const FONT = `-apple-system,BlinkMacSystemFont,'Segoe UI','Helvetica Neue',Helvetica,Arial,'Liberation Sans',sans-serif`;

// One <style> block. With no theme pinned it carries both, switched by prefers-color-scheme inside the SVG.
function style(theme: "light" | "dark" | undefined, state: BadgeState): string {
  const rules = (t: (typeof THEME)["light"]) => `.s{fill:${t.surface};stroke:${t.border}}.f{fill:${t.fg}}.r{stroke:${t.rule}}.e{stroke:${t.edge}}.c{fill:${t[state]}}`;
  const body = theme ? rules(THEME[theme]) : rules(THEME.light) + `@media (prefers-color-scheme:dark){${rules(THEME.dark)}}`;
  // The incident ring moves; people who ask for less motion get the still dot only.
  const motion = state === "incident" ? `@media (prefers-reduced-motion:reduce){.p{display:none}}` : "";
  return `<style>${body}${motion}text{font-family:${FONT}}</style>`;
}

// Characters XML does not allow at all (most control characters, lone surrogates) are dropped, so no name can break the file.
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "");

export function pill(name: string, state: BadgeState, theme?: "light" | "dark", logo?: Logo): string {
  // A very long name is cut at 60 letters, and says so.
  const letters = [...clean(name)];
  const label = letters.length > 60 ? letters.slice(0, 59).join("") + "…" : letters.join("");
  const word = WORD[state];
  const H = 24, size = 12;
  const nameX = logo ? 25 : 10;
  const nameW = r1(measure(label, size, 600)), wordW = r1(measure(word, size, 500));
  const ruleX = r1(nameX + nameW + 8);
  const dotX = r1(ruleX + 12), wordX = r1(dotX + 8);
  const W = Math.ceil(wordX + wordW + 10);
  const text = (x: number, t: string, tw: number, weight: number) =>
    `<text class="f" x="${x}" y="16" font-size="${size}" font-weight="${weight}" textLength="${tw}" lengthAdjust="spacingAndGlyphs">${escape(t)}</text>`;
  // The logo sits on a white chip, as on the wall, so a dark mark on the dark pill still shows. A hairline edges the chip.
  const mark = logo
    ? `<clipPath id="l"><rect x="7" y="6" width="12" height="12" rx="3"/></clipPath><rect x="6" y="5" width="14" height="14" rx="4" fill="#fff"/>` +
      `<image href="data:image/${logo.type === "svg" ? "svg+xml" : "png"};base64,${logo.data}" x="7" y="6" width="12" height="12" clip-path="url(#l)"/>` +
      `<rect class="e" x="6.25" y="5.25" width="13.5" height="13.5" rx="4" fill="none" stroke-width="0.5"/>`
    : "";
  // During an incident a ring grows out of the dot and fades, like the wall's own signal.
  const ring =
    state === "incident"
      ? `<circle class="c p" cx="${dotX}" cy="12" r="3" opacity="0"><animate attributeName="r" values="3;7.8" dur="2s" repeatCount="indefinite"/>` +
        `<animate attributeName="opacity" values="0.55;0" dur="2s" repeatCount="indefinite"/></circle>`
      : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escape(`${label}: ${word}`)}">` +
    `<title>${escape(`${label}: ${word}`)}</title>` +
    style(theme, state) +
    `<rect class="s" x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="${(H - 1) / 2}"/>` +
    mark +
    text(nameX, label, nameW, 600) +
    `<line class="r" x1="${ruleX}" y1="6" x2="${ruleX}" y2="18"/>` +
    ring +
    `<circle class="c" cx="${dotX}" cy="12" r="3"/>` +
    text(wordX, word, wordW, 500) +
    `</svg>`
  );
}
