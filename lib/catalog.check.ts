// Run: node --experimental-strip-types --no-warnings lib/catalog.check.ts
// The catalogue as the worker serves it: no id twice, and every vendor has an https address to read.
import catalog from "./catalog.json" with { type: "json" };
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
for (const p of problems) console.error(p);
if (problems.length) process.exit(1);
console.log(`catalog: ${POPULAR.length} vendors, ids unique, every address https`);
