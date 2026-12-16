// Runs the Worker's hot SQL (copied from src/ at PR #42's head) against the seeded local D1s and prints rows_read / plans.
const port = { s: 8791, l: 8792 }[process.argv[2]];
const run = async (list) => (await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: JSON.stringify(list) })).json();
const [dev] = await run([{ name: "d", sql: "SELECT id FROM devices WHERE is_admin = 1 LIMIT 1" }]);
const info = (await (await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: JSON.stringify([{ name: "x", sql: "SELECT id FROM devices WHERE is_admin = 1" }]) })).json());
const ROW = `json_array(p.id, substr(p.thumb_key, 3, 20), p.thumb_w, p.thumb_h, p.date_from, p.date_to, substr(p.uploaded_at, 1, 10),
  (p.provisional_json != '{}') + 2 * (p.delete_flagged_by IS NOT NULL) + 4 * (p.deleted_at IS NOT NULL) + 8 * (p.stars > 0) + 16 * (p.downs > 0) + 32 * (p.requests > 0), COALESCE(p.scanned_at, p.uploaded_at),
  p.place, json_array_length(p.people_json), p.asked, p.batch_id)`;
const DATE_ORDER = "ORDER BY p.date_from, p.date_to, COALESCE(p.scanned_at, p.uploaded_at), p.id";
const KEY = "(p.date_from, p.date_to, COALESCE(p.scanned_at, p.uploaded_at), p.id)";
const KEY_DESC = "ORDER BY p.date_from DESC, p.date_to DESC, COALESCE(p.scanned_at, p.uploaded_at) DESC, p.id DESC";
const LIVE = "p.deleted_at IS NULL AND p.date_from IS NOT NULL";
const KEY_OF = "(SELECT date_from, date_to, COALESCE(scanned_at, uploaded_at), id FROM photos WHERE id = ? AND deleted_at IS NULL AND date_from IS NOT NULL)";
const around = `SELECT id FROM (SELECT p.id FROM photos p WHERE ${LIVE} AND ${KEY} < ${KEY_OF} ${KEY_DESC} LIMIT 6)
    UNION ALL SELECT id FROM (SELECT p.id FROM photos p WHERE ${LIVE} AND ${KEY} >= ${KEY_OF} ${DATE_ORDER} LIMIT 7)`;
const ORDER_DATE = "ORDER BY p.date_from IS NULL, p.date_from, p.date_to, COALESCE(p.scanned_at, p.uploaded_at), p.id";
const list = (where, binds = []) => ({ sql: `SELECT json_group_array(json(r)) AS j FROM (SELECT ${ROW} AS r FROM photos p WHERE ${where} ${ORDER_DATE})`, params: binds });
const N = (await run([{ name: "n", sql: "SELECT MAX(id) AS m FROM photos" }]))[0];
const [{ n: _ }] = [N];
const maxRes = await (await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: JSON.stringify([{ name: "m", sql: "SELECT MAX(id) AS m, (SELECT id FROM devices WHERE is_admin=1) AS admin, (SELECT sync_id FROM alert_prefs LIMIT 1 OFFSET 1) AS sync, (SELECT value FROM settings WHERE key='rev') AS rev FROM photos" }]) })).json();
// The endpoint only returns counters; read actual values through a tiny extra query path:
const vals = await (await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: JSON.stringify([]) })).json();
const MAXID = { s: 5000, l: 50000 }[process.argv[2]];
const PID = Math.floor(MAXID / 2);
const qs = [
  ["requireDevice: device row", "SELECT * FROM devices WHERE id = (SELECT id FROM devices LIMIT 1)"],
  ["getRev", "SELECT value FROM settings WHERE key = 'rev'"],
  ["GET /api/photos (unfiltered list)", list("p.deleted_at IS NULL").sql],
  ["GET /api/photos?sort=added", `SELECT json_group_array(json(r)) AS j FROM (SELECT ${ROW} AS r FROM photos p WHERE p.deleted_at IS NULL ORDER BY p.id DESC)`],
  ["GET /api/photos?person=1", list("p.deleted_at IS NULL AND EXISTS (SELECT 1 FROM photo_people pp WHERE pp.photo_id = p.id AND pp.person_id = ?)").sql, [1]],
  ["GET /api/photos?q=beach (FTS)", list("p.deleted_at IS NULL AND p.id IN (SELECT rowid FROM photos_fts WHERE photos_fts MATCH ?)").sql, ['"beach"*']],
  ["GET /api/photos?needs=1", list("p.deleted_at IS NULL AND (p.date_from IS NULL OR p.people_json = '[]' OR p.asked IS NOT NULL)").sql],
  ["GET /api/photos?place=Beach", list("p.deleted_at IS NULL AND p.place = ? COLLATE NOCASE").sql, ["Beach"]],
  ["GET /api/photos?tag=dog", list("p.deleted_at IS NULL AND EXISTS (SELECT 1 FROM photo_tags pt WHERE pt.photo_id = p.id AND pt.tag = ?)").sql, ["dog"]],
  ["GET /api/photos?starred=any", list("p.deleted_at IS NULL AND p.stars > 0").sql],
  ["GET /api/photos?trash=1", list("(p.deleted_at IS NOT NULL OR p.delete_flagged_by IS NOT NULL)").sql],
  ["GET /api/photos/count?person=1", "SELECT COUNT(*) AS n FROM photos p WHERE p.deleted_at IS NULL AND EXISTS (SELECT 1 FROM photo_people pp WHERE pp.photo_id = p.id AND pp.person_id = ?)", [1]],
  ["GET /api/changes?since=rev-5", `SELECT json_group_array(json(r)) AS j FROM (SELECT ${ROW} AS r FROM photos p WHERE p.rev > ? ORDER BY p.rev LIMIT 500)`, [MAXID - 5]],
  ["GET /api/upload-batches", "SELECT p.batch_id AS id, MIN(p.uploaded_at) AS at, MIN(d.name) AS who FROM photos p LEFT JOIN devices d ON d.id = p.uploaded_by WHERE p.batch_id IS NOT NULL GROUP BY p.batch_id"],
  ["photo: loadPhoto", "SELECT * FROM photos WHERE id = ?", [PID]],
  ["photo: history", `SELECT * FROM (SELECT id, field, old_value, new_value, author_name, status, created_at, NULL AS person_id FROM edits WHERE entity = 'photo' AND entity_id = ?1
  UNION ALL SELECT e.id, 'point', e.old_value, e.new_value, e.author_name, e.status, e.created_at, pt.person_id FROM edits e JOIN photo_points pt ON pt.id = e.entity_id
    WHERE e.entity = 'point' AND pt.photo_id = ?1) ORDER BY id DESC LIMIT 40`, [PID]],
  ["photo: faces", `SELECT f.id, f.x, f.y, f.w, f.h, f.status, f.crop_key, f.person_id, pe.name, ps.id AS suggest_id, ps.name AS suggest_name
      FROM faces f LEFT JOIN people pe ON pe.id = f.person_id LEFT JOIN face_clusters c ON c.id = f.cluster_id LEFT JOIN people ps ON ps.id = c.person_id AND ps.hidden = 0 AND f.status = 'detected'
      WHERE f.photo_id = ? AND f.status != 'rejected' ORDER BY f.x`, [PID]],
  ["photo: lookalikes", "SELECT p.id, d.dist FROM dupe_pairs d JOIN photos p ON p.id = CASE WHEN d.a = ? THEN d.b ELSE d.a END WHERE (d.a = ? OR d.b = ?) AND d.status = 'open' AND p.deleted_at IS NULL ORDER BY d.dist LIMIT 10", [PID, PID, PID]],
  ["photo: albums", "SELECT a.id, a.name FROM album_photos ap JOIN albums a ON a.id = ap.album_id WHERE ap.photo_id = ? ORDER BY a.name COLLATE NOCASE", [PID]],
  ["photo: nearby (upload order)", `SELECT json_group_array(json(r)) AS j FROM (SELECT ${ROW} AS r FROM photos p WHERE p.id IN (
        SELECT id FROM (SELECT id FROM photos WHERE id < ?1 AND deleted_at IS NULL ORDER BY id DESC LIMIT 6)
        UNION ALL SELECT id FROM (SELECT id FROM photos WHERE id >= ?1 AND deleted_at IS NULL ORDER BY id LIMIT 7)) ORDER BY p.id)`, [PID]],
  ["photo: taken around (date order)", `SELECT json_group_array(json(x.r)) AS j FROM (SELECT ${ROW} AS r FROM photos p WHERE p.id IN (${around}) ${DATE_ORDER}) x`, [PID, PID]],
  ["photo: requests", "SELECT id, kind, note, author_name, created_at, who FROM photo_requests WHERE photo_id = ? AND state != 'done' ORDER BY id", [PID]],
  ["photo: questions", "SELECT * FROM photo_questions WHERE photo_id = ?1 AND (state = 'open' OR (who = ?2 AND answered_at > datetime('now', '-30 days')))", [PID, "person 0"]],
  ["photo: peopleFor", "SELECT id, name, aliases FROM people WHERE id IN (1,2,3)"],
  ["photo: points", "SELECT person_id, x, y FROM photo_points WHERE photo_id = ? AND x IS NOT NULL AND y IS NOT NULL AND person_id IN (1,2)", [PID]],
  ["photo: my star/down", "SELECT EXISTS (SELECT 1 FROM stars WHERE photo_id = ?1 AND who = ?2) AS star, EXISTS (SELECT 1 FROM downs WHERE photo_id = ?1 AND who = ?2) AS down", [PID, "person 0"]],
  ["boot: cached lists", "SELECT key, at, value FROM cached WHERE key IN ('people','facets','collections')"],
  ["boot: answered", "SELECT COUNT(DISTINCT photo_id) AS n FROM photo_questions WHERE who = ? AND state = 'answered' AND seen_at IS NULL", ["person 0"]],
  ["computeFacets: places", "SELECT place AS v, COUNT(*) AS n FROM photos WHERE deleted_at IS NULL AND place IS NOT NULL GROUP BY place COLLATE NOCASE ORDER BY n DESC LIMIT 300"],
  ["computeFacets: tags", "SELECT pt.tag AS v, COUNT(*) AS n FROM photo_tags pt JOIN photos p ON p.id = pt.photo_id WHERE p.deleted_at IS NULL GROUP BY pt.tag ORDER BY n DESC LIMIT 300"],
  ["computeFacets: decades", "SELECT CAST(substr(date_from, 1, 3) AS INTEGER) * 10 AS v, COUNT(*) AS n FROM photos WHERE deleted_at IS NULL AND date_from IS NOT NULL GROUP BY v ORDER BY v"],
  ["computeFacets: counts", "SELECT COUNT(*) AS total, SUM(date_from IS NULL OR people_json = '[]' OR asked IS NOT NULL) AS needs, SUM(asked IS NOT NULL) AS questions, SUM(downs > 0) AS downs, SUM(requests > 0) AS requests, MAX(id) AS latest_id FROM photos WHERE deleted_at IS NULL"],
  ["computePeople", `SELECT pe.id, pe.name, pe.aliases, COUNT(p.id) AS n,
      COALESCE((SELECT f.crop_key FROM faces f JOIN photos p4 ON p4.id = f.photo_id AND p4.deleted_at IS NULL WHERE f.id = pe.cover_face_id AND f.person_id = pe.id AND f.status = 'named'),
        (SELECT f.crop_key FROM faces f JOIN photos p3 ON p3.id = f.photo_id AND p3.deleted_at IS NULL WHERE f.person_id = pe.id AND f.status = 'named' ORDER BY f.score DESC LIMIT 1),
        (SELECT p2.thumb_key FROM photo_people pp2 JOIN photos p2 ON p2.id = pp2.photo_id WHERE pp2.person_id = pe.id AND p2.deleted_at IS NULL ORDER BY pp2.pos, p2.date_from LIMIT 1)) AS cover
    FROM people pe LEFT JOIN photo_people pp ON pp.person_id = pe.id LEFT JOIN photos p ON p.id = pp.photo_id AND p.deleted_at IS NULL
    WHERE pe.hidden = 0 GROUP BY pe.id ORDER BY n DESC, pe.name COLLATE NOCASE`],
  ["computeCollections: albums", `SELECT json_group_array(json_object('id', id, 'name', name, 'n', n, 'cover', cover)) AS j FROM (
      SELECT a.id, a.name, (SELECT COUNT(*) FROM album_photos ap JOIN photos p ON p.id = ap.photo_id AND p.deleted_at IS NULL WHERE ap.album_id = a.id) AS n,
        COALESCE((SELECT substr(p.thumb_key, 3, 20) FROM photos p WHERE p.id = a.cover_photo_id AND p.deleted_at IS NULL),
          (SELECT substr(p.thumb_key, 3, 20) FROM album_photos ap JOIN photos p ON p.id = ap.photo_id AND p.deleted_at IS NULL WHERE ap.album_id = a.id ORDER BY ap.added_at DESC, ap.photo_id DESC LIMIT 1)) AS cover
      FROM albums a ORDER BY a.updated_at DESC)`],
  ["computeFamily: relations", "SELECT r.id, r.kind, r.a, r.b, r.subtype, r.label, r.start_text, r.end_text FROM relations r JOIN people pa ON pa.id = r.a AND pa.hidden = 0 JOIN people pb ON pb.id = r.b AND pb.hidden = 0 WHERE r.live = 1"],
  ["computeFamily: people", "SELECT id, born_text, died_text, sex, in_tree FROM people WHERE hidden = 0"],
  ["adminWaiting: device counts", "SELECT (SELECT COUNT(*) FROM devices WHERE status = 'requested') AS access, (SELECT COUNT(*) FROM devices WHERE status = 'untrusted') AS untrusted, (SELECT value FROM settings WHERE key = 'trust_mode') AS mode"],
  ["adminWaiting: flagged (recomputed every 5 min)", "SELECT COUNT(*) AS n FROM photos WHERE delete_flagged_by IS NOT NULL AND deleted_at IS NULL"],
  ["uploadedSince(edit)", `WITH mine AS (SELECT id, created_at FROM devices WHERE id = ?1 OR (lower(trim(name)) = lower(trim(?2)) AND trim(?2) != '')
      OR id IN (SELECT device_id FROM device_sync_members WHERE sync_id = (SELECT sync_id FROM device_sync_members WHERE device_id = ?1)))
    SELECT (SELECT MAX(e.created_at) FROM edits e WHERE e.device_id IN (SELECT id FROM mine) AND e.created_at < datetime('now', '-1 day')) AS edit, (SELECT MIN(created_at) FROM mine) AS first`, ["x", "Person 1"]],
  ["login rate check", "SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND at > ?", ["1.2.3.4", 0]],
  ["linkIndex (rules)", "SELECT r.id, r.kind, r.a, r.b FROM relations r JOIN people pa ON pa.id = r.a AND pa.hidden = 0 JOIN people pb ON pb.id = r.b AND pb.hidden = 0 WHERE r.live = 1"],
  // Sweep (per run and per group)
  ["sweep: digestRecipients (per run)", `SELECT p.sync_id, s.name, ae.email_enc, ae.email_hash, p.me_person_id, p.a_photos, p.a_tags,
        EXISTS (SELECT 1 FROM device_sync_members m JOIN devices d ON d.id = m.device_id WHERE m.sync_id = p.sync_id AND d.is_admin = 1 AND d.status = 'trusted') AS has_admin
      FROM alert_prefs p JOIN device_syncs s ON s.id = p.sync_id JOIN alert_email ae ON ae.sync_id = p.sync_id
      WHERE p.email_on = 1 AND (p.a_photos = 1 OR p.a_tags = 1)
        AND NOT EXISTS (SELECT 1 FROM alert_suppressed x WHERE x.email_hash = ae.email_hash)
        AND EXISTS (SELECT 1 FROM device_sync_members m JOIN devices d ON d.id = m.device_id WHERE m.sync_id = p.sync_id AND d.status IN ('trusted', 'untrusted'))`],
  ["sweep/g: lastSeen", "SELECT MAX(v.at) AS s FROM device_sync_members m JOIN device_visits v ON v.device_id = m.device_id WHERE m.sync_id = (SELECT sync_id FROM alert_prefs LIMIT 1)"],
  ["sweep/g: alert_state", "SELECT * FROM alert_state WHERE sync_id = (SELECT sync_id FROM alert_prefs LIMIT 1)"],
  ["sweep/g: MAX(alert_events.id)", "SELECT COALESCE(MAX(id), 0) AS m FROM alert_events"],
  ["sweep/g: MAX(photos.id) before quiet", "SELECT COALESCE(MAX(id), 0) AS m FROM photos WHERE uploaded_at <= '2026-12-11 00:00:00'"],
  ["sweep/g: MAX(photos.id) before quiet (newest photo is recent)", "SELECT COALESCE(MAX(id), 0) AS m FROM photos WHERE uploaded_at <= '2025-06-01 00:00:00'"],
  ["sweep/g: new photos count", `SELECT COUNT(*) AS n, MIN(id) AS first FROM photos WHERE id > ? AND deleted_at IS NULL AND uploaded_at <= ? AND uploaded_at > ?
          AND (uploaded_by IS NULL OR uploaded_by NOT IN (SELECT device_id FROM device_sync_members WHERE sync_id = ?))`, [MAXID - 100, "2026-12-11", "2025-01-01", "x"]],
  ["sweep/g: tag events (cursor 0, 5k events)", `SELECT id, photo_id, person_id, created_at FROM alert_events WHERE kind = 'tag' AND id > ? AND id <= ? AND created_at > ? AND created_at >= ? AND (device_id IS NULL OR device_id NOT IN (SELECT device_id FROM device_sync_members WHERE sync_id = ?)) ORDER BY id LIMIT 2000`, [0, 1e9, "0", "0", "x"]],
  ["sweep/g: tag events (cursor at end)", `SELECT id, photo_id, person_id, created_at FROM alert_events WHERE kind = 'tag' AND id > ? AND id <= ? AND created_at > ? AND created_at >= ? AND (device_id IS NULL OR device_id NOT IN (SELECT device_id FROM device_sync_members WHERE sync_id = ?)) ORDER BY id LIMIT 2000`, [4990, 1e9, "0", "0", "x"]],
  ["sweep/g: flagged since", "SELECT COUNT(*) AS n FROM photos WHERE delete_flagged_by IS NOT NULL AND deleted_at IS NULL AND updated_at > ?", ["2026-12-01"]],
  ["sweep/g: follows", "SELECT kind, ref, created_at FROM alert_follows WHERE sync_id = (SELECT sync_id FROM alert_prefs LIMIT 1)"],
  ["sweep: sentToday", "SELECT COUNT(*) AS n FROM login_attempts WHERE ip = 'alertsent:all' AND at > ?", [0]],
  ["daily: alert_events prune", "SELECT COUNT(*) FROM alert_events WHERE created_at < datetime('now', '-60 days')"],
  ["noteVisit (upsert)", "SELECT * FROM device_visits WHERE device_id = (SELECT id FROM devices LIMIT 1)"],
  ["personFaces / people page", "SELECT COUNT(*) FROM faces WHERE person_id = 1 AND status = 'named'"],
  ["dupes fingerprints", "SELECT id, phash FROM photos WHERE phash IS NOT NULL AND deleted_at IS NULL"],
  ["faces learn data (embeddings)", "SELECT f.id, f.person_id, f.embedding FROM faces f WHERE f.status = 'named' LIMIT 100000"],
  ["mid todo", "SELECT id FROM photos WHERE mid_key IS NULL LIMIT 50"],
];
const res = await run(qs.map(([name, sql, params]) => ({ name, sql, params })));
for (const r of res) console.log(JSON.stringify(r));
