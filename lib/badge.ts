// A small status badge for one vendor, "<name> | <state>", as an SVG for a README or a wiki page.
// Pure: the worker hands it the name and what the snapshot says, and serves the text it returns.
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

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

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
