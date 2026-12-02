// Makes test/fixtures/phash/*.pgm: the 128×128 grey grids (see public/js/lib/phash.js) of a synthetic photo, of
// copies of it edited with macOS `sips` and real JPEG re-encoding, and of unrelated photos. The tests read these
// grids, so they run anywhere without an image decoder. macOS only (needs sips). Run: node scripts/make-phash-fixtures.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scene, writeBmp, readBmp, writePgm } from "../test/scene.mjs";
import { grid, GRID } from "../public/js/lib/phash.js";

const OUT = new URL("../test/fixtures/phash/", import.meta.url).pathname;
const W = 1200, H = 800;
const tmp = mkdtempSync(join(tmpdir(), "phash-"));
const sips = (...args) => execFileSync("sips", args, { stdio: "pipe" });
const toJpeg = (src, dst, q) => sips("-s", "format", "jpeg", "-s", "formatOptions", String(q), src, "--out", dst);
const pixels = (jpg) => { const bmp = join(tmp, "read.bmp"); sips("-s", "format", "bmp", jpg, "--out", bmp); return readBmp(readFileSync(bmp)); };
function photo(seed, name, q = 92) {
  const bmp = join(tmp, `${name}.bmp`), jpg = join(tmp, `${name}.jpg`);
  writeFileSync(bmp, writeBmp(scene(seed, W, H), W, H));
  toJpeg(bmp, jpg, q);
  return jpg;
}
/** Change the pixels in JS (sips has no brightness or contrast), then re-encode. */
function adjust(jpg, name, fn, q = 85) {
  const p = pixels(jpg);
  for (let i = 0; i < p.data.length; i += 4) for (let k = 0; k < 3; k++) p.data[i + k] = fn(p.data[i + k]);
  const bmp = join(tmp, `${name}.bmp`), out = join(tmp, `${name}.jpg`);
  writeFileSync(bmp, writeBmp(p.data, p.width, p.height));
  toJpeg(bmp, out, q);
  return out;
}
function edit(src, name, ...args) {
  const out = join(tmp, `${name}.jpg`);
  sips(...args, src, "--out", out);
  return out;
}

const orig = photo(7, "original");
const files = {
  original: orig,
  bright30: adjust(orig, "bright30", (v) => v * 1.3),
  contrast: adjust(orig, "contrast", (v) => (v - 128) * 1.4 + 128),
  faded: adjust(orig, "faded", (v) => v * 0.6 + 80),
  quality60: edit(orig, "quality60", "-s", "format", "jpeg", "-s", "formatOptions", "60"),
  resized: edit(orig, "resized", "-z", "400", "600"),
  bw: edit(orig, "bw", "-m", "/System/Library/ColorSync/Profiles/Generic Gray Profile.icc"),
  crop10: edit(orig, "crop10", "-c", String(H * 0.9), String(W * 0.9)),
  cropside: edit(orig, "cropside", "-c", String(H), String(W * 0.9), "--cropOffset", "0", String(W * 0.1)),
  cropcorner: edit(orig, "cropcorner", "-c", String(H * 0.93), String(W * 0.93), "--cropOffset", String(H * 0.07), String(W * 0.07)),
  border: edit(orig, "border", "-p", String(H * 1.08), String(W * 1.08), "--padColor", "FFFFFF"),
  rotated: edit(orig, "rotated", "-r", "90"),
  mirrored: edit(orig, "mirrored", "-f", "horizontal"),
};
files.combo = edit(adjust(edit(orig, "combo1", "-c", String(H * 0.94), String(W * 0.95), "--cropOffset", "20", "30"), "combo2", (v) => v * 1.2 - 10), "combo", "-s", "format", "jpeg", "-s", "formatOptions", "60");
for (const seed of [11, 12, 13, 14, 15]) files[`other${seed}`] = photo(seed, `other${seed}`, 88);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
for (const [name, jpg] of Object.entries(files)) {
  const p = pixels(jpg);
  writeFileSync(join(OUT, `${name}.pgm`), writePgm(grid(p.data, p.width, p.height), GRID, GRID));
}
rmSync(tmp, { recursive: true, force: true });
console.log(`Wrote ${Object.keys(files).length} grids to ${OUT}`);
