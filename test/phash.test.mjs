import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  grid, crop, resample, fingerprint, storedFingerprint, prepare, findMatches, distance, isMatch, words, orientations, detail,
  lowDetail, MATCH, STRICT, STORED, GRID,
} from "../public/js/lib/phash.js";
import { scene, readPgm } from "./scene.mjs";

const FIX = new URL("./fixtures/phash/", import.meta.url);
const fixture = (name) => readPgm(readFileSync(new URL(`${name}.pgm`, FIX))).grey;

/** Is `b` (as a new upload) caught against stored `a`, or `a` (as a new upload) against stored `b`? */
const caught = (a, b) => findMatches(prepare(b), [[1, storedFingerprint(a)]]).length > 0 || findMatches(prepare(a), [[1, storedFingerprint(b)]]).length > 0;
const gridOf = (rgba, w, h) => grid(rgba, w, h);

// ---------- copies edited with sips and re-encoded as JPEG (see scripts/make-phash-fixtures.mjs) ----------
const EDITED = ["bright30", "contrast", "faded", "quality60", "resized", "bw", "crop10", "cropside", "cropcorner", "border", "rotated", "mirrored", "combo"];

test("fixture grids exist (regenerate with: node scripts/make-phash-fixtures.mjs)", () => {
  const names = readdirSync(FIX).filter((f) => f.endsWith(".pgm")).map((f) => f.slice(0, -4));
  for (const n of ["original", ...EDITED]) assert.ok(names.includes(n), n);
  assert.equal(fixture("original").length, GRID * GRID);
});

for (const name of EDITED) {
  test(`an edited copy is caught: ${name}`, () => {
    const o = fixture("original"), v = fixture(name);
    // Both directions: the edit uploaded after the original, and the original uploaded after the edit.
    const fwd = findMatches(prepare(v), [[1, storedFingerprint(o)]]);
    const back = findMatches(prepare(o), [[1, storedFingerprint(v)]]);
    assert.ok(fwd.length || back.length, `${name}: ${JSON.stringify(fwd)} ${JSON.stringify(back)}`);
  });
}

test("unrelated photos don't match each other or the original", () => {
  const others = readdirSync(FIX).filter((f) => f.startsWith("other")).map((f) => f.slice(0, -4));
  assert.ok(others.length >= 5);
  const all = ["original", ...others];
  for (const a of all) for (const b of all) {
    if (a === b) continue;
    assert.equal(findMatches(prepare(fixture(a)), [[1, storedFingerprint(fixture(b))]]).length, 0, `${a} ~ ${b}`);
  }
});

// ---------- the same in JS, on more scenes ----------
const W = 480, H = 320;
const scenes = [1, 2, 3, 4, 5, 6, 8, 9].map((s) => scene(s, W, H));
const map = (rgba, fn) => { const o = new Uint8ClampedArray(rgba.length); for (let i = 0; i < rgba.length; i += 4) { const [r, g, b] = fn(rgba[i], rgba[i + 1], rgba[i + 2]); o[i] = r; o[i + 1] = g; o[i + 2] = b; o[i + 3] = 255; } return o; };
function cut(rgba, x0, y0, x1, y1) {
  const w = x1 - x0, h = y1 - y0, o = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) o.set(rgba.subarray(((y + y0) * W + x0) * 4, ((y + y0) * W + x1) * 4), y * w * 4);
  return [o, w, h];
}

test("brightness, contrast, gamma and black & white don't matter (synthetic scenes)", () => {
  const edits = {
    brighter: (r, g, b) => [r * 1.3, g * 1.3, b * 1.3],
    darker: (r, g, b) => [r * 0.7, g * 0.7, b * 0.7],
    contrast: (r, g, b) => [r, g, b].map((v) => (v - 128) * 1.4 + 128),
    gamma: (r, g, b) => [r, g, b].map((v) => 255 * (v / 255) ** 0.7),
    bw: (r, g, b) => { const y = 0.3 * r + 0.59 * g + 0.11 * b; return [y, y, y]; },
    sepia: (r, g, b) => [0.393 * r + 0.769 * g + 0.189 * b, 0.349 * r + 0.686 * g + 0.168 * b, 0.272 * r + 0.534 * g + 0.131 * b],
  };
  for (const [i, s] of scenes.entries()) {
    const o = gridOf(s, W, H);
    for (const [name, fn] of Object.entries(edits)) assert.ok(caught(o, gridOf(map(s, fn), W, H)), `scene ${i} ${name}`);
  }
});

test("crops of up to 10% (middle, side or corner) and resizing are caught (synthetic scenes)", () => {
  for (const [i, s] of scenes.entries()) {
    const o = gridOf(s, W, H);
    const crops = {
      middle: [24, 16, W - 24, H - 16],
      left: [48, 0, W, H],
      bottom: [0, 0, W, H - 32],
      corner: [34, 22, W, H],
    };
    for (const [name, [x0, y0, x1, y1]] of Object.entries(crops)) assert.ok(caught(o, gridOf(...cut(s, x0, y0, x1, y1))), `scene ${i} crop ${name}`);
    // half size: average 2×2 blocks
    const hw = W / 2, hh = H / 2, half = new Uint8ClampedArray(hw * hh * 4);
    for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) for (let k = 0; k < 4; k++) {
      const at = (dx, dy) => s[((2 * y + dy) * W + 2 * x + dx) * 4 + k];
      half[(y * hw + x) * 4 + k] = (at(0, 0) + at(1, 0) + at(0, 1) + at(1, 1)) / 4;
    }
    assert.ok(caught(o, gridOf(half, hw, hh)), `scene ${i} half size`);
  }
});

test("different scenes don't match (synthetic)", () => {
  const grids = scenes.map((s) => gridOf(s, W, H));
  const stored = grids.map((g, i) => [i, storedFingerprint(g)]);
  for (const [i, g] of grids.entries()) assert.deepEqual(findMatches(prepare(g), stored, { exclude: i }).map((m) => m.id), [], `scene ${i}`);
});

// ---------- the parts ----------
test("fingerprints are 32 hex digits and ignore brightness and contrast exactly", () => {
  const g = crop(gridOf(scenes[0], W, H), STORED);
  const fp = fingerprint(g);
  assert.match(fp, /^[0-9a-f]{32}$/);
  assert.equal(fingerprint(g.map((v) => v * 0.5 + 40)), fp);
  assert.equal(fingerprint(g.map((v) => v * 1.7 - 20)), fp);
  assert.notEqual(fingerprint(g.map((v) => 255 - v)), fp); // a negative is a different picture
});

test("orientations: eight distinct turns and mirrors; four quarter turns get back to the start", () => {
  const g = crop(gridOf(scenes[1], W, H), STORED);
  const o = orientations(g);
  assert.equal(o.length, 8);
  assert.deepEqual(o[0], g);
  assert.equal(new Set(o.map(fingerprint)).size, 8);
  assert.deepEqual(orientations(orientations(orientations(o[1])[1])[1])[1], g); // 90° four times
  assert.deepEqual(orientations(o[4])[4], g); // mirror twice
});

test("resample averages exactly (fractional cells included)", () => {
  const src = Float32Array.from({ length: 9 }, (_, i) => i); // 3×3: 0..8
  assert.deepEqual([...resample(src, 3, 3, 1, 1)], [4]);
  const two = resample(src, 3, 3, 2, 1); // column means 3, 4, 5; each cell covers 1.5 columns
  assert.ok(Math.abs(two[0] - (3 + 4 * 0.5) / 1.5) < 1e-5, String(two[0]));
  assert.ok(Math.abs(two[1] - (4 * 0.5 + 5) / 1.5) < 1e-5, String(two[1]));
  const sub = resample(src, 3, 3, 1, 1, 1, 1, 2, 2); // bottom-right 2×2: 4,5,7,8
  assert.ok(Math.abs(sub[0] - 6) < 1e-5);
});

test("distance, words and the match rules", () => {
  const a = "0123456789abcdef0123456789abcdef";
  assert.deepEqual(distance(a, a), { p: 0, d: 0 });
  assert.deepEqual(distance(a, "f123456789abcdef0123456789abcde0"), { p: 4, d: 4 }); // 0↔f is 4 bits in each half
  assert.deepEqual(distance(a, "0123456789abcdee0123456789abcdef"), { p: 1, d: 0 });
  assert.equal(words("nope"), null);
  assert.equal(words("0".repeat(32)).length, 4);
  assert.ok(isMatch({ p: MATCH.p, d: MATCH.d - (MATCH.p + MATCH.d - MATCH.sum) }));
  assert.ok(!isMatch({ p: MATCH.p + 1, d: 0 }));
  assert.ok(STRICT.sum < MATCH.sum);
});

test("findMatches skips the photo itself and malformed entries, closest first", () => {
  const g = gridOf(scenes[2], W, H);
  const q = prepare(g);
  const r = findMatches(q, [[5, q.stored], [6, "bad"], [7, null], [8, storedFingerprint(gridOf(map(scenes[2], (r, g, b) => [r * 1.2, g * 1.2, b * 1.2]), W, H))]], { exclude: 5 });
  assert.deepEqual(r.map((m) => m.id), [8]);
  assert.equal(findMatches(q, [[5, q.stored]])[0].dist, 0);
});

test("plain pictures count as low detail and only match near-identical copies", () => {
  const w = 300, h = 200;
  const gradient = (c0, c1) => { const o = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const t = (x + y) / (w + h); o.set([c0 * (1 - t) + c1 * t, 120, 255 - c0 * (1 - t) - c1 * t, 255], (y * w + x) * 4); } return o; };
  const flat = new Uint8ClampedArray(w * h * 4).fill(128);
  const sky = grid(gradient(40, 220), w, h);
  assert.ok(lowDetail(crop(sky, STORED)));
  assert.ok(lowDetail(crop(grid(flat, w, h), STORED)));
  assert.equal(prepare(sky).rule, STRICT);
  assert.ok(!lowDetail(crop(gridOf(scenes[3], W, H), STORED)));
  assert.ok(detail(crop(gridOf(scenes[3], W, H), STORED)) > 0.12);
  assert.equal(prepare(gridOf(scenes[3], W, H)).rule, MATCH);
});
