// Run: pnpm dependencies
// Writes lib/dependencies.json (the dependency map, lib/dependencies.ts) from profiles/. Reads no network.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { build } from "../lib/dependencies.ts";
import type { Profile } from "../lib/profile.ts";

export const read = (dir = "profiles") =>
  readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "sources.json").map((f) => JSON.parse(readFileSync(`${dir}/${f}`, "utf8")) as Profile);
export const render = (profiles: Profile[]) => JSON.stringify(build(profiles), null, 1) + "\n";

if (import.meta.main) {
  const out = render(read());
  writeFileSync("lib/dependencies.json", out);
  const deps = JSON.parse(out) as ReturnType<typeof build>;
  console.log(Object.entries(deps.providers).map(([p, l]) => `${p} ${l.length}`).join(", "));
}
