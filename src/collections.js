// Stars (each person's own favourites), albums (named collections of photos) and people groups (saved sets of people).
// None of these change what a photo IS: they bump `rev` so open lists catch up. Album changes are logged in `edits`; stars and groups aren't.
import { HttpError, json, rawJson, body, placeholders, cachedResponse, cachedRow, cacheTag, tagMatches, parseJson, forgetCachedJson, runBatches } from "./util.js";
import { requireTrusted, isTrusted } from "./auth.js";
import { bumpRev, checkRate, editStatus } from "./edits.js";
import { editState, valueOf } from "./stories.js";
import { cleanRule } from "../public/js/lib/group.js";
import { forgetLeaderboard } from "./gamification.js";

const ints = (a, max = 500) => [...new Set((Array.isArray(a) ? a : []).map(Number).filter(Number.isInteger))].slice(0, max);
const cleanName = (s) => String(s || "").trim().replace(/\s+/g, " ").slice(0, 80);
const noViewers = (device) => { if (device.viewer) throw new HttpError(403, "Sign in with the family password first"); };

/** Whose stars/votes/questions/requests these are: this browser's sync group, or the browser itself when unpaired (never the mutable display name). */
export const whoKey = (device) => (device?.sync_id ? `g:${device.sync_id}` : `d:${device?.id}`);

// ---------- stars and thumbs down ----------
const VOTES = { star: { table: "stars", other: "downs" }, down: { table: "downs", other: "stars" } };

/**
 * POST /api/star or /api/down { ids: [photo ids], on: bool } — your own star (or thumbs down) on photos.
 * Giving one takes back your other one on the same photos. Returns { stars: { id: n }, downs: { id: n } }.
 */
export async function vote(request, env, device, kind) {
  noViewers(device);
  const { table, other } = VOTES[kind];
  const b = await body(request);
  const ids = ints(b.ids);
  if (!ids.length) throw new HttpError(400, "No photos");
  const who = whoKey(device);
  const db = env.DB, ph = placeholders(ids.length);
  const stmts = b.on
    ? [db.prepare(`INSERT OR IGNORE INTO ${table} (photo_id, who, device_id) SELECT id, ?, ? FROM photos WHERE id IN (${ph})`).bind(who, device.id, ...ids),
       db.prepare(`DELETE FROM ${other} WHERE who = ? AND photo_id IN (${ph})`).bind(who, ...ids)]
    : [db.prepare(`DELETE FROM ${table} WHERE who = ? AND photo_id IN (${ph})`).bind(who, ...ids)];
  const res = await db.batch([...stmts,
    db.prepare(`UPDATE photos SET stars = (SELECT COUNT(*) FROM stars s WHERE s.photo_id = photos.id), downs = (SELECT COUNT(*) FROM downs d WHERE d.photo_id = photos.id),
      rev = (SELECT CAST(value AS INTEGER) + 1 FROM settings WHERE key = 'rev') WHERE id IN (${ph})`).bind(...ids),
    bumpRev(db),
    db.prepare(`SELECT id, stars, downs FROM photos WHERE id IN (${ph})`).bind(...ids),
  ]);
  const rows = res.at(-1).results;
  return json({ stars: Object.fromEntries(rows.map((r) => [r.id, r.stars])), downs: Object.fromEntries(rows.map((r) => [r.id, r.downs])) });
}

// ---------- the lists (albums and groups, for menus and the Albums page) ----------
/** GET /api/collections — { albums: [{ id, name, n, cover }], groups: [{ id, name, members: [person ids] }] }, cached. */
export async function collections(request, env, device) {
  if (isTrusted(device)) return cachedResponse(request, env, "collections", COLLECTIONS_MS, () => computeCollections(env));
  const { at, value } = await cachedRow(env, "collections", COLLECTIONS_MS, () => computeCollections(env));
  const tag = limitedCollectionsTag(at);
  if (tagMatches(request?.headers.get("if-none-match"), tag)) return new Response(null, { status: 304, headers: { etag: tag, "cache-control": "no-store" } });
  return rawJson(collectionsLimited(value), { etag: tag });
}
export const limitedCollectionsTag = (at) => cacheTag("collections-limited", at);
/**
 * The lists as a caller who is not trusted gets them: a group saved from a branch of the family ("descendants of…", with a
 * `rule`) is left out, since its name and members would tell who is related to whom (relations are trusted-only, see
 * requireTrusted in auth.js). Groups of hand-picked people and all albums stay.
 */
export function collectionsLimited(value) {
  const c = parseJson(value, { albums: [], groups: [] });
  return JSON.stringify({ ...c, groups: (c.groups || []).filter((g) => !g.rule) });
}
export const COLLECTIONS_MS = 6 * 60 * 60_000; // a safety net only: album, group, person and photo edits clear it
export async function computeCollections(env) {
  const [albums, groups] = await env.DB.batch([
    env.DB.prepare(`SELECT json_group_array(json_object('id', id, 'name', name, 'n', n, 'cover', cover, 'is_bounty', is_bounty)) AS j FROM (
      SELECT a.id, a.name, COALESCE(a.is_bounty, 0) AS is_bounty,
        (SELECT COUNT(*) FROM album_photos ap JOIN photos p ON p.id = ap.photo_id AND p.deleted_at IS NULL WHERE ap.album_id = a.id) AS n,
        COALESCE((SELECT substr(p.thumb_key, 3, 20) FROM album_photos ap JOIN photos p ON p.id = ap.photo_id AND p.deleted_at IS NULL WHERE ap.album_id = a.id AND ap.photo_id = a.cover_photo_id),
          (SELECT substr(p.thumb_key, 3, 20) FROM album_photos ap JOIN photos p ON p.id = ap.photo_id AND p.deleted_at IS NULL
            WHERE ap.album_id = a.id ORDER BY ap.added_at DESC, ap.photo_id DESC LIMIT 1)) AS cover
      FROM albums a WHERE a.deleted_at IS NULL ORDER BY a.updated_at DESC)`),
    env.DB.prepare(`SELECT json_group_array(json_object('id', g.id, 'name', g.name, 'rule', json(g.rule), 'members',
        (SELECT json_group_array(m.person_id) FROM person_group_members m JOIN people pe ON pe.id = m.person_id AND pe.hidden = 0 WHERE m.group_id = g.id))) AS j
      FROM person_groups g ORDER BY g.name COLLATE NOCASE`),
  ]);
  return `{"albums":${albums.results[0].j},"groups":${groups.results[0].j}}`;
}
const forget = (db) => forgetCachedJson(db, "collections");

// ---------- albums ----------
// Every change to an album is an edit, as a photo's details are (edits.js): the Edit log, Undo, Revert, waiting for review and the
// hourly limit work alike.
//   entity 'album'        fields created (the name it was made with), name, cover, bounty, deleted
//   entity 'album_photo'  field 'in' true | false; the entity is the album_entries row, which stays when the photo is taken out
// albums and album_photos hold what the latest edits say (recomputeAlbums, recomputeAlbumPhotos).
export const ALBUM_ENTITIES = ["album", "album_photo"];
const albumBatch = () => `album-${crypto.randomUUID()}`;
const albumEdit = (db, device, id, field, old, next, batch) => // id: SQL, with no user input in it
  db.prepare(`INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, batch) VALUES ('album', ${id}, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .bind(field, JSON.stringify(old), JSON.stringify(next), device.id, device.name, editStatus(device), batch);
const editIds = (out) => out.flatMap((r) => r.results || []).map((r) => r.id).filter(Number.isInteger);
async function albumRow(env, id) {
  const a = await env.DB.prepare("SELECT * FROM albums WHERE id = ? AND deleted_at IS NULL").bind(id).first();
  if (!a) throw new HttpError(404, "No such album");
  return a;
}

/** POST /api/albums { name, photos? } — make an album (optionally with photos in it). */
export async function createAlbum(request, env, device) {
  noViewers(device);
  const b = await body(request), db = env.DB;
  const name = cleanName(b.name), photos = ints(b.photos);
  if (!name) throw new HttpError(400, "Please give the album a name");
  await checkRate(env, device, 1 + photos.length);
  const batch = albumBatch();
  const [row] = await db.batch([
    db.prepare("INSERT INTO albums (name, created_by) VALUES (?, ?) RETURNING id").bind(name, device.id),
    albumEdit(db, device, "last_insert_rowid()", "created", null, name, batch),
    forget(db),
  ]);
  const { id } = row.results[0];
  if (photos.length) await changeAlbumPhotos(env, device, id, photos, [], { batch, rateLimit: false });
  return json({ id, name });
}

/** POST /api/albums/:id { name?, cover?, is_bounty? } — rename, choose the cover photo (null = most recently added), or mark a bounty album (the admin). */
export async function editAlbum(request, env, device, id) {
  noViewers(device);
  const b = await body(request), db = env.DB;
  const a = await albumRow(env, id);
  const changes = []; // [field, column, old, next]
  const change = (field, column, old, next) => { if (old !== next) changes.push([field, column, old, next]); };
  if (b.name !== undefined) {
    const name = cleanName(b.name);
    if (!name) throw new HttpError(400, "Please give the album a name");
    change("name", "name", a.name, name);
  }
  if (b.cover !== undefined) {
    const cover = Number.isInteger(b.cover) ? b.cover : null;
    if (cover !== null && !(await db.prepare("SELECT 1 AS x FROM album_photos WHERE album_id = ? AND photo_id = ?").bind(id, cover).first())) throw new HttpError(400, "The cover is one of the album's photos");
    change("cover", "cover_photo_id", a.cover_photo_id, cover);
  }
  if (b.is_bounty !== undefined) {
    if (!device.is_admin) throw new HttpError(403, "Only the admin can mark a bounty album");
    change("bounty", "is_bounty", !!a.is_bounty, !!b.is_bounty);
  }
  if (!changes.length) return json({ ok: true, edits: [] });
  await checkRate(env, device, changes.length);
  const batch = albumBatch();
  const out = await db.batch([
    ...changes.map(([field, , old, next]) => albumEdit(db, device, Number(id), field, old, next, batch)),
    db.prepare(`UPDATE albums SET ${changes.map(([, column]) => `${column} = ?`).join(", ")}, updated_at = datetime('now') WHERE id = ?`).bind(...changes.map((c) => (typeof c[3] === "boolean" ? Number(c[3]) : c[3])), id),
    forget(db),
    ...(changes.some(([field]) => field === "bounty") ? [forgetLeaderboard(db)] : []),
  ]);
  return json({ ok: true, edits: editIds(out) });
}

/**
 * POST /api/albums/:id/delete — take the album away (its photos stay in the archive; Revert in the Edit log brings it back). As with a
 * photo, an untrusted browser only asks: the album stays until an admin accepts it. { flagged: whether it only asked, edits }
 */
export async function deleteAlbum(env, device, id) {
  noViewers(device);
  await albumRow(env, id);
  const db = env.DB, flagged = !isTrusted(device);
  if (flagged && await db.prepare("SELECT 1 AS x FROM edits WHERE entity = 'album' AND entity_id = ? AND field = 'deleted' AND status = 'provisional'").bind(id).first()) return json({ ok: true, flagged, edits: [] });
  await checkRate(env, device, 1);
  const out = await db.batch([albumEdit(db, device, Number(id), "deleted", false, true, albumBatch())]);
  await recomputeAlbums(env, [id]);
  return json({ ok: true, flagged, edits: editIds(out) });
}

/** POST /api/albums/:id/photos { add: [ids], remove: [ids] } → { edits: [edit ids, for Undo] } */
export async function albumPhotos(request, env, device, id) {
  noViewers(device);
  const b = await body(request);
  await albumRow(env, id);
  return json({ ok: true, edits: await changeAlbumPhotos(env, device, id, ints(b.add), ints(b.remove)) });
}

/** Put photos in an album and take others out, as edits. Only what changes: photos in the trash, and ones already in (or out), are left alone. */
async function changeAlbumPhotos(env, device, id, add, remove, { batch = albumBatch(), rateLimit = true } = {}) {
  const db = env.DB;
  const { results } = await db.prepare(`SELECT p.id, EXISTS (SELECT 1 FROM album_photos ap WHERE ap.album_id = ? AND ap.photo_id = p.id) AS had
    FROM photos p WHERE p.deleted_at IS NULL AND p.id IN (SELECT value FROM json_each(?))`).bind(id, JSON.stringify([...add, ...remove])).all();
  const out = new Set(remove), goes = results.filter((p) => p.had && out.has(p.id)).map((p) => p.id), comes = results.filter((p) => !p.had && !out.has(p.id)).map((p) => p.id);
  if (!goes.length && !comes.length) return [];
  if (rateLimit) await checkRate(env, device, goes.length + comes.length);
  const G = JSON.stringify(goes), C = JSON.stringify(comes), LIST = "(SELECT value FROM json_each(?))";
  const log = (list, on) => db.prepare(`INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, batch)
    SELECT 'album_photo', id, 'in', ?, ?, ?, ?, ?, ? FROM album_entries WHERE album_id = ? AND photo_id IN ${LIST} RETURNING id`)
    .bind(String(!on), String(on), device.id, device.name, editStatus(device), batch, id, list);
  const done = await db.batch([
    ...(goes.length ? [
      db.prepare(`INSERT INTO album_entries (photo_id, album_id, added_by, added_at) SELECT photo_id, album_id, added_by, added_at FROM album_photos WHERE album_id = ? AND photo_id IN ${LIST}
        ON CONFLICT (photo_id, album_id) DO UPDATE SET added_by = excluded.added_by, added_at = excluded.added_at`).bind(id, G),
      log(G, false),
      db.prepare(`DELETE FROM album_photos WHERE album_id = ? AND photo_id IN ${LIST}`).bind(id, G),
    ] : []),
    ...(comes.length ? [
      db.prepare(`INSERT INTO album_entries (photo_id, album_id, added_by, added_at) SELECT value, ?, ?, datetime('now') FROM json_each(?) WHERE true
        ON CONFLICT (photo_id, album_id) DO UPDATE SET added_by = excluded.added_by, added_at = excluded.added_at`).bind(id, device.id, C),
      log(C, true),
      db.prepare(`INSERT OR IGNORE INTO album_photos (album_id, photo_id, added_by) SELECT ?, value, ? FROM json_each(?)`).bind(id, device.id, C),
    ] : []),
    db.prepare("UPDATE albums SET updated_at = datetime('now') WHERE id = ?").bind(id), bumpRev(db), forget(db),
  ]);
  return editIds(done);
}

/** A new upload goes into the album chosen for its batch, if that is still there. Logged, and like the upload's other details not held to the limit. */
export async function albumForUpload(env, device, id, photoId) {
  await albumRow(env, id);
  await changeAlbumPhotos(env, device, id, [photoId], [], { rateLimit: false });
}

/** After an undo, a revert or an accept: albums are what their latest edits say. A deletion only asked for (still waiting for review) leaves the album be. */
export async function recomputeAlbums(env, ids) {
  const db = env.DB, stmts = [];
  let bounty = false;
  for (const [id, fields] of await editState(db, "album", ids)) {
    const made = fields.get("created"), gone = fields.get("deleted"), sets = [], binds = [];
    const set = (field, column, value = (v) => v) => { const s = fields.get(field); if (s) { sets.push(`${column} = ?`); binds.push(value(valueOf(s))); } };
    set("name", "name");
    set("cover", "cover_photo_id");
    set("bounty", "is_bounty", Number);
    bounty ||= fields.has("bounty");
    const away = (made && !made.last) || (gone && valueOf(gone) === true && gone.last?.status !== "provisional");
    stmts.push(db.prepare(`UPDATE albums SET ${[...sets, `deleted_at = ${away ? "COALESCE(deleted_at, datetime('now'))" : "NULL"}`, "updated_at = datetime('now')"].join(", ")} WHERE id = ?`).bind(...binds, id));
  }
  if (stmts.length) await runBatches(db, [...stmts, bumpRev(db), forget(db), ...(bounty ? [forgetLeaderboard(db)] : [])], 50);
}

/** The same for photos in albums: each is in or out as its latest edit says; one that is put back keeps the day it was added. */
export async function recomputeAlbumPhotos(env, ids) {
  const db = env.DB, on = [], off = [];
  for (const [id, fields] of await editState(db, "album_photo", ids)) (valueOf(fields.get("in")) ? on : off).push(id);
  if (!on.length && !off.length) return;
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO album_photos (album_id, photo_id, added_by, added_at) SELECT album_id, photo_id, added_by, added_at FROM album_entries WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(on)),
    db.prepare("DELETE FROM album_photos WHERE (album_id, photo_id) IN (SELECT album_id, photo_id FROM album_entries WHERE id IN (SELECT value FROM json_each(?)))").bind(JSON.stringify(off)),
    bumpRev(db), forget(db),
  ]);
}

// ---------- people groups ----------
async function saveGroup(env, device, id, b) {
  const name = cleanName(b.name);
  if (!name) throw new HttpError(400, "Please give the group a name");
  const members = ints(b.members, 200);
  const full = cleanRule({ ...b.rule, people: members });
  if (!full) throw new HttpError(400, "A group needs at least one person");
  const rule = full.branches.length || full.partners ? { branches: full.branches, partners: full.partners } : null; // the hand-picked people live in person_group_members
  const db = env.DB;
  if (rule) requireTrusted(device); // a branch of the family is a relation
  else if (id !== null && !isTrusted(device) && (await db.prepare("SELECT 1 AS x FROM person_groups WHERE id = ? AND rule IS NOT NULL").bind(id).first())) throw new HttpError(403, "Trusted browsers only.");
  if (id === null) id = (await db.prepare("INSERT INTO person_groups (name, created_by) VALUES (?, ?) RETURNING id").bind(name, device.id).first()).id;
  else if (!(await db.prepare("SELECT id FROM person_groups WHERE id = ?").bind(id).first())) throw new HttpError(404, "No such group");
  const stmts = [db.prepare("UPDATE person_groups SET name = ?, rule = ? WHERE id = ?").bind(name, rule ? JSON.stringify(rule) : null, id), db.prepare("DELETE FROM person_group_members WHERE group_id = ?").bind(id)];
  for (let i = 0; i < members.length; i += 90) {
    const part = members.slice(i, i + 90);
    stmts.push(db.prepare(`INSERT OR IGNORE INTO person_group_members (group_id, person_id) SELECT ?, id FROM people WHERE id > 0 AND id IN (${placeholders(part.length)})`).bind(id, ...part));
  }
  stmts.push(bumpRev(db), forget(db));
  await db.batch(stmts);
  return json({ id, name });
}
/** POST /api/groups { name, members: [person ids], rule?: { branches: [{ k, of }], partners } } */
export async function createGroup(request, env, device) { noViewers(device); return saveGroup(env, device, null, await body(request)); }
/** POST /api/groups/:id { name, members } */
export async function editGroup(request, env, device, id) { noViewers(device); return saveGroup(env, device, id, await body(request)); }
/** POST /api/groups/:id/delete — trusted browsers and admins only (unlogged, and ruled groups are trusted-only). */
export async function deleteGroup(env, device, id) {
  noViewers(device);
  requireTrusted(device);
  await env.DB.batch([env.DB.prepare("DELETE FROM person_group_members WHERE group_id = ?").bind(id), env.DB.prepare("DELETE FROM person_groups WHERE id = ?").bind(id), bumpRev(env.DB), forget(env.DB)]);
  return json({ ok: true });
}
