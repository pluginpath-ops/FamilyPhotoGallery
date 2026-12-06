#!/usr/bin/env node
// Build (and with --upload, install) a site's own app icons: the PNGs the site serves at /api/app/icon-<size>.png
// instead of the drawn sun and hills, once its SITE_ICON var is set (see src/webapp.js).
//
//   npm run icons -- --env palmer --design barn --letter P            build into ./icons/palmer/ (git ignores it)
//   ... --upload                              also put them in the site's R2 bucket (app/icon-<size>.png)
//   ... --local                               ... into the local dev bucket instead (npm run dev)
//   ... --config other.jsonc                  read another config file than wrangler.jsonc
//
// Designs are in scripts/icon-designs/: vector shapes, rasterised here (4×4 samples a pixel), so no font or image
// library is needed. After uploading, set "SITE_ICON" in the site's vars (change it, e.g. "1" → "2", for each new
// set, so phones fetch the new picture) and deploy.
import { writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { ICON_SIZES, iconKey, encodePng } from "../src/webapp.js";
import { readJsonc } from "./jsonc.mjs";

const SS = 4; // samples per pixel, each way

/** Fill polygons (nonzero winding) over RGBA pixels in `color`, coordinates 0..1. */
export function fill(px, size, polys, color) {
  const rgb = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  const cover = new Float32Array(size * size), n = size * SS;
  const edges = [];
  for (const p of polys) for (let i = 0; i < p.length; i++) {
    const [x0, y0] = p[i], [x1, y1] = p[(i + 1) % p.length];
    if (y0 !== y1) edges.push([x0 * n, y0 * n, x1 * n, y1 * n]);
  }
  for (let sy = 0; sy < n; sy++) {
    const y = sy + 0.5, xs = [];
    for (const [x0, y0, x1, y1] of edges) {
      if ((y0 <= y && y < y1) || (y1 <= y && y < y0)) xs.push([x0 + ((y - y0) * (x1 - x0)) / (y1 - y0), y1 > y0 ? 1 : -1]);
    }
    xs.sort((a, b) => a[0] - b[0]);
    let w = 0;
    for (let k = 0; k < xs.length - 1; k++) {
      w += xs[k][1];
      if (!w) continue;
      const a = Math.max(0, Math.ceil(xs[k][0] - 0.5)), b = Math.min(n - 1, Math.ceil(xs[k + 1][0] - 0.5) - 1);
      for (let sx = a; sx <= b; sx++) cover[((sy / SS) | 0) * size + ((sx / SS) | 0)] += 1 / (SS * SS);
    }
  }
  for (let i = 0; i < cover.length; i++) {
    const t = Math.min(1, cover[i]);
    if (!t) continue;
    for (let k = 0; k < 3; k++) px[i * 4 + k] = Math.round(px[i * 4 + k] * (1 - t) + rgb[k] * t);
    px[i * 4 + 3] = 255;
  }
}

/** A design's picture at one size, as RGBA pixels. */
export function render(design, size, opts) {
  const px = new Uint8Array(size * size * 4);
  for (const s of design.shapes(size, opts)) fill(px, size, s.polys, s.color);
  return px;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const flag = (name) => args.includes(`--${name}`);
  const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const die = (msg) => { console.error(msg); process.exit(1); };

  const designName = opt("design") || die("Give a design: --design barn (see scripts/icon-designs/).");
  if (!/^[a-z0-9-]+$/.test(designName)) die("A design is a file name in scripts/icon-designs/, like barn.");
  const design = await import(`./icon-designs/${designName}.mjs`).catch(() => die(`No design "${designName}" in scripts/icon-designs/.`));
  const envName = opt("env");
  const out = resolve(opt("out") || join("icons", envName || "default"));
  mkdirSync(out, { recursive: true });
  const files = [];
  for (const size of ICON_SIZES) {
    let png;
    try { png = await encodePng(render(design, size, { letter: opt("letter") }), size, size); } catch (e) { die(e.message); }
    const f = join(out, `icon-${size}.png`);
    writeFileSync(f, png);
    files.push([size, f]);
  }
  console.log(`Built ${files.length} icons in ${out}`);

  if (flag("upload") || flag("local")) {
    let cfg;
    try { cfg = readJsonc(opt("config") || new URL("../wrangler.jsonc", import.meta.url)); } catch (e) { die(`Couldn't read wrangler.jsonc (${e.message}).`); }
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
