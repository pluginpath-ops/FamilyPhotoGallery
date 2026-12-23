// Points: where someone is in a photo when the face finder missed them (back of a head, a profile, a tiny or blurry
// face, a baby). One point per person per photo, normalised in the original's stored frame (see lib/faces.js), in
// their own table so face grouping, crops, look-alikes and face counts never see them.
//
// Each change is logged in `edits` (entity 'point', entity_id = the photo_points row, field 'xy', value { x, y } or
// null for "no point"), so the admin can revert it and reverting a browser's edits takes its points back too.
// Marking someone who isn't on the photo yet also adds them, through a normal photo edit.
import { HttpError, json, body, placeholders, parseJson } from "./util.js";
import { applyPhotoEdits, createPerson, bumpRev, editStatus, checkRate } from "./edits.js";
import { cleanPoint } from "../public/js/lib/faces.js";
import { NO_ONE } from "../public/js/lib/noone.js";

const setPhotoRev = (db, ids) =>
  db.prepare(`UPDATE photos SET rev = (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'rev') WHERE id IN (${placeholders(ids.length)})`).bind(...ids);
const pointOf = (row) => (row && row.x !== null && row.y !== null ? { x: row.x, y: row.y } : null);

/**
 * POST /api/photos/:id/points { person: id | { name }, x, y } — mark where the person is (x, y normalised in the stored
 * frame); { person, remove: true } takes the point away. Returns { ok, changed, person }.
 */
export async function setPoint(request, env, device, photoId) {
  const b = await body(request);
  const db = env.DB;
  const photo = await db.prepare("SELECT id, people_json, deleted_at FROM photos WHERE id = ?").bind(photoId).first();
  if (!photo) throw new HttpError(404, "No such photo");
  if (photo.deleted_at) throw new HttpError(409, "This photo is in the trash");
  const next = b.remove ? null : cleanPoint(b.x, b.y);
  if (!b.remove && !next) throw new HttpError(400, "Where? x and y must be between 0 and 1");

  let pid;
  if (Number.isInteger(b.person)) {
    const p = await db.prepare("SELECT id FROM people WHERE id = ? AND hidden = 0").bind(b.person).first();
    if (!p) throw new HttpError(404, "No such person");
    pid = p.id;
  } else if (b.person?.name && next) pid = await createPerson(env, device, b.person.name);
  else throw new HttpError(400, "Who is it?");
  if (pid === NO_ONE) throw new HttpError(400, "Nobody can be marked as “No one to name”");

  const row = await db.prepare("SELECT id, x, y FROM photo_points WHERE photo_id = ? AND person_id = ?").bind(photoId, pid).first();
  const old = pointOf(row);
  const same = JSON.stringify(old) === JSON.stringify(next);
  if (!same) {
    await checkRate(env, device, 1);
    const pointId = row ? row.id
      : (await db.prepare("INSERT INTO photo_points (photo_id, person_id, created_by) VALUES (?, ?, ?) RETURNING id").bind(photoId, pid, device.id).first()).id;
    await db.batch([
      db.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('point', ?, 'xy', ?, ?, ?, ?, ?)")
        .bind(pointId, JSON.stringify(old), JSON.stringify(next), device.id, device.name, editStatus(device)),
      db.prepare("UPDATE photo_points SET x = ?, y = ? WHERE id = ?").bind(next?.x ?? null, next?.y ?? null, pointId),
      bumpRev(db),
      setPhotoRev(db, [photoId]),
    ]);
  }
  // Marking someone puts them on the photo (taking the point away leaves them there).
  if (next && !parseJson(photo.people_json, []).includes(pid)) await applyPhotoEdits(env, device, [photoId], { people: { add: [pid] } });
  return json({ ok: true, changed: !same, person: pid });
}

/** Points on a photo for the people on it: [{ person_id, x, y }] in the stored frame. */
export async function photoPoints(env, photoId, peopleIds) {
  const st = photoPointsStatement(env.DB, photoId, peopleIds);
  return st ? (await st.all()).results : [];
}
/** The same as a statement (null when nobody is on the photo), for one db.batch. */
export const photoPointsStatement = (db, photoId, peopleIds) => peopleIds.length
  ? db.prepare(`SELECT person_id, x, y FROM photo_points WHERE photo_id = ? AND x IS NOT NULL AND y IS NOT NULL
    AND person_id IN (${placeholders(peopleIds.length)})`).bind(photoId, ...peopleIds)
  : null;

/** Recompute points from their edit history (after a revert): the latest edit not reverted, else the first one's old value. */
export async function recomputePoints(env, ids) {
  if (!ids.length) return;
  const db = env.DB;
  const { results } = await db.prepare(`SELECT entity_id, old_value, new_value, status FROM edits WHERE entity = 'point' AND entity_id IN (${placeholders(ids.length)}) ORDER BY id`).bind(...ids).all();
  const state = new Map();
  for (const e of results) {
    const s = state.get(e.entity_id) || { first: e, last: null };
    if (e.status !== "reverted") s.last = e;
    state.set(e.entity_id, s);
  }
  const stmts = [];
  for (const [id, s] of state) {
    const v = pointOf(parseJson(s.last ? s.last.new_value : s.first.old_value, null));
    stmts.push(db.prepare("UPDATE photo_points SET x = ?, y = ? WHERE id = ?").bind(v?.x ?? null, v?.y ?? null, id));
  }
  stmts.push(bumpRev(db));
  stmts.push(db.prepare(`UPDATE photos SET rev = (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'rev')
    WHERE id IN (SELECT photo_id FROM photo_points WHERE id IN (${placeholders(ids.length)}))`).bind(...ids));
  await db.batch(stmts);
}
