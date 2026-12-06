import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { uploadCheck, discardSource } from "../src/photos.js";
import { purgePhoto } from "../src/admin.js";

const H = (c) => c.repeat(64);
const admin = { id: "d1", is_admin: true, can_upload: true };
const json = (b) => new Request("https://x/api", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", "x-requested-with": "photos" } });

function site() {
  const db = testDb();
  db.raw.prepare("INSERT INTO devices (id, name, is_admin, can_upload) VALUES ('d1', 'Admin', 1, 1)").run();
  const deleted = [];
  const store = new Set();
  const env = { DB: db, BUCKET: { delete: async (k) => { for (const x of [k].flat()) { deleted.push(x); store.delete(x); } }, head: async (k) => (store.has(k) ? {} : null) } };
  const add = (cols) => {
    const c = { sha256: H("1"), orig_key: `o/${H("1")}.jpg`, display_key: `d/${"1".repeat(20)}.jpg`, thumb_key: `t/${"1".repeat(20)}.jpg`, width: 10, height: 10, thumb_w: 1, thumb_h: 1, bytes: 1, ...cols };
    const keys = Object.keys(c);
    db.raw.prepare(`INSERT INTO photos (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...keys.map((k) => c[k]));
    return db.raw.prepare("SELECT id FROM photos WHERE sha256 = ?").get(c.sha256).id;
  };
  return { env, db, deleted, store, add };
}

test("upload check finds a photo by its own hash or by the HEIC it was made from, for 100 files at once", async () => {
  const { env, add } = site();
  const id = add({ sha256: H("a"), orig_key: `o/${H("a")}.jpg`, source_key: `s/${H("b")}.heic`, source_sha256: H("b"), source_bytes: 5 });
  const hashes = [H("a"), H("b"), H("c"), ...Array.from({ length: 97 }, (_, i) => i.toString(16).padStart(64, "0"))];
  const { existing } = await (await uploadCheck(json({ hashes }), env, admin)).json();
  assert.deepEqual(Object.keys(existing).sort(), [H("a"), H("b")].sort());
  assert.equal(existing[H("b")].id, id);
});

test("discard removes unused files, but not ones a photo or the edit log (a replaced picture) still uses", async () => {
  const { env, db, deleted, add } = site();
  const id = add({ sha256: H("a"), orig_key: `o/${H("a")}.jpg`, source_key: `s/${H("b")}.heic`, source_sha256: H("b") });
  await discardSource(json({ source_sha256: H("b"), orig_sha: H("a") }), env, admin);
  assert.deepEqual(deleted, [], "in use by a photo");
  // Replaced: the old files are only in the edit log now.
  db.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('photo', ?, 'file', ?, '{}', 'd1', 'x', 'accepted')")
    .run(id, JSON.stringify({ orig: `o/${H("c")}.jpg`, sk: `s/${H("d")}.heic` }));
  await discardSource(json({ source_sha256: H("d"), orig_sha: H("c") }), env, admin);
  assert.deepEqual(deleted, [], "kept so the replacement can be undone");
  await discardSource(json({ source_sha256: H("e"), orig_sha: H("f") }), env, admin);
  assert.deepEqual(deleted.sort(), [`o/${H("f")}.jpg`, `s/${H("e")}.heic`].sort(), "nothing uses these");
});

test("purging a photo deletes its HEIC source and the sources of its replaced pictures too", async () => {
  const { env, db, deleted, add } = site();
  const id = add({ sha256: H("a"), orig_key: `o/${H("a")}.jpg`, source_key: `s/${H("b")}.heic`, source_sha256: H("b"), deleted_at: "2026-12-01 00:00:00" });
  db.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('photo', ?, 'file', ?, '{}', 'd1', 'x', 'accepted')")
    .run(id, JSON.stringify({ orig: `o/${H("c")}.jpg`, sk: `s/${H("d")}.heic`, d: `d/${"2".repeat(20)}.jpg` }));
  await purgePhoto(json({ confirm: true }), env, admin, id);
  for (const k of [`o/${H("a")}.jpg`, `s/${H("b")}.heic`, `o/${H("c")}.jpg`, `s/${H("d")}.heic`]) assert.ok(deleted.includes(k), k);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM photos").get().n, 0);
});
