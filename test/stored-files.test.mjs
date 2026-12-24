// Picture files are stored by what is in them, so two photos (or two faces) can share one. Clearing up after one photo keeps
// whatever another photo, face or undo still shows. Through the real router and SQL.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { sign, forgetDevice } from "../src/auth.js";
import worker from "../src/index.js";

const sha = (c) => c.repeat(64), pic = (kind, c) => `${kind}/${c.repeat(20)}.jpg`;

function site() {
  const files = new Set(), env = { DB: testDb(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), BUCKET: {
    head: async (k) => (files.has(k) ? { size: 1 } : null), delete: async (k) => { for (const x of [k].flat()) files.delete(x); } } };
  const db = env.DB.raw;
  for (const [id, admin] of [["adm", 1], ["up", 0]]) { forgetDevice(id); db.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, 'trusted', 1, ?)").run(id, id, admin); }
  const call = async (who, path, body) => {
    const res = await worker.fetch(new Request(`https://x${path}`, { method: "POST", body: JSON.stringify(body),
      headers: { cookie: `ph=${await sign(env, { d: who, t: 1 })}`, "x-requested-with": "photos", "content-type": "application/json" } }), env, { waitUntil() {} });
    const out = await res.json();
    assert.ok(res.ok, `${path}: ${out.error}`);
    return out;
  };
  /** What an upload sends for photo `c`; `same`: whose smaller copies it has. */
  const upload = (c, same = c) => {
    const b = { sha256: sha(c), orig_ext: "jpg", display_key: pic("d", same), thumb_key: pic("t", same), mid_key: pic("m", same), mid_edge: 1024, mid_quality: 0.75, width: 9, height: 9, thumb_w: 1, thumb_h: 1 };
    for (const k of [`o/${sha(c)}.jpg`, b.display_key, b.thumb_key, b.mid_key]) files.add(k);
    return b;
  };
  const add = async (c, same) => (await call("up", "/api/photos", upload(c, same))).id;
  const face = (photo, c) => { files.add(pic("f", c)); return db.prepare("INSERT INTO faces (photo_id, x, y, w, h, embedding, source, crop_key, crop_o) VALUES (?, 0, 0, 1, 1, x'00', 'upload', ?, 1) RETURNING id").get(photo, pic("f", c)).id; };
  return { files, db, call, upload, add, face };
}
const copies = (c) => [pic("d", c), pic("t", c), pic("m", c)];

test("deleting a photo for good keeps the files another photo shows", async () => {
  const { files, call, add, face } = site();
  const first = await add("1"), second = await add("2", "1");
  face(first, "a"); face(second, "a"); face(second, "b");
  await call("up", `/api/photos/${second}/edit`, { deleted: { value: true } });
  await call("adm", `/api/admin/photos/${second}/purge`, { confirm: true });
  for (const k of [`o/${sha("1")}.jpg`, ...copies("1"), pic("f", "a")]) assert.ok(files.has(k), `${k} stays`);
  for (const k of [`o/${sha("2")}.jpg`, pic("f", "b")]) assert.ok(!files.has(k), `${k} goes`);
  // The last one to use them takes them along.
  await call("up", `/api/photos/${first}/edit`, { deleted: { value: true } });
  await call("adm", `/api/admin/photos/${first}/purge`, { confirm: true });
  assert.deepEqual([...files], []);
});

test("nor files another photo would need to undo a rotation", async () => {
  const { files, call, add } = site();
  const first = await add("1"), second = await add("2", "1");
  for (const k of copies("3")) files.add(k);
  await call("up", `/api/photos/${first}/edit`, { rotation: { value: { o: 6, t: pic("t", "3"), d: pic("d", "3"), m: pic("m", "3"), me: 1024, mq: 0.75, tw: 1, th: 1 } } });
  await call("up", `/api/photos/${second}/edit`, { deleted: { value: true } });
  await call("adm", `/api/admin/photos/${second}/purge`, { confirm: true });
  for (const k of [...copies("1"), ...copies("3")]) assert.ok(files.has(k), k);
});

test("a new phone-size copy doesn't take away the old one from a photo that shows it", async () => {
  const { files, call, add } = site();
  const first = await add("1"), second = await add("2", "1");
  files.add(pic("m", "4")); files.add(pic("m", "5"));
  const save = (id, c) => call("up", `/api/photos/${id}/mid`, { display_key: pic("d", "1"), mid_key: pic("m", c), mid_edge: 768, mid_quality: 0.7 });
  await save(second, "4");
  assert.ok(files.has(pic("m", "1")), "the first photo still shows it");
  await save(first, "4");
  assert.ok(!files.has(pic("m", "1")), "nobody does now");
  await save(second, "5");
  assert.ok(files.has(pic("m", "4")));
});

test("new face pictures, and a better copy of a photo, keep the face pictures of others", async () => {
  const { files, db, call, upload, add, face } = site();
  const first = await add("1"), second = await add("2");
  face(first, "a"); face(first, "b");
  const mine = face(second, "a");
  face(second, "b"); face(second, "c");
  files.add(pic("f", "d"));
  await call("up", "/api/faces/recrop", { photo: second, orientation: 1, crops: [{ id: mine, crop_key: pic("f", "d") }] });
  assert.ok(files.has(pic("f", "a")), "after new crops");
  await call("up", `/api/photos/${second}/replace`, upload("3"));
  assert.deepEqual(["a", "b", "c", "d"].filter((c) => files.has(pic("f", c))), ["a", "b"], "after a better copy");
  face(second, "a"); face(second, "e");
  const edit = db.prepare("SELECT id FROM edits WHERE field = 'file'").get().id;
  await call("adm", `/api/admin/edits/${edit}/revert`, {});
  assert.deepEqual(["a", "b", "e"].filter((c) => files.has(pic("f", c))), ["a", "b"], "after undoing it");
});
