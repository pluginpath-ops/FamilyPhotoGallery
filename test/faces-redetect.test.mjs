// Looking for faces again, and bringing back set-aside faces.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { saveFaces, photosFaces, restoreFaces, rejectFaces, setAsideFaces } from "../src/faces.js";
import { sameFace, newFaces } from "../public/js/lib/faces.js";

const dev = { id: "d", name: "D", is_admin: false, can_upload: true, status: "trusted" };
const hex = (v) => new Uint8Array(new Float32Array(128).fill(v).buffer).reduce((s, b) => s + b.toString(16).padStart(2, "0"), "");
const crop = (n) => `f/${String(n).padStart(20, "0")}.jpg`;
const face = (x, y, w = 0.2, h = 0.2, v = 0.1, n = 1) => ({ x, y, w, h, score: 0.9, emb: hex(v), crop_key: crop(n), cluster: null });
const post = (body) => new Request("https://x/", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const save = async (env, id, body) => saveFaces(post(body), env, dev, id);

function setup() {
  const env = { DB: testDb() };
  env.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES ('d', 'D', 'trusted')").run();
  env.DB.raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, orientation, uploaded_by) VALUES ('s', 'o', 'dk', 't', 10, 10, 10, 10, 1, 6, 'd')").run();
  return env;
}
const setting = (env, k) => Number(env.DB.raw.prepare("SELECT value FROM settings WHERE key = ?").get(k).value);
const rows = (env) => env.DB.raw.prepare("SELECT id, status, person_id, cluster_id FROM faces ORDER BY id").all();

test("sameFace: overlap, containment, and distinct boxes", () => {
  const a = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };
  assert.ok(sameFace(a, { x: 0.12, y: 0.11, w: 0.2, h: 0.2 }));
  assert.ok(sameFace(a, { x: 0.1, y: 0.1, w: 0.1, h: 0.2 })); // half-cut at a tile edge
  assert.ok(!sameFace(a, { x: 0.5, y: 0.5, w: 0.2, h: 0.2 }));
  assert.ok(!sameFace(a, { x: 0.3, y: 0.1, w: 0.2, h: 0.2 })); // touching only
  assert.deepEqual(newFaces([a, { x: 0.6, y: 0.6, w: 0.1, h: 0.1 }], [a]).length, 1);
});

test("a second scan still answers 409, but looking again adds only new faces and keeps everything else", async () => {
  const env = setup();
  const first = await save(env, 1, { source: "old", faces: [face(0.1, 0.1, 0.2, 0.2, 0.1, 1), face(0.6, 0.6, 0.2, 0.2, 0.5, 2)] });
  assert.equal(first.status, 200);
  // The family names one, sets the other aside.
  env.DB.raw.prepare("INSERT INTO people (name) VALUES ('Ann')").run();
  env.DB.raw.prepare("UPDATE faces SET status = 'named', person_id = 1 WHERE id = 1").run();
  await rejectFaces(post({ faces: [2] }), env, dev);
  const before = rows(env);
  assert.equal((await save(env, 1, { source: "new", faces: [] })).status, 409);

  const rev = setting(env, "rev"), fn = setting(env, "faces_n");
  const r = await (await save(env, 1, { source: "new", again: true, orientation: 6,
    faces: [face(0.11, 0.1, 0.2, 0.2, 0.1, 3), face(0.6, 0.61, 0.2, 0.2, 0.5, 4), face(0.3, 0.3, 0.1, 0.1, 0.9, 5)] })).json();
  assert.deepEqual(r.clusters.map((c) => c === null), [true, true, false]);
  assert.equal(r.skipped, 2);
  const after = rows(env);
  assert.equal(after.length, 3);
  assert.deepEqual(after.slice(0, 2), before); // named and set-aside untouched
  assert.equal(after[2].status, "detected");
  assert.ok(after[2].cluster_id);
  assert.equal(env.DB.raw.prepare("SELECT faces_scanned FROM photos WHERE id = 1").get().faces_scanned, "new");
  assert.ok(setting(env, "rev") > rev && setting(env, "faces_n") > fn);
});

test("looking again works on a photo that was never scanned, and joins an existing group", async () => {
  const env = setup();
  await save(env, 1, { source: "s", faces: [face(0.1, 0.1, 0.2, 0.2, 0.1, 1)] });
  env.DB.raw.prepare("UPDATE photos SET faces_scanned = NULL").run(); // e.g. changed picture
  const cl = env.DB.raw.prepare("SELECT id FROM face_clusters").get().id;
  const r = await (await save(env, 1, { source: "s2", again: true, faces: [{ ...face(0.6, 0.6, 0.2, 0.2, 0.1, 2), cluster: cl }] })).json();
  assert.deepEqual(r.clusters, [cl]);
  assert.equal(env.DB.raw.prepare("SELECT count FROM face_clusters WHERE id = ?").get(cl).count, 2);
});

test("photosFaces lists every box (set-aside too) and how many are set aside", async () => {
  const env = setup();
  await save(env, 1, { source: "s", faces: [face(0.1, 0.1), face(0.6, 0.6, 0.2, 0.2, 0.5, 2)] });
  await rejectFaces(post({ faces: [2] }), env, dev);
  const [[id, dk, o, scanned, boxes, aside]] = await (await photosFaces(env, dev, new URL("https://x/?ids=1,99"))).json();
  assert.deepEqual([id, dk, o, scanned, boxes.length, aside], [1, "dk", 6, "s", 2, 1]);
  await assert.rejects(photosFaces(env, { ...dev, can_upload: false }, new URL("https://x/?ids=1")));
});

test("restore brings back set-aside faces (by face or by photo), logs edits, bumps rev, and leaves named faces alone", async () => {
  const env = setup();
  await save(env, 1, { source: "s", faces: [face(0.1, 0.1), face(0.6, 0.6, 0.2, 0.2, 0.5, 2), face(0.3, 0.8, 0.1, 0.1, 0.7, 3)] });
  env.DB.raw.prepare("INSERT INTO people (name) VALUES ('Ann')").run();
  env.DB.raw.prepare("UPDATE faces SET status = 'named', person_id = 1 WHERE id = 1").run();
  await rejectFaces(post({ faces: [2, 3] }), env, dev);
  assert.equal((await (await setAsideFaces(env, dev, 1)).json()).length, 2);

  const rev = setting(env, "rev");
  let r = await (await restoreFaces(post({ faces: [2, 1] }), env, dev)).json(); // 1 is named: not touched
  assert.equal(r.changed, 1);
  assert.deepEqual(rows(env).map((f) => f.status), ["named", "detected", "rejected"]);
  assert.ok(setting(env, "rev") > rev);
  assert.ok(env.DB.raw.prepare("SELECT 1 FROM edits WHERE entity = 'face' AND entity_id = 2 AND new_value LIKE '%detected%'").get());

  r = await (await restoreFaces(post({ photos: [1] }), env, dev)).json();
  assert.equal(r.changed, 1);
  assert.deepEqual(rows(env).map((f) => f.status), ["named", "detected", "detected"]);
  assert.equal((await (await restoreFaces(post({ photos: [1] }), env, dev)).json()).changed, 0);
  await assert.rejects(restoreFaces(post({ faces: [2] }), env, { ...dev, can_upload: false }));
});
