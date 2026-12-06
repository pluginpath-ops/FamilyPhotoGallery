#!/usr/bin/env node
// Make a site's own app icons from artwork you supply, and (with --upload) put them in the site's R2 bucket. The Worker
// then serves them at /api/app/icon-<size>.png (manifest, favicon, header logo) once the site's SITE_ICON var is set;
// without them it draws its own icon (see src/webapp.js). The artwork stays with you: nothing here is a design.
//
//   npm run icons -- --source ~/art/icon.png --env example                 build into ./icons/example/ (git ignores it)
//   ... --upload                  also put the sizes in the site's bucket, as app/icon-<size>.png
//   ... --local                   ... into the local dev bucket instead (npm run dev)
//   ... --background "#2f5fd0"    colour behind transparent parts of the artwork (default white)
//   ... --config other.jsonc      read another config file than wrangler.jsonc
//
// The source is a square PNG (8-bit, not interlaced), at least 512 px, or an .svg when rsvg-convert, magick or
// inkscape is installed. Draw it edge to edge in the site's background and keep everything that matters inside the
// middle 80% circle: Android crops app icons to a circle or rounded shape. Sizes made: see ICON_SIZES in src/webapp.js.
// After uploading, set "SITE_ICON" in the site's vars (change it, e.g. "1" → "2", for each new set so phones fetch the
// new picture) and deploy.
import { writeFileSync, readFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { inflateSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join, resolve, extname } from "node:path";
import { ICON_SIZES, iconKey, encodePng } from "../src/webapp.js";
import { readJsonc } from "./jsonc.mjs";

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A PNG (8-bit grey, grey+alpha, RGB, RGBA or palette; not interlaced) as { w, h, px: RGBA bytes }. */
export function decodePng(bytes) {
  if (bytes.length < 33 || SIG.some((x, i) => bytes[i] !== x)) throw new Error("The source isn't a PNG.");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let w = 0, h = 0, type = 0, palette = null, trns = null;
  const idat = [];
  for (let o = 8; o + 8 <= bytes.length;) {
    const len = dv.getUint32(o), name = String.fromCharCode(...bytes.subarray(o + 4, o + 8)), data = bytes.subarray(o + 8, o + 8 + len);
    if (name === "IHDR") {
      w = dv.getUint32(o + 8); h = dv.getUint32(o + 12); type = data[9];
      if (data[8] !== 8 || data[12] !== 0) throw new Error("Use an 8-bit PNG that isn't interlaced (export it again without those options).");
    } else if (name === "PLTE") palette = data;
    else if (name === "tRNS") trns = data;
    else if (name === "IDAT") idat.push(data);
    else if (name === "IEND") break;
    o += 12 + len;
  }
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!ch || !w || !h || (type === 3 && !palette)) throw new Error("Unsupported PNG colour type.");
  const raw = inflateSync(Buffer.concat(idat)), stride = w * ch, cur = new Uint8Array(stride), prev = new Uint8Array(stride);
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? cur[i - ch] : 0, b = prev[i], c = i >= ch ? prev[i - ch] : 0;
      let p = 0;
      if (f === 1) p = a; else if (f === 2) p = b; else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[i] = (line[i] + p) & 255;
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4, s = x * ch;
      if (type === 6) px.set(cur.subarray(s, s + 4), o);
      else if (type === 2) px.set([cur[s], cur[s + 1], cur[s + 2], 255], o);
      else if (type === 0) px.set([cur[s], cur[s], cur[s], 255], o);
      else if (type === 4) px.set([cur[s], cur[s], cur[s], cur[s + 1]], o);
      else px.set([palette[cur[s] * 3], palette[cur[s] * 3 + 1], palette[cur[s] * 3 + 2], trns?.[cur[s]] ?? 255], o);
    }
    prev.set(cur);
  }
  return { w, h, px };
}

/** Put the picture over a solid colour (so no icon has see-through parts), then shrink it to size×size by averaging. */
export function resize({ w, h, px }, size, background = "#ffffff") {
  const bg = [1, 3, 5].map((i) => parseInt(background.slice(i, i + 2), 16));
  const flat = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) for (let k = 0; k < 3; k++) flat[i * 3 + k] = (px[i * 4 + k] * px[i * 4 + 3] + bg[k] * (255 - px[i * 4 + 3])) / 255;
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const y0 = (y * h) / size, y1 = ((y + 1) * h) / size;
    for (let x = 0; x < size; x++) {
      const x0 = (x * w) / size, x1 = ((x + 1) * w) / size, sum = [0, 0, 0];
      let n = 0;
      for (let yy = Math.floor(y0); yy < Math.ceil(y1); yy++) for (let xx = Math.floor(x0); xx < Math.ceil(x1); xx++) {
        const wt = (Math.min(yy + 1, y1) - Math.max(yy, y0)) * (Math.min(xx + 1, x1) - Math.max(xx, x0));
        for (let k = 0; k < 3; k++) sum[k] += flat[(yy * w + xx) * 3 + k] * wt;
        n += wt;
      }
      out.set([Math.round(sum[0] / n), Math.round(sum[1] / n), Math.round(sum[2] / n), 255], (y * size + x) * 4);
    }
  }
  return out;
}

/** Every size the site serves, as { size: PNG bytes }, from the source PNG's bytes. */
export async function buildIcons(sourceBytes, { background } = {}) {
  const img = decodePng(sourceBytes);
  if (img.w !== img.h) throw new Error(`The source must be square (it is ${img.w}×${img.h}).`);
  if (img.w < 512) throw new Error(`The source must be at least 512×512 (it is ${img.w}×${img.h}).`);
  if (background && !/^#[0-9a-fA-F]{6}$/.test(background)) throw new Error('--background is a colour like "#2f5fd0".');
  const out = {};
  for (const size of ICON_SIZES) out[size] = await encodePng(resize(img, size, background), size, size);
  return out;
}

/** An .svg as PNG bytes, 1024 px wide, with whichever rasteriser is installed. */
function rasteriseSvg(path) {
  const dir = mkdtempSync(join(tmpdir(), "icons-")), out = join(dir, "source.png");
  const tries = [["rsvg-convert", ["-w", "1024", "-h", "1024", "-o", out, path]], ["magick", ["-background", "none", "-density", "384", path, "-resize", "1024x1024", out]],
    ["inkscape", [path, "-w", "1024", "-h", "1024", "-o", out]]];
  try {
    for (const [cmd, a] of tries) { try { execFileSync(cmd, a, { stdio: "ignore" }); return new Uint8Array(readFileSync(out)); } catch {} }
  } finally { rmSync(dir, { recursive: true, force: true }); }
  throw new Error("To use an .svg, install rsvg-convert (librsvg), ImageMagick or Inkscape; or export it as a 1024×1024 PNG yourself.");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const flag = (name) => args.includes(`--${name}`);
  const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const die = (msg) => { console.error(msg); process.exit(1); };

  const source = opt("source") || die("Give your artwork: --source icon.png (a square PNG of at least 512 px, or an .svg). See the top of scripts/build-icons.mjs.");
  const envName = opt("env");
  const out = resolve(opt("out") || join("icons", envName || "default"));
  let icons;
  try {
    const bytes = extname(source).toLowerCase() === ".svg" ? rasteriseSvg(source) : new Uint8Array(readFileSync(source));
    icons = await buildIcons(bytes, { background: opt("background") });
  } catch (e) { die(e.message); }
  mkdirSync(out, { recursive: true });
  const files = ICON_SIZES.map((size) => { const f = join(out, `icon-${size}.png`); writeFileSync(f, icons[size]); return [size, f]; });
  console.log(`Built ${files.length} icons in ${out}`);

  if (flag("upload") || flag("local")) {
    let cfg;
    try { cfg = readJsonc(opt("config") || new URL("../wrangler.jsonc", import.meta.url)); } catch (e) { die(`Couldn't read wrangler.jsonc (${e.message}). Copy wrangler.example.jsonc first (see README.md).`); }
    const site = envName ? cfg.env?.[envName] : cfg;
    if (!site) die(`No site "${envName}" under "env" in wrangler.jsonc.`);
    const bucket = (site.r2_buckets || cfg.r2_buckets || []).find((b) => b.binding === "BUCKET")?.bucket_name;
    if (!bucket) die("No R2 bucket (binding BUCKET) for this site in wrangler.jsonc.");
    for (const [size, f] of files) {
      execFileSync("npx", ["wrangler", "r2", "object", "put", `${bucket}/${iconKey(size)}`, "--file", f, "--content-type", "image/png",
        flag("local") ? "--local" : "--remote", ...(envName ? ["--env", envName] : [])], { stdio: "inherit" });
    }
    const v = (site.vars || {}).SITE_ICON;
    console.log(v ? `Uploaded. Change SITE_ICON (now "${v}") and deploy so phones fetch the new icons.`
      : `Uploaded. Now add "SITE_ICON": "1" to ${envName ? `env.${envName}.vars` : "vars"} in wrangler.jsonc and deploy.`);
  }
}
