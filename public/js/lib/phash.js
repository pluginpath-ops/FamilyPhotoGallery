// Appearance fingerprints, for finding the same photo after it has been edited, re-scanned or re-exported.
// Pure functions (no DOM), shared by the browser and the tests.
//
// A fingerprint is 128 bits, written as 32 hex digits:
//   - a DCT hash (pHash, 64 bits): the picture is shrunk to 32×32 grey, the lowest 8×8 frequencies of its cosine
//     transform are kept, and each bit says whether a coefficient is above their median. It describes the large
//     shapes and ignores overall brightness and contrast (they only move the average, which is left out, and scale
//     every other coefficient alike).
//   - a gradient hash (dHash, 64 bits): the picture shrunk to 9×8; each bit says whether a cell is brighter than
//     its right-hand neighbour. Also blind to brightness and contrast.
// Distances are Hamming distances (bits that differ) for each half, 0–64.
//
// What is stored is the fingerprint of the central part of the upright photo (STORED). That leaves out borders,
// which differ between scans of the same print. To catch a copy that was cropped, re-framed, turned or mirrored, the
// photo being checked is fingerprinted at a few crop sizes and positions (QUERY), each in all eight orientations,
// and the closest one counts.

const N = 32;   // working size for the DCT
const LOW = 8;  // low frequencies kept per axis
export const GRID = 128; // photos are first reduced to this grey grid; crops are cut from it

/** The rectangle (fractions of the photo) whose fingerprint is stored. */
export const STORED = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };

/**
 * Rectangles of the photo being checked, chosen so that one of them lines up with the stored central 80% of the same
 * picture when either copy has been cropped by up to about 10% (from the middle or from any side or corner), or framed
 * a little differently: scale 0.8 is the same framing, 0.89 is "this one was cropped", 0.72 is "the stored one was".
 */
export const QUERY = (() => {
  // Per axis: [start, length]. Near the start, centred, or near the end (never closer than 2% to an edge). Each axis is
  // chosen separately, since a crop off one side only changes one of them.
  const axis = [[0.1, 0.8]];
  for (const s of [0.72, 0.89]) for (const f of [0, 0.5, 1]) axis.push([0.02 + (1 - s - 0.04) * f, s]);
  const out = [];
  for (const [y, h] of axis) for (const [x, w] of axis) out.push({ x, y, w, h });
  return out; // the first one is STORED
})();

// Match rules: bits apart in the DCT hash (p), the gradient hash (d) and both together (sum). Tuned on real photos
// and edited copies of them; see "Duplicates by appearance" in README.md.
export const MATCH = { p: 12, d: 16, sum: 24 };
// For a near-featureless picture (see lowDetail), which collides easily with other plain pictures.
export const STRICT = { p: 6, d: 6, sum: 10 };

/** Luminance (Rec. 601) of RGBA pixels, as floats 0–255. */
export function luma(rgba, w, h) {
  const out = new Float32Array(w * h);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) out[j] = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  return out;
}

/** For each output cell along one axis: the source indices it covers and how much of each. */
function spans(n, start, len, out) {
  const step = len / out, list = [];
  for (let i = 0; i < out; i++) {
    const a = start + i * step, b = a + step, parts = [];
    for (let k = Math.max(0, Math.floor(a)); k < Math.min(n, Math.ceil(b)); k++) {
      const wgt = Math.min(b, k + 1) - Math.max(a, k);
      if (wgt > 1e-9) parts.push(k, wgt);
    }
    list.push(parts);
  }
  return list;
}

/**
 * Average the area of grey image `src` (w×h) inside rectangle (x, y, cw, ch) (in its pixels, fractional allowed)
 * into a W×H image: each output cell is the exact mean of the source area it covers.
 */
export function resample(src, w, h, W, H, x = 0, y = 0, cw = w, ch = h) {
  const cols = spans(w, x, cw, W), rows = spans(h, y, ch, H);
  const out = new Float32Array(W * H);
  for (let Y = 0; Y < H; Y++) {
    const rp = rows[Y];
    for (let X = 0; X < W; X++) {
      const cp = cols[X];
      let s = 0, a = 0;
      for (let r = 0; r < rp.length; r += 2) {
        const base = rp[r] * w, wy = rp[r + 1];
        for (let c = 0; c < cp.length; c += 2) { const wgt = wy * cp[c + 1]; s += src[base + cp[c]] * wgt; a += wgt; }
      }
      out[Y * W + X] = a ? s / a : 0;
    }
  }
  return out;
}

/** RGBA pixels of any size (a canvas's ImageData) -> the GRID×GRID grey grid everything else works from. */
export function grid(rgba, w, h) {
  const g = luma(rgba, w, h);
  return resample(g, w, h, GRID, GRID);
}

/** The 32×32 grey picture of rectangle `r` (fractions) of a grid. */
export const crop = (gr, r) => resample(gr, GRID, GRID, N, N, r.x * GRID, r.y * GRID, r.w * GRID, r.h * GRID);

// cos((2x+1)uπ/2N) for the low frequencies
const COS = Array.from({ length: LOW }, (_, u) => Float64Array.from({ length: N }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / (2 * N))));

const hex8 = (n) => (n >>> 0).toString(16).padStart(8, "0");

/** Pack 64 booleans (most significant first) into 16 hex digits. */
function bitsHex(bits) {
  let s = "";
  for (let w = 0; w < 2; w++) {
    let n = 0;
    for (let i = 0; i < 32; i++) n = (n << 1) | (bits[w * 32 + i] ? 1 : 0);
    s += hex8(n);
  }
  return s;
}

/** The lowest 8×8 cosine-transform coefficients of a 32×32 grey picture ([v][u], [0] is the average). */
function dct(g) {
  const rows = new Float64Array(N * LOW); // per picture row y: frequency u along x
  for (let y = 0; y < N; y++) {
    for (let u = 0; u < LOW; u++) {
      let s = 0;
      const c = COS[u];
      for (let x = 0; x < N; x++) s += c[x] * g[y * N + x];
      rows[y * LOW + u] = s;
    }
  }
  const coef = new Float64Array(LOW * LOW); // [v][u]
  for (let v = 0; v < LOW; v++) {
    const c = COS[v];
    for (let u = 0; u < LOW; u++) {
      let s = 0;
      for (let y = 0; y < N; y++) s += c[y] * rows[y * LOW + u];
      coef[v * LOW + u] = s;
    }
  }
  return coef;
}

/** 64-bit DCT hash of a 32×32 grey picture. */
export function pHash(g) {
  const coef = dct(g);
  const ac = [...coef.subarray(1)].sort((a, b) => a - b); // leave out the average (DC)
  const med = ac[31];
  return bitsHex([...coef].map((c, i) => i > 0 && c > med)); // bit 0 (the average) is always 0
}

/** 64-bit gradient hash of a 32×32 grey picture (via 9×8). */
export function dHash(g) {
  const s = resample(g, N, N, 9, 8);
  const bits = [];
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits.push(s[y * 9 + x] > s[y * 9 + x + 1]);
  return bitsHex(bits);
}

/**
 * How much shape a picture has, 0–1, independent of brightness and contrast: the share of its large-scale
 * variation that is NOT in its two strongest components. Plain skies, colour gradients, blank or grainy scans
 * score near 0; ordinary photos 0.3 and up. Fingerprints of near-featureless pictures collide easily, so those are
 * only matched when nearly identical (see findMatches).
 */
export function detail(g) {
  const sq = [...dct(g).subarray(1)].map((c) => c * c).sort((a, b) => b - a);
  const total = sq.reduce((a, b) => a + b, 0);
  return total > 1e-6 ? 1 - (sq[0] + sq[1]) / total : 0;
}

/** The 128-bit fingerprint (32 hex digits) of a 32×32 grey picture. */
export const fingerprint = (g) => pHash(g) + dHash(g);

/** The fingerprint to store for a photo, from its grid. */
export const storedFingerprint = (gr) => fingerprint(crop(gr, STORED));

/** The eight orientations of a 32×32 grey picture: turned 0/90/180/270 degrees, each also mirrored. */
export function orientations(g) {
  const out = [];
  for (let mirror = 0; mirror < 2; mirror++) {
    for (let turns = 0; turns < 4; turns++) {
      const t = new Float32Array(N * N);
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          let sx = mirror ? N - 1 - x : x, sy = y;
          for (let k = 0; k < turns; k++) [sx, sy] = [sy, N - 1 - sx];
          t[y * N + x] = g[sy * N + sx];
        }
      }
      out.push(t);
    }
  }
  return out;
}

/** Fingerprints to check a photo with: every QUERY rectangle in every orientation (the first is the stored one). */
export const queryFingerprints = (gr, rects = QUERY) => rects.flatMap((r) => orientations(crop(gr, r)).map(fingerprint));

/** Plain sky, a colour gradient, a blank or grainy scan: too little shape for a loose match. */
export function lowDetail(g) {
  let m = 0;
  for (const v of g) m += v;
  m /= g.length;
  let sd = 0;
  for (const v of g) sd += (v - m) ** 2;
  return Math.sqrt(sd / g.length) < 4 || detail(g) < 0.12;
}

/**
 * Everything needed to check one photo against the others, from its grid:
 * { stored: its fingerprint to store, fps: query fingerprints (as words), rule: the match rule for it }.
 */
export function prepare(gr) {
  const central = crop(gr, STORED);
  return { stored: fingerprint(central), fps: queryFingerprints(gr).map(words), rule: lowDetail(central) ? STRICT : MATCH };
}

// ---------- comparing ----------
const popcount = (n) => {
  n -= (n >>> 1) & 0x55555555;
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
  return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
};

/** 32 hex digits -> four 32-bit words (pHash high, pHash low, dHash high, dHash low), or null if malformed. */
export function words(fp) {
  if (typeof fp !== "string" || !/^[0-9a-f]{32}$/.test(fp)) return null;
  return Uint32Array.from([0, 8, 16, 24], (i) => parseInt(fp.slice(i, i + 8), 16));
}

/** Hamming distances { p, d } between two fingerprints (hex or words). */
export function distance(a, b) {
  const x = typeof a === "string" ? words(a) : a, y = typeof b === "string" ? words(b) : b;
  return { p: popcount(x[0] ^ y[0]) + popcount(x[1] ^ y[1]), d: popcount(x[2] ^ y[2]) + popcount(x[3] ^ y[3]) };
}

/** Do two distances count as the same photo? */
export const isMatch = ({ p, d }, m = MATCH) => p <= m.p && d <= m.d && p + d <= m.sum;

/**
 * Compare a photo (from prepare) with a list of [id, stored fingerprint].
 * Returns the matches, closest first: [{ id, p, d, dist }] where dist = p + d (0–128).
 */
export function findMatches({ fps, rule = MATCH }, list, { exclude = null } = {}) {
  const q = fps.map((v) => (typeof v === "string" ? words(v) : v));
  const out = [];
  for (const [id, fp] of list) {
    if (id === exclude) continue;
    const w = typeof fp === "string" ? words(fp) : fp;
    if (!w) continue;
    let best = null;
    for (const v of q) {
      const p = popcount(v[0] ^ w[0]) + popcount(v[1] ^ w[1]);
      if (p > rule.p) continue; // most pairs stop here
      const d = popcount(v[2] ^ w[2]) + popcount(v[3] ^ w[3]);
      if (d <= rule.d && p + d <= rule.sum && (!best || p + d < best.dist)) best = { id, p, d, dist: p + d };
    }
    if (best) out.push(best);
  }
  return out.sort((a, b) => a.dist - b.dist);
}
