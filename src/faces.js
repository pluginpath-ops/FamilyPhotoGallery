// Faces: detection results from the browser, groups (clusters) of similar faces, and naming.
//
// Detection and descriptor computation happen in the browser (public/js/faces.js), so the Worker only stores
// rows and does tiny running-average updates. Naming a face is logged in `edits` (entity 'face', field
// 'person', value { p: personId|null, s: status }) and also adds the person to the photo through a normal
// photo edit, so revert and trust work exactly as for typed edits.
import { HttpError, json, rawJson, body, placeholders, forgetCachedJson, parseJson } from "./util.js";
import { requireUploader, requireTrustedUploader, requireTrusted } from "./auth.js";
import { applyPhotoEdits, createPerson, bumpRev, editStatus, checkRate } from "./edits.js";
import { unusedKeys } from "./stored.js";
import { NO_ONE, keepNoOneAlone } from "../public/js/lib/noone.js";
import { parseAsked } from "../public/js/lib/questions.js";
import { hexToF32, bytesToF32, addToCentroid, removeFromCentroid, matchFaces } from "../public/js/lib/faces.js";

// faces_n goes up with every change that could change the groups (faces found, named, rejected, left out);
// the groups are worked out again in a browser when it is ahead of faces_grouped_n (see regroup in lib/faces.js).
export const bumpFaces = (db) => db.prepare("UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'faces_n'");

const CROP_RE = /^f\/[0-9a-f]{20}\.jpg$/;
const MAX_FACES_PER_PHOTO = 80;
const setPhotoRev = (db, ids) =>
  db.prepare(`UPDATE photos SET rev = (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'rev') WHERE id IN (${placeholders(ids.length)})`).bind(...ids);
const blob = (f32) => new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
const ints = (a, max = 500) => [...new Set((Array.isArray(a) ? a : []).map(Number).filter(Number.isInteger))].slice(0, max);

/** GET /api/faces/clusters — every group's average descriptor, for matching new faces (scanning browsers only). */
export async function listClusters(env, device) {
  requireUploader(device);
  const row = await env.DB.prepare(
    "SELECT json_group_array(json_array(id, count, person_id, lower(hex(centroid)))) AS j FROM face_clusters WHERE count > 0").first();
  return rawJson(row.j);
}

/** GET /api/faces/todo — photos not scanned for faces yet. */
export async function todo(env, device, url) {
  requireUploader(device);
  const after = Number(url.searchParams.get("after")) || 0; // lets a scanner skip photos that failed
  const [list, n] = await env.DB.batch([
    env.DB.prepare(`SELECT json_group_array(json_array(id, display_key, orientation)) AS j FROM
      (SELECT id, display_key, orientation FROM photos WHERE faces_scanned IS NULL AND deleted_at IS NULL AND id > ? ORDER BY id LIMIT 40)`).bind(after),
    env.DB.prepare("SELECT COUNT(*) AS n FROM photos WHERE faces_scanned IS NULL AND deleted_at IS NULL"),
  ]);
  return rawJson(`{"remaining":${n.results[0].n},"photos":${list.results[0].j}}`);
}

/**
 * POST /api/photos/:id/faces { source, orientation, again?, faces: [{ x, y, w, h, score, emb (hex), crop_key, cluster (id|null) }] }
 * Boxes are normalised in the original's stored frame. `cluster` is the group the browser matched; null starts a new one.
 * Returns { clusters: [id per face], added, updated, skipped }.
 *
 * With `again` (looking again at a photo scanned before, perhaps sideways) what the family did is kept, and each face is
 * matched to the ones already on the photo (matchFaces):
 *  - no match: added, as in a first scan;
 *  - a set-aside face: stays set aside (skipped);
 *  - a named face: keeps its name and group; its box, descriptor and crop are refreshed from the better scan;
 *  - an unconfirmed face: its box, descriptor and crop are replaced, and it moves to the group the new descriptor matches.
 * The scanned marker gets the new source, and faces_scan_o the orientation scanned at.
 */
export async function saveFaces(request, env, device, photoId) {
  requireUploader(device);
  const b = await body(request);
  const source = String(b.source || "").slice(0, 60);
  if (!source) throw new HttpError(400, "source required");
  const photo = await env.DB.prepare("SELECT id, faces_scanned, faces_scan_o, orientation, deleted_at FROM photos WHERE id = ?").bind(photoId).first();
  if (!photo) throw new HttpError(404, "No such photo");
  const again = b.again === true;
  if (again) requireTrustedUploader(device); // looking again REPLACES the boxes, descriptors and crops of faces already there; the first scan of a new photo stays open to uploaders
  if (again && photo.deleted_at) throw new HttpError(404, "No such photo");
  if (photo.faces_scanned && !again) return json({ already: true, clusters: [] }, { status: 409 });

  const sent = (Array.isArray(b.faces) ? b.faces : []).slice(0, MAX_FACES_PER_PHOTO).map((f) => {
    const n = (v) => Math.min(1, Math.max(0, Number(v) || 0));
    if (typeof f.emb !== "string" || !/^[0-9a-f]{1024}$/.test(f.emb)) throw new HttpError(400, "Bad descriptor");
    if (!CROP_RE.test(f.crop_key)) throw new HttpError(400, "Bad crop key");
    return { x: n(f.x), y: n(f.y), w: n(f.w), h: n(f.h), score: n(f.score), emb: hexToF32(f.emb), crop_key: f.crop_key, cluster: Number.isInteger(f.cluster) ? f.cluster : null, old: null };
  });
  // The orientation the crops were cut at (the browser's copy of the photo); if it's since been rotated, they're re-cut.
  const cropO = Number.isInteger(b.orientation) && b.orientation >= 1 && b.orientation <= 8 ? b.orientation : photo.orientation;
  // Claim the photo first: the marker moves only if nobody has changed it since it was read, so two scans of the same photo
  // (a double tap, two browsers, an "again" during a first scan) can't both go on to add faces.
  const claim = await env.DB.prepare(`UPDATE photos SET faces_scanned = ?, faces_scan_o = ? WHERE id = ? AND faces_scanned IS ? AND faces_scan_o IS ?${again ? " AND deleted_at IS NULL" : ""}`)
    .bind(source, cropO, photoId, photo.faces_scanned, photo.faces_scan_o).run();
  if (!claim.meta?.changes) return json({ already: true, clusters: [] }, { status: 409 });
  const unclaim = () => env.DB.prepare("UPDATE photos SET faces_scanned = ?, faces_scan_o = ? WHERE id = ?").bind(photo.faces_scanned, photo.faces_scan_o, photoId).run().catch(() => {});
  let faces = [];
  try {
  // Looking again: which existing face each one is (old), and which are left out.
  let existing = [];
  if (again && sent.length) {
    ({ results: existing } = await env.DB.prepare("SELECT id, x, y, w, h, status, cluster_id, embedding, crop_key FROM faces WHERE photo_id = ?").bind(photoId).all());
    matchFaces(sent, existing).forEach((m, i) => { sent[i].skip = m === -1 || (m !== null && existing[m].status === "rejected"); sent[i].old = m !== null && m >= 0 ? existing[m] : null; });
  }
  faces = sent.filter((f) => !f.skip);

  // Update the matched groups' averages in memory (several faces may join the same group).
  const wanted = [...new Set([...faces.map((f) => f.cluster), ...faces.map((f) => f.old?.cluster_id)].filter((c) => c !== null && c !== undefined))];
  const clusters = new Map();
  if (wanted.length) {
    const { results } = await env.DB.prepare(`SELECT id, centroid, count FROM face_clusters WHERE id IN (${placeholders(wanted.length)})`).bind(...wanted).all();
    for (const r of results) clusters.set(r.id, { centroid: bytesToF32(r.centroid), count: r.count });
  }
  const join = (c, emb) => { c.centroid = c.count > 0 ? addToCentroid(c.centroid, c.count, emb) : Float32Array.from(emb); c.count++; };
  const fresh = [];
  for (const f of faces) {
    if (f.old) { // the old descriptor leaves its group
      const oc = clusters.get(f.old.cluster_id);
      if (oc) { if (oc.count > 1) oc.centroid = removeFromCentroid(oc.centroid, oc.count, bytesToF32(f.old.embedding)); oc.count--; }
      if (f.old.status === "named") { // a named face keeps its group
        if (oc) { join(oc, f.emb); f.cluster = f.old.cluster_id; } else f.cluster = null;
        continue;
      }
    }
    const c = f.cluster !== null && clusters.get(f.cluster);
    if (c) join(c, f.emb);
    else { f.cluster = null; fresh.push(f); }
  }
  // New groups first, so their ids are known.
  if (fresh.length) {
    const made = await env.DB.batch(fresh.map((f) => env.DB.prepare("INSERT INTO face_clusters (centroid, count) VALUES (?, 1) RETURNING id").bind(blob(f.emb))));
    fresh.forEach((f, i) => (f.cluster = made[i].results[0].id));
  }
  const stmts = faces.map((f) => (f.old
    ? env.DB.prepare("UPDATE faces SET x = ?, y = ?, w = ?, h = ?, embedding = ?, source = ?, score = ?, crop_key = ?, crop_o = ?, cluster_id = ? WHERE id = ?")
      .bind(f.x, f.y, f.w, f.h, blob(f.emb), source, f.score, f.crop_key, cropO, f.cluster, f.old.id)
    : env.DB.prepare("INSERT INTO faces (photo_id, x, y, w, h, embedding, source, score, crop_key, cluster_id, crop_o) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(photoId, f.x, f.y, f.w, f.h, blob(f.emb), source, f.score, f.crop_key, f.cluster, cropO)));
  const empty = [];
  for (const [id, c] of clusters) {
    if (c.count > 0) stmts.push(env.DB.prepare("UPDATE face_clusters SET centroid = ?, count = ?, updated_at = datetime('now') WHERE id = ?").bind(blob(c.centroid), c.count, id));
    else empty.push(id);
  }
  if (empty.length) stmts.push(env.DB.prepare(`DELETE FROM face_clusters WHERE id IN (${placeholders(empty.length)}) AND NOT EXISTS (SELECT 1 FROM faces f WHERE f.cluster_id = face_clusters.id)`).bind(...empty));
  stmts.push(bumpRev(env.DB), bumpFaces(env.DB));
  stmts.push(env.DB.prepare("UPDATE photos SET rev = (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'rev') WHERE id = ?").bind(photoId));
  if (again) stmts.push(forgetCachedJson(env.DB, "people")); // crops are replaced: a person's picture may have been one
  await env.DB.batch(stmts);
  } catch (e) { await unclaim(); throw e; }
  // Looking again found somebody new, so "No one to name" no longer stands. (A first look leaves a person's answer alone.)
  if (again && faces.some((f) => !f.old)) await applyPhotoEdits(env, device, [photoId], { people: { remove: [NO_ONE] } }, { rateLimit: false });
  // Crops that were replaced are no longer used (unless another face has the very same picture).
  for (const f of faces) {
    const k = f.old?.crop_key;
    if (k && k !== f.crop_key && !(await env.DB.prepare("SELECT 1 FROM faces WHERE crop_key = ? LIMIT 1").bind(k).first())) await env.BUCKET?.delete(k).catch(() => {});
  }
  const updated = faces.filter((f) => f.old).length;
  return json({ clusters: sent.map((f) => (f.skip ? null : f.cluster)), added: faces.length - updated, updated, skipped: sent.length - faces.length });
}

const MAX_LOOK = 40;
/**
 * GET /api/faces/photos?ids=1,2,3 — what looking again at photos needs: [[id, display_key, orientation, scanned,
 * [[x, y, w, h, status]] of every face there (set-aside ones too), n set aside]]. Up to 40 photos; ones that are gone are left out.
 */
export async function photosFaces(env, device, url) {
  requireUploader(device);
  const ids = ints((url.searchParams.get("ids") || "").split(","), MAX_LOOK);
  if (!ids.length) throw new HttpError(400, "No photos");
  const { results } = await env.DB.prepare(`SELECT p.id, p.display_key, p.orientation, p.faces_scanned,
      (SELECT json_group_array(json_array(f.x, f.y, f.w, f.h, f.status)) FROM faces f WHERE f.photo_id = p.id) AS boxes,
      (SELECT COUNT(*) FROM faces f WHERE f.photo_id = p.id AND f.status = 'rejected') AS aside
    FROM photos p WHERE p.deleted_at IS NULL AND p.id IN (${placeholders(ids.length)}) ORDER BY p.id`).bind(...ids).all();
  return json(results.map((r) => [r.id, r.display_key, r.orientation, r.faces_scanned, JSON.parse(r.boxes), r.aside]));
}

// Photos turned since their faces were found (the expression matches the partial index photos_recheck, migration 0035).
const RECHECK = "p.faces_scanned IS NOT NULL AND p.faces_scan_o IS NOT NULL AND p.faces_scan_o <> p.orientation AND p.deleted_at IS NULL";

/** GET /api/faces/recheck?after=&limit= — the photos turned since their faces were found: { n, ids (up to `limit`, default and most 500, oldest first, above `after`) }. */
export async function recheckList(env, device, url) {
  requireUploader(device);
  const after = Number(url?.searchParams.get("after")) || 0;
  const limit = Math.min(Math.max(Number(url?.searchParams.get("limit")) || 500, 1), 500);
  const [n, list] = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS n FROM photos p WHERE ${RECHECK}`),
    env.DB.prepare(`SELECT id FROM photos p WHERE ${RECHECK} AND p.id > ? ORDER BY id LIMIT ?`).bind(after, limit),
  ]);
  return json({ n: n.results[0].n, ids: list.results.map((r) => r.id) });
}

/** GET /api/photos/:id/set-aside — the faces set aside with "Not a face" on a photo: [[id, crop_key]]. */
export async function setAsideFaces(env, device, photoId) {
  requireUploader(device);
  const { results } = await env.DB.prepare("SELECT f.id, f.crop_key FROM faces f JOIN photos p ON p.id = f.photo_id AND p.deleted_at IS NULL WHERE f.photo_id = ? AND f.status = 'rejected' ORDER BY f.x").bind(photoId).all();
  return json(results.map((r) => [r.id, r.crop_key]));
}

/**
 * POST /api/faces/restore { faces: [ids] } and/or { photos: [ids] } — bring back faces that were set aside with "Not a face"
 * (just those faces, or every set-aside face on those photos). They go back to unnamed, as edits that can be reverted.
 */
export async function restoreFaces(request, env, device) {
  requireUploader(device);
  const b = await body(request);
  const faceIds = ints(b.faces), photoIds = ints(b.photos, 2000);
  if (!faceIds.length && !photoIds.length) throw new HttpError(400, "Nothing to bring back");
  const found = new Set();
  const db = env.DB;
  if (faceIds.length) {
    const { results } = await db.prepare(`SELECT f.id FROM faces f JOIN photos p ON p.id = f.photo_id AND p.deleted_at IS NULL WHERE f.status = 'rejected' AND f.id IN (${placeholders(faceIds.length)})`).bind(...faceIds).all();
    results.forEach((r) => found.add(r.id));
  }
  for (let i = 0; i < photoIds.length; i += 90) {
    const part = photoIds.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT f.id FROM faces f JOIN photos p ON p.id = f.photo_id AND p.deleted_at IS NULL WHERE f.status = 'rejected' AND f.photo_id IN (${placeholders(part.length)}) LIMIT 2000`).bind(...part).all();
    results.forEach((r) => found.add(r.id));
  }
  const all = [...found].slice(0, 2000);
  let n = 0;
  for (let i = 0; i < all.length; i += 90) n += (await setFaces(env, device, all.slice(i, i + 90), null, "detected", false, "rejected")).n;
  return json({ ok: true, changed: n });
}

// ---------- re-cutting face crops after a rotation ----------
const STALE = "f.crop_key IS NOT NULL AND f.crop_o IS NOT p.orientation AND p.deleted_at IS NULL";

/**
 * GET /api/faces/recrop — photos whose face crops show it the way it stood before a rotation: { remaining, photos: [[id, display_key, orientation, [[face, x, y, w, h]]]] }.
 * Triggers (migration 0030) bump settings.recrop_n whenever something could make a crop stale; recrop_clean_n is the value at
 * which a full look last found nothing. While they match, this answers from two settings rows and reads no faces.
 */
export async function recropTodo(env, device) {
  requireUploader(device);
  const st = await env.DB.prepare("SELECT (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'recrop_n') AS n, (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'recrop_clean_n') AS clean").first();
  if (st.n === st.clean) return json({ remaining: 0, photos: [] });
  const list = await env.DB.prepare(`SELECT json_group_array(json_array(p.id, p.display_key, p.orientation,
        (SELECT json_group_array(json_array(f.id, f.x, f.y, f.w, f.h)) FROM faces f WHERE f.photo_id = p.id AND ${STALE}))) AS j
      FROM (SELECT DISTINCT f.photo_id AS id FROM faces f JOIN photos p ON p.id = f.photo_id WHERE ${STALE} LIMIT 20) t JOIN photos p ON p.id = t.id`).first();
  const photos = JSON.parse(list.j).map(([id, d, o, faces]) => [id, d, o, typeof faces === "string" ? JSON.parse(faces) : faces]);
  if (!photos.length) {
    // Nothing to fix as of recrop_n = st.n; anything that bumped it since keeps the next check honest (MAX: never go back).
    await env.DB.prepare("UPDATE settings SET value = CAST(MAX(CAST(value AS INTEGER), ?) AS TEXT) WHERE key = 'recrop_clean_n'").bind(st.n).run();
    return json({ remaining: 0, photos });
  }
  let remaining = photos.length;
  if (photos.length === 20) remaining = (await env.DB.prepare(`SELECT COUNT(DISTINCT f.photo_id) AS n FROM faces f JOIN photos p ON p.id = f.photo_id WHERE ${STALE}`).first()).n;
  return json({ remaining, photos });
}

/**
 * POST /api/faces/recrop { photo, orientation, crops: [{ id, crop_key }] } — new crops cut at `orientation`. Ignored
 * if the photo has been turned again meanwhile. The old crops are deleted from storage, unless another face shows one.
 */
export async function saveRecrop(request, env, device) {
  requireTrustedUploader(device); // swaps the crop picture of faces already stored
  const b = await body(request);
  const photoId = Number(b.photo), o = Number(b.orientation);
  const crops = (Array.isArray(b.crops) ? b.crops : []).filter((c) => Number.isInteger(c?.id) && CROP_RE.test(c.crop_key || "")).slice(0, MAX_FACES_PER_PHOTO);
  if (!Number.isInteger(photoId) || !crops.length) throw new HttpError(400, "Nothing to save");
  const p = await env.DB.prepare("SELECT orientation FROM photos WHERE id = ?").bind(photoId).first();
  if (!p || p.orientation !== o) return json({ ok: true, saved: 0 }); // turned again: the next round re-cuts them
  const heads = await Promise.all(crops.map((c) => env.BUCKET.head(c.crop_key)));
  if (heads.some((x) => !x)) throw new HttpError(400, "Upload the crops first");
  const ids = crops.map((c) => c.id);
  const { results: old } = await env.DB.prepare(`SELECT id, crop_key FROM faces WHERE photo_id = ? AND id IN (${placeholders(ids.length)})`).bind(photoId, ...ids).all();
  const known = new Map(old.map((r) => [r.id, r.crop_key]));
  const mine = crops.filter((c) => known.has(c.id));
  if (!mine.length) return json({ ok: true, saved: 0 });
  await env.DB.batch([
    ...mine.map((c) => env.DB.prepare("UPDATE faces SET crop_key = ?, crop_o = ? WHERE id = ? AND photo_id = ?").bind(c.crop_key, o, c.id, photoId)),
    setPhotoRev(env.DB, [photoId]), bumpRev(env.DB), forgetCachedJson(env.DB, "people"),
  ]);
  const gone = await unusedKeys(env.DB, mine.map((c) => known.get(c.id)));
  if (gone.length) await env.BUCKET.delete(gone).catch(() => {});
  return json({ ok: true, saved: mine.length });
}

/** GET /api/faces/groups — groups with unconfirmed faces, biggest first, plus how many photos await scanning. */
export async function groups(env, url) {
  // ?batch=<id> limits the groups (and their sample crops) to faces from one upload batch.
  const batch = /^[0-9a-z-]{1,40}$/.test(url?.searchParams.get("batch") || "") ? url.searchParams.get("batch") : null;
  const inBatch = (p) => (batch ? ` AND ${p}.batch_id = ?1` : "");
  const [g, n] = await env.DB.batch([
    env.DB.prepare(`SELECT json_group_array(json_array(id, person_id, n, json(crops))) AS j FROM (
      SELECT c.id, c.person_id, COUNT(*) AS n,
        (SELECT json_group_array(crop_key) FROM (SELECT f2.crop_key FROM faces f2 JOIN photos p2 ON p2.id = f2.photo_id AND p2.deleted_at IS NULL${inBatch("p2")}
          WHERE f2.cluster_id = c.id AND f2.status = 'detected' ORDER BY f2.score DESC LIMIT 4)) AS crops
      FROM face_clusters c
      JOIN faces f ON f.cluster_id = c.id AND f.status = 'detected'
      JOIN photos p ON p.id = f.photo_id AND p.deleted_at IS NULL${inBatch("p")}
      GROUP BY c.id ORDER BY c.person_id IS NULL, n DESC, c.id LIMIT 400)`).bind(...(batch ? [batch] : [])),
    env.DB.prepare(`SELECT (SELECT COUNT(*) FROM photos WHERE faces_scanned IS NULL AND deleted_at IS NULL) AS n,
      (SELECT COUNT(*) FROM photos p WHERE ${RECHECK}) AS recheck,
      (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'faces_n') > (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'faces_grouped_n') AS stale`),
  ]);
  return rawJson(`{"unscanned":${n.results[0].n},"recheck":${n.results[0].recheck},"stale":${n.results[0].stale ? "true" : "false"},"groups":${g.results[0].j}}`);
}

/** GET /api/faces/clusters/:id — the unconfirmed faces in one group. */
export async function clusterFaces(env, id) {
  const c = await env.DB.prepare("SELECT id, person_id, count FROM face_clusters WHERE id = ?").bind(id).first();
  if (!c) throw new HttpError(404, "No such group");
  // With each face's box and its photo's display copy, so a face can be seen in its whole picture.
  const { results } = await env.DB.prepare(`SELECT f.id, f.photo_id, f.crop_key, f.x, f.y, f.w, f.h, p.display_key, p.orientation FROM faces f JOIN photos p ON p.id = f.photo_id AND p.deleted_at IS NULL
    WHERE f.cluster_id = ? AND f.status = 'detected' ORDER BY f.score DESC LIMIT 500`).bind(id).all();
  return json({ ...c, faces: results });
}

/**
 * Set faces' person and status, log each change as a face edit, and keep the photos' people in step:
 * the new person is added to each photo; a previous name is removed from a photo when no other confirmed
 * face there carries it. With `defer`, the photos' people aren't changed here: the changes they need come back as
 * { photoId: { add, remove } } in `people`, for the browser to save along with the photo's other waiting details
 * (so naming several faces is one change to the photo's people, not one each). Returns { n, people, edits }, `edits`
 * being the ids of the face edits logged (this browser may take them back for a few minutes: see undoOwnEdits in admin.js).
 */
async function setFaces(env, device, ids, pid, status, defer = false, only = null) {
  const people = {};
  const need = (photoIds, change, opts) => {
    if (defer) for (const ph of photoIds) for (const [k, v] of Object.entries(change)) ((people[ph] ||= {})[k] ||= []).push(...v);
    else return applyPhotoEdits(env, device, photoIds, { people: change }, opts);
  };
  if (!ids.length) return { n: 0, people, edits: [] };
  const db = env.DB;
  const { results: faces } = await db.prepare(`SELECT id, photo_id, person_id, status, cluster_id FROM faces WHERE id IN (${placeholders(ids.length)})`).bind(...ids).all();
  const changed = faces.filter((f) => (only === null || f.status === only) && (f.person_id !== pid || f.status !== status));
  if (!changed.length) return { n: 0, people, edits: [] };
  await checkRate(env, device, changed.length);
  const st = editStatus(device);
  const stmts = [], logged = new Set(); // logged: where the edit rows are in stmts, so their ids can be handed back (for Undo)
  for (const f of changed) {
    logged.add(stmts.length);
    stmts.push(db.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('face', ?, 'person', ?, ?, ?, ?, ?) RETURNING id")
      .bind(f.id, JSON.stringify({ p: f.person_id, s: f.status }), JSON.stringify({ p: pid, s: status }), device.id, device.name, st));
    stmts.push(db.prepare("UPDATE faces SET person_id = ?, status = ? WHERE id = ?").bind(pid, status, f.id));
  }
  // A named face teaches its group who it is (only if the group has no name yet).
  const groupIds = [...new Set(changed.map((f) => f.cluster_id).filter(Boolean))];
  if (pid && groupIds.length) stmts.push(db.prepare(`UPDATE face_clusters SET person_id = ? WHERE person_id IS NULL AND id IN (${placeholders(groupIds.length)})`).bind(pid, ...groupIds));
  stmts.push(bumpRev(db), bumpFaces(db));
  stmts.push(setPhotoRev(db, [...new Set(changed.map((f) => f.photo_id))]));
  stmts.push(forgetCachedJson(db, "people")); // a named face can be a person's picture
  const edits = [];
  for (let i = 0; i < stmts.length; i += 80) {
    const res = await db.batch(stmts.slice(i, i + 80));
    res.forEach((r, j) => { if (logged.has(i + j) && r.results?.[0]?.id) edits.push(r.results[0].id); });
  }

  if (pid) await need([...new Set(changed.map((f) => f.photo_id))], { add: [pid] });
  // Previous names that no longer have a confirmed face on that photo.
  const byOld = new Map();
  for (const f of changed) if (f.person_id && f.person_id !== pid) {
    const list = byOld.get(f.person_id) || [];
    list.push(f.photo_id);
    byOld.set(f.person_id, list);
  }
  for (const [old, photoIds] of byOld) {
    const uniq = [...new Set(photoIds)];
    const { results: still } = await db.prepare(`SELECT DISTINCT photo_id FROM faces WHERE person_id = ? AND status = 'named' AND photo_id IN (${placeholders(uniq.length)})`).bind(old, ...uniq).all();
    const keep = new Set(still.map((r) => r.photo_id));
    const drop = uniq.filter((p) => !keep.has(p));
    if (drop.length) await need(drop, { remove: [old] });
  }
  // A face brought back takes "No one to name" off again; marking the last one "Not a face" gives that answer. (Not counted
  // against the hourly limit again: the faces were.)
  const follow = { rateLimit: false };
  if (status === "detected") {
    const back = [...new Set(changed.filter((f) => f.status === "rejected").map((f) => f.photo_id))];
    for (let i = 0; i < back.length; i += 90) await need(back.slice(i, i + 90), { remove: [NO_ONE] }, follow);
  }
  if (status === "rejected") {
    const settled = await nobodyLeft(db, [...new Set(changed.map((f) => f.photo_id))], people);
    for (let i = 0; i < settled.length; i += 90) await need(settled.slice(i, i + 90), { add: [NO_ONE] }, follow);
  }
  return { n: changed.length, people, edits };
}

/**
 * Of these photos, the ones with nobody to name now: every face marked "Not a face", nobody named (counting `waiting`,
 * the changes this request is handing back to the browser to save) and nobody asking who is in them.
 */
async function nobodyLeft(db, photoIds, waiting) {
  const out = [];
  for (let i = 0; i < photoIds.length; i += 90) {
    const part = photoIds.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT p.id, p.people_json, p.asked FROM photos p WHERE p.id IN (${placeholders(part.length)}) AND p.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM faces f WHERE f.photo_id = p.id AND f.status != 'rejected')`).bind(...part).all();
    for (const p of results) {
      const { add = [], remove = [] } = waiting[p.id] || {};
      const named = keepNoOneAlone([...parseJson(p.people_json, []).filter((id) => !remove.includes(id)), ...add]);
      if (!named.length && !parseAsked(p.asked).includes("people")) out.push(p.id);
    }
  }
  return out;
}

/**
 * POST /api/faces/name { faces: [ids], person: id | { name } | null, defer } — confirm who these faces are (null clears
 * the name). `defer`: leave the photos' people to the browser (see setFaces).
 */
export async function nameFaces(request, env, device) {
  const b = await body(request);
  const ids = ints(b.faces);
  if (!ids.length) throw new HttpError(400, "No faces");
  let pid = null;
  if (typeof b.person === "number") {
    const p = await env.DB.prepare("SELECT id FROM people WHERE id = ? AND hidden = 0").bind(b.person).first();
    if (!p) throw new HttpError(404, "No such person");
    pid = p.id;
  } else if (b.person?.name) pid = await createPerson(env, device, b.person.name);
  else if (b.person !== null) throw new HttpError(400, "Who is it?");
  if (pid === NO_ONE) throw new HttpError(400, "A face can't be named “No one to name”. Mark it “Not a face” instead.");
  const { n, people, edits } = await setFaces(env, device, ids, pid, pid ? "named" : "detected", !!b.defer);
  return json({ ok: true, changed: n, person: pid, people, edits });
}

/** POST /api/faces/reject { faces: [ids] } — dismiss: not a face, or someone not worth naming. */
export async function rejectFaces(request, env, device) {
  const b = await body(request);
  const ids = ints(b.faces);
  if (!ids.length) throw new HttpError(400, "No faces");
  const { n, people, edits } = await setFaces(env, device, ids, null, "rejected", !!b.defer);
  return json({ ok: true, changed: n, people, edits });
}

/**
 * POST /api/faces/split { faces: [ids], not: personId? } — "not the same person": move each face into a group of its own.
 * With `not`, also remember that these faces aren't that person, so they're never suggested as them again.
 */
export async function splitFaces(request, env, device) {
  requireTrusted(device);
  const b = await body(request);
  const ids = ints(b.faces, 500);
  const notPerson = Number.isInteger(b.not) ? b.not : null;
  if (!ids.length) throw new HttpError(400, "No faces");
  const db = env.DB;
  const { results: faces } = await db.prepare(`SELECT id, cluster_id, embedding FROM faces WHERE id IN (${placeholders(ids.length)})`).bind(...ids).all();
  const oldIds = [...new Set(faces.map((f) => f.cluster_id).filter(Boolean))];
  const old = new Map();
  if (oldIds.length) {
    const { results } = await db.prepare(`SELECT id, centroid, count FROM face_clusters WHERE id IN (${placeholders(oldIds.length)})`).bind(...oldIds).all();
    for (const r of results) old.set(r.id, { centroid: bytesToF32(r.centroid), count: r.count });
  }
  for (const f of faces) {
    const c = old.get(f.cluster_id);
    if (!c) continue;
    if (c.count > 1) c.centroid = removeFromCentroid(c.centroid, c.count, bytesToF32(f.embedding));
    c.count--;
  }
  const made = await db.batch(faces.map((f) => db.prepare("INSERT INTO face_clusters (centroid, count) VALUES (?, 1) RETURNING id").bind(new Uint8Array(f.embedding))));
  const stmts = faces.map((f, i) => db.prepare("UPDATE faces SET cluster_id = ? WHERE id = ?").bind(made[i].results[0].id, f.id));
  for (const [id, c] of old) {
    stmts.push(c.count > 0
      ? db.prepare("UPDATE face_clusters SET centroid = ?, count = ?, updated_at = datetime('now') WHERE id = ?").bind(blob(c.centroid), c.count, id)
      : db.prepare("DELETE FROM face_clusters WHERE id = ?").bind(id));
  }
  if (notPerson) for (const f of faces) stmts.push(db.prepare("INSERT OR IGNORE INTO face_not (face_id, person_id, device_id) SELECT ?, id, ? FROM people WHERE id = ?").bind(f.id, device.id, notPerson));
  stmts.push(bumpRev(db), bumpFaces(db));
  for (let i = 0; i < stmts.length; i += 80) await db.batch(stmts.slice(i, i + 80));
  return json({ ok: true });
}

const LEARN_PAGE = 2000;
const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x2000) s += String.fromCharCode(...u8.subarray(i, i + 0x2000)); return btoa(s); };

/**
 * GET /api/faces/learn?after=N&cursor=C&limit=L — what a browser needs to regroup the faces, one page at a time (by face id,
 * so no response grows with the archive). Each page: { faces: [[id, photo, status, person, group, score, descriptor base64
 * (only for ids above `after`; descriptors never change)]], next } where `next` is the cursor for the following page, or null
 * after the last. The first page (no cursor) also carries n, the "not this person" pairs and the current groups, so the
 * numbers a client works from are read once, before any face is.
 */
export async function learnData(env, device, url) {
  if (device instanceof URL) url = device; // direct 2-arg calls in unit tests
  else requireTrusted(device);
  const after = Number(url.searchParams.get("after")) || 0;
  const cursor = Number(url.searchParams.get("cursor")) || 0;
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || LEARN_PAGE, 1), LEARN_PAGE);
  const first = cursor === 0;
  const [f, nots, cl, n] = await env.DB.batch([
    env.DB.prepare(`SELECT f.id, f.photo_id, f.status, f.person_id, f.cluster_id, round(f.score, 3) AS score, CASE WHEN f.id > ? THEN f.embedding END AS emb
      FROM faces f JOIN photos p ON p.id = f.photo_id AND p.deleted_at IS NULL WHERE f.id > ? ORDER BY f.id LIMIT ?`).bind(after, cursor, limit + 1),
    env.DB.prepare(first ? "SELECT json_group_array(json_array(face_id, person_id)) AS j FROM face_not" : "SELECT '[]' AS j"),
    env.DB.prepare(first ? "SELECT json_group_array(json_array(id, person_id)) AS j FROM face_clusters" : "SELECT '[]' AS j"),
    env.DB.prepare("SELECT value FROM settings WHERE key = 'faces_n'"),
  ]);
  const rows = f.results, more = rows.length > limit;
  if (more) rows.length = limit;
  const faces = rows.map((r) => `[${r.id},${r.photo_id},${JSON.stringify(r.status)},${r.person_id ?? "null"},${r.cluster_id ?? "null"},${r.score ?? "null"},${r.emb ? `"${b64(new Uint8Array(r.emb))}"` : "null"}]`);
  return rawJson(`{"n":${Number(n.results[0].value)},"faces":[${faces.join(",")}],"next":${more ? rows[rows.length - 1].id : "null"},"not":${nots.results[0].j},"clusters":${cl.results[0].j}}`);
}

/**
 * POST /api/faces/regroup { n, done, groups: [{ id|null, person|null, centroid (hex), count, moved: [face ids] }] }
 * Saves groups worked out by regroup() in the browser: only the groups that changed, sent in parts of up to 100.
 * Groups left with no faces are removed once the last part (done) arrives, and faces_grouped_n is set to `n`.
 * Grouping is derived data (any later regroup works it out again from the names), so it isn't logged as an edit.
 */
export async function saveRegroup(request, env, device) {
  if (!device.is_admin && device.status !== "trusted") throw new HttpError(403, "Only trusted browsers can regroup faces");
  const b = await body(request);
  const groups = (Array.isArray(b.groups) ? b.groups : []).slice(0, 100).map((g) => {
    if (typeof g.centroid !== "string" || !/^[0-9a-f]{1024}$/.test(g.centroid)) throw new HttpError(400, "Bad centroid");
    return { id: Number.isInteger(g.id) ? g.id : null, person: Number.isInteger(g.person) ? g.person : null, centroid: hexToF32(g.centroid),
      count: Math.max(0, Number(g.count) | 0), moved: ints(g.moved, 5000) };
  });
  const db = env.DB;
  const fresh = groups.filter((g) => g.id === null);
  if (fresh.length) {
    const made = await db.batch(fresh.map((g) => db.prepare("INSERT INTO face_clusters (centroid, count, person_id) VALUES (?, ?, (SELECT id FROM people WHERE id = ?)) RETURNING id").bind(blob(g.centroid), g.count, g.person)));
    fresh.forEach((g, i) => (g.id = made[i].results[0].id));
  }
  const stmts = [];
  for (const g of groups) {
    if (!fresh.includes(g)) stmts.push(db.prepare("UPDATE face_clusters SET centroid = ?, count = ?, person_id = (SELECT id FROM people WHERE id = ?), updated_at = datetime('now') WHERE id = ?").bind(blob(g.centroid), g.count, g.person, g.id));
    for (let i = 0; i < g.moved.length; i += 90) {
      const part = g.moved.slice(i, i + 90);
      stmts.push(db.prepare(`UPDATE faces SET cluster_id = ? WHERE id IN (${placeholders(part.length)})`).bind(g.id, ...part));
    }
  }
  if (b.done) {
    stmts.push(db.prepare("DELETE FROM face_clusters WHERE NOT EXISTS (SELECT 1 FROM faces f WHERE f.cluster_id = face_clusters.id)"));
    stmts.push(db.prepare("UPDATE settings SET value = CAST(MAX(CAST(value AS INTEGER), ?) AS TEXT) WHERE key = 'faces_grouped_n'").bind(Number(b.n) || 0));
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return json({ ok: true, ids: groups.map((g) => g.id) });
}

/**
 * Which of these photos can be answered "No one to name" together: nobody named, no face named or with a suggested name,
 * and nobody asking who is in it. `bare`: no face left to name; `faces`: a Map of photo -> its unnamed faces.
 */
async function noOnePlan(db, ids) {
  const bare = [], faces = new Map();
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT p.id, p.asked, f.id AS face, f.status, ps.id AS suggested FROM photos p
      LEFT JOIN faces f ON f.photo_id = p.id AND f.status != 'rejected'
      LEFT JOIN face_clusters c ON c.id = f.cluster_id AND f.status = 'detected' LEFT JOIN people ps ON ps.id = c.person_id AND ps.hidden = 0
      WHERE p.id IN (${placeholders(part.length)}) AND p.deleted_at IS NULL AND p.people_json = '[]' ORDER BY p.id, f.id`).bind(...part).all();
    const byPhoto = new Map();
    for (const r of results) (byPhoto.get(r.id) || byPhoto.set(r.id, []).get(r.id)).push(r);
    for (const [id, rows] of byPhoto) {
      if (parseAsked(rows[0].asked).includes("people") || rows.some((r) => r.status === "named" || r.suggested)) continue;
      if (rows[0].face === null) bare.push(id); else faces.set(id, rows.map((r) => r.face));
    }
  }
  return { bare, faces };
}

/**
 * POST /api/faces/no-one { ids, apply, dismiss } — "No one to name" for several photos at once (up to 100 a request). Without
 * `apply` it only says what it could do: { bare, withFaces, left } (photo ids, ids, and how many of `ids` it leaves alone).
 * With it, the `bare` ones get the answer and, with `dismiss`, so do the ones with unnamed faces, whose faces are marked "Not a
 * face". `edits`: what to hand to POST /api/edits/undo to take it back (50 at a time).
 */
export async function noOneBatch(request, env, device) {
  const b = await body(request);
  const ids = ints(b.ids, 101);
  if (!ids.length) throw new HttpError(400, "No photos");
  if (ids.length > 100) throw new HttpError(400, "At most 100 photos per request");
  const plan = await noOnePlan(env.DB, ids);
  const withFaces = [...plan.faces.keys()];
  const out = { bare: plan.bare, withFaces, left: ids.length - plan.bare.length - withFaces.length };
  if (!b.apply) return json(out);
  const photos = b.dismiss ? [...plan.bare, ...withFaces] : plan.bare;
  const faceIds = b.dismiss ? [...plan.faces.values()].flat() : [];
  await checkRate(env, device, photos.length + faceIds.length); // before anything moves, so it is all or nothing
  const edits = [], logged = [];
  // `defer`: the answer is saved below, in one go, so that its edits can be handed back for Undo too.
  for (let i = 0; i < faceIds.length; i += 90) edits.push(...(await setFaces(env, device, faceIds.slice(i, i + 90), null, "rejected", true)).edits);
  if (photos.length) await applyPhotoEdits(env, device, photos, { people: { add: [NO_ONE] } }, { rateLimit: false, logged });
  return json({ ...out, done: photos.length, edits: [...edits, ...logged.map((l) => l.id)] });
}

/** Recompute faces' person/status from their edit history (after a revert). */
export async function recomputeFaces(env, ids) {
  if (!ids.length) return;
  const db = env.DB;
  const { results } = await db.prepare(`SELECT entity_id, old_value, new_value, status FROM edits WHERE entity = 'face' AND entity_id IN (${placeholders(ids.length)}) ORDER BY id`).bind(...ids).all();
  const state = new Map();
  for (const e of results) {
    const s = state.get(e.entity_id) || { first: e, last: null };
    if (e.status !== "reverted") s.last = e;
    state.set(e.entity_id, s);
  }
  const stmts = [];
  const photoIds = new Set();
  for (const [id, s] of state) {
    const v = JSON.parse(s.last ? s.last.new_value : s.first.old_value) || { p: null, s: "detected" };
    stmts.push(db.prepare("UPDATE faces SET person_id = ?, status = ? WHERE id = ?").bind(v.p ?? null, v.s || "detected", id));
  }
  const { results: ph } = await db.prepare(`SELECT DISTINCT photo_id FROM faces WHERE id IN (${placeholders(ids.length)})`).bind(...ids).all();
  for (const r of ph) photoIds.add(r.photo_id);
  stmts.push(bumpRev(db));
  if (photoIds.size) stmts.push(setPhotoRev(db, [...photoIds]));
  stmts.push(forgetCachedJson(db, "people"));
  await db.batch(stmts);
}
