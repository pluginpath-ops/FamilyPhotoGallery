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

function overlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (!(w > 0 && h > 0)) return { iou: 0, cover: 0 };
  const inter = w * h, aa = a.w * a.h, ab = b.w * b.h;
  return { iou: inter / (aa + ab - inter), cover: inter / Math.min(aa, ab) };
}

/**
 * Is `a` the same face as `b`? Both are in the same frame. Counts when the boxes overlap a lot (IoU of 0.3 or more), or when
 * one mostly sits inside the other (half of the smaller one), as a box cut at a tile edge does.
 */
export function sameFace(a, b) {
  const o = overlap(a, b);
  return o.iou >= 0.3 || o.cover >= 0.5;
}

/**
 * Looking again at a photo: for each box in `found`, which of the faces already `existing` on it is the same one.
 * Each is: the index of that existing face; null (a new face); or -1 (it overlaps an existing face a better-placed box in
 * `found` already took, so it is a duplicate and is left out). Existing faces are matched at most once.
 */
export function matchFaces(found, existing) {
  const taken = new Set();
  return found.map((f) => {
    let best = -1, bi = 0;
    existing.forEach((e, k) => { const o = overlap(f, e); if ((o.iou >= 0.3 || o.cover >= 0.5) && o.iou + o.cover > bi) { best = k; bi = o.iou + o.cover; } });
    if (best < 0) return null;
    if (taken.has(best)) return -1;
    taken.add(best);
    return best;
  });
}

// ---------- points: where someone is when no face was found for them ----------
// Stored like face boxes (normalised, in the original's stored frame), so they turn with the photo.

/** A point { x, y } inside the picture (0..1), rounded to 4 places (about a pixel on a 10,000 px scan), or null. */
export function cleanPoint(x, y) {
  if ([x, y].some((v) => v === null || v === undefined || v === "" || typeof v === "boolean")) return null;
  x = Number(x); y = Number(y);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return null;
  const r = (v) => Math.round(v * 1e4) / 1e4;
  return { x: r(x), y: r(y) };
}
/** Stored-frame point → upright (as displayed). */
export const pointToUpright = (pt, o = 1) => { const [x, y] = mapPoint(pt.x, pt.y, o || 1); return { x, y }; };
/** Upright point (where someone tapped on the displayed photo) → stored frame. */
export const pointFromUpright = (pt, o = 1) => { const [x, y] = mapPoint(pt.x, pt.y, INVERSE[o] || o || 1); return { x, y }; };

/**
 * Where the upright picture sits in a W×H viewer that shows it whole ("contain"), centred, then zoomed by `s` about the
 * viewer's centre and moved by (tx, ty): { left, top, width, height } in viewer pixels.
 */
export function shownRect({ W, H, aspect, s = 1, tx = 0, ty = 0 }) {
  const rw = W / H > aspect ? H * aspect : W, rh = W / H > aspect ? H : W / aspect;
  const cx = W / 2, cy = H / 2;
  return { left: cx + tx + s * ((W - rw) / 2 - cx), top: cy + ty + s * ((H - rh) / 2 - cy), width: rw * s, height: rh * s };
}
/** A viewer pixel (px, py) → upright normalised point on the picture, or null when it's off the picture. */
export function viewerToPoint(px, py, view) {
  const r = shownRect(view);
  const x = (px - r.left) / r.width, y = (py - r.top) / r.height;
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
}

/** Euclidean distance between two descriptors (Float32Array or arrays). */
export function distance(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; }
  return Math.sqrt(s);
}

/** Faces closer than this to a group's average join it when scanned (see GROUP_THRESHOLD below; face-api's pairwise cut-off is 0.6). */
export const MATCH_THRESHOLD = 0.42;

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
/** Base64 of little-endian float32 (what /api/faces/learn sends: a third smaller than hex). */
export function b64ToF32(b64) {
  const bin = atob(b64), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = bin.charCodeAt(i);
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

// ---------- learning from names ----------
// Measured on a family archive's 303 named faces (50 people): a face's nearest NAMED face picks the right
// person 95% of the time when it is within 0.45 and at least 0.05 closer than anyone else's nearest face.
// Grouping by a running average at 0.5 put ten people in one group; at 0.42 groups are about 85% one person.
/** A face this close to someone's named face (and clearly closer than to anyone else) is suggested as them. */
export const SUGGEST_THRESHOLD = 0.45;
export const SUGGEST_MARGIN = 0.05;
/** Unnamed faces join a group when this close to its average (new faces at scan time use the same cut-off). */
export const GROUP_THRESHOLD = 0.42;

/**
 * Who an unconfirmed face most likely is, from the faces already named.
 * `named` = [{ id, photo, person, emb }]; `skip` = people it can't be (already named on its photo, or ruled out).
 * Returns { person, d } or null.
 */
export function suggestPerson(face, named, skip = new Set()) {
  const best = new Map(); // person -> nearest distance
  for (const n of named) {
    if (n.photo === face.photo || skip.has(n.person)) continue;
    const d = distance(face.emb, n.emb);
    if (d < (best.get(n.person) ?? Infinity)) best.set(n.person, d);
  }
  let p1 = null, d1 = Infinity, d2 = Infinity;
  for (const [p, d] of best) {
    if (d < d1) { d2 = d1; d1 = d; p1 = p; } else if (d < d2) d2 = d;
  }
  return p1 !== null && d1 < SUGGEST_THRESHOLD && d2 - d1 >= SUGGEST_MARGIN ? { person: p1, d: d1 } : null;
}

const mean = (embs) => {
  const out = new Float32Array(embs[0].length);
  for (const e of embs) for (let i = 0; i < out.length; i++) out[i] += e[i] / embs.length;
  return out;
};

/**
 * Regroup every face from what has been named so far.
 * faces: [{ id, photo, status ('detected'|'named'|'rejected'), person, cluster, score, emb }]
 * not:   Map faceId -> Set of people that face was said not to be
 * old:   Map clusterId -> { person } (current groups, so unchanged groups keep their ids)
 * Returns { groups: [{ id|null, person, centroid, count, faces: [ids], moved: [ids], dirty }], suggestions: Map faceId -> { person, d } }.
 *  - each named person gets one group: their named faces plus the unconfirmed faces that look like them;
 *  - the remaining unconfirmed faces are grouped by likeness (never two faces from one photo in a group);
 *  - rejected faces are left where they are.
 */
export function regroup(faces, not = new Map(), old = new Map()) {
  const named = faces.filter((f) => f.status === "named" && f.person);
  const namedOn = new Map(); // photo -> people named there
  for (const f of named) (namedOn.get(f.photo) || namedOn.set(f.photo, new Set()).get(f.photo)).add(f.person);
  const byPerson = new Map();
  for (const f of named) (byPerson.get(f.person) || byPerson.set(f.person, []).get(f.person)).push(f);

  const suggestions = new Map();
  const loose = [];
  const detected = faces.filter((f) => f.status === "detected").sort((a, b) => (b.score || 0) - (a.score || 0));
  for (const f of detected) {
    const skip = new Set([...(namedOn.get(f.photo) || []), ...(not.get(f.id) || [])]);
    const s = suggestPerson(f, named, skip);
    if (s) { suggestions.set(f.id, s); byPerson.get(s.person).push(f); } else loose.push(f);
  }

  const groups = [];
  for (const [person, members] of byPerson) {
    groups.push({ person, centroid: mean(members.filter((f) => f.status === "named").map((f) => f.emb)), members });
  }
  const free = [];
  for (const f of loose) {
    let best = null, bd = GROUP_THRESHOLD;
    for (const g of free) {
      if (g.photos.has(f.photo)) continue;
      const d = distance(f.emb, g.centroid);
      if (d < bd) { bd = d; best = g; }
    }
    if (best) { best.centroid = addToCentroid(best.centroid, best.members.length, f.emb); best.members.push(f); best.photos.add(f.photo); }
    else free.push({ person: null, centroid: Float32Array.from(f.emb), members: [f], photos: new Set([f.photo]) });
  }
  groups.push(...free);

  // Keep ids stable: each group takes the old group most of its members are already in (biggest groups choose first).
  const taken = new Set();
  groups.sort((a, b) => b.members.length - a.members.length);
  for (const g of groups) {
    const votes = new Map();
    for (const f of g.members) if (f.cluster && !taken.has(f.cluster)) votes.set(f.cluster, (votes.get(f.cluster) || 0) + 1);
    let id = null, n = 0;
    for (const [c, v] of votes) if (v > n || (v === n && c < id)) { id = c; n = v; }
    if (id !== null) taken.add(id);
    g.id = id;
  }
  // A group needs writing if it's new, its name changed, or a face moved into or out of it.
  const inGroup = new Map();
  for (const g of groups) for (const f of g.members) inGroup.set(f.id, g);
  const leftOld = new Set();
  for (const f of faces) if (f.cluster && inGroup.has(f.id) && inGroup.get(f.id).id !== f.cluster) leftOld.add(f.cluster);
  return {
    suggestions,
    groups: groups.map((g) => {
      const moved = g.members.filter((f) => f.cluster !== g.id || g.id === null).map((f) => f.id);
      const dirty = g.id === null || moved.length > 0 || leftOld.has(g.id) || (old.get(g.id)?.person ?? null) !== g.person;
      return { id: g.id, person: g.person, centroid: g.centroid, count: g.members.length, faces: g.members.map((f) => f.id), moved, dirty };
    }),
  };
}

/** Has this photo been rotated since its faces were scanned? */
export const needsRecheck = (photo) => !!(photo.faces_scanned && photo.faces_scan_o && photo.faces_scan_o !== photo.orientation);

/** Label for a face chip: its name, a suggested name with "?", or "?". */
export const faceLabel = (f) => (f.status === "named" ? f.name : f.suggest_name ? `${f.suggest_name}?` : "?");

/**
 * Everyone to list as being in a photo: the people saved on it, then anyone only a named face says is there (someone can be
 * taken off a photo and their face keep its name). `leaving`: ids on their way off it.
 */
export function whoIsIn(photo, leaving = []) {
  const seen = new Set([...photo.people.map((p) => p.id), ...leaving]), out = [...photo.people];
  for (const f of photo.faces || []) {
    if ((f.status ?? "named") !== "named" || !f.person_id || seen.has(f.person_id)) continue;
    seen.add(f.person_id);
    out.push({ id: f.person_id, name: f.name });
  }
  return out;
}
