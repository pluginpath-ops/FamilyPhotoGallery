// Faces: detection results from the browser, groups (clusters) of similar faces, and naming.
//
// Detection and descriptor computation happen in the browser (public/js/faces.js), so the Worker only stores
// rows and does tiny running-average updates. Naming a face is logged in `edits` (entity 'face', field
// 'person', value { p: personId|null, s: status }) and also adds the person to the photo through a normal
// photo edit, so revert and trust work exactly as for typed edits.
import { HttpError, json, rawJson, body, placeholders } from "./util.js";
import { requireUploader } from "./auth.js";
import { applyPhotoEdits, createPerson, bumpRev, editStatus, checkRate } from "./edits.js";
import { hexToF32, bytesToF32, addToCentroid, removeFromCentroid } from "../public/js/lib/faces.js";

// faces_n goes up with every change that could change the groups (faces found, named, rejected, left out);
// the groups are worked out again in a browser when it is ahead of faces_grouped_n (see regroup in lib/faces.js).
const bumpFaces = (db) => db.prepare("UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'faces_n'");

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
 * POST /api/photos/:id/faces { source, faces: [{ x, y, w, h, score, emb (hex), crop_key, cluster (id|null) }] }
 * Boxes are normalised in the original's stored frame. `cluster` is the group the browser matched; null starts a new one.
 * Returns { clusters: [id per face] }.
 */
export async function saveFaces(request, env, device, photoId) {
  requireUploader(device);
  const b = await body(request);
  const source = String(b.source || "").slice(0, 60);
  if (!source) throw new HttpError(400, "source required");
  const photo = await env.DB.prepare("SELECT id, faces_scanned FROM photos WHERE id = ?").bind(photoId).first();
  if (!photo) throw new HttpError(404, "No such photo");
  if (photo.faces_scanned) return json({ already: true, clusters: [] }, { status: 409 });

  const faces = (Array.isArray(b.faces) ? b.faces : []).slice(0, MAX_FACES_PER_PHOTO).map((f) => {
    const n = (v) => Math.min(1, Math.max(0, Number(v) || 0));
    if (typeof f.emb !== "string" || !/^[0-9a-f]{1024}$/.test(f.emb)) throw new HttpError(400, "Bad descriptor");
    if (!CROP_RE.test(f.crop_key)) throw new HttpError(400, "Bad crop key");
    return { x: n(f.x), y: n(f.y), w: n(f.w), h: n(f.h), score: n(f.score), emb: hexToF32(f.emb), crop_key: f.crop_key, cluster: Number.isInteger(f.cluster) ? f.cluster : null };
  });

  // Update the matched groups' averages in memory (several faces may join the same group).
  const wanted = [...new Set(faces.map((f) => f.cluster).filter((c) => c !== null))];
  const clusters = new Map();
  if (wanted.length) {
    const { results } = await env.DB.prepare(`SELECT id, centroid, count FROM face_clusters WHERE id IN (${placeholders(wanted.length)})`).bind(...wanted).all();
    for (const r of results) clusters.set(r.id, { centroid: bytesToF32(r.centroid), count: r.count });
  }
  const fresh = [];
  for (const f of faces) {
    const c = f.cluster !== null && clusters.get(f.cluster);
    if (c) { c.centroid = addToCentroid(c.centroid, c.count, f.emb); c.count++; }
    else { f.cluster = null; fresh.push(f); }
  }
  // New groups first, so their ids are known.
  if (fresh.length) {
    const made = await env.DB.batch(fresh.map((f) => env.DB.prepare("INSERT INTO face_clusters (centroid, count) VALUES (?, 1) RETURNING id").bind(blob(f.emb))));
    fresh.forEach((f, i) => (f.cluster = made[i].results[0].id));
  }
  const stmts = faces.map((f) => env.DB.prepare(
    "INSERT INTO faces (photo_id, x, y, w, h, embedding, source, score, crop_key, cluster_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(photoId, f.x, f.y, f.w, f.h, blob(f.emb), source, f.score, f.crop_key, f.cluster));
  for (const [id, c] of clusters) stmts.push(env.DB.prepare("UPDATE face_clusters SET centroid = ?, count = ?, updated_at = datetime('now') WHERE id = ?").bind(blob(c.centroid), c.count, id));
  stmts.push(bumpRev(env.DB), bumpFaces(env.DB));
  stmts.push(env.DB.prepare("UPDATE photos SET faces_scanned = ?, rev = (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'rev') WHERE id = ?").bind(source, photoId));
  await env.DB.batch(stmts);
  return json({ clusters: faces.map((f) => f.cluster) });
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
      (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'faces_n') > (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'faces_grouped_n') AS stale`),
  ]);
  return rawJson(`{"unscanned":${n.results[0].n},"stale":${n.results[0].stale ? "true" : "false"},"groups":${g.results[0].j}}`);
}

/** GET /api/faces/clusters/:id — the unconfirmed faces in one group. */
export async function clusterFaces(env, id) {
  const c = await env.DB.prepare("SELECT id, person_id, count FROM face_clusters WHERE id = ?").bind(id).first();
  if (!c) throw new HttpError(404, "No such group");
  const { results } = await env.DB.prepare(`SELECT f.id, f.photo_id, f.crop_key FROM faces f JOIN photos p ON p.id = f.photo_id AND p.deleted_at IS NULL
    WHERE f.cluster_id = ? AND f.status = 'detected' ORDER BY f.score DESC LIMIT 500`).bind(id).all();
  return json({ ...c, faces: results });
}

/**
 * Set faces' person and status, log each change as a face edit, and keep the photos' people in step:
 * the new person is added to each photo; a previous name is removed from a photo when no other confirmed
 * face there carries it.
 */
async function setFaces(env, device, ids, pid, status) {
  if (!ids.length) return 0;
  const db = env.DB;
  const { results: faces } = await db.prepare(`SELECT id, photo_id, person_id, status, cluster_id FROM faces WHERE id IN (${placeholders(ids.length)})`).bind(...ids).all();
  const changed = faces.filter((f) => f.person_id !== pid || f.status !== status);
  if (!changed.length) return 0;
  await checkRate(env, device, changed.length);
  const st = editStatus(device);
  const stmts = [];
  for (const f of changed) {
    stmts.push(db.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('face', ?, 'person', ?, ?, ?, ?, ?)")
      .bind(f.id, JSON.stringify({ p: f.person_id, s: f.status }), JSON.stringify({ p: pid, s: status }), device.id, device.name, st));
    stmts.push(db.prepare("UPDATE faces SET person_id = ?, status = ? WHERE id = ?").bind(pid, status, f.id));
  }
  // A named face teaches its group who it is (only if the group has no name yet).
  const groupIds = [...new Set(changed.map((f) => f.cluster_id).filter(Boolean))];
  if (pid && groupIds.length) stmts.push(db.prepare(`UPDATE face_clusters SET person_id = ? WHERE person_id IS NULL AND id IN (${placeholders(groupIds.length)})`).bind(pid, ...groupIds));
  stmts.push(bumpRev(db), bumpFaces(db));
  stmts.push(setPhotoRev(db, [...new Set(changed.map((f) => f.photo_id))]));
  for (let i = 0; i < stmts.length; i += 80) await db.batch(stmts.slice(i, i + 80));

  if (pid) await applyPhotoEdits(env, device, [...new Set(changed.map((f) => f.photo_id))], { people: { add: [pid] } });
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
    if (drop.length) await applyPhotoEdits(env, device, drop, { people: { remove: [old] } });
  }
  return changed.length;
}

/** POST /api/faces/name { faces: [ids], person: id | { name } | null } — confirm who these faces are (null clears the name). */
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
  const n = await setFaces(env, device, ids, pid, pid ? "named" : "detected");
  return json({ ok: true, changed: n, person: pid });
}

/** POST /api/faces/reject { faces: [ids] } — not a face, or someone not worth naming. */
export async function rejectFaces(request, env, device) {
  const ids = ints((await body(request)).faces);
  if (!ids.length) throw new HttpError(400, "No faces");
  return json({ ok: true, changed: await setFaces(env, device, ids, null, "rejected") });
}

/**
 * POST /api/faces/split { faces: [ids], not: personId? } — "not the same person": move each face into a group of its own.
 * With `not`, also remember that these faces aren't that person, so they're never suggested as them again.
 */
export async function splitFaces(request, env, device) {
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

/**
 * GET /api/faces/learn?after=N — what a browser needs to regroup the faces: every face on a live photo as
 * [id, photo, status, person, group, score, descriptor hex (only for ids above `after`; descriptors never change)],
 * the "not this person" pairs, and the current groups' names.
 */
export async function learnData(env, url) {
  const after = Number(url.searchParams.get("after")) || 0;
  const [f, nots, cl, n] = await env.DB.batch([
    env.DB.prepare(`SELECT json_group_array(json_array(f.id, f.photo_id, f.status, f.person_id, f.cluster_id, round(f.score, 3),
      CASE WHEN f.id > ? THEN lower(hex(f.embedding)) END)) AS j FROM faces f JOIN photos p ON p.id = f.photo_id AND p.deleted_at IS NULL`).bind(after),
    env.DB.prepare("SELECT json_group_array(json_array(face_id, person_id)) AS j FROM face_not"),
    env.DB.prepare("SELECT json_group_array(json_array(id, person_id)) AS j FROM face_clusters"),
    env.DB.prepare("SELECT value FROM settings WHERE key = 'faces_n'"),
  ]);
  return rawJson(`{"n":${Number(n.results[0].value)},"faces":${f.results[0].j},"not":${nots.results[0].j},"clusters":${cl.results[0].j}}`);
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
  await db.batch(stmts);
}
