// Vendor logos: the pure part of scripts/logos.ts. Reads the icon files a vendor's own site links (PNG, ICO, SVG),
// picks one, and writes it as a small square PNG, all with node:zlib and no image library. Knows nothing about the
// network, so lib/icon.check.ts can run every rule here on made-up bytes.
import { createHash } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";

export type Image = { w: number; h: number; px: Uint8Array }; // RGBA, 8 bits a channel, rows top to bottom
export type Kind = "png" | "ico" | "svg" | "other";

// Every stored raster is this many pixels square. ponytail: one size for all; a 3x phone shows a chip at about 110
// device pixels, so 128 stays sharp there, and the files stay a few KB.
export const SIZE = 128;
// Smallest source edge accepted as is. A smaller icon is still used, scaled up, when nothing larger exists.
export const GOOD = 64;
// ponytail: bigger files are not read at all, and a bigger SVG is not stored.
export const MAX_BYTES = 512 * 1024;
export const MAX_SVG = 24 * 1024;

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export function sniff(b: Uint8Array): Kind {
  if (b.length >= 8 && PNG_SIG.every((v, i) => b[i] === v)) return "png";
  if (b.length >= 6 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return "ico";
  const head = new TextDecoder().decode(b.subarray(0, 512)).replace(/^\uFEFF/, "").trimStart().toLowerCase();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg")) || (head.startsWith("<!--") && head.includes("<svg"))) return "svg";
  return "other";
}

// ---- PNG ----

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
const crc32 = (b: Uint8Array) => {
  let c = -1;
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};
const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

// Decodes a non-interlaced PNG of any colour type and bit depth. Throws on anything else; the caller skips that icon.
export function decodePng(b: Uint8Array): Image {
  if (sniff(b) !== "png") throw new Error("not a PNG");
  let o = 8, w = 0, h = 0, depth = 0, type = 0, interlace = 0;
  let palette: Uint8Array | undefined, trns: Uint8Array | undefined;
  const idat: Uint8Array[] = [];
  while (o + 8 <= b.length) {
    const len = u32(b, o), name = String.fromCharCode(...b.subarray(o + 4, o + 8)), data = b.subarray(o + 8, o + 8 + len);
    if (name === "IHDR") [w, h, depth, type, interlace] = [u32(data, 0), u32(data, 4), data[8], data[9], data[12]];
    else if (name === "PLTE") palette = data;
    else if (name === "tRNS") trns = data;
    else if (name === "IDAT") idat.push(data);
    else if (name === "IEND") break;
    o += 12 + len;
  }
  if (!w || !h || w > 4096 || h > 4096) throw new Error("bad PNG size");
  if (interlace) throw new Error("interlaced PNG");
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[type];
  if (!channels) throw new Error(`PNG colour type ${type}`);
  const bpp = Math.max(1, (channels * depth) >> 3); // bytes per pixel for filtering
  const stride = Math.ceil((w * channels * depth) / 8);
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length < h * (stride + 1)) throw new Error("short PNG data");
  const rows = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = rows.subarray(y * stride, (y + 1) * stride), up = y ? rows.subarray((y - 1) * stride, y * stride) : new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, c = i >= bpp ? up[i - bpp] : 0, u = up[i];
      let p = src[i];
      if (f === 1) p += a;
      else if (f === 2) p += u;
      else if (f === 3) p += (a + u) >> 1;
      else if (f === 4) {
        const e = a + u - c, pa = Math.abs(e - a), pb = Math.abs(e - u), pc = Math.abs(e - c);
        p += pa <= pb && pa <= pc ? a : pb <= pc ? u : c;
      } else if (f !== 0) throw new Error("bad PNG filter");
      cur[i] = p;
    }
  }
  // One sample, scaled to 8 bits.
  const sample = (y: number, k: number) => {
    const row = y * stride;
    if (depth === 8) return rows[row + k];
    if (depth === 16) return rows[row + k * 2];
    const bit = k * depth, v = (rows[row + (bit >> 3)] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
    return type === 3 ? v : Math.round((v * 255) / ((1 << depth) - 1));
  };
  const key = (k: number) => (trns && trns.length >= k * 2 + 2 ? (depth === 16 ? trns[k * 2] : Math.round((((trns[k * 2] << 8) | trns[k * 2 + 1]) * 255) / ((1 << depth) - 1))) : -1);
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4, s = (k: number) => sample(y, x * channels + k);
      if (type === 3) {
        const i = s(0);
        if (!palette || i * 3 + 2 >= palette.length) throw new Error("bad palette index");
        px.set([palette[i * 3], palette[i * 3 + 1], palette[i * 3 + 2], trns && i < trns.length ? trns[i] : 255], p);
      } else if (type === 0 || type === 4) {
        const g = s(0);
        px.set([g, g, g, type === 4 ? s(1) : g === key(0) ? 0 : 255], p);
      } else {
        const [r, g, bl] = [s(0), s(1), s(2)];
        px.set([r, g, bl, type === 6 ? s(3) : r === key(0) && g === key(1) && bl === key(2) ? 0 : 255], p);
      }
    }
  return { w, h, px };
}

// RGBA in, PNG out. Each row takes whichever filter leaves the smallest sum, as most encoders do.
export function encodePng({ w, h, px }: Image): Uint8Array {
  const stride = w * 4, out = new Uint8Array(h * (stride + 1)), trial = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const cur = px.subarray(y * stride, (y + 1) * stride), up = y ? px.subarray((y - 1) * stride, y * stride) : new Uint8Array(stride);
    let best = Infinity;
    for (let f = 0; f < 5; f++) {
      let sum = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= 4 ? cur[i - 4] : 0, c = i >= 4 ? up[i - 4] : 0, u = up[i];
        const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? u : f === 3 ? (a + u) >> 1 : (() => { const e = a + u - c, pa = Math.abs(e - a), pb = Math.abs(e - u), pc = Math.abs(e - c); return pa <= pb && pa <= pc ? a : pb <= pc ? u : c; })();
        trial[i] = (cur[i] - pred) & 0xff;
        sum += trial[i] < 128 ? trial[i] : 256 - trial[i];
      }
      if (sum < best) {
        best = sum;
        out[y * (stride + 1)] = f;
        out.set(trial, y * (stride + 1) + 1);
      }
    }
  }
  const chunk = (name: string, data: Uint8Array) => {
    const c = new Uint8Array(12 + data.length), v = new DataView(c.buffer);
    v.setUint32(0, data.length);
    c.set(new TextEncoder().encode(name), 4);
    c.set(data, 8);
    v.setUint32(8 + data.length, crc32(c.subarray(4, 8 + data.length)));
    return c;
  };
  const ihdr = new Uint8Array(13), hv = new DataView(ihdr.buffer);
  hv.setUint32(0, w);
  hv.setUint32(4, h);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Uint8Array.from(PNG_SIG), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(out, { level: 9 })), chunk("IEND", new Uint8Array())]);
}

// ---- ICO ----

// The images inside an .ico, largest first. Each is a PNG or an old-style bitmap, decoded here.
export function decodeIco(b: Uint8Array): Image[] {
  if (sniff(b) !== "ico") throw new Error("not an ICO");
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), n = v.getUint16(4, true), out: Image[] = [];
  for (let i = 0; i < n && 6 + i * 16 + 16 <= b.length; i++) {
    const e = 6 + i * 16, size = v.getUint32(e + 8, true), at = v.getUint32(e + 12, true);
    const data = b.subarray(at, at + size);
    try {
      out.push(sniff(data) === "png" ? decodePng(data) : decodeBmp(data));
    } catch {
      // A broken entry is skipped; the others may be fine.
    }
  }
  return out.sort((a, c) => c.w * c.h - a.w * a.h);
}

// The bitmap inside an .ico: a header, then rows bottom to top, then a one-bit mask for the sizes without alpha.
function decodeBmp(b: Uint8Array): Image {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const head = v.getUint32(0, true), w = v.getInt32(4, true), h = Math.abs(v.getInt32(8, true)) / 2, bits = v.getUint16(14, true);
  if (head < 40 || w <= 0 || w > 512 || h <= 0 || h > 512 || v.getUint32(16, true) !== 0) throw new Error("unsupported bitmap");
  const colours = bits <= 8 ? v.getUint32(32, true) || 1 << bits : 0;
  const pal = head, data = head + colours * 4, stride = (((w * bits + 31) >> 5) << 2), mask = data + stride * h, mstride = (((w + 31) >> 5) << 2);
  if (mask > b.length) throw new Error("short bitmap");
  const px = new Uint8Array(w * h * 4);
  let anyAlpha = false;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const row = data + (h - 1 - y) * stride, p = (y * w + x) * 4;
      if (bits === 32) {
        px.set([b[row + x * 4 + 2], b[row + x * 4 + 1], b[row + x * 4], b[row + x * 4 + 3]], p);
        anyAlpha ||= b[row + x * 4 + 3] > 0;
      } else if (bits === 24) px.set([b[row + x * 3 + 2], b[row + x * 3 + 1], b[row + x * 3], 255], p);
      else if (bits === 8 || bits === 4 || bits === 1) {
        const bit = x * bits, i = (b[row + (bit >> 3)] >> (8 - bits - (bit & 7))) & ((1 << bits) - 1), q = pal + i * 4;
        px.set([b[q + 2], b[q + 1], b[q], 255], p);
      } else throw new Error(`bitmap depth ${bits}`);
    }
  // Without alpha in the pixels, the mask says which ones are see-through.
  if (!anyAlpha && mask + mstride * h <= b.length)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) if ((b[mask + (h - 1 - y) * mstride + (x >> 3)] >> (7 - (x & 7))) & 1) px[(y * w + x) * 4 + 3] = 0;
  return { w, h, px };
}

// ---- pixels ----

// Trims fully see-through edges, so a logo drawn small in a big empty canvas still fills the chip.
export function trim(img: Image): Image {
  const { w, h, px } = img;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (px[(y * w + x) * 4 + 3] > 8) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
  if (x1 < 0 || (x0 === 0 && y0 === 0 && x1 === w - 1 && y1 === h - 1)) return img;
  const nw = x1 - x0 + 1, nh = y1 - y0 + 1, out = new Uint8Array(nw * nh * 4);
  for (let y = 0; y < nh; y++) out.set(px.subarray(((y + y0) * w + x0) * 4, ((y + y0) * w + x1 + 1) * 4), y * nw * 4);
  return { w: nw, h: nh, px: out };
}

// Fits the image inside a size-by-size square, centred on a see-through canvas. Shrinking averages each target pixel's
// area with alpha weighting (so see-through pixels lend no colour); growing samples bilinearly.
export function fit(img: Image, size = SIZE): Image {
  const s = Math.min(size / img.w, size / img.h), tw = Math.max(1, Math.round(img.w * s)), th = Math.max(1, Math.round(img.h * s));
  const out = new Uint8Array(size * size * 4), ox = (size - tw) >> 1, oy = (size - th) >> 1;
  const at = (x: number, y: number) => (Math.min(img.h - 1, Math.max(0, y)) * img.w + Math.min(img.w - 1, Math.max(0, x))) * 4;
  for (let ty = 0; ty < th; ty++)
    for (let tx = 0; tx < tw; tx++) {
      const acc = [0, 0, 0, 0];
      let n = 0;
      if (s < 1) {
        const sx0 = Math.floor(tx / s), sx1 = Math.max(sx0 + 1, Math.floor((tx + 1) / s)), sy0 = Math.floor(ty / s), sy1 = Math.max(sy0 + 1, Math.floor((ty + 1) / s));
        for (let y = sy0; y < sy1; y++)
          for (let x = sx0; x < sx1; x++) {
            const p = at(x, y), a = img.px[p + 3];
            acc[0] += img.px[p] * a; acc[1] += img.px[p + 1] * a; acc[2] += img.px[p + 2] * a; acc[3] += a;
            n++;
          }
      } else {
        const fx = (tx + 0.5) / s - 0.5, fy = (ty + 0.5) / s - 0.5, x = Math.floor(fx), y = Math.floor(fy), dx = fx - x, dy = fy - y;
        for (const [xx, yy, wt] of [[x, y, (1 - dx) * (1 - dy)], [x + 1, y, dx * (1 - dy)], [x, y + 1, (1 - dx) * dy], [x + 1, y + 1, dx * dy]]) {
          const p = at(xx, yy), a = img.px[p + 3] * wt;
          acc[0] += img.px[p] * a; acc[1] += img.px[p + 1] * a; acc[2] += img.px[p + 2] * a; acc[3] += a;
        }
        n = 1;
      }
      const q = ((ty + oy) * size + tx + ox) * 4;
      if (acc[3] > 0) out.set([acc[0] / acc[3], acc[1] / acc[3], acc[2] / acc[3], acc[3] / n].map((c) => Math.round(Math.min(255, c))), q);
    }
  return { w: size, h: size, px: out };
}

// What the visible pixels look like. "light": only near-white marks, which vanish on the wall's light chip. "dark": only
// near-black marks. "mixed": anything else. "blank": nothing to see (all clear, or one flat colour edge to edge).
export type Tone = "light" | "dark" | "mixed" | "blank";
export function tone({ px }: Image): Tone {
  let seen = 0, light = 0, dark = 0, clear = 0, flat = true;
  for (let p = 0; p < px.length; p += 4) {
    if (px[p + 3] < 128) {
      clear++;
      continue;
    }
    const y = (0.2126 * px[p] + 0.7152 * px[p + 1] + 0.0722 * px[p + 2]) / 255;
    seen++;
    if (y > 0.86) light++;
    if (y < 0.18) dark++;
    if (Math.abs(px[p] - px[0]) + Math.abs(px[p + 1] - px[1]) + Math.abs(px[p + 2] - px[2]) > 24) flat = false;
  }
  if (!seen || (flat && !clear)) return "blank";
  if (light / seen > 0.97 && clear > 0) return "light";
  if (dark / seen > 0.97 && clear > 0) return "dark";
  return "mixed";
}

// A white mark on a clear background is redrawn in near-black, keeping its shape (its alpha), so it reads on the wall's
// light chip. Only ever applied to a "light" image, so no colour is lost.
export function darken(img: Image): Image {
  const px = img.px.slice();
  for (let p = 0; p < px.length; p += 4) px.set([28, 28, 30], p);
  return { ...img, px };
}

// ---- SVG ----

// An SVG is kept only when it is small and plain: no script, no event handlers, nothing fetched from elsewhere, and no
// colours that change with the reader's light or dark setting (that would turn the mark white on the light chip).
export function svgProblem(text: string): string | undefined {
  if (text.length > MAX_SVG) return "too large";
  const t = text.toLowerCase();
  if (/<script|<foreignobject|\son[a-z]+\s*=|javascript:/.test(t)) return "active content";
  if (/(?:href|src)\s*=\s*["']\s*(?:https?:|\/\/)|url\(\s*["']?\s*(?:https?:|\/\/)|@import/.test(t)) return "outside reference";
  if (t.includes("prefers-color-scheme")) return "changes with dark mode";
  if (!/<svg[^>]*(viewbox|width)/.test(t)) return "no size";
  return undefined;
}

// The root's own width and height are dropped when it has a viewBox, so the mark scales to whatever box shows it and
// never reports a fixed size of its own. Nothing else in the file is touched.
export function scalable(text: string): string {
  return text.replace(/<svg\b[^>]*>/i, (tag) => (/\sviewbox\s*=/i.test(tag) ? tag.replace(/\s(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "") : tag));
}

// Light-only SVG: every fill or stroke colour written in it is white or close to it.
export function svgTone(text: string): "light" | "mixed" {
  const colours = [...text.toLowerCase().matchAll(/(?:fill|stroke|stop-color|color)\s*[:=]\s*["']?\s*(#[0-9a-f]{3,8}|white|black|rgb\([^)]*\)|[a-z]+)/g)].map((m) => m[1]).filter((c) => c !== "none" && c !== "currentcolor" && c !== "transparent");
  const white = (c: string) => c === "white" || /^#f{3}(f{3})?$/.test(c) || /^#f{6}f{2}$/.test(c) || /^rgb\(\s*255\s*,\s*255\s*,\s*255/.test(c);
  return colours.length > 0 && colours.every(white) ? "light" : "mixed";
}

// ---- choosing ----

// Icons that say nothing about the vendor: a hosting platform's own default, served to every status page that has not
// set one. By SHA-256 of the file as served. ponytail: only the defaults seen so far; scripts/logos.ts prints any
// file that several unrelated vendors share, which is how a new one shows up.
export const GENERIC = new Set([
  // Atlassian Statuspage's default apple-touch-icons, 57 to 144 pixels (their file names carry the same hashes).
  "5c491f48c00b91d5cf8b0839521a13b98ba3cd2167c5e0e53040ccf401227556",
  "94327076268b47cc7da838952f5e89a5ed9dcdde2734db231491e328d23e9962",
  "1e9664e05d1a3dc5cd67ee3b3c17215526a04a3b0a2e018bd26c5fa73482392f",
  "5d71ac87ecfc852fef52505af1eade3674709a530e7ed2ddb3ff44ab62db52f7",
  "f140e6b87ce676b2388742ebce8292476ba938f73a49c4c15e86565a224bb93d",
  // Better Stack status pages' "operational" favicon: a white tick on green.
  "4a98629aac4c4be550d1c9eebbdade51ed628b4b9841ad08ffc8e326477448d7",
  // StatusIQ's default status-page favicon: a clipboard and a megaphone.
  "6100099afc8541bccb29d0263e9f4edcaa6d67d627b2b76669a8340977e7d582",
]);
export const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

// One icon a vendor's site offered, already read. `where` is "site" (the vendor's own domain) or "status" (its status page).
export type Found = { url: string; where: "site" | "status"; rel: string; bytes: Uint8Array };
export type Choice = { file: Uint8Array; ext: "png" | "svg"; from: Found; source: string; tone: Tone; darkened: boolean; edge: number };

// Picks one icon from everything found, and makes the file to store. Rules, in order:
// 1. A square raster at least GOOD pixels wide that is not blank wins; the vendor's own domain before its status page,
//    then the larger source. A "light" one is darkened (see darken).
// 2. Else a plain SVG (see svgProblem), unless it is light-only.
// 3. Else the largest small raster (at least 16 pixels), scaled up.
export function choose(found: Found[]): Choice | undefined {
  type R = { f: Found; img: Image; tone: Tone };
  const rasters: R[] = [];
  const svgs: Found[] = [];
  for (const f of found) {
    if (GENERIC.has(sha256(f.bytes))) continue;
    const kind = sniff(f.bytes);
    try {
      const imgs = kind === "png" ? [decodePng(f.bytes)] : kind === "ico" ? decodeIco(f.bytes).slice(0, 1) : [];
      for (const raw of imgs) {
        const t = tone(raw); // judged with its clear edges, which trimming would drop
        if (t !== "blank" && raw.w / raw.h < 1.25 && raw.h / raw.w < 1.25) rasters.push({ f, img: raw, tone: t });
      }
    } catch {
      // Not readable: skipped.
    }
    if (kind === "svg") svgs.push(f);
  }
  const edge = (r: R) => Math.min(r.img.w, r.img.h);
  const order = (a: R, b: R) => (a.f.where === b.f.where ? 0 : a.f.where === "site" ? -1 : 1) || edge(b) - edge(a);
  const make = (r: R): Choice => {
    const t = r.tone;
    // A small source is scaled up only to GOOD pixels; blowing it up further adds bytes, not detail.
    const img = fit(trim(r.img), edge(r) >= GOOD ? SIZE : GOOD);
    return { file: encodePng(t === "light" ? darken(img) : img), ext: "png", from: r.f, source: `${r.img.w}x${r.img.h} ${sniff(r.f.bytes)}`, tone: t, darkened: t === "light", edge: edge(r) };
  };
  const big = rasters.filter((r) => edge(r) >= GOOD).sort(order);
  if (big.length) return make(big[0]);
  for (const f of svgs) {
    const text = new TextDecoder().decode(f.bytes);
    if (!svgProblem(text) && svgTone(text) !== "light") return { file: new TextEncoder().encode(scalable(text)), ext: "svg", from: f, source: "svg", tone: "mixed", darkened: false, edge: 0 };
  }
  const small = rasters.filter((r) => edge(r) >= 16).sort(order);
  return small.length ? make(small[0]) : undefined;
}

// ---- reading pages ----

// The icons a page's HTML links, best kinds first. `base` resolves relative addresses.
export function linkedIcons(html: string, base: string): { url: string; rel: string }[] {
  const out: { url: string; rel: string; rank: number }[] = [];
  // The whole document: some frameworks stream <link> tags into the body.
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0], attr = (n: string) => new RegExp(`\\s${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)?.slice(1).find((x) => x !== undefined);
    const rel = (attr("rel") ?? "").toLowerCase().trim(), href = attr("href");
    if (!href || href.startsWith("data:")) continue;
    const rank = rel.includes("apple-touch-icon") ? 0 : rel === "manifest" ? 1 : /(^|\s)icon(\s|$)/.test(rel) ? 2 : -1;
    if (rank < 0) continue;
    try {
      const url = new URL(href.replace(/&amp;/g, "&"), base);
      if (url.protocol === "https:") out.push({ url: url.href, rel: rel === "manifest" ? "manifest" : rel.includes("apple") ? "apple-touch-icon" : "icon", rank });
    } catch {
      // A broken address is skipped.
    }
  }
  return out.sort((a, b) => a.rank - b.rank).map(({ url, rel }) => ({ url, rel }));
}

// Icons listed in a web app manifest, largest first, monochrome and maskable-only ones skipped.
export function manifestIcons(json: string, base: string): string[] {
  try {
    const m = JSON.parse(json) as { icons?: { src?: string; sizes?: string; purpose?: string }[] };
    return (m.icons ?? [])
      .filter((i) => i.src && !/monochrome/.test(i.purpose ?? "") && (i.purpose ?? "any").split(/\s+/).includes("any"))
      .map((i) => ({ url: new URL(i.src!, base), px: Math.max(0, ...(i.sizes ?? "").split(/\s+/).map((s) => parseInt(s, 10) || 0)) }))
      .filter((i) => i.url.protocol === "https:")
      .sort((a, b) => Math.abs(a.px - 192) - Math.abs(b.px - 192))
      .map((i) => i.url.href);
  } catch {
    return [];
  }
}

// robots.txt, for one path: the group for our name if there is one, else the `*` group; the longest matching rule
// wins, Allow on a tie, `*` and `$` understood (RFC 9309).
export function robotsAllow(txt: string, path: string, agent = "statuswire"): boolean {
  type G = { agents: string[]; rules: { allow: boolean; pat: string }[] };
  const groups: G[] = [];
  let cur: G | undefined, inAgents = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim(), i = line.indexOf(":");
    if (i < 0) continue;
    const key = line.slice(0, i).trim().toLowerCase(), val = line.slice(i + 1).trim();
    if (key === "user-agent") {
      if (!inAgents || !cur) groups.push((cur = { agents: [], rules: [] }));
      cur.agents.push(val.toLowerCase());
      inAgents = true;
    } else if ((key === "allow" || key === "disallow") && cur) {
      inAgents = false;
      if (val) cur.rules.push({ allow: key === "allow", pat: val });
    } else inAgents = false;
  }
  const mine = groups.filter((g) => g.agents.some((a) => a !== "*" && agent.toLowerCase().includes(a)));
  const rules = (mine.length ? mine : groups.filter((g) => g.agents.includes("*"))).flatMap((g) => g.rules);
  const match = (pat: string) => new RegExp("^" + pat.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$|\$$/, "$")).test(path);
  let best: { allow: boolean; len: number } = { allow: true, len: -1 };
  for (const r of rules) if (match(r.pat) && (r.pat.length > best.len || (r.pat.length === best.len && r.allow))) best = { allow: r.allow, len: r.pat.length };
  return best.allow;
}
