const port = 8792;
const run = async (list) => (await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: JSON.stringify(list) })).json();
const D = "(SELECT id FROM devices LIMIT 1)";
const qs = [
  ["edit: bumpRev", "UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'rev'"],
  ["edit: INSERT edits row", `INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('photo', 777, 'place', 'null', '"Beach"', ${D}, 'Person', 'accepted')`],
  ["edit: UPDATE photos place", "UPDATE photos SET place = 'Beach', rev = (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'rev'), updated_at = datetime('now') WHERE id = 777"],
  ["edit: UPDATE photos date", "UPDATE photos SET date_from = '1950-01-01', date_to = '1950-12-31', date_text = '1950', rev = (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'rev'), updated_at = datetime('now') WHERE id = 778"],
  ["edit: UPDATE photos people_json", "UPDATE photos SET people_json = '[1,2]', rev = (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'rev'), updated_at = datetime('now') WHERE id = 779"],
  ["edit: DELETE photo_people", "DELETE FROM photo_people WHERE photo_id = 779"],
  ["edit: INSERT photo_people x2", "INSERT OR IGNORE INTO photo_people (photo_id, person_id, pos) VALUES (779, 1, 0), (779, 2, 1)"],
  ["edit: FTS delete", "DELETE FROM photos_fts WHERE rowid = 777"],
  ["edit: FTS insert", "INSERT INTO photos_fts (rowid, body) VALUES (777, 'photo 777 Beach Relative 1 Relative 2 birthday')"],
  ["edit: forget cached", "DELETE FROM cached WHERE key = 'facets'"],
  ["requireDevice: last_seen update", `UPDATE devices SET last_seen = datetime('now') WHERE id = ${D}`],
  ["visit upsert", `INSERT INTO device_visits (device_id, at) VALUES (${D}, datetime('now')) ON CONFLICT(device_id) DO UPDATE SET at = excluded.at WHERE device_visits.at <= datetime('now', '-5 minutes')`],
  ["visit upsert (within 5 min, no-op)", `INSERT INTO device_visits (device_id, at) VALUES (${D}, datetime('now')) ON CONFLICT(device_id) DO UPDATE SET at = excluded.at WHERE device_visits.at <= datetime('now', '-5 minutes')`],
  ["storeCached (people, 150KB)", "INSERT INTO cached (key, at, value) VALUES ('people', 1, zeroblob(150000)) ON CONFLICT(key) DO UPDATE SET at = excluded.at, value = excluded.value"],
  ["login fail insert", "INSERT INTO login_attempts (ip, at) VALUES ('9.9.9.9', 1797000000)"],
  ["login fail prune", "DELETE FROM login_attempts WHERE at < 1797000000 - 86400"],
  ["photoEvent tag (alerts on)", "INSERT INTO alert_events (kind, photo_id, person_id, detail, device_id) SELECT 'tag', 779, 1, NULL, 'x' WHERE (SELECT value FROM settings WHERE key = 'alerts_enabled') = 'on'"],
  ["register photo (INSERT photos row)", "INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_by, batch_id, original_filename, name_key, people_json, tags_json) VALUES (lower(hex(randomblob(32))), 'o/x.jpg', 'd/x.jpg', 't/x.jpg', 4000, 3000, 640, 480, 3000000, 'x', '2026-12-11-abc', 'IMG_1.jpg', 'img_1', '[]', '[]')"],
];
for (const r of await run(qs.map(([name, sql]) => ({ name, sql })))) console.log(r.name.padEnd(40), "read", String(r.rows_read).padStart(6), "written", String(r.rows_written).padStart(4), r.error || "");
