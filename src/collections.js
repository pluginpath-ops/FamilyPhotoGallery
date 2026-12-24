// Stars (each person's own favourites), albums (named collections of photos) and people groups (saved sets of people).
// None of these change what a photo IS, so they aren't logged in `edits`; they bump `rev` so open lists catch up.
import { HttpError, json, rawJson, body, placeholders, cachedResponse, cachedRow, cacheTag, tagMatches, parseJson, forgetCachedJson } from "./util.js";
import { requireTrusted, isTrusted } from "./auth.js";
import { bumpRev } from "./edits.js";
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
        COALESCE((SELECT substr(p.thumb_key, 3, 20) FROM photos p WHERE p.id = a.cover_photo_id AND p.deleted_at IS NULL),
          (SELECT substr(p.thumb_key, 3, 20) FROM album_photos ap JOIN photos p ON p.id = ap.photo_id AND p.deleted_at IS NULL
            WHERE ap.album_id = a.id ORDER BY ap.added_at DESC, ap.photo_id DESC LIMIT 1)) AS cover
      FROM albums a ORDER BY a.updated_at DESC)`),
    env.DB.prepare(`SELECT json_group_array(json_object('id', g.id, 'name', g.name, 'rule', json(g.rule), 'members',
        (SELECT json_group_array(m.person_id) FROM person_group_members m JOIN people pe ON pe.id = m.person_id AND pe.hidden = 0 WHERE m.group_id = g.id))) AS j
      FROM person_groups g ORDER BY g.name COLLATE NOCASE`),
  ]);
  return `{"albums":${albums.results[0].j},"groups":${groups.results[0].j}}`;
}
const forget = (db) => forgetCachedJson(db, "collections");

// ---------- albums ----------
/** POST /api/albums { name, photos? } — make an album (optionally with photos in it). */
export async function createAlbum(request, env, device) {
  noViewers(device);
  const b = await body(request);
  const name = cleanName(b.name);
  if (!name) throw new HttpError(400, "Please give the album a name");
  const row = await env.DB.prepare("INSERT INTO albums (name, created_by) VALUES (?, ?) RETURNING id").bind(name, device.id).first();
  if (Array.isArray(b.photos) && b.photos.length) await changeAlbumPhotos(env, device, row.id, ints(b.photos), []);
  else await env.DB.batch([forget(env.DB)]);
  return json({ id: row.id, name });
}

/** POST /api/albums/:id { name?, cover? } — rename, or choose the cover photo (null = most recently added). */
export async function editAlbum(request, env, device, id) {
  noViewers(device);
  const b = await body(request);
  const sets = [], binds = [];
  if (b.name !== undefined) {
    const name = cleanName(b.name);
    if (!name) throw new HttpError(400, "Please give the album a name");
    sets.push("name = ?"); binds.push(name);
  }
  if (b.cover !== undefined) { sets.push("cover_photo_id = ?"); binds.push(Number.isInteger(b.cover) ? b.cover : null); }
  let bountyChanged = false;
  if (b.is_bounty !== undefined) {
    if (!device.is_admin) throw new HttpError(403, "Only the admin can mark a bounty album");
    sets.push("is_bounty = ?"); binds.push(b.is_bounty ? 1 : 0);
    bountyChanged = true;
  }
  if (!sets.length) return json({ ok: true });
  const extras = bountyChanged ? [forgetLeaderboard(env.DB)] : [];
  const r = await env.DB.batch([env.DB.prepare(`UPDATE albums SET ${sets.join(", ")}, updated_at = datetime('now') WHERE id = ?`).bind(...binds, id), forget(env.DB), ...extras]);
  if (r[0].meta && !r[0].meta.changes) throw new HttpError(404, "No such album");
  return json({ ok: true });
}

/** POST /api/albums/:id/delete — remove the album (its photos stay in the archive). Trusted browsers and admins only (unlogged). */
export async function deleteAlbum(env, device, id) {
  noViewers(device);
  requireTrusted(device);
  await env.DB.batch([env.DB.prepare("DELETE FROM album_photos WHERE album_id = ?").bind(id), env.DB.prepare("DELETE FROM albums WHERE id = ?").bind(id), bumpRev(env.DB), forget(env.DB)]);
  return json({ ok: true });
}

/** POST /api/albums/:id/photos { add: [ids], remove: [ids] } */
export async function albumPhotos(request, env, device, id) {
  noViewers(device);
  const b = await body(request);
  const exists = await env.DB.prepare("SELECT id FROM albums WHERE id = ?").bind(id).first();
  if (!exists) throw new HttpError(404, "No such album");
  await changeAlbumPhotos(env, device, id, ints(b.add), ints(b.remove));
  return json({ ok: true });
}

async function changeAlbumPhotos(env, device, id, add, remove) {
  const db = env.DB, stmts = [];
  for (let i = 0; i < add.length; i += 90) {
    const part = add.slice(i, i + 90);
    stmts.push(db.prepare(`INSERT OR IGNORE INTO album_photos (album_id, photo_id, added_by) SELECT ?, id, ? FROM photos WHERE id IN (${placeholders(part.length)})`).bind(id, device.id, ...part));
  }
  for (let i = 0; i < remove.length; i += 90) {
    const part = remove.slice(i, i + 90);
    stmts.push(db.prepare(`DELETE FROM album_photos WHERE album_id = ? AND photo_id IN (${placeholders(part.length)})`).bind(id, ...part));
  }
  if (remove.length) stmts.push(db.prepare(`UPDATE albums SET cover_photo_id = NULL WHERE id = ? AND cover_photo_id IN (${placeholders(Math.min(remove.length, 90))})`).bind(id, ...remove.slice(0, 90)));
  stmts.push(db.prepare("UPDATE albums SET updated_at = datetime('now') WHERE id = ?").bind(id), bumpRev(db), forget(db));
  await db.batch(stmts);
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
