// Generates seed SQL for a family photo site at a given scale. Usage: node gen-seed.mjs <photos> <people> <devices> > seed.sql
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
const [N, P, D] = process.argv.slice(2).map(Number);
let seed = 42; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const hex = (n) => require("crypto").randomBytes(Math.ceil(n / 2)).toString("hex").slice(0, n);
const q = (s) => (s === null || s === undefined ? "NULL" : `'${String(s).replace(/'/g, "''")}'`);
const out = [];
const rows = (table, cols, list) => { for (let i = 0; i < list.length; i += 40) out.push(`INSERT INTO ${table} (${cols}) VALUES ${list.slice(i, i + 40).map((r) => `(${r.join(",")})`).join(",")};`); };
const places = ["Lake House", "Grandma's", "Trail", "Beach", "Paris", "Home", "School", "Church", "Farm", "Cabin", ...Array.from({ length: 200 }, (_, i) => `Place ${i}`)];
const tags = ["birthday", "christmas", "wedding", "holiday", "school", "graduation", "dog", "cat", "garden", "snow", ...Array.from({ length: 100 }, (_, i) => `tag${i}`)];
const devs = Array.from({ length: D }, (_, i) => hex(32));
rows("devices", "id,name,status,can_upload,is_admin,ua,created_at,last_seen", devs.map((id, i) => [q(id), q(`Person ${i % Math.ceil(D / 2)}`), q(i % 15 === 7 ? "untrusted" : "trusted"), i < 5 ? 1 : 0, i === 0 ? 1 : 0, q("Mozilla/5.0 (iPhone)"), q("2025-01-01 00:00:00"), q("2026-12-10 00:00:00")]));
rows("people", "name,aliases,born_text,sex,in_tree", Array.from({ length: P }, (_, i) => [q(`Relative ${i}`), q(""), q(`${1900 + (i % 120)}`), q(i % 2 ? "M" : "F"), 1]));
// Family tree: each person after the first 4 has two parents among earlier people, plus a partner link.
const rel = [];
for (let i = 5; i <= P; i++) { const a = 1 + Math.floor(rnd() * (i - 1)); let b = 1 + Math.floor(rnd() * (i - 1)); if (b === a) b = a === 1 ? 2 : a - 1; rel.push([q("parent"), a, i]); rel.push([q("parent"), b, i]); if (i % 3 === 0) rel.push([q("partner"), Math.min(a, b), Math.max(a, b)]); }
const seenRel = new Set(); const rel2 = rel.filter((r) => { const k = r.join(); if (seenRel.has(k)) return false; seenRel.add(k); return true; });
rows("relations", "kind,a,b", rel2);
const ph = [], pp = [], pt = [], fts = [], faces = [], edits = [];
for (let i = 1; i <= N; i++) {
  const dated = rnd() < 0.7; const y = 1900 + Math.floor(rnd() * 126); const m = 1 + Math.floor(rnd() * 12);
  const from = dated ? `${y}-${String(m).padStart(2, "0")}-01` : null, to = dated ? `${y}-${String(m).padStart(2, "0")}-28` : null;
  const np = Math.floor(rnd() * 4); const ppl = [...new Set(Array.from({ length: np }, () => 1 + Math.floor(rnd() * P)))];
  const tg = [...new Set(Array.from({ length: Math.floor(rnd() * 3) }, () => pick(tags)))];
  const place = rnd() < 0.5 ? pick(places) : null;
  const t = hex(20);
  const up = `2025-${String(1 + (i % 12)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")} 10:00:00`;
  ph.push([i, q(hex(64)), q(`o/${hex(64)}.jpg`), q(`d/${hex(20)}.jpg`), q(`t/${t}.jpg`), q(`m/${hex(20)}.jpg`), 1024, 4000, 3000, 640, 480, 2500000 + Math.floor(rnd() * 3e6), q(devs[i % Math.min(5, D)]), q(up), q(`2025-${String(1 + Math.floor(i / 200) % 12).padStart(2, "0")}-01-${hex(6)}`),
    q(rnd() < 0.3 ? `Caption for photo ${i}` : null), q(from), q(to), q(place), q(JSON.stringify(ppl)), q(JSON.stringify(tg)), rnd() < 0.02 ? q(devs[1]) : "NULL", rnd() < 0.01 ? q("2026-01-01") : "NULL", i, q(up), q(`${i}.jpg`), q("2025-01-01"), q(hex(16))]);
  ppl.forEach((p, k) => pp.push([i, p, k]));
  tg.forEach((x) => pt.push([i, q(x)]));
  fts.push([i, q(`photo ${i} ${place || ""} ${tg.join(" ")} ${ppl.map((p) => `Relative ${p}`).join(" ")}`)]);
  for (let k = 0; k < Math.floor(rnd() * 3); k++) faces.push([i, ppl[k] ?? "NULL", rnd(), rnd(), 0.1, 0.1, "zeroblob(512)", q(ppl[k] ? "named" : "detected"), q(`f/${hex(20)}.jpg`), rnd()]);
  for (let k = 0; k < 3; k++) edits.push([q("photo"), i, q(pick(["date", "people", "place", "caption", "tags"])), q("null"), q('"x"'), q(devs[i % D]), q("Person"), q("accepted"), q(up)]);
}
rows("photos", "id,sha256,orig_key,display_key,thumb_key,mid_key,mid_edge,width,height,thumb_w,thumb_h,bytes,uploaded_by,uploaded_at,batch_id,caption,date_from,date_to,place,people_json,tags_json,delete_flagged_by,deleted_at,rev,updated_at,original_filename,faces_scanned,phash", ph);
rows("photo_people", "photo_id,person_id,pos", pp);
rows("photo_tags", "photo_id,tag", pt);
rows("photos_fts", "rowid,body", fts);
rows("faces", "photo_id,person_id,x,y,w,h,embedding,status,crop_key,score", faces);
rows("edits", "entity,entity_id,field,old_value,new_value,device_id,author_name,status,created_at", edits);
out.push(`UPDATE settings SET value = '${N + 10}' WHERE key = 'rev';`);
// Albums and groups
rows("albums", "name", Array.from({ length: 30 }, (_, i) => [q(`Album ${i}`)]));
rows("album_photos", "album_id,photo_id", Array.from({ length: Math.min(N, 3000) }, (_, i) => [1 + (i % 30), 1 + Math.floor(rnd() * N)]).filter((r, i, a) => a.findIndex((x) => x[0] === r[0] && x[1] === r[1]) === i));
rows("person_groups", "name,rule", [[q("Grandma's line"), q(JSON.stringify({ descendants_of: [1] }))], [q("Cousins"), "NULL"]]);
// Alerts: every device in its own sync group, a third with prefs on and a confirmed address.
rows("device_syncs", "id,name", devs.map((d) => [q("s" + d), q("x")]));
rows("device_sync_members", "device_id,sync_id,via", devs.map((d) => [q(d), q("s" + d), q("first")]));
const on = devs.filter((_, i) => i % 3 === 0);
rows("alert_prefs", "sync_id,email_on,me_person_id,a_photos,a_me_tagged,a_tags,a_answers,a_about_me,a_mine,a_admin,a_all_asks", on.map((d, i) => [q("s" + d), 1, 1 + (i % P), 1, 1, 1, 1, 1, 1, i === 0 ? 1 : 0, 0]));
rows("alert_email", "sync_id,email_enc,email_hash", on.map((d) => [q("s" + d), q(hex(80)), q(hex(64))]));
rows("alert_follows", "sync_id,kind,ref", on.map((d, i) => [q("s" + d), q("rule"), q(JSON.stringify({ descendants_of: [1 + (i % 10)] }))]));
rows("device_visits", "device_id,at", devs.map((d) => [q(d), q("2026-12-09 12:00:00")]));
rows("alert_events", "kind,photo_id,person_id,device_id,created_at", Array.from({ length: Math.min(N, 5000) }, (_, i) => [q(pick(["tag", "tag", "ask", "answer"])), 1 + Math.floor(rnd() * N), 1 + Math.floor(rnd() * P), q(pick(devs)), q("2026-12-0" + (1 + (i % 9)) + " 10:00:00")]));
rows("login_attempts", "ip,at", Array.from({ length: 200 }, (_, i) => [q(`1.2.3.${i % 50}`), 1797000000 + i]));
out.push("INSERT OR REPLACE INTO settings (key, value) VALUES ('alerts_enabled','on');");
console.log(out.join("\n"));
