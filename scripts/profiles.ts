// Run: pnpm profiles                     (reads every catalogue vendor)
//      pnpm profiles -- --only stripe,linear
// Builds profiles/<id>.json for each catalogue vendor from its own public pages, by hand, like pnpm logos. Nothing here
// runs on a schedule or in the worker. Reading rules are scripts/polite.ts: honest user agent, robots.txt at every hop,
// one request at a time per host with a pause, a bot challenge or 429 ends that host for the run, never a retry.
//
// For each vendor's domain it reads: the home page (description tags, JSON-LD), /llms.txt, then a subprocessor list,
// looked for in this order: the address the last run used, profiles/sources.json (addresses a maintainer added), a link
// on the home page, a link one page away (legal, privacy, trust, security), the sitemaps robots.txt names. With no list
// it reads the legal, privacy, security and about pages for sentences that say where it hosts.
// A page whose text has not changed keeps its old read date and facts, so a re-run changes a file only where a page did.
// The text each quote was cut from is kept in .profiles-cache/ (not committed) for lib/profiles.check.ts.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import catalog from "../lib/catalog.json" with { type: "json" };
import { POPULAR } from "../lib/feeds.ts";
import {
  audienceOf, carry, category, mask, hops, onDomain, pdfList, links, listLink, listRows, llmsSummary, meta, names, pageText, type Profile, type Provider, proseProviders,
  sitemapLocs, sitemapPick, type Source, text, trustLink, type Unknown,
} from "../lib/profile.ts";
import { get, requests, robotsFor, robotsUnread } from "./polite.ts";

const DIR = "profiles", CACHE = ".profiles-cache", AT_ONCE = 6, SITEMAPS = 12;
const args: string[] = process.argv.slice(2);
const only = args.find((_: string, i: number) => args[i - 1] === "--only")?.split(",");
const today = new Date().toISOString().slice(0, 10);
mkdirSync(DIR, { recursive: true });
mkdirSync(CACHE, { recursive: true });
const seeds = (existsSync(`${DIR}/sources.json`) ? JSON.parse(readFileSync(`${DIR}/sources.json`, "utf8")) : {}) as Record<string, { subprocessors?: string; domain?: string; notList?: string[] }>;
const DOMAIN = new Map((catalog as { id: string; domain?: string }[]).filter((c) => c.domain).map((c) => [c.id, c.domain!]));
const NAMES = names(POPULAR.map((v) => ({ id: v.id, name: v.name, category: (v as { category?: string }).category })));
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

type Page = { url: string; asked: string; status: number; type: string; body: string } | { url: string; why: Unknown["unknown"] };
// One vendor's reads: every page is read once, and its text kept as a source when a fact cites it.
function reader(domain: string, before?: Profile) {
  const pages = new Map<string, Promise<Page>>();
  const tried: string[] = [];
  const sources: Source[] = [];
  const failed = new Map<string, Unknown["unknown"]>(); // why each page that could not be read this run failed
  const read = (url: string) => {
    if (!pages.has(url))
      pages.set(url, (async (): Promise<Page> => {
        tried.push(url);
        const log: string[] = [];
        const r = await get(url, false, log, true); // robots.txt is asked for every page here
        // A robots.txt that could not be read is an error that may pass, not the vendor saying no.
        const no = (why: Unknown["unknown"]) => (failed.set(url, why), { url, why });
        const last = log.at(-1) ?? "";
        if ("error" in r) return no(last.startsWith("challenge") ? "challenge" : last.startsWith("robots") ? (robotsUnread.has(new URL(last.slice(8)).origin) ? "error" : "robots") : r.blocked ? "challenge" : "error");
        if (r.status === 401 || r.status === 403) return no("refused");
        if (r.status >= 500) failed.set(url, "error");
        return { url: r.url, asked: url, status: r.status, type: r.type.split(";")[0].trim().toLowerCase(), body: r.status < 400 ? dec(r.bytes) : "" };
      })());
    return pages.get(url)!;
  };
  // A cited page becomes a source; the same text as last run keeps last run's date.
  const cite = (url: string, how: Source["how"], body: string, asked?: string) => {
    const hash = sha(body);
    const i = sources.findIndex((s) => s.url === url);
    if (i >= 0) return i;
    const old = before?.sources.find((s) => s.url === url && s.sha256 === hash);
    writeFileSync(`${CACHE}/${hash}.txt`, body);
    return sources.push({ url, read: old?.read ?? today, sha256: hash, ...(asked && asked !== url && new URL(asked).hostname !== new URL(url).hostname && { via: asked }), how }) - 1;
  };
  return { read, cite, tried, sources, failed };
}
const ok = (p: Page): p is Extract<Page, { status: number }> => "status" in p && p.status < 400;
const html = (p: Page) => ok(p) && /html|xml/.test(p.type);
const why = (ps: Page[]): Unknown["unknown"] => ps.map((p) => ("why" in p ? p.why : undefined)).find(Boolean) ?? "not-published";

async function profile(id: string, domain: string | undefined, before?: Profile): Promise<Profile> {
  const self = { id, name: POPULAR.find((v) => v.id === id)?.name };
  if (!domain) {
    const none: Unknown = { unknown: "no-domain", tried: [] };
    return { id, domain: "", sources: [], does: none, audience: none, kind: none, providers: none, lists: {} };
  }
  const r = reader(domain, before);
  const unknown = (u: Unknown["unknown"]): Unknown => ({ unknown: u, tried: [...r.tried] });
  let home = await r.read(`https://${domain}/`);
  if (!html(home)) {
    const www = await r.read(`https://www.${domain}/`);
    if (html(www)) home = www;
  }
  if (!html(home)) {
    const u = unknown(why([home]));
    // Nothing else was asked, so none of last run's pages was re-checked: they all failed for the home page's reason.
    return finish({ id, domain, sources: [], does: u, audience: u, kind: u, providers: u, lists: {} }, before, r.failed, u.unknown);
  }
  const homeBody = (home as Extract<Page, { status: number }>).body, homeUrl = home.url, origin = new URL(homeUrl).origin;
  // A home page that redirects to another domain (notion.so to notion.com) moves the vendor's own pages there.
  const site = onDomain(homeUrl, domain) ? domain : new URL(homeUrl).hostname.replace(/^www\./, "");
  const homeText = pageText(homeBody);
  const desc = meta(homeBody, "description") ?? meta(homeBody, "og:description");

  // llms.txt: the vendor's own summary for machines.
  const llmsPage = await r.read(`${origin}/llms.txt`);
  const llmsText = ok(llmsPage) && /text\/(plain|markdown)/.test(llmsPage.type) ? llmsPage.body.replace(/\n>[ \t]?/g, " ").replace(/\s+/g, " ").trim() : undefined;
  const summary = ok(llmsPage) && llmsText ? llmsSummary(llmsPage.body) : undefined;
  const fact = (value: string, url: string, how: Source["how"], body: string) => ({ value, quote: value, source: r.cite(url, how, body) });

  const does = desc ? fact(desc, homeUrl, "home", homeText) : summary ? fact(summary, llmsPage.url, "llms", llmsText!) : unknown("not-published");
  const aud = audienceOf([desc]) ?? audienceOf([meta(homeBody, "og:description")]);
  const audLlms = aud ? undefined : audienceOf([summary]);
  const audience = aud ? fact(aud, homeUrl, "home", homeText) : audLlms ? fact(audLlms, llmsPage.url, "llms", llmsText!) : unknown("not-published");
  const cat = category(homeBody);
  const kind = cat ? fact(cat, homeUrl, "home", homeText) : unknown("not-published");

  // The subprocessor list.
  const homeLinks = links(homeBody, homeUrl);
  const lists: Profile["lists"] = {};
  const trust = trustLink(homeLinks, site);
  if (trust) lists.trust = trust;
  const candidates: { url: string; how: Source["how"]; from?: string }[] = [];
  const add = (url: string | undefined, how: Source["how"], from?: string) => url && !candidates.some((c) => c.url === url) && candidates.push({ url, how, from });
  const was = before?.sources.find((s) => s.url === before.lists.subprocessors);
  add(before?.lists.subprocessors, was?.how ?? "link", was?.via);
  add(seeds[id]?.subprocessors, "manual");
  add(listLink(homeLinks, site), "link", homeUrl);
  const nearby = hops(homeLinks, site);
  let providers: Provider[] | Unknown | undefined;
  let listWhy: Unknown["unknown"] | undefined;
  const tryList = async (c: { url: string; how: Source["how"]; from?: string }) => {
    // An address a maintainer marked as not this vendor's own list (another product's) is passed over.
    if (seeds[id]?.notList?.includes(c.url)) return;
    const p = await r.read(c.url);
    if (!ok(p)) return void (listWhy ??= why([p]));
    if (/pdf/.test(p.type) || /\.pdf$/i.test(p.url)) return void (listWhy = "pdf");
    if (!/html/.test(p.type)) return;
    const rows = listRows(p.body, NAMES, self);
    if (rows.length) {
      const t = pageText(p.body), src = r.cite(p.url, c.how, t, c.from ?? p.asked);
      lists.subprocessors = p.url;
      providers = rows.map((row) => ({ ...row, source: src }));
    } else listWhy = pdfList(links(p.body, p.url)) ? "pdf" : text(p.body).split(" ").length < 60 ? "js-only" : "unparsed";
    if (listWhy === "js-only") r.failed.set(c.url, "js-only").set(p.url, "js-only");
  };
  for (const c of candidates) if (!providers) await tryList(c);
  // One page away: the list is usually linked from legal, privacy, trust or security.
  if (!providers && !candidates.some((c) => c.how === "link"))
    for (const u of nearby) {
      const p = await r.read(u);
      if (!html(p)) continue;
      const l = listLink(links((p as Extract<Page, { status: number }>).body, p.url), site);
      if (l && !candidates.some((c) => c.url === l)) {
        candidates.push({ url: l, how: "link", from: p.url });
        await tryList({ url: l, how: "link", from: p.url });
        break;
      }
    }
  // The sitemaps robots.txt names, or /sitemap.xml.
  if (!providers && !candidates.length) {
    const named = [...(await robotsFor(origin)).matchAll(/^sitemap:\s*(\S+)/gim)].map((m) => m[1]);
    const queue = named.length ? named : [`${origin}/sitemap.xml`];
    const seen = new Set<string>();
    let hit: string | undefined;
    while (queue.length && seen.size < SITEMAPS && !hit) {
      const u = queue.shift()!;
      if (seen.has(u)) continue;
      seen.add(u);
      const p = await r.read(u);
      if (!ok(p)) continue;
      const locs = sitemapLocs(p.body);
      if (/<sitemapindex/i.test(p.body)) {
        const first = locs.filter((l) => /legal|trust|page|main|static|company|en\b/i.test(l));
        queue.push(...first, ...locs.filter((l) => !first.includes(l)));
      } else hit = sitemapPick(locs.filter((l) => l.startsWith(origin) || new URL(l).hostname.endsWith(site)));
    }
    if (hit) {
      candidates.push({ url: hit, how: "sitemap" });
      await tryList({ url: hit, how: "sitemap" });
    }
  }
  // No list: sentences on the vendor's own pages that say where it hosts.
  if (!providers) {
    const found: Provider[] = [];
    for (const u of nearby) {
      const p = await r.read(u);
      if (!html(p)) continue;
      const body = (p as Extract<Page, { status: number }>).body;
      const prose = proseProviders(body, NAMES, self);
      if (!prose.length) continue;
      const src = r.cite(p.url, "link", pageText(body), (p as Extract<Page, { status: number }>).asked);
      for (const v of prose) if (!found.some((f) => f.name === v.name)) found.push({ ...v, source: src });
    }
    const fromHome = proseProviders(homeBody, NAMES, self);
    if (fromHome.length) {
      const src = r.cite(homeUrl, "home", homeText);
      for (const v of fromHome) if (!found.some((f) => f.name === v.name)) found.push({ ...v, source: src });
    }
    providers = found.length ? found : unknown(listWhy ?? "not-published");
  }
  const out: Profile = { id, domain, ...(site !== domain && { moved: site }), sources: r.sources, does, audience, kind, providers, lists };
  return finish(out, before, r.failed);
}

// Earlier facts whose page failed this run for a reason that may pass are kept (lib/profile.ts carry), and logged.
function finish(out: Profile, before: Profile | undefined, failed: Map<string, Unknown["unknown"]>, all?: Unknown["unknown"]): Profile {
  const www = (u: string) => u.replace(/^https:\/\/(www\.)?/, (_, w) => (w ? "https://" : "https://www."));
  const { profile: p, kept } = carry(mask(out), before, (u) => failed.get(u) ?? failed.get(www(u)) ?? all);
  for (const k of kept) console.log(`kept ${out.id}: ${k}: the re-read failed`);
  return keepDates(p, before);
}

// A page whose text changes on every load (a home page with a live counter) still says the same thing: when a source
// backs exactly the quotes it backed last run, it keeps last run's date and hash, so the file only changes with the facts.
function keepDates(p: Profile, before?: Profile): Profile {
  if (!before) return p;
  const quotes = (q: Profile, i: number) =>
    [q.does, q.audience, q.kind, ...(Array.isArray(q.providers) ? q.providers : [q.providers])]
      .flatMap((f) => ("source" in f && f.source === i ? [f.quote] : []))
      .sort()
      .join("\n");
  p.sources = p.sources.map((src, i) => {
    const j = before.sources.findIndex((o) => o.url === src.url);
    return j >= 0 && before.sources[j].sha256 !== src.sha256 && quotes(p, i) === quotes(before, j) ? before.sources[j] : src;
  });
  return p;
}

const todo = POPULAR.filter((v) => !only || only.includes(v.id));
console.log(`profiles: reading ${todo.length} of ${POPULAR.length} vendors`);
const started = Date.now();
// Vendors that share a domain (Atlassian's products, OVHcloud's parts) are read once.
const byDomain = new Map<string, Promise<Profile>>();
let next = 0, done = 0;
const tally: Record<string, number> = {};
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    while (next < todo.length) {
      const v = todo[next++];
      const domain = v.domain ?? DOMAIN.get(v.id) ?? seeds[v.id]?.domain;
      const file = `${DIR}/${v.id}.json`;
      const before = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Profile) : undefined;
      let p: Profile;
      try {
        if (domain && !byDomain.has(domain)) byDomain.set(domain, profile(v.id, domain, before));
        p = domain ? { ...(await byDomain.get(domain)!), id: v.id } : await profile(v.id, undefined);
      } catch (e) {
        console.log(`fail ${v.id}: ${e instanceof Error ? e.message : e}`);
        continue;
      }
      const out = JSON.stringify(p, null, 1) + "\n";
      if (!before || JSON.stringify(before, null, 1) + "\n" !== out) writeFileSync(file, out);
      const prov = "unknown" in p.providers ? `providers unknown (${p.providers.unknown})` : `${p.providers.length} providers (${p.providers[0].from})`;
      tally[prov.replace(/^\d+ /, "")] = (tally[prov.replace(/^\d+ /, "")] ?? 0) + 1;
      console.log(`${++done}/${todo.length} ${v.id}: does ${"unknown" in p.does ? "unknown" : "ok"}, ${prov}`);
    }
  }),
);
console.log(`profiles: ${done} written in ${Math.round((Date.now() - started) / 1000)} s, about ${requests} requests`);
for (const [k, n] of Object.entries(tally).sort((a, b) => b[1] - a[1])) console.log(`profiles: ${n} ${k}`);
