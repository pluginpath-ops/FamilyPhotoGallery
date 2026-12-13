// Looking for faces again, and bringing back set-aside faces.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { saveFaces, photosFaces, restoreFaces, rejectFaces, setAsideFaces, recheckList, groups } from "../src/faces.js";
import { sameFace, matchFaces } from "../public/js/lib/faces.js";
import { rotateOrientation } from "../public/js/lib/jpeg.js";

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
  // new (null), the existing face (index), and a second box on the same face (-1)
  assert.deepEqual(matchFaces([a, { x: 0.11, y: 0.1, w: 0.2, h: 0.2 }, { x: 0.6, y: 0.6, w: 0.1, h: 0.1 }], [a]), [0, -1, null]);
});

const embOf = (env, id) => new Float32Array(env.DB.raw.prepare("SELECT embedding FROM faces WHERE id = ?").get(id).embedding.slice().buffer)[0];

test("a second scan still answers 409; looking again adds new faces, refreshes known ones, keeps names and set-aside faces", async () => {
  const env = setup();
  await save(env, 1, { source: "old", orientation: 6, faces: [face(0.1, 0.1, 0.2, 0.2, 0.1, 1), face(0.6, 0.6, 0.2, 0.2, 0.5, 2), face(0.1, 0.7, 0.2, 0.2, 0.3, 3)] });
  env.DB.raw.prepare("INSERT INTO people (name) VALUES ('Ann')").run();
  env.DB.raw.prepare("UPDATE faces SET status = 'named', person_id = 1 WHERE id = 1").run();
  await rejectFaces(post({ faces: [2] }), env, dev);
  const before = rows(env);
  assert.equal((await save(env, 1, { source: "new", faces: [] })).status, 409);

  const rev = setting(env, "rev"), fn = setting(env, "faces_n");
  const r = await (await save(env, 1, { source: "new", again: true, orientation: 1,
    faces: [face(0.11, 0.1, 0.2, 0.2, 0.2, 4), face(0.6, 0.61, 0.2, 0.2, 0.5, 5), face(0.1, 0.71, 0.2, 0.2, 0.31, 6), face(0.4, 0.3, 0.1, 0.1, 0.9, 7)] })).json();
  assert.deepEqual(r.clusters.map((c) => c === null), [false, true, false, false]);
  assert.deepEqual([r.added, r.updated, r.skipped], [1, 2, 1]);
  const after = rows(env);
  assert.equal(after.length, 4);
  assert.deepEqual(after[0], before[0]); // named: same name, status and group
  assert.equal(after[1].status, "rejected");
  assert.equal(after[2].status, "detected");
  assert.ok(Math.abs(embOf(env, 1) - 0.2) < 1e-6, "named face's descriptor refreshed");
  assert.ok(Math.abs(embOf(env, 3) - 0.31) < 1e-6, "unconfirmed face's descriptor replaced");
  assert.ok(Math.abs(embOf(env, 2) - 0.5) < 1e-6, "set-aside face untouched");
  assert.equal(env.DB.raw.prepare("SELECT crop_key FROM faces WHERE id = 1").get().crop_key, crop(4));
  // the named face's group average followed its new descriptor, and no group lost count
  const c = env.DB.raw.prepare("SELECT count, centroid FROM face_clusters WHERE id = ?").get(after[0].cluster_id);
  assert.equal(c.count, 1);
  assert.ok(Math.abs(new Float32Array(c.centroid.slice().buffer)[0] - 0.2) < 1e-6);
  assert.equal(env.DB.raw.prepare("SELECT faces_scanned, faces_scan_o FROM photos WHERE id = 1").get().faces_scan_o, 1);
  assert.ok(setting(env, "rev") > rev && setting(env, "faces_n") > fn);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM face_clusters WHERE count > 0").get().n, env.DB.raw.prepare("SELECT COUNT(DISTINCT cluster_id) AS n FROM faces").get().n);
});

test("an unconfirmed face whose new descriptor matches another group moves there, and an emptied group is removed", async () => {
  const env = setup();
  await save(env, 1, { source: "s", faces: [face(0.1, 0.1, 0.2, 0.2, 0.1, 1), face(0.6, 0.6, 0.2, 0.2, 0.9, 2)] });
  const [c1, c2] = env.DB.raw.prepare("SELECT cluster_id FROM faces ORDER BY id").all().map((r) => r.cluster_id);
  assert.notEqual(c1, c2);
  await save(env, 1, { source: "s2", again: true, faces: [{ ...face(0.1, 0.1, 0.2, 0.2, 0.9, 3), cluster: c2 }] });
  assert.equal(env.DB.raw.prepare("SELECT cluster_id FROM faces WHERE id = 1").get().cluster_id, c2);
  assert.equal(env.DB.raw.prepare("SELECT count FROM face_clusters WHERE id = ?").get(c2).count, 2);
  assert.equal(env.DB.raw.prepare("SELECT 1 FROM face_clusters WHERE id = ?").get(c1), undefined);
});

test("photos turned since their faces were found are flagged, and looking again at the current orientation clears them", async () => {
  const env = setup(); // the photo stands at orientation 6
  await save(env, 1, { source: "s", orientation: 6, faces: [face(0.1, 0.1)] });
  const list = async () => (await recheckList(env, dev, new URL("https://x/"))).json();
  assert.deepEqual(await list(), { n: 0, ids: [] });
  env.DB.raw.prepare("UPDATE photos SET orientation = 1").run(); // rotated
  assert.deepEqual(await list(), { n: 1, ids: [1] });
  assert.equal((await (await groups(env, new URL("https://x/"))).json()).recheck, 1);
  env.DB.raw.prepare("UPDATE photos SET orientation = 6").run(); // turned back: no longer flagged
  assert.equal((await list()).n, 0);
  env.DB.raw.prepare("UPDATE photos SET orientation = 1").run();
  await save(env, 1, { source: "s2", again: true, orientation: 1, faces: [face(0.1, 0.1)] });
  assert.equal((await list()).n, 0);
  // a rotation seen mid-scan (the browser worked on the old orientation) stays flagged
  env.DB.raw.prepare("UPDATE photos SET orientation = 3").run();
  await save(env, 1, { source: "s3", again: true, orientation: 1, faces: [] });
  assert.equal((await list()).n, 1);
  await assert.rejects(recheckList(env, { ...dev, can_upload: false }, new URL("https://x/")));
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

test("migration 0035 backfill: the orientation before the first rotation after the faces were found, else the current one", async () => {
  const { readFileSync } = await import("node:fs");
  const sql = readFileSync(new URL("../migrations/0035_faces_scan_orientation.sql", import.meta.url), "utf8");
  const update = sql.slice(sql.indexOf("UPDATE photos"), sql.indexOf("CREATE INDEX"));
  const env = setup();
  const raw = env.DB.raw;
  raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, orientation, uploaded_by, faces_scanned) VALUES ('s2', 'o', 'd', 't', 10, 10, 10, 10, 1, 1, 'd', 'x')").run();
  raw.prepare("UPDATE photos SET faces_scanned = 'x' WHERE id = 1").run();
  for (const id of [1, 2]) raw.prepare("INSERT INTO faces (photo_id, x, y, w, h, embedding, created_at) VALUES (?, 0, 0, .1, .1, x'00', '2026-01-01 00:00:00')").run(id);
  // photo 1 (now at 6) was turned from 8 after its faces were found; photo 2 never was
  raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, created_at) VALUES ('photo', 1, 'rotation', '{\"o\":8}', '{\"o\":6}', 'd', 'D', 'applied', '2026-02-01 00:00:00')").run();
  raw.prepare("UPDATE photos SET faces_scan_o = NULL").run();
  raw.exec(update);
  assert.deepEqual(raw.prepare("SELECT id, faces_scan_o AS o FROM photos ORDER BY id").all().map((r) => [r.id, r.o]), [[1, 8], [2, 1]]);
});

test("the hint is worked out by comparing orientations: turn and turn back (any quarter turns) and it is gone with no re-check", async () => {
  const flagged = async (env) => (await (await recheckList(env, dev, new URL("https://x/"))).json()).n;
  const setO = (env, o) => env.DB.raw.prepare("UPDATE photos SET orientation = ?").run(o);
  const cases = [[1, [1, -1]], [1, [-1, 1]], [1, [2, 2]], [6, [1, 1, 1, 1]], [6, [-1, -1, -1, -1]], [3, [1, 2, 1]], [8, [2, 1, 1]], [1, [1, 1, 2]], [5, [1, 1, 2]]];
  for (const [start, turns] of cases) {
    const env = setup();
    setO(env, start);
    await save(env, 1, { source: "s", orientation: start, faces: [face(0.1, 0.1)] });
    let o = start;
    turns.forEach((d, i) => {
      o = rotateOrientation(o, d);
      setO(env, o);
    });
    assert.equal(o, start, `${start} + ${turns} comes back`);
    assert.equal(await flagged(env), 0, `${start} + ${turns}: no hint`);
    // and part-way it is flagged
    setO(env, rotateOrientation(start, turns[0]));
    assert.equal(await flagged(env), 1, `${start} + ${turns[0]}: hint`);
  }
});

test("recheck list pages with after/limit so a run can carry on from what is still flagged", async () => {
  const env = setup();
  const raw = env.DB.raw;
  for (let i = 2; i <= 6; i++) raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, orientation, uploaded_by, faces_scanned, faces_scan_o) VALUES (?, 'o', 'd', 't', 10, 10, 10, 10, 1, 1, 'd', 'x', 6)").run(`s${i}`);
  const get = async (q) => (await (await recheckList(env, dev, new URL(`https://x/?${q}`))).json());
  assert.deepEqual(await get("limit=2"), { n: 5, ids: [2, 3] });
  assert.deepEqual((await get("limit=2&after=3")).ids, [4, 5]);
  assert.deepEqual((await get("limit=10&after=5")).ids, [6]);
});

test("a photo claimed by one scan can't be scanned by another at the same time; a deleted photo can't be looked at again", async () => {
  const env = setup();
  const a = save(env, 1, { source: "a", faces: [face(0.1, 0.1)] });
  const b = save(env, 1, { source: "b", faces: [face(0.1, 0.1, 0.2, 0.2, 0.1, 2)] });
  assert.deepEqual((await Promise.all([a, b])).map((r) => r.status).sort(), [200, 409]);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM faces").get().n, 1);
  env.DB.raw.prepare("UPDATE photos SET deleted_at = datetime('now')").run();
  await assert.rejects(save(env, 1, { source: "c", again: true, faces: [face(0.5, 0.5, 0.1, 0.1, 0.3, 3)] }), /No such photo/);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM faces").get().n, 1);
  assert.deepEqual(await (await setAsideFaces(env, dev, 1)).json(), []); // a deleted photo lists nothing
});

test("looking again clears the cached people list; a made-up group id starts a new group instead of pointing anywhere", async () => {
  const env = setup();
  await save(env, 1, { source: "s", faces: [face(0.1, 0.1)] });
  env.DB.raw.prepare("INSERT INTO cached (key, at, value) VALUES ('people', 1, '[]')").run();
  const cached = () => env.DB.raw.prepare("SELECT COUNT(*) AS n FROM cached WHERE key = 'people'").get().n;
  const r = await (await save(env, 1, { source: "s2", again: true, faces: [{ ...face(0.6, 0.6, 0.2, 0.2, 0.4, 2), cluster: 99999 }] })).json();
  assert.notEqual(r.clusters[0], 99999);
  assert.ok(env.DB.raw.prepare("SELECT 1 FROM face_clusters WHERE id = ?").get(r.clusters[0]));
  assert.equal(cached(), 0);
});

test("restore only touches faces still set aside: one named meanwhile is left alone", async () => {
  const env = setup();
  await save(env, 1, { source: "s", faces: [face(0.1, 0.1), face(0.6, 0.6, 0.2, 0.2, 0.5, 2)] });
  await rejectFaces(post({ faces: [1, 2] }), env, dev);
  env.DB.raw.prepare("INSERT INTO people (name) VALUES ('Ann')").run();
  env.DB.raw.prepare("UPDATE faces SET status = 'named', person_id = 1 WHERE id = 1").run();
  const r = await (await restoreFaces(post({ faces: [1, 2] }), env, dev)).json();
  assert.equal(r.changed, 1);
  assert.deepEqual(rows(env).map((f) => f.status), ["named", "detected"]);
});
