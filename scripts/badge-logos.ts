// Run: pnpm logos:small            (writes logos/small/: a copy of every logo, for the badge)
//      pnpm logos:small -- --check (changes nothing; fails if a copy is missing, extra or out of date)
// The status badge carries its vendor's logo inside the SVG, so the 128-pixel PNGs in logos/ would make a badge
// 5 to 30 KB. The badge draws the logo 12 pixels wide, so it uses these 48-pixel copies instead (sharp up to a 4x
// screen), which keep it to a few KB. Made from the files in logos/ with lib/icon.ts: no image library, no network.
// An SVG logo is copied as it is, since it is already small; one over SVG_MAX bytes gets no copy and its badge no logo.
// ponytail: two SVG logos (about 18 KB each, many paths) are left out that way. Drawing them as small PNGs would
// need a renderer, which this project does not have.
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { decodePng, encodePng, fit } from "../lib/icon.ts";
import index from "../lib/logos.json" with { type: "json" };

export const SMALL = 48;
export const SVG_MAX = 6 * 1024;
const DIR = "logos/small";
const check = process.argv.includes("--check");
const entries = Object.entries(index as Record<string, { ext: string }>);
const svgs = entries.filter(([id, e]) => e.ext === "svg" && readFileSync(`logos/${id}.svg`).length <= SVG_MAX).map(([id]) => `${id}.svg`);
const pngs = entries.filter(([, e]) => e.ext === "png").map(([id]) => id);
const want = new Set([...pngs.map((id) => `${id}.png`), ...svgs]);

const problems: string[] = [];
if (!check) mkdirSync(DIR, { recursive: true });
for (const name of svgs) {
  const file = `${DIR}/${name}`, original = readFileSync(`logos/${name}`);
  if (!check) writeFileSync(file, original);
  else if (!existsSync(file) || !readFileSync(file).equals(original)) problems.push(`${file} is missing or does not match logos/${name}`);
}
for (const id of pngs) {
  const small = fit(decodePng(readFileSync(`logos/${id}.png`)), SMALL);
  const file = `${DIR}/${id}.png`;
  if (!check) writeFileSync(file, encodePng(small));
  else if (!existsSync(file)) problems.push(`${file} is missing`);
  // Pixels, not bytes, are compared: another zlib may pack the same picture differently.
  else if (!Buffer.from(decodePng(readFileSync(file)).px).equals(Buffer.from(small.px))) problems.push(`${file} does not match logos/${id}.png`);
}
for (const f of existsSync(DIR) ? readdirSync(DIR) : []) {
  if (want.has(f)) continue;
  if (check) problems.push(`${DIR}/${f} has no logo in lib/logos.json`);
  else unlinkSync(`${DIR}/${f}`);
}
for (const p of problems) console.error(`badge logos: ${p}. Run pnpm logos:small.`);
if (problems.length) process.exit(1);
console.log(check ? "badge logos: all checks passed" : `badge logos: wrote ${pngs.length} PNG copies at ${SMALL} pixels and ${svgs.length} SVG copies`);
