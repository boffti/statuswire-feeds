// Vendor profiles (HIG-421): what each catalogue vendor says it does, who for, and which providers it names, read from
// its own public pages. Every value is a quote cut from a page that was read, with that page's address and the day it
// was read; anything the pages do not say is marked unknown, with why. Nothing here fetches; scripts/profiles.ts reads.
// The text a quote must come from is `pageText`: the page's description tags, JSON-LD category and visible text.

export type Source = {
  url: string; // the address read, after redirects
  read: string; // YYYY-MM-DD this exact text was first read; a later run that finds the same text leaves it
  sha256: string; // of pageText, so a re-run can tell whether the page changed
  via?: string; // the vendor's own page that linked or redirected here (coda.io links its list on its parent's site)
  how: "home" | "link" | "sitemap" | "llms" | "manual"; // manual: a maintainer put the address in profiles/sources.json
};
export const REASONS = ["not-published", "robots", "challenge", "refused", "error", "js-only", "pdf", "unparsed", "no-domain"] as const;
export type Unknown = { unknown: (typeof REASONS)[number]; tried: string[] };
export type Fact = { value: string; quote: string; source: number };
export type Provider = {
  name: string; // as the page writes it
  catalog?: string; // the catalogue id, when the name starts with a catalogue vendor's name
  purpose?: string; // the row's own words
  location?: string;
  from: "list" | "prose"; // a row of a subprocessor list, or a sentence about hosting
  quote: string;
  source: number;
};
export type Profile = {
  id: string;
  domain: string;
  moved?: string; // the domain the home page redirects to (notion.so to notion.com); its pages count as the vendor's own
  sources: Source[];
  does: Fact | Unknown;
  audience: Fact | Unknown;
  kind: Fact | Unknown;
  providers: Provider[] | Unknown;
  lists: { subprocessors?: string; trust?: string };
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", middot: "·", copy: "©", reg: "®", trade: "™" };
export const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTITIES[e.toLowerCase()] ?? m),
  );
const squash = (s: string) => s.replace(/[\s\u00a0\u200b\u200c]+/g, " ").trim();
/** Visible text of some HTML: no scripts, styles or tags, entities decoded, white space squashed. */
export const text = (html: string) =>
  squash(decode(html.replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1\s*>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]*>/g, " ")));

export function meta(html: string, name: string) {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    if (!new RegExp(`(?:name|property)\\s*=\\s*["']${name}["']`, "i").test(tag)) continue;
    const c = tag.match(/content\s*=\s*"([^"]*)"|content\s*=\s*'([^']*)'/i);
    if (c) return squash(decode(c[1] ?? c[2])) || undefined;
  }
}
/** applicationCategory from the page's JSON-LD: the one place a vendor states its kind as data. */
export function category(html: string) {
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const j = JSON.parse(m[1]);
      for (const x of [j, ...(j?.["@graph"] ?? [])].flat()) {
        const c = x?.applicationCategory;
        if (typeof c === "string" && c.trim()) return squash(c);
      }
    } catch {}
  }
}
/** The text quotes are checked against: description tags and JSON-LD category first, then the visible text. */
export const pageText = (html: string) => [meta(html, "description"), meta(html, "og:description"), category(html), text(html)].filter(Boolean).join("\n");
/** An llms.txt's summary: the first "> " block. */
export const llmsSummary = (md: string) => {
  const m = md.match(/^>[ \t]?(.+(?:\n>[ \t]?.*)*)/m);
  return m ? squash(m[1].replace(/\n>[ \t]?/g, " ")) || undefined : undefined;
};

// ponytail: a word list, not understanding. It only picks which of the vendor's own sentences to keep.
const AUDIENCE = /\b(?:for (?:(?:every|all|modern|growing|fast-growing|high-growth|small|global|product|engineering|software|enterprise|developer)\s+)*(?:developers?|teams?|businesses|companies|engineers|enterprises|startups|organi[sz]ations|marketers|creators|agencies|brands|people|individuals|merchants|retailers|publishers|IT|security|finance|sales|support|HR|product)|used by|trusted by|loved by|relied on by|chosen by|helps|powering|businesses of every size)\b/i;
export const sentences = (s: string) => s.split(/(?<=[.!?])\s+(?=[A-Z“"])/).map(squash).filter(Boolean);
export const audienceOf = (texts: (string | undefined)[]) => texts.flatMap((t) => (t ? sentences(t) : [])).find((s) => AUDIENCE.test(s));

export type Link = { href: string; text: string };
export function links(html: string, base: string): Link[] {
  const out: Link[] = [];
  for (const m of html.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    try {
      const u = new URL(decode(m[1]), base);
      if (u.protocol === "https:") out.push({ href: u.href, text: text(m[2]).slice(0, 100) });
    } catch {}
  }
  return out;
}
/** A host that is the vendor's domain or under it. */
export const onDomain = (href: string, domain: string) => {
  try {
    const h = new URL(href).hostname;
    return h === domain || h.endsWith("." + domain);
  } catch {
    return false;
  }
};
// Trust-centre platforms a vendor may link from its own pages; their pages count as the vendor's own when it links them.
export const TRUST_HOSTS = /(^|\.)(safebase\.io|trustcenter\.com|vanta\.com|drata\.com|conveyor\.com|whistic\.com|trust\.page)$/;
const linkable = (href: string, domain: string) => onDomain(href, domain) || TRUST_HOSTS.test(new URL(href).hostname);
const SUB = /sub-?processors?|service-providers\/legal/i;
export const listLink = (ls: Link[], domain: string) => ls.find((l) => linkable(l.href, domain) && (SUB.test(l.href) || SUB.test(l.text)))?.href;
export const trustLink = (ls: Link[], domain: string) => ls.find((l) => linkable(l.href, domain) && (/^trust\./.test(new URL(l.href).hostname) || /trust[- ]?(?:center|centre|portal)|\/trust\/?$/i.test(l.href + " " + l.text)))?.href;
/** Pages a subprocessor list is usually linked from, or that name hosting in prose: legal, privacy, DPA, trust, security, about. */
export function hops(ls: Link[], domain: string) {
  const want: [string, RegExp][] = [
    ["legal", /\/legal\/?$|\/dpa\b|data-processing/i],
    ["privacy", /privacy/i],
    ["trust", /^https:\/\/trust\.|trust[- ]?(?:center|centre)|\/trust\/?$/i],
    ["security", /\/security\/?$/i],
    ["about", /\/(?:about|company)(?:-us)?\/?$/i],
  ];
  const out: string[] = [];
  for (const [, re] of want) {
    const l = ls.find((l) => onDomain(l.href, domain) && (re.test(l.href) || re.test(l.text)));
    if (l && !out.includes(l.href)) out.push(l.href);
  }
  return out;
}
/** A PDF linked from a list page that is itself the list (Supabase keeps its list as dated PDFs). */
export const pdfList = (ls: Link[]) => ls.some((l) => /\.pdf(?:$|\?)/i.test(l.href) && SUB.test(l.href + " " + l.text));
export const sitemapLocs = (xml: string) => [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => decode(m[1])).filter((l) => URL.canParse(l));
/** The best subprocessor page among a sitemap's addresses: English or no language first, then the shortest. */
export function sitemapPick(locs: string[]) {
  const hits = locs.filter((l) => SUB.test(l) && !/rss|feed|\/\d+\.\d+\.\d+\/?$/i.test(l));
  const foreign = (l: string) => /\/(?!en(?:-[a-z]{2})?\/)[a-z]{2}(?:-[a-z]{2})?\//i.test(new URL(l).pathname);
  return hits.sort((a, b) => Number(foreign(a)) - Number(foreign(b)) || a.length - b.length)[0];
}

// Names a provider row is matched against: statuswire vendors, plus the longer names lists use for some of them.
export type Name = { name: string; id?: string; hosting?: boolean };
export const EXTRA: Name[] = [
  { name: "Amazon Web Services", id: "aws", hosting: true }, { name: "Anthropic", id: "anthropic" }, { name: "Functional Software", id: "sentry" }, { name: "DataDog", id: "datadog" }, { name: "Microsoft Azure", id: "azure", hosting: true }, { name: "Google Cloud Platform", id: "gcp", hosting: true },
  { name: "Google LLC", hosting: true }, { name: "Google, Inc", hosting: true }, { name: "Microsoft Corporation", hosting: true }, { name: "Oracle", hosting: true }, { name: "IBM", hosting: true },
];
export const names = (catalog: { id: string; name: string; category?: string }[]): Name[] =>
  [...catalog.map((c) => ({ name: c.name, id: c.id, hosting: c.category === "Hosting" || c.category === "Cloud" })), ...EXTRA].filter((n) => n.name.length >= 3).sort((a, b) => b.name.length - a.name.length);
/** The catalogue vendor (or platform) whose name a row's entity starts with. Case and word boundary both count. */
const opens = (s: string, n: string, anyCase: boolean) => (anyCase ? s.toLowerCase().startsWith(n.toLowerCase()) : s.startsWith(n)) && !/[\p{L}\p{N}]/u.test(s[n.length] ?? "");
// Case is ignored only for names no ordinary word can be: two words or more, or a capital inside (HubSpot, GitHub).
const anyCase = (n: string) => n.length >= 5 && (/\s/.test(n) || /\p{Ll}\p{Lu}/u.test(n));
/** The known provider an entity opens with; a company name that does not say which product ("Google LLC") defers to the
 * product it names in brackets ("Google LLC (Google Cloud Platform)", "Microsoft (Azure)"). */
export function nameAt(entity: string, all: Name[]): Name | undefined {
  const at = (s: string) => all.find((n) => opens(s, n.name, false)) ?? all.find((n) => anyCase(n.name) && opens(s, n.name, true));
  const head = at(entity);
  if (head?.id) return head;
  const inner = /\(([^)]+)\)/.exec(entity)?.[1]?.trim();
  return (inner && at(inner)) || head;
}
const LEGAL = /\b(?:Inc\.?|LLC|L\.L\.C\.|Ltd\.?|Limited|GmbH|PBC|Corporation|Corp\.?|B\.V\.|S\.A\.S?|SAS|AB|Pty|plc|ApS|Oy|AG|SE|S\.r\.l\.|Co\.)(?=[\s,.)]|$)/;
const cut = (s: string, n = 400) => (s.length <= n ? s : s.slice(0, s.lastIndexOf(" ", n) > 0 ? s.lastIndexOf(" ", n) : n));

/** The rows of a subprocessor list: table rows with their columns named by the header, else list items or blocks.
 * `self` is the vendor whose page this is: it is never its own provider. */
const LISTED = /sub-?processor|service providers/i;
const COOKIE = /cookie|expir|duration|lifespan|max-age/i;
// Not a name: placeholders, numbers, a column name repeated in a body row, a bare region or two-letter code.
const NOTNAME = /^(?:n\/?a|none|tbd|tba|other|various|[-–—]+|\d+\.?|(?:legal |entity |company |vendor |provider )?name|entity|provider|vendor|company|purpose|location|sub-?processors?|eea|global|worldwide|[A-Z]{2}|(?:see|view|learn|read) (?:all|more)\b.*|see\s+["“'].*)$/i;
// A change-log entry ("Added Anthropic, PBC as subprocessor", "Removed Looker"): it says what changed, not what is used.
const CHANGE = /^(?:add(?:ed)?|remov(?:e|ed)|updat(?:e|ed)|replac(?:e|ed)|chang(?:e|ed)|delet(?:e|ed)|new)\b/i;
// A label a cell repeats before the name ("Address: Anthropic, PBC", "Provider Hubspot, Inc." under a "Provider" header).
const LABEL = /^(?:\d+\.\s*)?(?:address|name|legal name|entity(?: name)?|provider|company|sub-?processor|vendor|third[- ]party)\s*:\s*/i;
const bare = (cell: string, head?: string) => (head && cell.startsWith(`${head} `) ? cell.slice(head.length + 1) : cell).replace(LABEL, "").trim();
const dominated = (rows: { name: string }[]) =>
  rows.length >= 10 && Math.max(...Object.values(rows.reduce<Record<string, number>>((m, r) => ((m[r.name] = (m[r.name] ?? 0) + 1), m), {}))) > rows.length / 2;
const HEAD = /name|purpose|activit|service|function|location|countr|region|entity|provider|vendor|company|sub-?processor|description|nature/i;
// A cell's first line, with any line after it that is only a bracket ("Google LLC" then "(Google Cloud Platform)").
const firstLine = (cell: string) => {
  const [head, ...rest] = cell.split(/<br\b[^>]*>|<p\b[^>]*>/i).map(text);
  let name = head;
  for (const l of rest) if (/^\(/.test(l)) name = `${name} ${l}`; else break;
  return name;
};
export function listRows(html: string, all: Name[], self: { id?: string; name?: string } = {}): Omit<Provider, "source">[] {
  const page = pageText(html);
  const out: Omit<Provider, "source">[] = [];
  const own = (name: string, id?: string) => (id !== undefined && id === self.id) || (!!self.name && name.startsWith(self.name) && !/[\p{L}\p{N}]/u.test(name[self.name.length] ?? ""));
  // A provider-like name: a known provider or a company's legal name, not the vendor's own (its affiliates, its products).
  const likely = (c: string) => !!c && !own(c, nameAt(c, all)?.id) && (!!nameAt(c, all) || LEGAL.test(c.slice(0, 100)));
  const keep = (p: Omit<Provider, "source">) => {
    if (p.quote && page.includes(p.quote) && !own(p.name, p.catalog) && !out.some((o) => o.quote === p.quote)) out.push(p);
  };
  // The part of a page under a heading that names the list (or the whole page when its title does), with its nav, header
  // and footer taken out.
  const body = html.replace(/<(nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi, " ");
  const heads = [...body.matchAll(/<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].map((m) => ({ at: m.index!, level: Number(m[1]), named: LISTED.test(text(m[2])) }));
  const head = heads.find((h) => h.named);
  const title = text(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const end = head ? heads.find((h) => h.at > head.at && h.level <= head.level && !h.named)?.at : undefined;
  const part = head ? body.slice(head.at, end) : body;
  // Only a table that is the list: not a cookie table, and named so by its header or with at least a quarter of its names
  // (1 at least) a known provider or a company's legal name. ponytail: a list of mostly unknown sole traders would be dropped; none seen.
  // A table laid out as one <ul> per row and one <li> per cell (Planful), under a row of column names, is read as a table.
  // An item's text may not run past its own </li>, so each run of lists matches one way only (no backtracking on menus).
  const grids = html.replace(/(?:<ul\b[^>]*>(?:\s*<li\b[^>]*>(?:(?!<\/?(?:[uo]l|li)\b)[\s\S])*<\/li>){2,}\s*<\/ul>\s*){3,}/gi, (m) => {
    const first = [...(m.match(/<ul\b[\s\S]*?<\/ul>/i)?.[0] ?? "").matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((c) => text(c[1]));
    return first.every((c) => c.length <= 40) && first.some((c) => HEAD.test(c)) ? `<table>${m.replace(/<(\/?)ul\b[^>]*>/gi, "<$1tr>").replace(/<(\/?)li\b[^>]*>/gi, "<$1td>")}</table>` : m;
  });
  const group: string[] = []; // the vendor's own group tables, kept out of the list-item reading below too
  for (const t of grids.matchAll(/<table\b[\s\S]*?<\/table>/gi)) {
    const rows = [...t[0].matchAll(/<tr\b[\s\S]*?<\/tr>/gi)].map((r) => ({ head: !/<td\b/i.test(r[0]), cells: [...r[0].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => text(c[1])), lines: [...r[0].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => firstLine(c[1])), html: r[0] }));
    // A header written with <td>: a first row of short cells that read like column names.
    if (rows.length && !rows.some((r) => r.head) && rows[0].cells.every((c) => c.length <= 40 && !likely(c)) && rows[0].cells.some((c) => HEAD.test(c))) rows[0].head = true;
    const header = rows.find((r) => r.head)?.cells ?? [];
    if (COOKIE.test(header.join(" "))) continue;
    // A row with fewer cells than the header continues the row above (rowspan), unless it opens with a provider-like name
    // (the span was in a later column).
    const body = rows.filter((r) => !r.head && r.cells.length >= 2 && (r.cells.length >= header.length || likely(r.cells[0])));
    const col = (re: RegExp) => header.findIndex((h) => re.test(h));
    const loc = col(/location|countr|region|where/i);
    const pur = header.findIndex((h, i) => i !== loc && /purpose|activit|service|function|nature|description|role|categor|processing/i.test(h));
    let ent = header.findIndex((h, i) => i !== loc && i !== pur && /name|sub-?processor|entity|vendor|provider|company|third|party/i.test(h));
    // A header that names no entity column (a serial number first): the column with the most provider-like cells.
    const width = Math.max(0, ...body.map((r) => r.cells.length));
    const hits = (i: number) => body.filter((r) => likely(bare(r.cells[i] ?? "", header[i]))).length;
    // ...never its purpose or location column, where a sentence can open with a provider's name ("Remote access for …").
    if (ent < 0) ent = Array.from({ length: width }, (_, i) => i).filter((i) => i !== pur && i !== loc).reduce((a, b) => (hits(b) > hits(a) ? b : a), 0);
    // A table whose first column is mostly the vendor's own companies (Amplitude's "Amplitude Affiliates") is its group.
    if (body.length && body.filter((r) => own(bare(r.cells[0] ?? "", header[0]))).length > body.length / 2) {
      group.push(t[0]);
      continue;
    }
    // A table of the vendor's own group companies (DocuSign's "Group Member" column; an "Affiliates" column can be third parties) is not its providers.
    if (/group member|intra-?group/i.test(header[ent] ?? rows[0]?.cells[ent] ?? "")) {
      group.push(t[0]);
      continue;
    }
    // One name in most rows (the vendor's group company beside each product): the column with the most distinct
    // provider-like names, and no table when none has them.
    const same = (i: number) => Math.max(0, ...Object.values(body.reduce<Record<string, number>>((m, r) => ((m[nameAt(bare(r.cells[i] ?? "", header[i]), all)?.name ?? bare(r.cells[i] ?? "", header[i])] = (m[nameAt(bare(r.cells[i] ?? "", header[i]), all)?.name ?? bare(r.cells[i] ?? "", header[i])] ?? 0) + 1), m), {})));
    if (body.length >= 10 && same(ent) > body.length / 2) {
      const other = Array.from({ length: width }, (_, i) => i).filter((i) => i !== ent && same(i) <= body.length / 2 && hits(i) >= body.length / 4);
      if (!other.length) continue;
      ent = other.reduce((a, b) => (hits(b) > hits(a) ? b : a));
    }
    // A header that calls the column sub-processors, service providers or third parties says it is the list; otherwise a
    // quarter of the names must look like providers.
    const says = /sub-?processor|service provider|third[- ]part|vendor/i.test(header[ent] ?? "");
    if (!says && hits(ent) < Math.max(1, body.length / 4)) continue;
    for (const r of body) {
      // A name cell that goes on to the company's address over more lines (Parallels), or to a footnote in a paragraph
      // (Planful's "Boomi*"), is named by its first line; a cell that opens with a paragraph keeps its whole text.
      const entity = bare(r.lines[ent] || r.cells[ent] || "", header[ent]);
      if (!entity || entity.length > 160 || NOTNAME.test(entity) || CHANGE.test(entity) || !/\p{L}{2}/u.test(entity)) continue;
      keep({ name: entity, catalog: nameAt(entity, all)?.id, purpose: pur >= 0 ? r.cells[pur] || undefined : undefined, location: loc >= 0 ? r.cells[loc] || undefined : undefined, from: "list", quote: cut(text(r.html)) });
    }
  }
  // One name in most rows over the whole page (Site24x7 nests each provider's services in a table of their own, all
  // "Zoho …"): the rows are not the list, and it is left unparsed. ponytail: nested tables are not read.
  if (out.length) return dominated(out) ? [] : out;
  // No table: list items, else blocks, that open with a provider's name or a company's legal name and say more than it.
  if (!head && !LISTED.test(title)) return out;
  // A row laid out as one block per column ("Modal Labs, Inc." then its purpose) is read with the blocks that follow it.
  // ponytail: fewer than 3 such rows is taken as noise (a trust centre's overview, a footer), not a list.
  const from = (pieces: string[], join: boolean) => {
    const texts = pieces.map(text).filter(Boolean);
    const found: Omit<Provider, "source">[] = [];
    texts.forEach((t, i) => {
      const s = bare(t);
      const known = nameAt(s, all);
      const legal = s.slice(0, 100).match(LEGAL);
      const name = known ? known.name : legal ? s.slice(0, legal.index! + legal[0].length) : undefined;
      if (!name || /©|\bcopyright\b/i.test(t) || NOTNAME.test(s) || CHANGE.test(s)) return;
      const next = texts[i + 1];
      // A name alone takes the next block as its purpose, unless that block opens another row.
      const row = t.length >= name.length + 12 ? t : join && next && !nameAt(next, all) && !LEGAL.test(next.slice(0, 100)) ? `${t} ${next}` : undefined;
      if (!row || row.length > 600) return;
      found.push({ name, catalog: known?.id ?? nameAt(name, all)?.id, from: "list", quote: cut(row) });
    });
    if (found.length >= 3) found.forEach(keep);
  };
  const rest = group.reduce((h, g) => h.replace(g, " "), part);
  from([...rest.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => m[1]), false);
  if (!out.length) from(rest.split(/<\/?(?:p|div|h[1-6]|br|section|article|tr|li|ul|span|td)\b[^>]*>/i), true);
  return dominated(out) ? [] : out;
}
/** Sentences in which the vendor says where it hosts ("we", "our"), naming a hosting or cloud provider other than itself.
 * For vendors with no list. */
const HOSTS = /\b(?:host(?:s|ed|ing)?|servers?|data ?cent(?:er|re)s?|cloud provider|infrastructure provider|stored (?:on|with|at|in)|runs? on|deployed (?:on|to)|sub-?processors?)\b/i;
const NOT = /\b(?:your own|neither|nor|no longer|not use|don't use|do not use|stopped|moved (?:away )?from|migrated (?:away )?from|instead of)\b/i;
export function proseProviders(html: string, all: Name[], self: { id?: string; name?: string } = {}): Omit<Provider, "source">[] {
  const page = pageText(html);
  const out: Omit<Provider, "source">[] = [];
  for (const s of sentences(text(html))) {
    if (s.length > 300 || s.split(" ").length < 5 || !/[.!?]$/.test(s) || !HOSTS.test(s) || !/\b(?:[Ww]e|[Oo]ur|us)\b/.test(s) || NOT.test(s)) continue;
    for (const n of all) {
      if (!n.hosting || n.id === self.id || n.name === self.name) continue;
      if (!new RegExp(`(^|[^\\p{L}\\p{N}])${n.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(s)) continue;
      if (page.includes(s) && !out.some((o) => o.name === n.name || (o.catalog && o.catalog === n.id))) out.push({ name: n.name, catalog: n.id, from: "prose", quote: s });
    }
  }
  return out;
}

/** A read that failed this run for a reason that may pass (the page errored, refused us, showed a bot challenge, could
 * not have its robots.txt read, or came back as a page that needs JavaScript where it was readable before) says nothing
 * about the facts it backed last run. Those facts, still unknown now, are carried over with their sources and original
 * read dates. A page that was read and no longer states a fact, or that robots.txt now disallows, carries nothing over. */
export const PASSING: readonly Unknown["unknown"][] = ["error", "refused", "challenge", "js-only"];
// An email address in a vendor's page (privacy@, a named person's) is never stored: each one in a stored field reads
// "[email]". The cached page text keeps it, and a quote is checked against that text masked the same way.
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu;
export const masked = (s: string) => s.replace(EMAIL, "[email]");
export function mask(p: Profile): Profile {
  const walk = (x: unknown, key = ""): unknown =>
    typeof x === "string" ? (["url", "via", "moved", "domain", "sha256", "read", "subprocessors", "trust", "tried"].includes(key) ? x : masked(x))
    : Array.isArray(x) ? x.map((y) => walk(y, key))
    : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v, k)]))
    : x;
  return walk(p) as Profile;
}

export function carry(now: Profile, before: Profile | undefined, failed: (url: string) => Unknown["unknown"] | undefined): { profile: Profile; kept: string[] } {
  const kept: string[] = [];
  if (!before) return { profile: now, kept };
  const p: Profile = { ...now, sources: [...now.sources], lists: { ...now.lists } };
  const passing = (i: number) => {
    const why = failed(before.sources[i]?.url ?? "");
    return why && PASSING.includes(why) ? why : undefined;
  };
  const source = (i: number) => {
    const s = before.sources[i];
    const at = p.sources.findIndex((o) => o.url === s.url);
    return at >= 0 ? at : p.sources.push(s) - 1;
  };
  for (const k of ["does", "audience", "kind"] as const) {
    const old = before[k];
    if (!isUnknown(p[k]) || isUnknown(old) || !passing(old.source)) continue;
    kept.push(`${k} from ${before.sources[old.source].url} (${passing(old.source)})`);
    p[k] = { ...old, source: source(old.source) };
  }
  const rows = before.providers;
  if (isUnknown(p.providers) && !isUnknown(rows) && rows.every((r) => passing(r.source))) {
    kept.push(`${rows.length} providers from ${before.sources[rows[0].source].url} (${passing(rows[0].source)})`);
    p.providers = rows.map((r) => ({ ...r, source: source(r.source) }));
    if (before.lists.subprocessors) p.lists.subprocessors = before.lists.subprocessors;
  }
  // A home page that moved last run and could not be read now: its pages still count as the vendor's own.
  if (kept.length && before.moved && !p.moved) p.moved = before.moved;
  return { profile: p, kept };
}

const isUnknown = (x: unknown): x is Unknown => typeof x === "object" && x !== null && "unknown" in x;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** What is wrong with a profile; empty when nothing. `quoteIn` checks a quote against its source's saved text, when there is one. */
export function problems(p: Profile, ids: Set<string>, today: string, quoteIn?: (sha: string, quote: string) => boolean | undefined): string[] {
  const bad: string[] = [];
  const at = (where: string, msg: string) => bad.push(`${p.id}: ${where}: ${msg}`);
  if (!ids.has(p.id)) at("id", "not a catalogue vendor");
  p.sources.forEach((s, i) => {
    let u: URL | undefined;
    try {
      u = new URL(s.url);
    } catch {}
    if (!u || u.protocol !== "https:") at(`sources[${i}]`, `${s.url} is not an https address`);
    else if (s.how !== "manual" && !(onDomain(s.url, p.domain) || (s.via && (onDomain(s.via, p.domain) || (p.moved && onDomain(s.via, p.moved)))) || (p.moved && onDomain(s.url, p.moved)) || (s.how === "link" && TRUST_HOSTS.test(u.hostname)))) at(`sources[${i}]`, `${s.url} is not on ${p.domain} or a trust centre it links`);
    if (!DAY.test(s.read) || Number.isNaN(Date.parse(s.read)) || s.read > today) at(`sources[${i}]`, `read "${s.read}" is not a past date`);
    if (!/^[0-9a-f]{64}$/.test(s.sha256)) at(`sources[${i}]`, "sha256 is missing");
    if (!["home", "link", "sitemap", "llms", "manual"].includes(s.how)) at(`sources[${i}]`, `how "${s.how}" is not known`);
  });
  const sourced = (where: string, q: { quote?: unknown; source?: unknown }) => {
    if (typeof q.quote !== "string" || !q.quote.trim()) return at(where, "has no quote");
    if (typeof q.source !== "number" || !p.sources[q.source]) return at(where, "has no source");
    if (quoteIn?.(p.sources[q.source].sha256, q.quote) === false) at(where, `quote is not in the text of ${p.sources[q.source].url}`);
  };
  const unknown = (where: string, u: Unknown) => {
    if (!(REASONS as readonly string[]).includes(u.unknown)) at(where, `unknown reason "${u.unknown}" is not one of ${REASONS.join(", ")}`);
    if (!Array.isArray(u.tried) || (u.unknown !== "no-domain" && !u.tried.length)) at(where, "unknown but says nothing it tried");
  };
  for (const k of ["does", "audience", "kind"] as const) {
    const f = p[k];
    if (!f || typeof f !== "object") at(k, "is missing");
    else if (isUnknown(f)) unknown(k, f);
    else {
      if (typeof f.value !== "string" || !f.value.trim()) at(k, "has no value");
      sourced(k, f);
    }
  }
  if (!p.providers || typeof p.providers !== "object") at("providers", "is missing");
  else if (isUnknown(p.providers)) unknown("providers", p.providers);
  else if (!p.providers.length) at("providers", "is empty; say unknown instead");
  else
    p.providers.forEach((v, i) => {
      if (!v.name?.trim()) at(`providers[${i}]`, "has no name");
      if (v.catalog !== undefined && !ids.has(v.catalog)) at(`providers[${i}]`, `catalog "${v.catalog}" is not a catalogue vendor`);
      sourced(`providers[${i}]`, v);
    });
  return bad;
}
