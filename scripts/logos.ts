// Run: pnpm logos            (fetches only vendors that have no logo yet), then pnpm logos:small for the badge's copies
//      pnpm logos -- --again  (fetches every vendor again)
//      pnpm logos -- --only github,npm
// Collects each catalogue vendor's own site icon once, by hand, and stores it in logos/ with an entry in lib/logos.json.
// The worker serves those files at /v1/logo/<id>; nothing here runs on a schedule or on a visit.
//
// How it reads, for every vendor: the home page of its own domain, then its status page if that gave nothing good.
// From each page it takes the icons the page links (<link rel="icon">, apple-touch-icon, the web manifest's icons),
// then /apple-touch-icon.png and /favicon.ico where robots.txt allows. A page is read only where robots.txt allows it;
// an icon the page itself links is read even where robots.txt does not, since the site points readers at it.
// It names itself honestly, asks one host one thing at a time with a pause between, never retries, and stops at a
// bot challenge or sign-in. lib/icon.ts picks the icon and writes the file.
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { POPULAR } from "../lib/feeds.ts";
import catalog from "../lib/catalog.json" with { type: "json" };
import { choose, type Found, GENERIC, GOOD, linkedIcons, manifestIcons, MAX_BYTES, robotsAllow, sha256 } from "../lib/icon.ts";

const UA = "statuswire/0.1 (+status feed reader)";
const PAUSE = 1000; // between two requests to the same host
const VENDORS_AT_ONCE = 6; // different vendors are read side by side; one host still sees one request at a time
const OUT = "logos";
const PAGE_BYTES = 2 * 1024 * 1024; // ponytail: icon links past the first 2 MB of a home page are not seen
const INDEX = "lib/logos.json";

// `sha`: SHA-256 of the icon as the site served it, before it was scaled.
export type Entry = { ext: "png" | "svg"; url: string; sha?: string; tone: string; darkened?: true };
const args: string[] = process.argv.slice(2);
const again = args.includes("--again");
const only = args.find((_: string, i: number) => args[i - 1] === "--only")?.split(",");
const report = args.find((_: string, i: number) => args[i - 1] === "--report");

const index: Record<string, Entry> = existsSync(INDEX) ? JSON.parse(readFileSync(INDEX, "utf8")) : {};
mkdirSync(OUT, { recursive: true });
// A logo whose source is now known to be a platform default is dropped, so the vendor counts as missing.
for (const [id, e] of Object.entries(index))
  if (e.sha && GENERIC.has(e.sha)) {
    if (existsSync(`${OUT}/${id}.${e.ext}`)) unlinkSync(`${OUT}/${id}.${e.ext}`);
    delete index[id];
  }

// One request at a time per host, PAUSE apart.
const hostFree = new Map<string, Promise<void>>();
async function turn<T>(host: string, job: () => Promise<T>): Promise<T> {
  const before = hostFree.get(host) ?? Promise.resolve();
  let done!: () => void;
  hostFree.set(host, new Promise((r) => (done = r)));
  await before;
  try {
    return await job();
  } finally {
    setTimeout(done, PAUSE);
  }
}

type Got = { status: number; bytes: Uint8Array; type: string; url: string } | { error: string; blocked?: boolean };
const robots = new Map<string, Promise<string>>();
// RFC 9309: a missing robots.txt (4xx) allows everything; one that cannot be read (5xx, network) allows nothing.
const robotsFor = (origin: string) => {
  if (!robots.has(origin))
    robots.set(origin, (async () => {
      const r = await raw(`${origin}/robots.txt`, 64 * 1024);
      if ("error" in r) return "User-agent: *\nDisallow: /";
      if (r.status >= 500) return "User-agent: *\nDisallow: /";
      return r.status >= 400 ? "" : new TextDecoder().decode(r.bytes);
    })());
  return robots.get(origin)!;
};
const allowed = async (url: URL) => robotsAllow(await robotsFor(url.origin), url.pathname + url.search);

// A host that answered with a bot challenge is not asked anything else in this run.
const challenged = new Set<string>();

// One GET, no redirects followed. A body over `cap` is refused, or with `cut` kept up to `cap` (a page's links are near
// its top, and some home pages run to megabytes).
async function raw(url: string, cap = MAX_BYTES, cut = false): Promise<Got> {
  const u = new URL(url);
  return turn(u.host, async () => {
    if (challenged.has(u.host)) return { error: "this host showed a bot challenge earlier", blocked: true };
    try {
      const res = await fetch(u, { headers: { "user-agent": UA, accept: "*/*" }, redirect: "manual", signal: AbortSignal.timeout(15_000) });
      const len = Number(res.headers.get("content-length") ?? 0);
      if (len > cap && !cut) {
        await res.body?.cancel();
        return { error: `too large (${len} bytes)` };
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = res.body?.getReader();
      for (;;) {
        const part = reader ? await reader.read() : { done: true as const, value: undefined };
        if (part.done) break;
        chunks.push(part.value);
        size += part.value.length;
        if (size > cap) {
          await reader!.cancel(); // the rest is not needed
          if (!cut) return { error: "too large" };
          break;
        }
      }
      const bytes = Buffer.concat(chunks);
      const text = res.status >= 400 ? new TextDecoder().decode(bytes.subarray(0, 4000)).toLowerCase() : "";
      // A 429 is a host asking us to stop, and some bot checks answer with it: either way, nothing more is asked there.
      if (res.status === 429 || res.headers.get("cf-mitigated") === "challenge" || /just a moment|captcha|challenge-platform|access denied/.test(text))
        return (challenged.add(u.host), { error: `bot challenge (${res.status})`, blocked: true });
      return { status: res.status, bytes, type: res.headers.get("content-type") ?? "", url: res.headers.get("location") ? new URL(res.headers.get("location")!, u).href : u.href };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  });
}

// A GET that follows up to four redirects, asking robots.txt at every hop unless the address was linked by the site.
async function get(url: string, linked: boolean, log: string[], cut = false): Promise<Got> {
  let at = url;
  for (let hop = 0; hop < 5; hop++) {
    const u = new URL(at);
    if (u.protocol !== "https:") return { error: "not https" };
    if (!linked && !(await allowed(u))) {
      // A robots.txt behind a bot challenge counts as "do not read", and is reported as the challenge it was.
      log.push(`${challenged.has(u.host) ? "challenge" : "robots"}: ${at}`);
      return { error: "robots.txt", blocked: true };
    }
    const r = await raw(at, cut ? PAGE_BYTES : MAX_BYTES, cut);
    if ("error" in r) {
      log.push(`${r.blocked ? "challenge" : "error"}: ${at} (${r.error})`);
      return r;
    }
    if (r.status >= 300 && r.status < 400 && r.url !== at) {
      at = r.url;
      continue;
    }
    log.push(r.status === 401 || r.status === 403 ? `refused ${r.status}: ${at}` : `${r.status} ${at} ${r.bytes.length}`);
    return r;
  }
  return { error: "too many redirects" };
}

async function collect(origins: { origin: string; where: Found["where"] }[], log: string[]) {
  const found: Found[] = [];
  const tried = new Set<string>();
  const take = async (url: string, rel: string, where: Found["where"], linked: boolean) => {
    if (tried.has(url)) return;
    tried.add(url);
    const r = await get(url, linked, log);
    if ("status" in r && r.status === 200 && r.bytes.length) found.push({ url, where, rel, bytes: r.bytes });
  };
  for (const { origin, where } of origins) {
    const page = await get(`${origin}/`, false, log, true);
    const links = "status" in page && page.status === 200 && /html/.test(page.type) ? linkedIcons(new TextDecoder().decode(page.bytes), page.url) : [];
    // ponytail: at most five linked icons and two manifest icons per page; sites that list twenty sizes repeat themselves.
    for (const l of links.filter((l) => l.rel !== "manifest").slice(0, 5)) await take(l.url, l.rel, where, true);
    for (const m of links.filter((l) => l.rel === "manifest").slice(0, 1)) {
      const r = await get(m.url, true, log);
      if ("status" in r && r.status === 200) for (const u of manifestIcons(new TextDecoder().decode(r.bytes), r.url).slice(0, 2)) await take(u, "manifest", where, true);
    }
    // The usual addresses, for sites that link nothing.
    if (!choose(found.filter((f) => f.where === where))) {
      await take(`${origin}/apple-touch-icon.png`, "apple-touch-icon", where, false);
      await take(`${origin}/favicon.ico`, "favicon.ico", where, false);
    }
    // A good icon from the vendor's own domain is enough; the status page is read only when it gave none.
    const best = choose(found);
    if (best && (best.ext === "svg" || best.edge >= GOOD)) break;
  }
  return found;
}

// Hand-checked vendors in lib/feeds.ts may not repeat the domain; the generated catalogue usually has it.
const DOMAIN = new Map((catalog as { id: string; domain?: string }[]).filter((c) => c.domain).map((c) => [c.id, c.domain!]));
const host = (u: string) => new URL(u).hostname;
const todo = POPULAR.filter((v) => (only ? only.includes(v.id) : again || !index[v.id] || !existsSync(`${OUT}/${v.id}.${index[v.id].ext}`)));
console.log(`logos: ${POPULAR.length} vendors, ${Object.keys(index).length} have a logo, reading ${todo.length}`);
const rows: { id: string; got?: string; log: string[] }[] = [];
let next = 0;
await Promise.all(
  Array.from({ length: VENDORS_AT_ONCE }, async () => {
    while (next < todo.length) {
      const v = todo[next++];
      const log: string[] = [];
      const domain = v.domain ?? DOMAIN.get(v.id);
      const origins = [...(domain ? [{ origin: `https://${domain}`, where: "site" as const }] : []), { origin: new URL(v.page).origin, where: "status" as const }].filter(
        (o, i, all) => all.findIndex((x) => host(x.origin) === host(o.origin)) === i,
      );
      const pick = choose(await collect(origins, log));
      if (pick) {
        const old = index[v.id];
        if (old && old.ext !== pick.ext && existsSync(`${OUT}/${v.id}.${old.ext}`)) unlinkSync(`${OUT}/${v.id}.${old.ext}`);
        writeFileSync(`${OUT}/${v.id}.${pick.ext}`, pick.file);
        index[v.id] = { ext: pick.ext, url: pick.from.url, sha: sha256(pick.from.bytes), tone: pick.tone, ...(pick.darkened && { darkened: true as const }) };
      }
      rows.push({ id: v.id, got: pick && `${pick.from.where} ${pick.from.rel} ${pick.source} -> ${pick.file.length} bytes${pick.darkened ? " (darkened)" : ""}`, log });
      console.log(`${pick ? "ok  " : "none"} ${v.id}${pick ? `: ${rows.at(-1)!.got}` : `: ${log.slice(0, 3).join("; ") || "no icon found"}`}`);
      // Saved as it goes, so a stopped run keeps what it has.
      writeFileSync(INDEX, JSON.stringify(Object.fromEntries(Object.entries(index).sort(([a], [b]) => a.localeCompare(b))), null, 1) + "\n");
    }
  }),
);
for (const id of Object.keys(index)) if (!POPULAR.some((v) => v.id === id)) delete index[id];
writeFileSync(INDEX, JSON.stringify(Object.fromEntries(Object.entries(index).sort(([a], [b]) => a.localeCompare(b))), null, 1) + "\n");
if (report) writeFileSync(report, JSON.stringify(rows, null, 1));
// One file shared by vendors whose logos came from different sites is likely a platform's default: look, and add it to
// GENERIC in lib/icon.ts if so. (Vendors of one company, sharing its site's icon, are fine.)
const byFile = new Map<string, string[]>();
for (const [id, e] of Object.entries(index)) {
  const key = sha256(readFileSync(`${OUT}/${id}.${e.ext}`));
  byFile.set(key, [...(byFile.get(key) ?? []), id]);
}
for (const ids of byFile.values())
  if (new Set(ids.map((id) => new URL(index[id].url).hostname)).size > 1) console.log(`logos: same file from different sites, check it: ${ids.join(", ")}`);
const missing = POPULAR.filter((v) => !index[v.id]);
const blocked = rows.filter((r) => !r.got && r.log.some((l) => /^(robots|challenge|refused)/.test(l)));
console.log(`logos: ${Object.keys(index).length} of ${POPULAR.length} have a logo; this run found ${rows.filter((r) => r.got).length} of ${rows.length}`);
console.log(`logos: still missing ${missing.length}${missing.length <= 100 ? `: ${missing.map((v) => v.id).join(", ") || "none"}` : ""}`);
console.log(`logos: of the ${rows.filter((r) => !r.got).length} read this run and still missing, ${blocked.length} met robots.txt, a refusal, a 429 or a bot challenge along the way`);
