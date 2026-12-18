// Run: node --experimental-strip-types --no-warnings lib/icon.check.ts
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { choose, decodeIco, GENERIC, sha256, decodePng, encodePng, fit, type Found, type Image, linkedIcons, manifestIcons, robotsAllow, SIZE, sniff, scalable, svgProblem, svgTone, tone, trim } from "./icon.ts";

// A square of one colour with a clear border, or a filled square edge to edge.
const square = (n: number, rgb: number[], border = 0): Image => {
  const px = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (x >= border && y >= border && x < n - border && y < n - border) px.set([...rgb, 255], (y * n + x) * 4);
  return { w: n, h: n, px };
};
const two = (n: number) => {
  const img = square(n, [0, 0, 0], 2);
  for (let y = 2; y < n - 2; y++) for (let x = 2; x < n / 2; x++) img.px.set([230, 60, 20, 255], (y * n + x) * 4);
  return img;
};

// PNG out and back in gives the same pixels.
const logo = two(40);
assert.deepEqual(decodePng(encodePng(logo)), logo);
assert.equal(sniff(encodePng(logo)), "png");

// An .ico holding a PNG and an old 32-bit bitmap: both read, largest first.
const bmp = (img: Image) => {
  const head = 40, b = new Uint8Array(head + img.w * img.h * 4 + Math.ceil(img.w / 32) * 4 * img.h), v = new DataView(b.buffer);
  v.setUint32(0, head, true); v.setInt32(4, img.w, true); v.setInt32(8, img.h * 2, true); v.setUint16(12, 1, true); v.setUint16(14, 32, true);
  for (let y = 0; y < img.h; y++)
    for (let x = 0; x < img.w; x++) {
      const p = (y * img.w + x) * 4, q = head + ((img.h - 1 - y) * img.w + x) * 4;
      b.set([img.px[p + 2], img.px[p + 1], img.px[p], img.px[p + 3]], q);
    }
  return b;
};
const ico = (...files: Uint8Array[]) => {
  const head = 6 + 16 * files.length, b = new Uint8Array(head + files.reduce((s, f) => s + f.length, 0)), v = new DataView(b.buffer);
  v.setUint16(2, 1, true); v.setUint16(4, files.length, true);
  let at = head;
  files.forEach((f, i) => { v.setUint32(6 + i * 16 + 8, f.length, true); v.setUint32(6 + i * 16 + 12, at, true); b.set(f, at); at += f.length; });
  return b;
};
const small = two(16);
const both = decodeIco(ico(bmp(small), encodePng(logo)));
assert.equal(sniff(ico(bmp(small))), "ico");
assert.deepEqual(both.map((i) => i.w), [40, 16]);
assert.deepEqual(both[1], small);

// Trimming drops clear edges; fitting makes a SIZE square, shrinking or growing.
assert.deepEqual([trim(square(20, [9, 9, 9], 5)).w, trim(square(20, [9, 9, 9], 5)).h], [10, 10]);
for (const n of [16, 40, 300]) assert.deepEqual([fit(two(n)).w, fit(two(n)).h], [SIZE, SIZE]);
// Shrinking does not pull colour in from clear pixels: the fitted mark is still pure black at its centre.
const big = fit(square(300, [0, 0, 0], 50));
assert.deepEqual([...big.px.subarray(((SIZE / 2) * SIZE + SIZE / 2) * 4, ((SIZE / 2) * SIZE + SIZE / 2) * 4 + 4)], [0, 0, 0, 255]);

// Tone: white on clear is "light", black on clear "dark", a flat square edge to edge "blank".
assert.equal(tone(square(32, [255, 255, 255], 4)), "light");
assert.equal(tone(square(32, [250, 250, 248], 4)), "light");
assert.equal(tone(square(32, [10, 10, 10], 4)), "dark");
assert.equal(tone(two(32)), "mixed");
assert.equal(tone(square(32, [120, 120, 120])), "blank");
assert.equal(tone(square(32, [0, 0, 0], 16)), "blank"); // nothing visible at all

// Choosing: the vendor's own domain beats its status page, a 64-pixel icon beats a bigger-but-blank one and any small
// one, and a white mark is darkened so the light chip shows it.
const f = (where: Found["where"], img: Image, url = `${where}-${img.w}`): Found => ({ url, where, rel: "icon", bytes: encodePng(img) });
assert.equal(choose([f("status", two(180)), f("site", two(64))])?.from.url, "site-64");
assert.equal(choose([f("site", square(256, [200, 200, 200])), f("site", two(32)), f("status", two(64))])?.from.url, "status-64");
assert.equal(choose([f("site", two(16)), f("site", two(32))])?.from.url, "site-32"); // small ones only: the larger
const white = choose([f("site", square(96, [255, 255, 255], 10))])!;
assert.equal(white.darkened, true);
const mid = ((SIZE / 2) * SIZE + SIZE / 2) * 4;
assert.deepEqual([...decodePng(white.file).px.subarray(mid, mid + 4)], [28, 28, 30, 255]);
assert.equal(choose([f("site", square(96, [255, 255, 255]))]), undefined); // a plain white square says nothing
assert.equal(choose([f("site", two(64))])!.file.length < 4000, true);
// A platform's default icon is never chosen, however good it looks.
{
  const plain = f("status", two(144));
  GENERIC.add(sha256(plain.bytes));
  assert.equal(choose([plain]), undefined);
  assert.equal(choose([plain, f("site", two(32))])?.from.url, "site-32");
  GENERIC.delete(sha256(plain.bytes));
}
// Wide images are not icons.
assert.equal(choose([f("site", { w: 200, h: 60, px: new Uint8Array(200 * 60 * 4).fill(90) })]), undefined);

// SVG: kept only when small and plain.
const svg = (s: string) => ({ url: "s", where: "site" as const, rel: "icon", bytes: new TextEncoder().encode(s) });
const plain = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path fill="#0a0" d="M0 0h10v10z"/></svg>';
assert.equal(svgProblem(plain), undefined);
assert.equal(choose([svg(plain)])?.ext, "svg");
assert.equal(choose([svg(plain), f("site", two(64))])?.ext, "png"); // a good raster still wins
assert.match(svgProblem(plain.replace("<path", "<script>x()</script><path"))!, /active/);
assert.match(svgProblem(plain.replace("<path", '<path onload="x()"'))!, /active/);
assert.match(svgProblem(plain.replace("<path", '<image href="https://elsewhere.example/a.png"/><path'))!, /outside/);
assert.match(svgProblem(plain.replace("<path", "<style>@media (prefers-color-scheme: dark){path{fill:#fff}}</style><path"))!, /dark mode/);
assert.equal(svgTone(plain.replace("#0a0", "#FFF")), "light");
assert.equal(scalable('<svg width="48" height=\'48\' viewBox="0 0 48 48" fill="none"><rect width="48" height="48"/></svg>'), '<svg viewBox="0 0 48 48" fill="none"><rect width="48" height="48"/></svg>');
assert.equal(scalable('<svg width="48" height="48"><path/></svg>'), '<svg width="48" height="48"><path/></svg>'); // no viewBox: kept as is
assert.equal(choose([svg(plain.replace("#0a0", "white"))]), undefined);

// Reading pages: linked icons, apple-touch first; manifest icons nearest 192 pixels first.
const html = `<head><link rel="icon" href="/favicon-32.png" sizes="32x32"><link rel='apple-touch-icon' href=apple.png>
  <link rel="manifest" href="/site.webmanifest"><link rel="stylesheet" href="/a.css"><link rel="icon" href="data:image/png;base64,AA"></head>`;
assert.deepEqual(linkedIcons(html, "https://www.example.com/en/"), [
  { url: "https://www.example.com/en/apple.png", rel: "apple-touch-icon" },
  { url: "https://www.example.com/site.webmanifest", rel: "manifest" },
  { url: "https://www.example.com/favicon-32.png", rel: "icon" },
]);
assert.deepEqual(manifestIcons(JSON.stringify({ icons: [{ src: "/512.png", sizes: "512x512" }, { src: "/192.png", sizes: "192x192" }, { src: "/m.png", sizes: "192x192", purpose: "maskable" }] }), "https://x.example/a/m.json"), ["https://x.example/192.png", "https://x.example/512.png"]);
assert.deepEqual(manifestIcons("not json", "https://x.example/"), []);

// robots.txt: longest match wins, Allow on a tie, our own group before `*`, wildcards and `$`.
const robots = "User-agent: *\nDisallow: /\nAllow: /favicon.ico$\nAllow: /*.png\n\nUser-agent: Googlebot\nAllow: /";
assert.equal(robotsAllow(robots, "/"), false);
assert.equal(robotsAllow(robots, "/favicon.ico"), true);
assert.equal(robotsAllow(robots, "/favicon.ico?x"), false);
assert.equal(robotsAllow(robots, "/img/a.png"), true);
assert.equal(robotsAllow("User-agent: statuswire\nDisallow: /x\n\nUser-agent: *\nDisallow: /", "/"), true);
assert.equal(robotsAllow("User-agent: a\nUser-agent: *\nDisallow: /private", "/private/x"), false);
assert.equal(robotsAllow("", "/anything"), true);

// The stored logos, if any: every one listed in lib/logos.json exists, is small, and is the kind it says.
if (existsSync("lib/logos.json")) {
  const index = JSON.parse(readFileSync("lib/logos.json", "utf8")) as Record<string, { ext: string }>;
  for (const [id, e] of Object.entries(index)) {
    const file = `logos/${id}.${e.ext}`;
    assert.ok(existsSync(file), file);
    assert.ok(statSync(file).size <= 24 * 1024, `${file} is ${statSync(file).size} bytes`);
    assert.equal(sniff(readFileSync(file)), e.ext, file);
  }
}
console.log("icons: all checks passed");
