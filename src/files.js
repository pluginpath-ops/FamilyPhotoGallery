// Files that aren't photos (docs/plans/attachments-stories-bios.md §5): PDFs, documents, scans, archives (and, in the next step,
// RAW files beside a photo). Stored as uploaded in the photo bucket under a/<sha256>.<ext>; never processed here, and never
// served by /img/ (whose addresses are checked by signature only): downloads go through downloadFile, which asks the database.
//
//   files       one row per distinct file (sha256). An untrusted uploader's file is `pending` until the admin accepts it.
//   file_links  where a file belongs (a story, a person, later a photo's RAW). Never deleted: live = 0 when taken off.
// Names, notes, deleting and links are edits, like a story's: entity 'file' (fields name, note, deleted) and entity
// 'file_link' (field 'link' { r } | null), so Undo, revert and the admin's Edit log work. Replacing a file = link the new one,
// unlink the old and queue the old for permanent deletion (purge_marked_at); the admin empties that queue. Linking it again
// (an Undo, or a revert) takes it out of the queue.
import { HttpError, json, body, placeholders, parseJson, runBatches } from "./util.js";
import { requireAdmin, requireUploader, siteSetting } from "./auth.js";
import { editStatus, checkRate } from "./edits.js";
import { requireWriter, storyVisibility } from "./stories.js";
import { bioIsPublic } from "./bios.js";
import { FILE_TYPES, MAX_FILE_BYTES, checkFile, cleanFileName } from "../public/js/lib/filetypes.js";

export const FILE_ENTITIES = ["file", "file_link"];
const TARGETS = ["story", "person", "photo"]; // 'photo': the photo's RAW file (role 'raw'), at most one
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const MAX_NOTE = 160;

const filesOn = async (env) => (await siteSetting(env, "files_enabled", "on")) !== "off";
/** Whether view-only visitors may download a photo's RAW (off unless the admin turns it on: RAWs are big working files). */
export const rawViewersOn = async (env) => (await siteSetting(env, "files_raw_viewers", "off")) === "on";
const capBytes = async (env) => Math.round(Number(await siteSetting(env, "files_max_gb", "0")) * 1024 ** 3) || 0;

/** SQL for "uploaded by this browser or one in its sync group". Binds: device id twice. */
const MINE = "f.uploaded_by IN (SELECT ? UNION SELECT device_id FROM device_sync_members WHERE sync_id = (SELECT sync_id FROM device_sync_members WHERE device_id = ?))";
/**
 * Which files this browser may see: the admin everything not deleted; others the accepted ones that aren't queued for deletion,
 * and their own pending ones. View-only visitors: accepted files with no change waiting; whether they may have one is `viewerMayFetch` (below).
 */
export const fileVisibility = (device) => (device.viewer
  ? { sql: "f.deleted_at IS NULL AND f.purge_marked_at IS NULL AND f.status = 'live' AND f.provisional_json = '{}'", binds: [] }
  : device.is_admin
  ? { sql: "f.deleted_at IS NULL", binds: [] }
  : { sql: `f.deleted_at IS NULL AND f.purge_marked_at IS NULL AND (f.status = 'live' OR ${MINE})`, binds: [device.id, device.id] });
const requireMember = (device) => { if (device.viewer) throw new HttpError(403, "View only"); };

/**
 * Whether a view-only visitor may have this file (a row with id, viewers, ext...): the admin marked it "Show on view-only links" and it is
 * attached to something they can read (a story shown on view-only links, or a biography shown on them), or it is a photo's RAW and RAW
 * downloads are on for view-only visitors. Anything else is not theirs, and not even listed.
 */
export async function viewerMayFetch(env, id) {
  const links = (await env.DB.prepare("SELECT l.target_kind, l.target_id, l.role, f.viewers FROM file_links l JOIN files f ON f.id = l.file_id WHERE l.file_id = ? AND l.live = 1").bind(id).all()).results;
  for (const l of links) {
    if (l.target_kind === "photo" && l.role === "raw") {
      if ((await rawViewersOn(env)) && await env.DB.prepare("SELECT 1 AS x FROM photos p WHERE p.id = ? AND p.deleted_at IS NULL").bind(l.target_id).first()) return true;
    } else if (l.viewers) {
      if (l.target_kind === "story") { const vis = storyVisibility({ viewer: true }); if (await env.DB.prepare(`SELECT 1 AS x FROM stories s WHERE s.id = ? AND ${vis.sql}`).bind(l.target_id).first()) return true; }
      else if (l.target_kind === "person" && await bioIsPublic(env, l.target_id)) return true;
    }
  }
  return false;
}

const shape = (r, device) => ({
  id: r.id, name: r.name, note: r.note, kind: r.kind, ext: r.ext, bytes: r.bytes, status: r.status, uploaded: device.viewer ? null : r.uploaded_at, by: device.viewer ? null : r.by || null,
  ...(device.is_admin ? { viewers: !!r.viewers } : {}),
  mine: r.uploaded_by === device.id, flagged: r.delete_flagged_by || null, marked: !!r.purge_marked_at, trashed: !!r.deleted_at,
  provisional: Object.keys(parseJson(r.provisional_json, {})).length > 0, links: r.links ?? undefined,
});
const ROW = `f.id, f.name, f.note, f.kind, f.ext, f.bytes, f.status, f.viewers, f.uploaded_at, f.uploaded_by, f.delete_flagged_by, f.purge_marked_at, f.deleted_at, f.provisional_json, d.name AS by,
  (SELECT COUNT(*) FROM file_links l WHERE l.file_id = f.id AND l.live = 1) AS links`;

// ---------- uploading ----------
/**
 * PUT /api/files/<sha256>?ext=pdf&name=Scan.pdf — the file's bytes. Checked, stored once under a/<sha256>.<ext> (the hash is
 * verified by the bucket), and registered. An untrusted uploader's file waits for the admin. Answers { id, status, existed }.
 */
export async function uploadFile(request, env, device, sha) {
  requireUploader(device);
  if (!(await filesOn(env))) throw new HttpError(403, "File attachments are turned off on this site.");
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new HttpError(400, "Bad upload path");
  const sp = new URL(request.url).searchParams;
  const ext = String(sp.get("ext") || "").toLowerCase();
  const type = FILE_TYPES[ext];
  if (!type) throw new HttpError(400, "That kind of file isn't allowed here. Allowed: PDFs, documents, spreadsheets, text, scans, ZIP and RAW photo files.");
  const len = Number(request.headers.get("content-length"));
  if (!len || len > MAX_FILE_BYTES) throw new HttpError(413, "File too large (max 90 MB)");
  const db = env.DB;
  const have = await db.prepare("SELECT id, status, deleted_at, delete_flagged_by FROM files WHERE sha256 = ?").bind(sha).first();
  if (have) {
    await request.body?.cancel();
    // Bringing back a trashed file needs a trusted browser or the admin (and a flagged file stays for the admin to review).
    if (have.deleted_at) {
      if (have.delete_flagged_by && !device.is_admin) throw new HttpError(403, "That file is flagged for deletion and waiting for the admin.");
      if (!device.is_admin && device.status !== "trusted") throw new HttpError(403, "That file is in the trash. Only a trusted browser or the admin can bring it back.");
      await db.batch([
        editStmt(db, device, "file", have.id, "deleted", true, false, `file-${crypto.randomUUID()}`),
        db.prepare("UPDATE files SET deleted_at = NULL, delete_flagged_by = NULL, purge_marked_at = NULL WHERE id = ?").bind(have.id),
      ]);
    }
    return json({ id: have.id, status: have.status, existed: true });
  }
  const cap = await capBytes(env);
  if (cap) {
    const used = (await db.prepare("SELECT COALESCE(SUM(bytes), 0) AS n FROM files").first()).n;
    if (used + len > cap) { await request.body?.cancel(); throw new HttpError(413, "This site's file allowance is used up. Ask the admin."); }
  }
  const key = `a/${sha}.${ext}`;
  try {
    await env.BUCKET.put(key, request.body, { sha256: sha, httpMetadata: { contentType: type.mime } });
  } catch (e) {
    throw new HttpError(400, `Upload failed: ${e.message}`);
  }
  const head = await env.BUCKET.get(key, { range: { offset: 0, length: 4096 } });
  const problem = checkFile(ext, head ? new Uint8Array(await head.arrayBuffer()) : null);
  if (problem) { await env.BUCKET.delete(key); throw new HttpError(422, problem); }
  const status = device.is_admin || device.status === "trusted" ? "live" : "pending";
  const row = await db.prepare("INSERT INTO files (sha256, key, bytes, ext, kind, name, status, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id")
    .bind(sha, key, len, ext, type.kind, cleanFileName(sp.get("name"), ext), status, device.id).first();
  return json({ id: row.id, status, existed: false });
}

// ---------- reading ----------
/**
 * GET /api/files?q=&target=story:12|person:5&view=all|unattached|pending|trash — the files this browser may see (at most 500, newest first),
 * with { totals } for the Manage page. `view` is for Manage and Admin: `trash` (deleted, flagged for deletion, and replaced files queued
 * for deletion) and `pending` (waiting to be accepted) are the admin's.
 */
export async function listFiles(env, device, url) {
  const sp = url.searchParams;
  if (device.viewer) return listForViewer(env, device, sp.get("target") || "");
  const view = sp.get("view") || "all";
  const totalsOnly = view === "totals"; // Manage's row: just the counts
  if ((view === "trash" || view === "pending") && !device.is_admin) throw new HttpError(403, "Admin only");
  const vis = fileVisibility(device);
  const where = [view === "trash" ? "(f.deleted_at IS NOT NULL OR f.purge_marked_at IS NOT NULL OR f.delete_flagged_by IS NOT NULL)" : vis.sql], binds = view === "trash" ? [] : [...vis.binds];
  if (view === "pending") where.push("f.status = 'pending'");
  if (view === "unattached") where.push("NOT EXISTS (SELECT 1 FROM file_links l WHERE l.file_id = f.id AND l.live = 1)");
  const target = /^(story|person):(\d+)$/.exec(sp.get("target") || "");
  if (target) {
    if (target[1] === "story") {
      const svis = storyVisibility(device);
      const canSeeStory = await env.DB.prepare(`SELECT 1 AS x FROM stories s WHERE s.id = ? AND ${svis.sql}`).bind(Number(target[2]), ...svis.binds).first();
      if (!canSeeStory) where.push("0");
    }
    where.push("f.id IN (SELECT file_id FROM file_links WHERE target_kind = ? AND target_id = ? AND live = 1)"); binds.push(target[1], Number(target[2]));
  }
  const q = sp.get("q")?.trim();
  if (q) { where.push("(f.name LIKE ? ESCAPE '\\' OR f.note LIKE ? ESCAPE '\\')"); const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`; binds.push(like, like); }
  const { results } = totalsOnly ? { results: [] } : await env.DB.prepare(`SELECT ${ROW} FROM files f LEFT JOIN devices d ON d.id = f.uploaded_by WHERE ${where.join(" AND ")} ORDER BY f.id DESC LIMIT 500`).bind(...binds).all();
  const totals = await env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS bytes, SUM(status = 'pending') AS pending, SUM(deleted_at IS NOT NULL OR purge_marked_at IS NOT NULL OR delete_flagged_by IS NOT NULL) AS trash FROM files").first();
  return json({
    files: results.map((r) => shape(r, device)),
    totals: { count: totals.n, bytes: totals.bytes, ...(device.is_admin ? { pending: totals.pending || 0, trash: totals.trash || 0 } : {}), cap: await capBytes(env) },
    can_write: (() => { try { requireWriter(device); return true; } catch { return false; } })(),
  });
}

/** A view-only visitor's list: the files marked for them on one story or biography they can read (nothing else, and never a total). */
async function listForViewer(env, device, target) {
  const m = /^(story|person):(\d+)$/.exec(target);
  if (!m) throw new HttpError(403, "View only");
  const id = Number(m[2]);
  const ok = m[1] === "story" ? await env.DB.prepare(`SELECT 1 AS x FROM stories s WHERE s.id = ? AND ${storyVisibility(device).sql}`).bind(id).first() : await bioIsPublic(env, id);
  if (!ok) return json({ files: [], totals: { count: 0, bytes: 0 }, can_write: false });
  const vis = fileVisibility(device);
  const { results } = await env.DB.prepare(`SELECT ${ROW} FROM files f LEFT JOIN devices d ON d.id = f.uploaded_by WHERE ${vis.sql} AND f.viewers = 1
    AND f.id IN (SELECT file_id FROM file_links WHERE target_kind = ? AND target_id = ? AND live = 1) ORDER BY f.id DESC LIMIT 100`).bind(m[1], id).all();
  return json({ files: results.map((r) => ({ ...shape(r, device), mine: false, flagged: null, marked: false, trashed: false, provisional: false, links: undefined })), totals: { count: results.length, bytes: 0 }, can_write: false });
}

const loadFile = async (env, device, id) => {
  const vis = fileVisibility(device);
  const row = await env.DB.prepare(`SELECT ${ROW}, f.key FROM files f LEFT JOIN devices d ON d.id = f.uploaded_by WHERE f.id = ? AND ${vis.sql}`).bind(id, ...vis.binds).first();
  if (!row) throw new HttpError(404, "No such file");
  return row;
};

const asciiName = (n) => n.replace(/[^\x20-\x7e]|["\;]/g, "_");
/**
 * GET /api/files/:id/download — the file as an attachment. Always a download, never shown on this site's own address: its content
 * type is fixed by its extension, `nosniff`, and a sandbox policy, so even a file with a script in it can't run here.
 */
export async function downloadFile(env, device, id) {
  const row = await loadFile(env, device, id);
  // A view-only visitor gets only what is marked for them on something they can read, or a photo's RAW when the admin allows that.
  if (device.viewer && !(await viewerMayFetch(env, id))) throw new HttpError(404, "No such file");
  const obj = await env.BUCKET.get(row.key);
  if (!obj) throw new HttpError(404, "The file is missing from storage");
  return new Response(obj.body, { headers: downloadHeaders(row.name, row.ext, row.bytes) });
}

/** Headers for a file served as a download only (also used for the raw archive, src/rawarchive.js). */
export const downloadHeaders = (name, ext, bytes) => ({
  "content-type": FILE_TYPES[ext]?.mime || "application/octet-stream",
  "content-disposition": `attachment; filename="${asciiName(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`,
  "content-length": String(bytes),
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
  "content-security-policy": "sandbox; default-src 'none'",
});

// ---------- editing (through the edit log) ----------
const editStmt = (db, device, entity, id, field, old, next, batch) =>
  db.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, batch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id")
    .bind(entity, id, field, JSON.stringify(old), JSON.stringify(next), device.id, device.name, editStatus(device), batch);

/** POST /api/files/:id { name?, note?, delete? } — rename, add a one-line note, or delete (the trash for trusted browsers; a flag for the others). */
export async function editFile(request, env, device, id) {
  requireWriter(device);
  const b = await body(request);
  const f = await loadFile(env, device, id);
  const changes = [];
  const add = (field, old, next) => { if (!same(old, next)) changes.push({ field, old, next }); };
  if (b.name !== undefined) add("name", f.name, cleanFileName(b.name, f.ext));
  if (b.note !== undefined) { const n = String(b.note ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NOTE) || null; add("note", f.note, n); }
  if (b.viewers !== undefined) {
    if (!device.is_admin) throw new HttpError(403, "Only the admin chooses what view-only links show.");
    add("viewers", !!f.viewers, !!b.viewers);
  }
  if (b.delete !== undefined) add("deleted", !!f.deleted_at, !!b.delete) // a flag isn't a deletion: a trusted browser deleting a flagged file is a change;
  if (!changes.length) return json({ edits: [], changed: 0 });
  await checkRate(env, device, changes.length);
  const batch = `file-${crypto.randomUUID()}`;
  const out = await env.DB.batch(changes.map((c) => editStmt(env.DB, device, "file", id, c.field, c.old, c.next, batch)));
  const edits = out.map((r) => (r.results?.[0] ?? r).id).filter(Number.isInteger);
  await recomputeFiles(env, [id]);
  return json({ edits, changed: changes.length });
}

/**
 * POST /api/file-links { target: { kind, id }, add: [fileId], remove: [fileId], replace?: { from, to } } — attach files to a story or
 * a person, take them off, or swap one for another (the old one is queued for permanent deletion if nothing else uses it).
 * A photo's target (kind "photo") takes one RAW file: adding another one takes the first off and queues it for deletion.
 */
export async function linkFiles(request, env, device) {
  requireWriter(device);
  const b = await body(request);
  const kind = String(b.target?.kind || ""), tid = Number(b.target?.id);
  if (!TARGETS.includes(kind) || !Number.isInteger(tid) || tid <= 0) throw new HttpError(400, "Files can be attached to stories, people and photos (a RAW)");
  const db = env.DB;
  const svis = kind === "story" ? storyVisibility(device) : null;
  const exists = kind === "story" ? await db.prepare(`SELECT 1 AS x FROM stories s WHERE s.id = ? AND ${svis.sql}`).bind(tid, ...svis.binds).first()
    : kind === "photo" ? await db.prepare("SELECT 1 AS x FROM photos WHERE id = ? AND deleted_at IS NULL").bind(tid).first()
    : await db.prepare("SELECT 1 AS x FROM people WHERE id = ? AND hidden = 0").bind(tid).first();
  if (!exists) throw new HttpError(404, `No such ${kind}`);
  const ids = (list) => [...new Set((Array.isArray(list) ? list : []).map(Number))].filter((n) => Number.isInteger(n) && n > 0).slice(0, 50);
  let add = ids(b.add), remove = ids(b.remove);
  if (b.replace) { add = [...add, Number(b.replace.to)]; remove = [...remove, Number(b.replace.from)]; }
  const role = kind === "photo" ? "raw" : "attachment";
  const displaced = new Set(); // RAW files this change takes off (queued for deletion below, like a replaced file)
  if (kind === "photo") {
    if (add.length > 1) throw new HttpError(400, "A photo has one RAW file");
    if (add.length) {
      const { results: now } = await db.prepare("SELECT file_id FROM file_links WHERE target_kind = 'photo' AND target_id = ? AND role = 'raw' AND live = 1").bind(tid).all();
      for (const r of now) if (r.file_id !== add[0]) { remove.push(r.file_id); displaced.add(r.file_id); }
    }
  }
  // Taking another file's place (Replace, or a second RAW on a photo) is for trusted browsers: an untrusted browser's change shows at once
  // (marked as waiting), so it would push the trusted browser's file out and into the deletion queue before anyone had looked.
  if ((b.replace || displaced.size) && editStatus(device) !== "accepted")
    throw new HttpError(403, kind === "photo" ? "This photo already has a RAW file. Only a trusted browser or the admin can replace it." : "Only a trusted browser or the admin can replace a file.");
  if (!add.length && !remove.length) return json({ edits: [], changed: 0 });
  const vis = fileVisibility(device);
  const visible = new Set();
  const all = [...new Set([...add, ...remove])];
  const { results: seen } = await db.prepare(`SELECT f.id FROM files f WHERE f.id IN (${placeholders(all.length)}) AND ${vis.sql}`).bind(...all, ...vis.binds).all();
  for (const r of seen) visible.add(r.id);
  if (add.some((x) => !visible.has(x))) throw new HttpError(404, "One of those files isn't there any more");
  if (kind === "photo" && add.length) {
    const f = await db.prepare("SELECT kind FROM files WHERE id = ?").bind(add[0]).first();
    if (f?.kind !== "raw") throw new HttpError(400, "That isn't a RAW file");
  }
  const { results: rows } = await db.prepare(`SELECT id, file_id, live, role FROM file_links WHERE target_kind = ? AND target_id = ? AND file_id IN (${placeholders(all.length)})`).bind(kind, tid, ...all).all();
  const byFile = new Map(rows.map((r) => [r.file_id, r]));
  const wants = new Map();
  for (const x of remove) wants.set(x, null);
  for (const x of add) wants.set(x, { r: role });
  const changes = [];
  for (const [fid, next] of wants) {
    const r = byFile.get(fid);
    const old = r?.live ? { r: r.role } : null;
    if (!same(old, next)) changes.push({ fid, old, next });
  }
  if (!changes.length) return json({ edits: [], changed: 0 });
  await checkRate(env, device, changes.length);
  const fresh = changes.filter((c) => !byFile.has(c.fid));
  if (fresh.length) await runBatches(db, fresh.map((c) => db.prepare("INSERT OR IGNORE INTO file_links (file_id, target_kind, target_id, role, live, added_by) VALUES (?, ?, ?, ?, 0, ?)").bind(c.fid, kind, tid, role, device.id)), 50);
  const { results: linkRows } = await db.prepare(`SELECT id, file_id FROM file_links WHERE target_kind = ? AND target_id = ? AND file_id IN (${placeholders(changes.length)})`).bind(kind, tid, ...changes.map((c) => c.fid)).all();
  const linkId = new Map(linkRows.map((r) => [r.file_id, r.id]));
  const batch = `filelink-${crypto.randomUUID()}`;
  const out = await db.batch(changes.map((c) => editStmt(db, device, "file_link", linkId.get(c.fid), "link", c.old, c.next, batch)));
  const edits = out.map((r) => (r.results?.[0] ?? r).id).filter(Number.isInteger);
  await recomputeFileLinks(env, changes.map((c) => linkId.get(c.fid)));
  // A replaced file nothing else uses goes in the deletion queue (the admin empties it; Undo or linking it again takes it out).
  const queue = [...displaced, ...(b.replace ? [Number(b.replace.from)] : [])];
  for (const old of queue) {
    await db.prepare("UPDATE files SET purge_marked_at = datetime('now') WHERE id = ? AND purge_marked_at IS NULL AND NOT EXISTS (SELECT 1 FROM file_links l WHERE l.file_id = files.id AND l.live = 1)").bind(old).run();
  }
  return json({ edits, changed: changes.length });
}

// ---------- the admin's decisions ----------
/** POST /api/files/:id/admin { action: accept | keep | purge } — accept a pending file, take a file out of the trash (or the deletion queue), or delete it forever. */
export async function adminFile(request, env, device, id) {
  requireAdmin(device);
  const { action } = await body(request);
  const db = env.DB;
  const f = await db.prepare("SELECT id, key, status FROM files WHERE id = ?").bind(id).first();
  if (!f) throw new HttpError(404, "No such file");
  if (action === "accept") await db.prepare("UPDATE files SET status = 'live' WHERE id = ?").bind(id).run();
  else if (action === "keep") await db.prepare("UPDATE files SET purge_marked_at = NULL, deleted_at = NULL, delete_flagged_by = NULL WHERE id = ?").bind(id).run();
  else if (action === "purge") await purge(env, [id]);
  else throw new HttpError(400, "Unknown action");
  return json({ ok: true });
}

/** POST /api/files/purge-marked — delete forever what is in the trash: deleted files and replaced ones queued for deletion (not ones only flagged). Answers { deleted }. */
export async function purgeMarked(env, device) {
  requireAdmin(device);
  const { results } = await env.DB.prepare("SELECT id FROM files WHERE deleted_at IS NOT NULL OR (purge_marked_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM file_links l WHERE l.file_id = files.id AND l.live = 1)) LIMIT 200").all();
  await purge(env, results.map((r) => r.id));
  return json({ deleted: results.length });
}

/** Delete files for good: the stored bytes, the row and its link rows (the edits stay in the log). Refused while a story or person still uses one that isn't in the trash. */
async function purge(env, ids) {
  if (!ids.length) return;
  const db = env.DB;
  const used = await db.prepare(`SELECT l.file_id FROM file_links l JOIN files f ON f.id = l.file_id WHERE l.live = 1 AND f.deleted_at IS NULL AND l.file_id IN (${placeholders(ids.length)}) LIMIT 1`).bind(...ids).first();
  if (used) throw new HttpError(409, "A story or person still uses that file. Take it off first.");
  const { results } = await db.prepare(`SELECT id, key FROM files WHERE id IN (${placeholders(ids.length)})`).bind(...ids).all();
  for (const r of results) await env.BUCKET.delete(r.key);
  await db.batch([
    db.prepare(`DELETE FROM file_links WHERE file_id IN (${placeholders(ids.length)})`).bind(...ids),
    db.prepare(`DELETE FROM files WHERE id IN (${placeholders(ids.length)})`).bind(...ids),
  ]);
}

/** When the admin accepts or reverts everything one browser did (admin.js): its waiting files are accepted, or thrown away. */
export const settlePending = (db, deviceId, action) => (action === "accept"
  ? db.prepare("UPDATE files SET status = 'live' WHERE uploaded_by = ? AND status = 'pending'").bind(deviceId)
  : db.prepare("UPDATE files SET deleted_at = datetime('now'), purge_marked_at = datetime('now') WHERE uploaded_by = ? AND status = 'pending' AND deleted_at IS NULL").bind(deviceId));

// ---------- keeping the rows in step with the log ----------
async function editState(db, entity, ids) {
  const state = new Map();
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT entity_id, field, old_value, new_value, status, author_name FROM edits WHERE entity = ? AND entity_id IN (${placeholders(part.length)}) ORDER BY id`).bind(entity, ...part).all();
    for (const e of results) {
      const byField = state.get(e.entity_id) || new Map();
      const s = byField.get(e.field) || { first: e, last: null };
      if (e.status !== "reverted") s.last = e;
      byField.set(e.field, s);
      state.set(e.entity_id, byField);
    }
  }
  return state;
}
const valueOf = (s) => parseJson(s.last ? s.last.new_value : s.first.old_value, null);

/** After a save, an undo, a revert or an accept: the files rows say what their latest edits say. */
export async function recomputeFiles(env, ids) {
  ids = [...new Set(ids)].filter(Number.isInteger);
  if (!ids.length) return;
  const db = env.DB;
  const state = await editState(db, "file", ids);
  const stmts = [];
  for (const [id, fields] of state) {
    const sets = [], binds = [], prov = {};
    for (const [field, s] of fields) {
      const v = valueOf(s);
      if (s.last?.status === "provisional") prov[field] = s.last.author_name || "someone";
      if (field === "name" && typeof v === "string" && v) { sets.push("name = ?"); binds.push(v); }
      else if (field === "viewers") { sets.push("viewers = ?"); binds.push(v ? 1 : 0); }
      else if (field === "note") { sets.push("note = ?"); binds.push(typeof v === "string" ? v : null); }
      else if (field === "deleted") {
        if (!v) sets.push("deleted_at = NULL", "delete_flagged_by = NULL");
        else if (s.last?.status === "provisional") { sets.push("deleted_at = NULL", "delete_flagged_by = ?"); binds.push(s.last.author_name || "someone"); }
        else sets.push("deleted_at = datetime('now')", "delete_flagged_by = NULL");
      }
    }
    sets.push("provisional_json = ?", "rev = rev + 1"); binds.push(JSON.stringify(prov));
    stmts.push(db.prepare(`UPDATE files SET ${sets.join(", ")} WHERE id = ?`).bind(...binds, id));
  }
  await runBatches(db, stmts, 50);
}

/** After a link change, a revert or an accept: each link is live as its latest edit not reverted says, and a file in use leaves the deletion queue. */
export async function recomputeFileLinks(env, ids) {
  ids = [...new Set(ids)].filter(Number.isInteger);
  if (!ids.length) return;
  const db = env.DB;
  const state = await editState(db, "file_link", ids);
  const stmts = [];
  for (const [id, fields] of state) {
    const s = fields.get("link");
    if (s) stmts.push(db.prepare("UPDATE file_links SET live = ? WHERE id = ?").bind(valueOf(s) ? 1 : 0, id));
  }
  await runBatches(db, stmts, 50);
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    await db.prepare(`UPDATE files SET purge_marked_at = NULL WHERE purge_marked_at IS NOT NULL AND id IN (SELECT file_id FROM file_links WHERE live = 1 AND id IN (${placeholders(part.length)}))`).bind(...part).run();
  }
}


