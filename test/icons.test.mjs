// A site's own icons: the build script (scripts/build-icons.mjs) turns the admin's artwork into the sizes the Worker
// serves when SITE_ICON is set. The tests make their own artwork; the repo carries none.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { buildIcons, decodePng, resize } from "../scripts/build-icons.mjs";
import { ICON_SIZES, encodePng, iconKey } from "../src/webapp.js";

/** A 512×512 test picture: `bg` everywhere (alpha `a`), a 100×100 square of `fg` in the middle. */
const art = (bg, fg, a = 255, n = 512) => {
  const px = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const mid = Math.abs(x - n / 2) < 50 && Math.abs(y - n / 2) < 50;
    px.set([...(mid ? fg : bg), mid ? 255 : a], (y * n + x) * 4);
  }
  return px;
};
const size = (png) => { const dv = new DataView(png.buffer, png.byteOffset); return [dv.getUint32(16), dv.getUint32(20)]; };

test("icons: every size the site serves is built, as a PNG of exactly that size, keeping the artwork's colours", async () => {
  const src = await encodePng(art([0x2f, 0x5f, 0xd0], [255, 255, 255]), 512, 512);
  const icons = await buildIcons(src);
  assert.deepEqual(Object.keys(icons).map(Number), ICON_SIZES);
  for (const s of ICON_SIZES) {
    assert.deepEqual(size(icons[s]), [s, s]);
    const back = decodePng(icons[s]);
    assert.deepEqual([...back.px.subarray(0, 4)], [0x2f, 0x5f, 0xd0, 255], `${s}: corner colour kept`);
    const mid = ((s >> 1) * s + (s >> 1)) * 4;
    assert.deepEqual([...back.px.subarray(mid, mid + 4)], [255, 255, 255, 255], `${s}: centre kept`);
  }
  assert.equal(iconKey(192), "app/icon-192.png", "the key prefix the Worker reads");
});

test("icons: transparent artwork is put on --background, so no icon has see-through parts", async () => {
  const src = await encodePng(art([0, 0, 0], [255, 0, 0], 0), 512, 512);
  const white = decodePng((await buildIcons(src))[192]);
  assert.deepEqual([...white.px.subarray(0, 4)], [255, 255, 255, 255], "white by default");
  const blue = decodePng((await buildIcons(src, { background: "#0000ff" }))[192]);
  assert.deepEqual([...blue.px.subarray(0, 4)], [0, 0, 255, 255]);
  await assert.rejects(buildIcons(src, { background: "blue" }), /--background/);
});

test("icons: sources that can't make a good icon say why", async () => {
  await assert.rejects(buildIcons(new TextEncoder().encode("<svg></svg>" + " ".repeat(40))), /isn't a PNG/);
  await assert.rejects(buildIcons(await encodePng(art([1, 2, 3], [4, 5, 6], 255, 256), 256, 256)), /at least 512/);
  const wide = await encodePng(new Uint8Array(600 * 520 * 4), 600, 520);
  await assert.rejects(buildIcons(wide), /square/);
});

test("icons: PNGs from other tools decode (RGB with the Sub filter, palette with transparency-free colours)", () => {
  const be32 = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const png = (w, h, type, rows, extra = []) => {
    const chunk = (t, d) => [...be32(d.length), ...[...t].map((c) => c.charCodeAt(0)), ...d, 0, 0, 0, 0]; // the CRC isn't checked
    return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk("IHDR", [...be32(w), ...be32(h), 8, type, 0, 0, 0]),
      ...extra, ...chunk("IDAT", [...deflateSync(Uint8Array.from(rows))]), ...chunk("IEND", [])]);
  };
  // 2×2 RGB: a row with no filter, then the same row with the Sub filter
  const rgb = decodePng(png(2, 2, 2, [0, 10, 20, 30, 40, 50, 60, 1, 10, 20, 30, 30, 30, 30]));
  assert.deepEqual([...rgb.px.subarray(0, 8)], [10, 20, 30, 255, 40, 50, 60, 255]);
  assert.deepEqual([...rgb.px.subarray(8, 16)], [10, 20, 30, 255, 40, 50, 60, 255], "Sub");
  const pal = decodePng(png(2, 1, 3, [0, 1, 0], [...be32(6), ..."PLTE".split("").map((c) => c.charCodeAt(0)), 9, 8, 7, 1, 2, 3, 0, 0, 0, 0]));
  assert.deepEqual([...pal.px], [1, 2, 3, 255, 9, 8, 7, 255]);
  assert.throws(() => decodePng(png(1, 1, 6, [0, 0, 0, 0, 0]).map((b, i) => (i === 24 ? 16 : b))), /8-bit/);
});

test("icons: shrinking averages (no jagged edges), and never reads outside the picture", () => {
  const px = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < 16; i++) px.set(i % 2 ? [255, 255, 255, 255] : [0, 0, 0, 255], i * 4);
  const out = resize({ w: 4, h: 4, px }, 1);
  assert.deepEqual([...out], [128, 128, 128, 255]);
  assert.equal(resize({ w: 7, h: 7, px: new Uint8Array(7 * 7 * 4).fill(200) }, 3).length, 36);
});

test("the repo carries no site's artwork: icons are built from the admin's own files, kept out of git", () => {
  const files = execFileSync("git", ["ls-files"], { cwd: new URL("..", import.meta.url), encoding: "utf8" }).split("\n");
  assert.deepEqual(files.filter((f) => /^icons\/|icon-designs|\/icon-\d+\.png$/.test(f)), []);
  assert.match(readFileSync(new URL("../.gitignore", import.meta.url), "utf8"), /^icons\/$/m);
});
