// Run: node --experimental-strip-types --no-warnings lib/catalog.check.ts
// The catalogue as the worker serves it: no id twice, every vendor has an https address to read, and a logo or a
// place on the list of vendors known to have none.
import catalog from "./catalog.json" with { type: "json" };
import logos from "./logos.json" with { type: "json" };
import missing from "./logos-missing.json" with { type: "json" };
import { POPULAR } from "./feeds.ts";

const problems: string[] = [];
for (const [label, list] of [["lib/catalog.json", catalog as { id: string; url: string; page: string }[]], ["catalogue", POPULAR]] as const) {
  const seen = new Set<string>();
  for (const v of list) {
    if (!v.id?.trim()) problems.push(`${label}: a vendor has no id`);
    else if (seen.has(v.id)) problems.push(`${label}: ${v.id} is listed twice`);
    seen.add(v.id);
    for (const key of ["url", "page"] as const) {
      try {
        if (new URL(v[key]).protocol !== "https:") problems.push(`${label}: ${v.id} ${key} is not https`);
      } catch {
        problems.push(`${label}: ${v.id} has no ${key}`);
      }
    }
  }
}
// Every vendor has a logo, or is listed in lib/logos-missing.json as one `pnpm logos` could not get. A vendor added
// without either fails here, so a grown catalogue cannot ship with its logos forgotten.
// ponytail: the list is kept by hand; rewrite it from the "still missing" line `pnpm logos` prints.
const ids = new Set(POPULAR.map((v) => v.id));
const missingOk = new Set(missing);
for (const id of ids) if (!(id in logos) && !missingOk.has(id)) problems.push(`${id} has no logo: run pnpm logos, or add it to lib/logos-missing.json`);
for (const id of missingOk) {
  if (!ids.has(id)) problems.push(`lib/logos-missing.json: ${id} is not in the catalogue`);
  else if (id in logos) problems.push(`lib/logos-missing.json: ${id} has a logo now, take it off the list`);
}

for (const p of problems) console.error(p);
if (problems.length) process.exit(1);
console.log(`catalog: ${POPULAR.length} vendors, ids unique, every address https, ${Object.keys(logos).length} logos, ${missingOk.size} known without one`);
