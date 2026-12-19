// Matching a name someone typed to the catalogue. Used by the wall-file check (lib/wall-file.ts) and the MCP server.
export type Named = { id: string; name: string; domain?: string };

export const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
function distance(a: string, b: string) {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return d[b.length];
}

// The closest catalogue entries to a name that matched nothing: containment first, then spelling distance.
export function suggest(written: string, catalog: Named[], n = 3) {
  const q = norm(written);
  if (!q) return [];
  const keys = (v: Named) => [v.id, v.name, v.domain?.split(".")[0] ?? ""].map(norm).filter(Boolean);
  return catalog
    .map((v) => {
      const ks = keys(v);
      const score = ks.some((k) => k.includes(q) || q.includes(k)) ? 0 : Math.min(...ks.map((k) => distance(q, k) / Math.max(q.length, k.length)));
      return { v, score };
    })
    .filter((x) => x.score <= 0.4)
    .sort((a, b) => a.score - b.score || a.v.name.localeCompare(b.v.name))
    .slice(0, n)
    .map(({ v }) => ({ id: v.id, name: v.name }));
}
