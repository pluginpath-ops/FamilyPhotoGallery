// Synthetic "photos" for the appearance-fingerprint tests: a seeded landscape-like scene (sky, hills, a sun,
// trees, a house, texture) so different seeds give different pictures with real shapes in them.
// Also tiny BMP and PGM readers/writers, so the tests need no image libraries.

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** RGBA pixels (Uint8ClampedArray) of scene `seed`, w×h. */
export function scene(seed, w = 600, h = 400) {
  const r = rng(seed);
  const px = new Float32Array(w * h * 3);
  const set = (x, y, c, a = 1) => { const i = (y * w + x) * 3; for (let k = 0; k < 3; k++) px[i + k] = px[i + k] * (1 - a) + c[k] * a; };
  const col = () => [r() * 255, r() * 255, r() * 255];
  const sky = [col(), col()], ground = [col(), col()];
  const horizon = h * (0.35 + r() * 0.3);
  // hills: a few sine waves
  const waves = Array.from({ length: 3 }, () => [r() * 0.08 * h, 1 + r() * 5, r() * 6.28]);
  const hill = (x) => horizon + waves.reduce((s, [a, f, p]) => s + a * Math.sin((x / w) * f * 6.28 + p), 0);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const t = y / h, hy = hill(x);
    const c = y < hy ? sky[0].map((v, k) => v * (1 - t) + sky[1][k] * t) : ground[0].map((v, k) => v * (1 - t) + ground[1][k] * t);
    set(x, y, c);
  }
  // sun / moon
  const sx = r() * w, sy = r() * horizon * 0.8, sr = (0.05 + r() * 0.08) * h, sc = col();
  // blobs, trees and boxes
  const shapes = [];
  for (let i = 0; i < 6 + Math.floor(r() * 6); i++) {
    const kind = Math.floor(r() * 3);
    shapes.push({ kind, x: r() * w, y: horizon + r() * (h - horizon), s: (0.04 + r() * 0.12) * h, c: col(), a: 0.6 + r() * 0.4 });
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if ((x - sx) ** 2 + (y - sy) ** 2 < sr * sr) set(x, y, sc, 0.9);
    for (const s of shapes) {
      const dx = x - s.x, dy = y - s.y;
      const inside = s.kind === 0 ? dx * dx + dy * dy * 2 < s.s * s.s                        // bush
        : s.kind === 1 ? Math.abs(dx) < s.s * 0.15 && dy < 0 && dy > -s.s * 3 || (dx * dx + (dy + s.s * 3) ** 2 < s.s * s.s) // tree
        : Math.abs(dx) < s.s && dy < 0 && dy > -s.s * 1.4;                                   // house
      if (inside) set(x, y, s.c, s.a);
    }
  }
  // fine texture, so it isn't cartoon-flat
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0, j = 0; i < px.length; i += 3, j += 4) {
    const n = (r() - 0.5) * 18;
    out[j] = px[i] + n; out[j + 1] = px[i + 1] + n; out[j + 2] = px[i + 2] + n; out[j + 3] = 255;
  }
  return out;
}

// ---------- BMP (24-bit, for sips) and PGM (8-bit grey, for the stored fixtures) ----------
export function writeBmp(rgba, w, h) {
  const row = Math.ceil((w * 3) / 4) * 4, size = 54 + row * h;
  const b = Buffer.alloc(size);
  b.write("BM", 0); b.writeUInt32LE(size, 2); b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14); b.writeInt32LE(w, 18); b.writeInt32LE(h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28);
  b.writeUInt32LE(row * h, 34);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = (y * w + x) * 4, d = 54 + (h - 1 - y) * row + x * 3;
    b[d] = rgba[s + 2]; b[d + 1] = rgba[s + 1]; b[d + 2] = rgba[s];
  }
  return b;
}

export function readBmp(b) {
  const off = b.readUInt32LE(10), w = b.readInt32LE(18), hRaw = b.readInt32LE(22), bpp = b.readUInt16LE(28);
  const h = Math.abs(hRaw), bytes = bpp / 8, row = Math.ceil((w * bytes) / 4) * 4;
  if (bpp !== 24 && bpp !== 32) throw new Error(`BMP: ${bpp} bits per pixel not supported`);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sy = hRaw > 0 ? h - 1 - y : y, s = off + sy * row + x * bytes, d = (y * w + x) * 4;
    out[d] = b[s + 2]; out[d + 1] = b[s + 1]; out[d + 2] = b[s]; out[d + 3] = 255;
  }
  return { data: out, width: w, height: h };
}

export const writePgm = (grey, w, h) => Buffer.concat([Buffer.from(`P5\n${w} ${h}\n255\n`), Buffer.from(Uint8Array.from(grey, (v) => Math.max(0, Math.min(255, Math.round(v)))))]);

export function readPgm(b) {
  const m = /^P5\s+(\d+)\s+(\d+)\s+255\s/.exec(b.subarray(0, 40).toString("latin1"));
  if (!m) throw new Error("not a PGM");
  const w = +m[1], h = +m[2];
  return { grey: Float32Array.from(b.subarray(m[0].length, m[0].length + w * h)), width: w, height: h };
}
