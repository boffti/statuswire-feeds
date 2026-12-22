// The dependency map (HIG-423): which catalogue vendor lists which cloud or CDN provider, built from the vendor
// profiles (lib/profile.ts), never filled in from memory. Each link carries where it was read, on which day, and the
// vendor's own words. Served as /v1/dependencies.json from lib/dependencies.json, which `pnpm dependencies` writes
// from profiles/ and lib/dependencies.check.ts holds to it.
import type { Profile, Provider } from "./profile.ts";

// The providers the wall can match by name in incident text (the dashboard's lib/correlate.ts `upstreams`) and that
// are in the catalogue. ponytail: six providers; more once the wall can name them.
export const PROVIDERS = ["aws", "azure", "gcp", "cloudflare", "fastly", "akamai"] as const;
// Strongest first. `component` (a provider on the vendor's own status page) and HIG-422's DNS and header links come later.
export const KINDS = ["list", "prose"] as const;
export type Link = { vendor: string; source: (typeof KINDS)[number]; url: string; checked: string; says: string };
export type Dependencies = { v: 1; providers: Record<string, Link[]> };

// The vendor's own words for a row: its purpose cell where the list has one, else the row as quoted.
const says = (r: Provider) => r.purpose ?? r.quote;

/** One link per vendor and provider, the strongest source first and, within one kind, the first row on the page.
 * `targets`: the providers covered; the whole catalogue gives the vendor graph (/v1/graph.json), where a provider
 * no vendor lists is left out. */
export function build(profiles: Profile[], targets: readonly string[] = PROVIDERS): Dependencies {
  const providers: Record<string, Link[]> = Object.fromEntries(targets.map((p) => [p, []]));
  for (const p of [...profiles].sort((a, b) => a.id.localeCompare(b.id))) {
    const rows: Provider[] = Array.isArray(p.providers) ? p.providers : [];
    for (const kind of KINDS)
      for (const r of rows) {
        const to = r.catalog;
        if (r.from !== kind || !to || to === p.id || !(to in providers) || providers[to].some((l) => l.vendor === p.id)) continue;
        const s = p.sources[r.source];
        providers[to].push({ vendor: p.id, source: kind, url: s.url, checked: s.read, says: says(r) });
      }
  }
  if (targets !== PROVIDERS) for (const [p, l] of Object.entries(providers)) if (!l.length) delete providers[p];
  return { v: 1, providers };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** What is wrong with the map; empty when nothing. Every link needs a source address, a checked day, a known kind, and
 * words that are a row of that vendor's profile read from that address. */
export function problems(deps: Dependencies, profiles: Map<string, Profile>, targets: readonly string[] = PROVIDERS): string[] {
  const bad: string[] = [];
  for (const [provider, links] of Object.entries(deps.providers)) {
    if (!targets.includes(provider)) bad.push(`${provider}: not a provider the map covers`);
    for (const l of links) {
      const at = `${provider} <- ${l.vendor}`;
      if (!(KINDS as readonly string[]).includes(l.source)) bad.push(`${at}: source "${l.source}" is not known`);
      if (typeof l.url !== "string" || !l.url.startsWith("https://") || !URL.canParse(l.url)) bad.push(`${at}: no source address`);
      if (typeof l.checked !== "string" || !DAY.test(l.checked)) bad.push(`${at}: no checked date`);
      const p = profiles.get(l.vendor);
      const rows = p && Array.isArray(p.providers) ? p.providers : [];
      if (!rows.some((r) => r.catalog === provider && r.from === l.source && p!.sources[r.source]?.url === l.url && p!.sources[r.source]?.read === l.checked && says(r) === l.says))
        bad.push(`${at}: its words are not a ${l.source} row of profiles/${l.vendor}.json read from ${l.url} on ${l.checked}`);
    }
  }
  return bad;
}
