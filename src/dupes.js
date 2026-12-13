// Duplicates by appearance: the same photo after editing, re-scanning or re-exporting.
//
// Fingerprints are made and compared in the browser (public/js/dupes.js, public/js/lib/phash.js): it downloads every
// fingerprint (16 bytes a photo) and compares locally, so the Worker only stores fingerprints and the pairs that look
// alike. Deciding about a pair is either "keep both" (here) or deleting one photo with an ordinary delete edit, which
// goes to the trash and can be undone; pairs with a photo in the trash simply drop out of the list.
import { HttpError, json, rawJson, body } from "./util.js";
import { requireUploader } from "./auth.js";

const FP_RE = /^[0-9a-f]{32}$/;
const SOURCES = new Set(["upload", "name", "scan"]); // name: uploaded anyway with a file name already here

/** A fingerprint from a browser: 32 hex digits, or null. */
export const cleanFingerprint = (v) => (typeof v === "string" && FP_RE.test(v) ? v : null);

/** Look-alikes from a browser, [{ id, dist }], checked and capped. */
export function cleanMatches(list, self) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).map((m) => ({ id: Number(m?.id), dist: Number(m?.dist), source: m?.source === "name" ? "name" : undefined }))
    .filter((m) => Number.isInteger(m.id) && m.id > 0 && m.id !== self && Number.isInteger(m.dist) && m.dist >= 0 && m.dist <= 128 && !seen.has(m.id) && seen.add(m.id))
    .slice(0, 20);
}

/**
 * Statements recording that photo `id` may be the same as each of `matches` (a match's own `source`, "name", wins
 * over `source`). A pair already known (even one kept) stays as it is.
 */
export function pairStatements(db, id, matches, source, deviceId) {
  return matches.map((m) => db.prepare(
    `INSERT INTO dupe_pairs (a, b, dist, source, found_by) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM photos WHERE id = ?)
     ON CONFLICT (a, b) DO NOTHING`).bind(Math.min(id, m.id), Math.max(id, m.id), m.dist, m.source || source, deviceId, m.id));
}

/**
 * GET /api/dupes/fingerprints -> { n, fps: [[id, fingerprint], ...] } for every photo not in the trash.
 * About 45 bytes a photo before compression. ETag'd, so a browser that already has the list gets a 304.
 */
export async function fingerprints(request, env, device) {
  requireUploader(device);
  // The tag is two counters (every photo edit, upload, trash and purge bumps `rev`; saving a fingerprint bumps `fp_rev`), so a 304
  // reads two settings rows instead of scanning every photo.
  const tags = await env.DB.prepare("SELECT (SELECT value FROM settings WHERE key = 'rev') AS rev, (SELECT value FROM settings WHERE key = 'fp_rev') AS fp").first();
  const etag = `W/"fp2-${tags.rev}-${tags.fp ?? 0}"`;
  const headers = { etag, "cache-control": "private, no-cache" };
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  const row = await env.DB.prepare(`SELECT json_group_array(json_array(id, phash)) AS j, COUNT(*) AS n FROM photos WHERE phash IS NOT NULL AND phash != '' AND deleted_at IS NULL`).first();
  return rawJson(`{"n":${row.n},"fps":${row.j}}`, headers);
}

/** GET /api/dupes/todo?after=N — photos not fingerprinted yet: { remaining, photos: [[id, display_key, thumb_key]] }. */
export async function todo(env, device, url) {
  requireUploader(device);
  const after = Number(url.searchParams.get("after")) || 0; // lets a scanner skip photos that failed
  const [list, n] = await env.DB.batch([
    env.DB.prepare(`SELECT json_group_array(json_array(id, display_key, thumb_key)) AS j FROM
      (SELECT id, display_key, thumb_key FROM photos WHERE phash IS NULL AND deleted_at IS NULL AND id > ? ORDER BY id LIMIT 50)`).bind(after),
    env.DB.prepare("SELECT COUNT(*) AS n FROM photos WHERE phash IS NULL AND deleted_at IS NULL"),
  ]);
  return rawJson(`{"remaining":${n.results[0].n},"photos":${list.results[0].j}}`);
}

/**
 * POST /api/photos/:id/dupes { phash?, matches: [{ id, dist }], source: 'scan' | 'upload' }
 * Store a photo's fingerprint (if it has none yet; '' = couldn't be made) and the photos it looks like.
 */
export async function saveDupes(request, env, device, id) {
  requireUploader(device);
  const b = await body(request);
  const source = SOURCES.has(b.source) ? b.source : "scan";
  const photo = await env.DB.prepare("SELECT id, phash FROM photos WHERE id = ?").bind(id).first();
  if (!photo) throw new HttpError(404, "No such photo");
  const stmts = [];
  if (b.phash !== undefined) {
    const fp = b.phash === "" ? "" : cleanFingerprint(b.phash);
    if (fp === null) throw new HttpError(400, "Bad fingerprint");
    if (photo.phash !== null && photo.phash !== "") return json({ already: true }); // someone else got there first
    stmts.push(env.DB.prepare("UPDATE photos SET phash = ? WHERE id = ?").bind(fp, id),
      env.DB.prepare("INSERT INTO settings (key, value) VALUES ('fp_rev', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1")); // the fingerprint list's version (see fingerprints)
  }
  const matches = cleanMatches(b.matches, id);
  const pairs = pairStatements(env.DB, id, matches, source, device.id);
  const res = stmts.length + pairs.length ? await env.DB.batch([...stmts, ...pairs]) : [];
  const added = res.slice(stmts.length).reduce((n, r) => n + (r.meta?.changes || 0), 0);
  return json({ ok: true, added }); // pairs that weren't known before
}

const SUMMARY = (t) => `json_object('id', ${t}.id, 'thumb_key', ${t}.thumb_key, 'thumb_w', ${t}.thumb_w, 'thumb_h', ${t}.thumb_h,
  'width', ${t}.width, 'height', ${t}.height, 'bytes', ${t}.bytes, 'date_text', ${t}.date_text, 'place', ${t}.place, 'caption', ${t}.caption,
  'uploaded_at', ${t}.uploaded_at, 'original_filename', ${t}.original_filename, 'flagged', ${t}.delete_flagged_by,
  'people', json_array_length(${t}.people_json), 'tags', json_array_length(${t}.tags_json))`;

/** GET /api/dupes (uploaders and admins) — open pairs (neither photo in the trash), newest first, plus how many photos aren't fingerprinted yet. */
export async function listPairs(env, device) {
  requireUploader(device);
  const [pairs, counts] = await env.DB.batch([
    env.DB.prepare(`SELECT json_group_array(json(r)) AS j FROM (SELECT json_object('a', ${SUMMARY("pa")}, 'b', ${SUMMARY("pb")},
        'dist', d.dist, 'source', d.source, 'created_at', d.created_at) AS r
      FROM dupe_pairs d JOIN photos pa ON pa.id = d.a JOIN photos pb ON pb.id = d.b
      WHERE d.status = 'open' AND pa.deleted_at IS NULL AND pb.deleted_at IS NULL ORDER BY d.source = 'name', d.dist, d.created_at DESC, d.b DESC LIMIT 200)`),
    env.DB.prepare(`SELECT (SELECT COUNT(*) FROM photos WHERE phash IS NULL AND deleted_at IS NULL) AS unchecked,
      (SELECT COUNT(*) FROM dupe_pairs d JOIN photos pa ON pa.id = d.a JOIN photos pb ON pb.id = d.b
        WHERE d.status = 'open' AND pa.deleted_at IS NULL AND pb.deleted_at IS NULL) AS open,
      (SELECT COUNT(*) FROM dupe_pairs WHERE status = 'kept') AS kept`),
  ]);
  const c = counts.results[0];
  let list = pairs.results[0].j;
  if (!device.is_admin) { // original file names are the admin's to see
    const rows = JSON.parse(list);
    for (const r of rows) { delete r.a.original_filename; delete r.b.original_filename; }
    list = JSON.stringify(rows);
  }
  return rawJson(`{"unchecked":${c.unchecked},"open":${c.open},"kept":${c.kept},"pairs":${list}}`);
}

/** POST /api/dupes/keep { a, b } (uploaders and admins) — they're different photos (or both worth keeping): take the pair off the list. */
export async function keepBoth(request, env, device) {
  requireUploader(device);
  const b = await body(request);
  const x = Number(b.a), y = Number(b.b);
  if (!Number.isInteger(x) || !Number.isInteger(y) || x === y) throw new HttpError(400, "Two photo ids needed");
  const r = await env.DB.prepare("UPDATE dupe_pairs SET status = 'kept', decided_by = ?, decided_at = datetime('now') WHERE a = ? AND b = ?")
    .bind(device.id, Math.min(x, y), Math.max(x, y)).run();
  if (!r.meta.changes) throw new HttpError(404, "No such pair");
  return json({ ok: true });
}

/** Open look-alikes of one photo (for its info panel): [{ id, dist }]. */
export async function lookalikes(env, id) {
  return (await lookalikesStatement(env.DB, id).all()).results;
}
/** The same as a statement, so a photo's details can send all their queries in one db.batch. */
export const lookalikesStatement = (db, id) => db.prepare(`SELECT p.id, d.dist FROM dupe_pairs d JOIN photos p ON p.id = CASE WHEN d.a = ? THEN d.b ELSE d.a END
    WHERE (d.a = ? OR d.b = ?) AND d.status = 'open' AND p.deleted_at IS NULL ORDER BY d.dist LIMIT 10`).bind(id, id, id);
