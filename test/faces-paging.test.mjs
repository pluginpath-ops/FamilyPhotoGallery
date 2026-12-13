// Perf PR D: /api/faces/learn is paged by face id with base64 descriptors, and the recrop check is answered from a marker
// (settings recrop_n / recrop_clean_n, bumped by triggers) instead of scanning every face on every visit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { learnData, recropTodo } from "../src/faces.js";
import { b64ToF32 } from "../public/js/lib/faces.js";

const uploader = { id: "d", is_admin: false, can_upload: true };
function setup(photos = 3, facesPer = 4) {
  const env = { DB: testDb() };
  const raw = env.DB.raw;
  raw.prepare("INSERT INTO devices (id, name, status) VALUES ('d', 'D', 'trusted')").run();
  for (let i = 1; i <= photos; i++) {
    raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, orientation, uploaded_by) VALUES (?, 'o', 'd', 't', 10, 10, 10, 10, 1, 1, 'd')").run(`s${i}`);
    for (let k = 0; k < facesPer; k++) {
      const emb = new Float32Array(128).fill(i * 10 + k);
      raw.prepare("INSERT INTO faces (photo_id, x, y, w, h, embedding, crop_key, crop_o, status, score) VALUES (?, 0, 0, 1, 1, ?, 'f/aaaaaaaaaaaaaaaaaaaa.jpg', 1, 'detected', 0.9)").run(i, new Uint8Array(emb.buffer));
    }
  }
  return env;
}
const learn = async (env, q) => (await learnData(env, new URL(`https://x/api/faces/learn?${q}`))).json();
const recrop = async (env) => (await recropTodo(env, uploader)).json();
const setting = (env, k) => Number(env.DB.raw.prepare("SELECT value FROM settings WHERE key = ?").get(k).value);

test("learn: pages by face id, every face exactly once, the rest only on the first page", async () => {
  const env = setup(5, 4); // 20 faces
  const seen = [];
  let cursor = 0, pages = 0, first;
  do {
    const r = await learn(env, `after=0&cursor=${cursor}&limit=7`);
    first ||= r;
    seen.push(...r.faces.map((f) => f[0]));
    assert.ok(r.faces.length <= 7);
    if (cursor) { assert.deepEqual(r.not, []); assert.deepEqual(r.clusters, []); }
    cursor = r.next; pages++;
  } while (cursor);
  assert.equal(pages, 3);
  assert.deepEqual(seen, Array.from({ length: 20 }, (_, i) => i + 1));
  assert.equal(first.n, setting(env, "faces_n"));
});

test("learn: descriptors are base64 of the stored floats, and only for ids above `after`", async () => {
  const env = setup(2, 2);
  const r = await learn(env, "after=1&cursor=0");
  const [f1, f2, f3] = r.faces;
  assert.equal(f1[6], null);
  const emb = b64ToF32(f2[6]);
  assert.equal(emb.length, 128);
  assert.equal(emb[5], 11); // id 2 = photo 1, second face: 1 * 10 + 1
  assert.equal(b64ToF32(f3[6])[0], 20); // id 3 = photo 2, first face // id 3 = photo 2, first face
  const hex = env.DB.raw.prepare("SELECT lower(hex(embedding)) AS h FROM faces WHERE id = 3").get().h;
  assert.equal(r.faces[2][6].length < hex.length, true); // smaller than the hex it replaced
});

test("learn: faces on deleted photos are left out, and the limit is capped", async () => {
  const env = setup(2, 2);
  env.DB.raw.prepare("UPDATE photos SET deleted_at = datetime('now') WHERE id = 2").run();
  const r = await learn(env, "after=0&limit=999999");
  assert.deepEqual(r.faces.map((f) => f[0]), [1, 2]);
  assert.equal(r.next, null);
});

test("recrop: nothing to fix is answered from the marker, without reading faces", async () => {
  const env = setup(3, 3);
  assert.deepEqual(await recrop(env), { remaining: 0, photos: [] }); // first look: a scan, which finds nothing and records it
  assert.equal(setting(env, "recrop_clean_n"), setting(env, "recrop_n"));
  const sql = [];
  const real = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (s) => (sql.push(s), real(s));
  assert.deepEqual(await recrop(env), { remaining: 0, photos: [] });
  assert.equal(sql.length, 1);
  assert.doesNotMatch(sql[0], /FROM faces/);
});

test("recrop: a rotation makes the check look again, and the fix is found; then it goes quiet", async () => {
  const env = setup(3, 2);
  await recrop(env);
  env.DB.raw.prepare("UPDATE photos SET orientation = 6 WHERE id = 2").run();
  const r = await recrop(env);
  assert.equal(r.photos.length, 1);
  assert.equal(r.photos[0][0], 2);
  assert.equal(r.photos[0][2], 6);
  assert.equal(r.photos[0][3].length, 2);
  assert.equal(r.remaining, 1);
  env.DB.raw.prepare("UPDATE faces SET crop_o = 6 WHERE photo_id = 2").run(); // what saving the new crops does
  assert.deepEqual(await recrop(env), { remaining: 0, photos: [] });
  assert.equal(setting(env, "recrop_clean_n"), setting(env, "recrop_n"));
});

test("recrop: restoring a photo from the bin and adding faces re-open the check; a rotation to the same value and a delete don't", async () => {
  const env = setup(2, 1);
  await recrop(env);
  const clean = () => setting(env, "recrop_clean_n") === setting(env, "recrop_n");
  assert.ok(clean());
  env.DB.raw.prepare("UPDATE photos SET orientation = 1 WHERE id = 1").run();
  env.DB.raw.prepare("UPDATE photos SET deleted_at = datetime('now') WHERE id = 1").run();
  assert.ok(clean());
  env.DB.raw.prepare("UPDATE photos SET orientation = 3 WHERE id = 1").run(); // turned while in the bin
  env.DB.raw.prepare("UPDATE photos SET deleted_at = NULL WHERE id = 1").run();
  assert.ok(!clean());
  assert.equal((await recrop(env)).photos.length, 1);
  env.DB.raw.prepare("UPDATE faces SET crop_o = 3 WHERE photo_id = 1").run();
  await recrop(env);
  assert.ok(clean());
  env.DB.raw.prepare("INSERT INTO faces (photo_id, x, y, w, h, crop_key, crop_o) VALUES (2, 0, 0, 1, 1, 'f/bbbbbbbbbbbbbbbbbbbb.jpg', 1)").run();
  assert.ok(!clean());
});

test("recrop: a change that lands during a check is not lost", async () => {
  const env = setup(2, 1);
  const real = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (s) => {
    const st = real(s);
    if (!/json_group_array/.test(s)) return st;
    const first = st.first;
    return { ...st, first: async () => { const r = await first(); env.DB.raw.prepare("UPDATE photos SET orientation = 8 WHERE id = 1").run(); return r; } };
  };
  await recrop(env); // looked before the rotation, found nothing
  assert.notEqual(setting(env, "recrop_clean_n"), setting(env, "recrop_n"));
  env.DB.prepare = real;
  assert.equal((await recrop(env)).photos.length, 1);
});
