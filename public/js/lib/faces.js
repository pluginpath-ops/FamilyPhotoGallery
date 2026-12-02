// Face geometry and matching helpers, shared by the browser (scanner, overlay) and the Worker (clusters, export).
//
// Face boxes are stored normalised (0–1, top-left x/y plus w/h) in the frame of the ORIGINAL's stored
// pixels, i.e. before EXIF orientation is applied. Rotating a photo only changes its orientation, so stored
// boxes stay valid. The UI and downloads convert to the upright (displayed) frame with toUpright().

/** Map a normalised point from the stored frame to the upright frame for EXIF orientation `o`. */
function mapPoint(x, y, o) {
  switch (o) {
    case 2: return [1 - x, y];
    case 3: return [1 - x, 1 - y];
    case 4: return [x, 1 - y];
    case 5: return [y, x];
    case 6: return [1 - y, x];
    case 7: return [1 - y, 1 - x];
    case 8: return [y, 1 - x];
    default: return [x, y];
  }
}
// 6 and 8 are each other's inverse; every other orientation is its own inverse.
const INVERSE = { 6: 8, 8: 6 };

function mapBox(b, o) {
  const [x1, y1] = mapPoint(b.x, b.y, o);
  const [x2, y2] = mapPoint(b.x + b.w, b.y + b.h, o);
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

/** Stored-frame box → upright (as displayed) box. */
export const toUpright = (box, o = 1) => mapBox(box, o || 1);
/** Upright box (e.g. found on the upright display copy) → stored-frame box. */
export const fromUpright = (box, o = 1) => mapBox(box, INVERSE[o] || o || 1);

/** Euclidean distance between two descriptors (Float32Array or arrays). */
export function distance(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; }
  return Math.sqrt(s);
}

/** Faces closer than this to a group's average are treated as the same person. face-api's usual pairwise cut-off is 0.6. */
export const MATCH_THRESHOLD = 0.5;

/** The closest cluster ({ id, centroid }) to `emb`, or null if none is within `threshold`. */
export function nearestCluster(emb, clusters, threshold = MATCH_THRESHOLD) {
  let best = null, bestD = Infinity;
  for (const c of clusters) {
    const d = distance(emb, c.centroid);
    if (d < bestD) { bestD = d; best = c; }
  }
  return best && bestD < threshold ? { cluster: best, distance: bestD } : null;
}

/** Running mean: add `emb` to a centroid of `n` members (returns a new Float32Array). */
export function addToCentroid(centroid, n, emb) {
  const out = new Float32Array(emb.length);
  for (let i = 0; i < emb.length; i++) out[i] = (centroid[i] * n + emb[i]) / (n + 1);
  return out;
}

/** Remove `emb` from a centroid of `n` members (n > 1). */
export function removeFromCentroid(centroid, n, emb) {
  const out = new Float32Array(emb.length);
  for (let i = 0; i < emb.length; i++) out[i] = (centroid[i] * n - emb[i]) / (n - 1);
  return out;
}

// Descriptors travel as hex of little-endian float32 (128 floats = 1024 hex chars), matching SQLite hex(blob).
export function f32ToHex(arr) {
  const bytes = new Uint8Array(Float32Array.from(arr).buffer);
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}
export function hexToF32(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  return new Float32Array(bytes.buffer);
}
export function bytesToF32(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return new Float32Array(u.slice().buffer);
}

const iou = (a, b) => {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a.w * a.h + b.w * b.h - inter || 1);
};
/** How much of the smaller box lies inside the larger one (catches a face found whole and half-cut at a tile edge). */
const overlapSmall = (a, b) => {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (Math.min(a.w * a.h, b.w * b.h) || 1);
};

/** Non-maximum suppression over detections [{ x, y, w, h, score, ... }] (any consistent units). */
export function nms(dets, threshold = 0.35) {
  const out = [];
  for (const d of [...dets].sort((a, b) => b.score - a.score)) {
    if (out.every((k) => iou(k, d) < threshold && overlapSmall(k, d) < 0.6)) out.push(d);
  }
  return out;
}
