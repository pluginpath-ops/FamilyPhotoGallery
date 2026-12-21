// The raw archive in the Worker (src/rawarchive.js): the admin's record call checks the bucket first, the download follows the RAW
// rules (view-only visitors only when the admin allows RAWs), and has=raw, the photo's details and the export know about it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { recordRawArchive, downloadRawArchive } from "../src/rawarchive.js";
import { listPhotos, getPhoto, exportMetadata } from "../src/photos.js";
import { forgetSetting } from "../src/auth.js";

const dev = (id, name, o = {}) => ({ id, name, is_admin: false, can_upload: false, status: "trusted", ...o });
const admin = dev("d1", "Admin", { is_admin: true, can_upload: true });
const ann = dev("d2", "Ann", { can_upload: true });
const member = dev("d4", "Member");
const viewer = { id: null, viewer: true, status: "viewer", can_upload: 0, is_admin: 0 };
const post = (b) => new Request("https://x/api", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", "x-requested-with": "photos" } });
const KEY = `raw/${"a".repeat(64)}.cr2`, KEY2 = `raw/${"b".repeat(64)}.nef`;

function site({ bucket = true } = {}) {
  const db = testDb();
  for (const d of [admin, ann, member]) db.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)").run(d.id, d.name, d.status, d.can_upload ? 1 : 0, d.is_admin ? 1 : 0);
  db.raw.prepare("INSERT INTO settings (key, value) VALUES ('rev', '0') ON CONFLICT(key) DO NOTHING").run();
  const objects = new Map([[KEY, new Uint8Array(30).fill(7)], [KEY2, new Uint8Array(12)]]);
  // Only get and head exist on this stand-in: anything else the Worker tried would throw.
  const RAW_BUCKET = {
    async head(key) { return objects.has(key) ? { size: objects.get(key).length } : null; },
    async get(key) { const d = objects.get(key); return d ? { body: new Response(d).body, size: d.length } : null; },
  };
  const env = { DB: db, BUCKET: { head: async () => null, get: async () => null }, ...(bucket ? { RAW_BUCKET } : {}) };
  const photo = (n) => db.raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, original_filename) VALUES (?, ?, ?, ?, 10, 10, 5, 5, 1, ?) RETURNING id")
    .get(`sha${n}`, `o/${n}.jpg`, `d/${n}.jpg`, `t/${String(n).padStart(20, "0")}.jpg`, `IMG_${n}.jpg`).id;
  const record = async (items, d = admin) => (await recordRawArchive(post({ items }), env, d)).json();
  const details = async (id, d = ann) => (await (await getPhoto(env, d, id)).json());
  const withRaw = async (d = ann) => (await (await listPhotos(new Request("https://x/api/photos"), env, d, new URL("https://x/api/photos?has=raw"))).json()).photos.map((r) => r[0]).sort((a, b) => a - b);
  const setting = (k, v) => { db.raw.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v); forgetSetting(k); };
  const row = (id) => db.raw.prepare("SELECT raw_archive_key, raw_archive_name, raw_archive_bytes, raw_archive_at FROM photos WHERE id = ?").get(id);
  return { db, env, photo, record, details, withRaw, setting, row };
}

test("recording: admin only, the object must be in the bucket with that size, a repeat is skipped, another key isn't overwritten", async () => {
  const { photo, record, row, env } = site();
  const [a, b, c] = [photo(1), photo(2), photo(3)];
  await assert.rejects(recordRawArchive(post({ items: [{ photo_id: a, key: KEY, name: "IMG_1.CR2", bytes: 30 }] }), env, ann), /Admin only/);
  await assert.rejects(record([]), /Send items/);
  const out = await record([
    { photo_id: a, key: KEY, name: "IMG_1.CR2", bytes: 30 },
    { photo_id: b, key: KEY, name: "IMG_1.CR2", bytes: 30 }, // two exports of one RAW
    { photo_id: c, key: KEY, name: "IMG_1.CR2", bytes: 31 }, // wrong size
    { photo_id: c, key: `raw/${"c".repeat(64)}.cr2`, name: "x.CR2", bytes: 30 }, // not uploaded
    { photo_id: c, key: `a/${"c".repeat(64)}.pdf`, name: "x.pdf", bytes: 30 }, // not an archive key
    { photo_id: 999, key: KEY, name: "IMG_1.CR2", bytes: 30 },
  ]);
  assert.equal(out.saved, 2);
  assert.deepEqual(out.errors.map((e) => e.error.split(":")[0].split(" (")[0]), ["Size mismatch", "Not in the raw archive bucket", "Bad key", "No such photo"]);
  assert.equal(row(a).raw_archive_key, KEY);
  assert.equal(row(a).raw_archive_name, "IMG_1.CR2");
  assert.equal(row(a).raw_archive_bytes, 30);
  assert.ok(row(a).raw_archive_at);
  assert.equal(row(c).raw_archive_key, null);
  const again = await record([{ photo_id: a, key: KEY, name: "IMG_1.CR2", bytes: 30 }, { photo_id: b, key: KEY2, name: "IMG_2.NEF", bytes: 12 }]);
  assert.equal(again.saved, 0);
  assert.equal(again.skipped, 1);
  assert.match(again.errors[0].error, /already has another archived RAW/);
  assert.equal(row(b).raw_archive_key, KEY);
});

test("without the RAW_BUCKET binding: a clear 503, and nothing recorded", async () => {
  const { photo, record, row } = site({ bucket: false });
  const a = photo(1);
  await assert.rejects(record([{ photo_id: a, key: KEY, name: "IMG_1.CR2", bytes: 30 }]), (e) => e.status === 503 && /RAW_BUCKET/.test(e.message));
  assert.equal(row(a).raw_archive_key, null);
});

test("download: a signed-in member gets it as an attachment; view-only visitors only when RAW downloads are on for them", async () => {
  const { env, db, photo, record, setting } = site();
  const [a, b] = [photo(1), photo(2)];
  await record([{ photo_id: a, key: KEY, name: "IMG_1.CR2", bytes: 30 }]);
  const res = await downloadRawArchive(env, member, a);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-disposition"), `attachment; filename="IMG_1.CR2"; filename*=UTF-8''IMG_1.CR2`);
  assert.equal(res.headers.get("content-length"), "30");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.match(res.headers.get("content-security-policy"), /sandbox/);
  assert.equal((await res.arrayBuffer()).byteLength, 30);
  await assert.rejects(downloadRawArchive(env, member, b), /No archived RAW/);
  await assert.rejects(downloadRawArchive(env, viewer, a), /No archived RAW/);
  setting("files_raw_viewers", "on");
  assert.equal((await downloadRawArchive(env, viewer, a)).status, 200);
  db.raw.prepare("UPDATE photos SET deleted_at = datetime('now') WHERE id = ?").run(a);
  await assert.rejects(downloadRawArchive(env, viewer, a), /No archived RAW/);
  await assert.rejects(downloadRawArchive(env, member, a), /No archived RAW/);
  assert.equal((await downloadRawArchive(env, admin, a)).status, 200, "the admin can still fetch a trashed photo's RAW");
  setting("files_raw_viewers", "off");
});

test("has=raw, the photo's details and the export include the archived RAW (with the same rules for view-only visitors)", async () => {
  const { env, photo, record, details, withRaw, setting } = site();
  const [a, b] = [photo(1), photo(2)];
  await record([{ photo_id: a, key: KEY, name: "IMG_1.CR2", bytes: 30 }]);
  assert.deepEqual(await withRaw(), [a]);
  assert.deepEqual((await details(a)).raw_archive, { name: "IMG_1.CR2", ext: "cr2", bytes: 30 });
  assert.equal((await details(b)).raw_archive, null);
  const adm = (await details(a, admin)).raw_archive;
  assert.equal(adm.key, KEY);
  assert.ok(adm.at);
  assert.equal((await details(a, viewer)).raw_archive, null);
  assert.deepEqual(await withRaw(viewer), []);
  setting("files_raw_viewers", "on");
  assert.deepEqual((await details(a, viewer)).raw_archive, { name: "IMG_1.CR2", ext: "cr2", bytes: 30 });
  assert.deepEqual(await withRaw(viewer), [a]);
  setting("files_raw_viewers", "off");
  const rows = await (await exportMetadata(new Request("https://x/api/export"), env, admin)).json();
  assert.deepEqual(rows.find((r) => r.id === a).raw_archive, { key: KEY, name: "IMG_1.CR2", bytes: 30 });
  assert.equal(rows.find((r) => r.id === b).raw_archive, null);
  assert.equal(rows.find((r) => r.id === a).original_filename, "IMG_1.jpg");
});
