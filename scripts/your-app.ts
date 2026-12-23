// Run: pnpm logos:your-app            (writes logos/your-app/: the logos and the font inside /v1/your-app*.svg)
//      pnpm logos:your-app -- --check (changes nothing; fails if a vendor or its logo is gone, or a logo or the font changed)
// One text file per shape, ready to be put into the drawing (lib/your-app.ts) as it is. Each logo is on a white rounded
// square, at 2x for the wide picture and 3x for phones. Making them needs an image library: sharp, the one that comes with
// wrangler. The check does not.
// scripts/geist-subset.ttf is Geist 1.401 (Google Fonts' Latin build; license: THIRD_PARTY_NOTICES.md) cut to plain ASCII and
// the two weights used, with HarfBuzz:
//   hb-subset geist-latin.ttf --unicodes=20-7E --variations="wght=400:500" --layout-features=kern --name-IDs=0,5,13,14 --no-hinting --output-file=scripts/geist-subset.ttf
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { LAYOUT, NAME, needs } from "../lib/your-app.ts";
import index from "../lib/logos.json" with { type: "json" };

const DIR = "logos/your-app", SCALE = { wide: 2, phone: 3 }, QUALITY = 90;
const LOGOS = index as Record<string, { ext: string }>;
const font = readFileSync("scripts/geist-subset.ttf");
const problems: string[] = [];

for (const shape of ["wide", "phone"] as const) {
  const { logo: size } = LAYOUT[shape].card, px = size * SCALE[shape], edge = SCALE[shape] / 2, out = `${DIR}/${shape}.txt`;
  const ids = needs(shape).flatMap((n) => n.vendors);
  const gone = ids.filter((id) => !NAME.has(id) || !Object.hasOwn(LOGOS, id) || !existsSync(`logos/${id}.${LOGOS[id].ext}`));
  if (gone.length) {
    problems.push(`not in the catalogue, or without a logo: ${gone.join(", ")}. Pick another vendor in lib/your-app.ts`);
    continue;
  }
  const file = new Map(ids.map((id) => [id, readFileSync(`logos/${id}.${LOGOS[id].ext}`)]));
  const from = createHash("sha256").update(`${size} ${px} ${QUALITY} ${edge} ${ids}`).update(font);
  for (const bytes of file.values()) from.update(createHash("sha256").update(bytes).digest());
  const head = `<style data-from="${from.digest("hex")}">`;
  if (process.argv.includes("--check")) {
    if (!existsSync(out) || !readFileSync(out, "utf8").startsWith(head)) problems.push(`${out} is missing, or older than a logo, the font or the list of vendors. Run pnpm logos:your-app`);
    continue;
  }
  const wrangler = createRequire(realpathSync("node_modules/wrangler/package.json"));
  const sharp = createRequire(wrangler.resolve("miniflare"))("sharp");
  // A faint white edge half a pixel wide, so a black logo keeps its shape on a dark card.
  const square = (inset: number, opacity = 1) => Buffer.from(`<svg width="${px}" height="${px}"><rect x="${inset}" y="${inset}" width="${px - inset * 2}" height="${px - inset * 2}" rx="${px * 0.237}" fill="#fff" fill-opacity="${opacity}"/></svg>`);
  const images = await Promise.all([...file].map(async ([id, bytes]) => {
    const flat = await sharp(bytes, { density: 300 }).resize(px, px, { fit: "contain", background: "#fff" }).flatten({ background: "#fff" }).png().toBuffer();
    const webp: Buffer = await sharp(flat).composite([{ input: square(edge), blend: "dest-in" }, { input: square(0, 0.35), blend: "dest-over" }]).webp({ quality: QUALITY, alphaQuality: 60, effort: 6, smartSubsample: true }).toBuffer();
    return `<image id="l-${id}" width="${size}" height="${size}" href="data:image/webp;base64,${webp.toString("base64")}"/>`;
  }));
  const text = `${head}@font-face{font-family:Geist;font-weight:400 500;src:url(data:font/ttf;base64,${font.toString("base64")})}</style><defs>${images.join("")}</defs>`;
  mkdirSync(DIR, { recursive: true });
  writeFileSync(out, text);
  console.log(`your app: ${out}, ${ids.length} logos at ${px} pixels, ${Math.round(text.length / 1000)} kB`);
}
for (const p of problems) console.error(`your app: ${p}.`);
if (problems.length) process.exit(1);
if (process.argv.includes("--check")) console.log("your app: the logos and the font are up to date");
