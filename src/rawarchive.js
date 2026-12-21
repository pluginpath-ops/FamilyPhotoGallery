// The raw archive (README, "Archiving RAW files"): the camera RAWs photos were made from, kept in their own Infrequent Access
// bucket that the Worker only reads (src/rawbucket.js). The offline script uploads them and records each one here; the gallery
// downloads them with one click. Who may download: the same as a RAW kept beside a photo (src/files.js): everyone signed in,
// and view-only visitors only when the admin turned RAW downloads on for them.
import { HttpError, json, body } from "./util.js";
import { requireAdmin } from "./auth.js";
import { rawViewersOn, downloadHeaders } from "./files.js";
import { rawBucket, isRawArchiveKey, RAW_BINDING } from "./rawbucket.js";
import { cleanFileName, fileExt } from "../public/js/lib/filetypes.js";

const MAX_ITEMS = 200;
const canSeeDeleted = (device) => !!(device.is_admin || (device.can_upload && device.status === "trusted"));
const needBucket = (env) => {
  const b = rawBucket(env);
  if (!b) throw new HttpError(503, `This site has no raw archive bucket (binding ${RAW_BINDING}). See README, "Archiving RAW files".`);
  return b;
};

/**
 * POST /api/admin/raw-archive { items: [{ photo_id, key, name, bytes }] } (admin) — record which archived RAW each photo was made
 * from. Each object is checked in the bucket first (it must exist with exactly that size). A photo that already has that key is
 * skipped; one that has another key is refused (the admin clears it by hand if it really is wrong). Answers { saved, skipped, errors }.
 */
export async function recordRawArchive(request, env, device) {
  requireAdmin(device);
  const bucket = needBucket(env);
  const { items } = await body(request);
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, "Send items: [{ photo_id, key, name, bytes }]");
  if (items.length > MAX_ITEMS) throw new HttpError(400, `At most ${MAX_ITEMS} items at a time`);
  const db = env.DB;
  const errors = [], updates = [];
  let skipped = 0;
  const sizes = new Map(); // key -> size in the bucket (or null), one head per key
  for (const it of items) {
    const id = Number(it?.photo_id), key = String(it?.key || ""), bytes = Number(it?.bytes);
    const fail = (error) => errors.push({ photo_id: Number.isInteger(id) ? id : null, key, error });
    if (!Number.isInteger(id) || id <= 0) { fail("Bad photo_id"); continue; }
    if (!isRawArchiveKey(key)) { fail("Bad key (expected raw/<sha256>.<raw extension>)"); continue; }
    if (!Number.isInteger(bytes) || bytes <= 0) { fail("Bad bytes"); continue; }
    const ext = fileExt(key);
    const p = await db.prepare("SELECT id, deleted_at, raw_archive_key FROM photos WHERE id = ?").bind(id).first();
    if (!p || p.deleted_at) { fail("No such photo"); continue; }
    if (p.raw_archive_key === key) { skipped++; continue; }
    if (p.raw_archive_key) { fail(`The photo already has another archived RAW (${p.raw_archive_key})`); continue; }
    if (!sizes.has(key)) sizes.set(key, (await bucket.head(key))?.size ?? null);
    const size = sizes.get(key);
    if (size === null) { fail("Not in the raw archive bucket"); continue; }
    if (size !== bytes) { fail(`Size mismatch: the bucket has ${size} bytes, not ${bytes}`); continue; }
    updates.push(db.prepare("UPDATE photos SET raw_archive_key = ?, raw_archive_name = ?, raw_archive_bytes = ?, raw_archive_at = datetime('now') WHERE id = ? AND raw_archive_key IS NULL")
      .bind(key, cleanFileName(it.name, ext), bytes, id));
  }
  if (updates.length) await db.batch(updates);
  return json({ saved: updates.length, skipped, errors });
}

/** GET /api/photos/:id/raw-archive — the archived RAW as a download (streamed from the raw bucket, never shown inline). */
export async function downloadRawArchive(env, device, id) {
  const p = await env.DB.prepare("SELECT id, deleted_at, raw_archive_key, raw_archive_name, raw_archive_bytes FROM photos WHERE id = ?").bind(id).first();
  const none = () => new HttpError(404, "No archived RAW for this photo");
  if (!p || !p.raw_archive_key) throw none();
  if (p.deleted_at && (device.viewer || !canSeeDeleted(device))) throw none();
  if (device.viewer && !(await rawViewersOn(env))) throw none();
  const obj = await needBucket(env).get(p.raw_archive_key);
  if (!obj) throw new HttpError(404, "The archived RAW is missing from storage");
  return new Response(obj.body, { headers: downloadHeaders(p.raw_archive_name || p.raw_archive_key.slice(4), fileExt(p.raw_archive_key), obj.size ?? p.raw_archive_bytes) });
}

/** What a photo's details say about its archived RAW (null if none, or if this visitor may not have it). */
export async function rawArchiveFor(env, device, p) {
  if (!p.raw_archive_key) return null;
  if (device.viewer && !(await rawViewersOn(env))) return null;
  return { name: p.raw_archive_name, ext: fileExt(p.raw_archive_key), bytes: p.raw_archive_bytes, ...(device.is_admin ? { key: p.raw_archive_key, at: p.raw_archive_at } : {}) };
}
