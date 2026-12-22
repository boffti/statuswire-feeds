// Run: pnpm dependencies
// Writes lib/dependencies.json (the dependency map, lib/dependencies.ts) and lib/graph.json (the same for every
// catalogue vendor) from profiles/. Reads no network.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { build } from "../lib/dependencies.ts";
import { POPULAR } from "../lib/feeds.ts";
import type { Profile } from "../lib/profile.ts";

export const read = (dir = "profiles") =>
  readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "sources.json").map((f) => JSON.parse(readFileSync(`${dir}/${f}`, "utf8")) as Profile);
export const CATALOG = POPULAR.map((v) => v.id); // the whole catalogue, hand-checked entries included
export const render = (profiles: Profile[], targets?: readonly string[]) => JSON.stringify(build(profiles, targets), null, 1) + "\n";

if (import.meta.main) {
  const out = render(read());
  writeFileSync("lib/dependencies.json", out);
  const graph = render(read(), CATALOG);
  writeFileSync("lib/graph.json", graph);
  const g = JSON.parse(graph) as ReturnType<typeof build>;
  console.log(`graph: ${Object.values(g.providers).flat().length} links to ${Object.keys(g.providers).length} vendors`);
  const deps = JSON.parse(out) as ReturnType<typeof build>;
  console.log(Object.entries(deps.providers).map(([p, l]) => `${p} ${l.length}`).join(", "));
}
