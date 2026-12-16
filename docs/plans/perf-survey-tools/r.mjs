const STALE = process.env.STALE;
const run = async (port, list) => (await fetch("http://127.0.0.1:" + port + "/", { method: "POST", body: JSON.stringify(list) })).json();
const qs = [
 { name: "recrop: list", sql: "SELECT json_group_array(json_array(p.id, p.display_key)) AS j FROM (SELECT DISTINCT f.photo_id AS id FROM faces f JOIN photos p ON p.id = f.photo_id WHERE " + STALE + " LIMIT 20) t JOIN photos p ON p.id = t.id" },
 { name: "recrop: count", sql: "SELECT COUNT(DISTINCT f.photo_id) AS n FROM faces f JOIN photos p ON p.id = f.photo_id WHERE " + STALE },
 { name: "recordEvent dedupe (kind=tag)", sql: "SELECT 1 FROM alert_events WHERE kind = 'tag' AND COALESCE(detail, '') = '' AND COALESCE(device_id, '') = 'x' AND created_at > '2026-12-11'" },
 { name: "checkRate", sql: "SELECT SUM(created_at > datetime('now', '-1 hour')) AS hour, COUNT(*) AS day FROM edits WHERE device_id = (SELECT id FROM devices LIMIT 1 OFFSET 3) AND created_at > datetime('now', '-1 day')" },
 { name: "fingerprints", sql: "SELECT json_group_array(json_array(id, phash)) AS j, COUNT(*) AS n FROM photos WHERE phash IS NOT NULL AND phash != '' AND deleted_at IS NULL" },
 { name: "learnData faces (after=0)", sql: "SELECT json_group_array(json_array(f.id, f.photo_id, f.status, f.person_id, f.cluster_id, round(f.score, 3), lower(hex(f.embedding)))) AS j FROM faces f JOIN photos p ON p.id = f.photo_id AND p.deleted_at IS NULL" },
 { name: "learnData faces (after=max)", sql: "SELECT json_group_array(json_array(f.id, f.photo_id, f.status, f.person_id, f.cluster_id, round(f.score, 3), CASE WHEN f.id > 1e9 THEN lower(hex(f.embedding)) END)) AS j FROM faces f JOIN photos p ON p.id = f.photo_id AND p.deleted_at IS NULL" },
];
for (const port of [8791, 8792]) for (const r of await run(port, qs)) console.log(port, r.name.padEnd(32), r.rows_read, r.bytes + "B", r.error || "", (r.plan || []).join(" | ").slice(0, 160));
