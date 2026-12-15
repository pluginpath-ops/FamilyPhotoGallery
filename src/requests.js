// Requests on a photo: "a better copy, please" (re-scan or re-edit it) and "keep the slide or print" (find and save
// the original). Anyone signed in can ask; anyone who can upload works through them on the Requests page.
// They don't change what a photo is, so they aren't logged in `edits`; they bump `rev` so open lists catch up.
import { HttpError, json, body, parseJson, placeholders, forgetCachedJson } from "./util.js";
import { requireUploader, requireTrustedUploader } from "./auth.js";
import { bumpRev } from "./edits.js";
import { whoKey } from "./collections.js";
import { photoEvent } from "./alertevents.js";

export const KINDS = ["better", "keep"];
const LIST_MAX = 300; // open and ignored photos shown on the Requests page
const DONE_MAX = 40;

/** Statements that recount a photo's open requests (for the grid badge and the filter). */
export const recount = (db, id) => [
  db.prepare(`UPDATE photos SET requests = (SELECT COUNT(*) FROM photo_requests r WHERE r.photo_id = photos.id AND r.state = 'open'),
    rev = (SELECT CAST(value AS INTEGER) + 1 FROM settings WHERE key = 'rev') WHERE id = ?`).bind(id),
  bumpRev(db),
  forgetCachedJson(db, "facets"),
];

/** A photo's open requests, for its info panel: [{ id, kind, note, author_name, created_at, mine }]. */
export async function openRequests(env, device, id) {
  if (device.viewer) return [];
  return shapeRequests(device, (await openRequestsStatement(env.DB, id).all()).results);
}
/** The statement and the shaping of its rows, so a photo's details can send all their queries in one db.batch. */
export const openRequestsStatement = (db, id) => db.prepare("SELECT id, kind, note, author_name, created_at, who FROM photo_requests WHERE photo_id = ? AND state != 'done' ORDER BY id").bind(id);
export const shapeRequests = (device, rows) => { const me = whoKey(device); return rows.map(({ who, ...r }) => ({ ...r, mine: who === me })); };

/**
 * POST /api/photos/:id/requests { kind: 'better' | 'keep', note } — ask. Asking again for the same thing changes your
 * note (and brings an ignored request back to the top: someone still wants it).
 */
export async function addRequest(request, env, device, id) {
  if (device.viewer) throw new HttpError(403, "Sign in with the family password first");
  const b = await body(request);
  if (!KINDS.includes(b.kind)) throw new HttpError(400, "What kind of request?");
  const note = String(b.note || "").trim().slice(0, 1000) || null;
  const photo = await env.DB.prepare("SELECT id, deleted_at FROM photos WHERE id = ?").bind(id).first();
  if (!photo || photo.deleted_at) throw new HttpError(404, "No such photo");
  const who = whoKey(device), db = env.DB;
  const mine = await db.prepare("SELECT id, state FROM photo_requests WHERE photo_id = ? AND kind = ? AND who = ? AND state != 'done'").bind(id, b.kind, who).first();
  await db.batch([
    // Alerts: a new request (or an ignored one asked for again) is news; changing your note isn't.
    ...(!mine || mine.state !== "open" ? [photoEvent(db, "ask", { photoId: id, detail: `r:${b.kind}`, deviceId: device.id })] : []),
    mine
      ? db.prepare("UPDATE photo_requests SET note = ?, state = 'open', state_at = NULL, state_by = NULL, author_name = ? WHERE id = ?").bind(note, device.name, mine.id)
      : db.prepare("INSERT INTO photo_requests (photo_id, kind, note, who, device_id, author_name) VALUES (?, ?, ?, ?, ?, ?)").bind(id, b.kind, note, who, device.id, device.name),
    ...recount(db, id),
  ]);
  return json({ ok: true, requests: await openRequests(env, device, id) });
}

/** POST /api/requests/:rid/withdraw — take back your own request (the admin and trusted uploaders may take back anyone's). */
export async function withdrawRequest(env, device, rid) {
  if (device.viewer) throw new HttpError(403, "Not allowed");
  const r = await env.DB.prepare("SELECT id, photo_id, who FROM photo_requests WHERE id = ?").bind(rid).first();
  if (!r) throw new HttpError(404, "No such request");
  if (r.who !== whoKey(device) && !device.is_admin && !(device.can_upload && device.status === "trusted")) throw new HttpError(403, "That's someone else's request");
  await env.DB.batch([env.DB.prepare("DELETE FROM photo_requests WHERE id = ?").bind(rid), ...recount(env.DB, r.photo_id)]);
  return json({ ok: true });
}

/**
 * POST /api/photos/:id/requests/state { action: 'ignore' | 'reopen' | 'done', kind? } — for anyone who can upload.
 * ignore: moves the photo's open requests to the bottom of the list (they stay, and can be reopened).
 * done: the slide or print was found and kept (a better copy is marked done by uploading it; see replacePhoto).
 */
export async function setRequestState(request, env, device, id) {
  requireTrustedUploader(device); // closing a request tells the person who asked it was answered
  const b = await body(request);
  const db = env.DB;
  const kinds = KINDS.includes(b.kind) ? [b.kind] : KINDS;
  const which = `photo_id = ? AND kind IN (${placeholders(kinds.length)})`;
  let stmt, told = null;
  if (b.action === "ignore") stmt = db.prepare(`UPDATE photo_requests SET state = 'ignored', state_at = datetime('now'), state_by = ? WHERE ${which} AND state = 'open'`).bind(device.name, id, ...kinds);
  else if (b.action === "reopen") stmt = db.prepare(`UPDATE photo_requests SET state = 'open', state_at = NULL, state_by = NULL WHERE ${which} AND state = 'ignored'`).bind(id, ...kinds);
  else if (b.action === "done") {
    told = requestAnswered(db, `photo_id = ? AND kind IN (${placeholders(kinds.length)})`, [id, ...kinds], device);
    stmt = db.prepare(`UPDATE photo_requests SET state = 'done', state_at = datetime('now'), state_by = ? WHERE ${which} AND state != 'done'`).bind(device.name, id, ...kinds);
  }
  else throw new HttpError(400, "Unknown action");
  await db.batch([...(told ? [told] : []), stmt, ...recount(db, id)]);
  return json({ ok: true });
}

/** Alerts: one "answer" event per request about to be marked done, for the browser that asked (not for whoever marks it). Run BEFORE the update. */
const requestAnswered = (db, where, binds, device) => db.prepare(`INSERT INTO alert_events (kind, photo_id, detail, device_id)
    SELECT 'answer', photo_id, 'r:' || kind, device_id FROM photo_requests WHERE ${where} AND state != 'done' AND who != ? AND device_id IS NOT NULL
      AND (SELECT value FROM settings WHERE key = 'alerts_enabled') = 'on'`).bind(...binds, whoKey(device));

/** Statements that mark a photo's "better copy" requests done (it has just been replaced). */
export const betterCopyDone = (db, id, by, device = null) => [
  ...(device ? [requestAnswered(db, "photo_id = ? AND kind = 'better'", [id], device)] : []),
  db.prepare("UPDATE photo_requests SET state = 'done', state_at = datetime('now'), state_by = ? WHERE photo_id = ? AND kind = 'better' AND state != 'done'").bind(by, id),
  ...recount(db, id),
];

/**
 * GET /api/requests — the Requests page, for anyone who can upload: { open: [photo], ignored: [photo], done: [photo] }.
 * Each photo: its picture, details, upload info and its requests. File names only for the admin, or for whoever
 * put that file here (they're their own file names; nobody else sees them).
 */
export async function listRequests(env, device) {
  requireUploader(device);
  const db = env.DB;
  const { results: rows } = await db.prepare(`
    SELECT r.id, r.photo_id, r.kind, r.note, r.author_name, r.created_at, r.state, r.state_at, r.state_by
    FROM photo_requests r JOIN photos p ON p.id = r.photo_id AND p.deleted_at IS NULL
    WHERE r.state != 'done' OR r.state_at > datetime('now', '-90 days')
    ORDER BY r.id DESC LIMIT 2000`).all();
  const byPhoto = new Map();
  for (const r of rows) (byPhoto.get(r.photo_id) || byPhoto.set(r.photo_id, []).get(r.photo_id)).push(r);
  const group = (ids) => ids.slice(0, LIST_MAX);
  // A photo is open if any of its requests is; ignored if none is open but one is ignored; otherwise done.
  const stateOf = (list) => (list.some((r) => r.state === "open") ? "open" : list.some((r) => r.state === "ignored") ? "ignored" : "done");
  const lists = { open: [], ignored: [], done: [] };
  for (const [pid, list] of byPhoto) lists[stateOf(list)].push(pid);
  const lastChange = (pid) => byPhoto.get(pid).reduce((m, r) => (r.state_at && r.state_at > m ? r.state_at : m), "");
  // Open: the most asked-for first, then the oldest request (waiting longest). Ignored and done: most recent first.
  lists.open.sort((a, b) => byPhoto.get(b).filter((r) => r.state === "open").length - byPhoto.get(a).filter((r) => r.state === "open").length
    || (byPhoto.get(a).at(-1).created_at < byPhoto.get(b).at(-1).created_at ? -1 : 1));
  lists.ignored.sort((a, b) => (lastChange(b) > lastChange(a) ? 1 : -1));
  lists.done.sort((a, b) => (lastChange(b) > lastChange(a) ? 1 : -1));
  lists.open = group(lists.open); lists.ignored = group(lists.ignored); lists.done = lists.done.slice(0, DONE_MAX);
  const ids = [...lists.open, ...lists.ignored, ...lists.done];
  const photos = new Map();
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT p.id, p.display_key, p.thumb_key, p.width, p.height, p.thumb_w, p.thumb_h, p.bytes, p.caption, p.date_text, p.place,
        p.people_json, p.tags_json, p.uploaded_at, p.uploaded_by, p.batch_id, p.scanned_at, p.original_filename, p.raw_filename, p.replaced_at, p.replaced_by, d.name AS uploader
      FROM photos p LEFT JOIN devices d ON d.id = p.uploaded_by WHERE p.id IN (${placeholders(part.length)})`).bind(...part).all();
    for (const p of results) photos.set(p.id, p);
  }
  const personIds = [...new Set([...photos.values()].flatMap((p) => parseJson(p.people_json, [])))];
  const names = new Map();
  for (let i = 0; i < personIds.length; i += 90) {
    const part = personIds.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT id, name FROM people WHERE id IN (${placeholders(part.length)})`).bind(...part).all();
    for (const r of results) names.set(r.id, r.name);
  }
  const out = (pid) => {
    const p = photos.get(pid);
    if (!p) return null;
    // The current file's names belong to whoever put it here: the uploader, or whoever replaced it with a better copy.
    const seeFiles = device.is_admin || (p.replaced_by || p.uploaded_by) === device.id;
    return {
      id: p.id, display_key: p.display_key, thumb_key: p.thumb_key, width: p.width, height: p.height, thumb_w: p.thumb_w, thumb_h: p.thumb_h, bytes: p.bytes,
      caption: p.caption, date_text: p.date_text, place: p.place, tags: parseJson(p.tags_json, []),
      people: parseJson(p.people_json, []).map((id) => names.get(id)).filter(Boolean),
      uploaded_at: p.uploaded_at, uploader: p.uploader, batch_id: p.batch_id, replaced_at: p.replaced_at,
      ...(seeFiles ? { original_filename: p.original_filename, raw_filename: p.raw_filename, scanned_at: p.scanned_at } : {}),
      requests: byPhoto.get(pid).map(({ photo_id, ...r }) => r).reverse(), // oldest first
    };
  };
  return json(Object.fromEntries(Object.entries(lists).map(([k, list]) => [k, list.map(out).filter(Boolean)])));
}
