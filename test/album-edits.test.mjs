// Album changes are edits like a photo's: logged with who made them, waiting for review from an untrusted browser, within the
// same hourly limit, and taken back by Undo, by the Edit log's Revert, or with all of a browser's edits.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import worker from "../src/index.js";
import { sign, forgetSetting, forgetDevice } from "../src/auth.js";

const WHO = { ann: ["trusted", 0, 0], b0b: ["untrusted", 0, 0], adm: ["trusted", 1, 1], up: ["trusted", 1, 0] };
function site() {
  const db = testDb(), raw = db.raw, env = { DB: db, SESSION_SECRET: "s", ADMIN_PASSWORD: "a", FAMILY_PASSWORD: "f", BUCKET: { head: async () => null, delete: async () => {} } };
  forgetSetting();
  for (const [id, [status, up, adm]] of Object.entries(WHO)) { forgetDevice(id); raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)").run(id, id, status, up, adm); }
  for (let i = 1; i <= 4; i++) raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_by) VALUES (?, 'o/x', ?, ?, 1, 1, 1, 1, 1, 'adm')").run(`s${i}`, `d/${i}`, `t/thumb${i}`);
  raw.exec("INSERT INTO albums (id, name, created_by) VALUES (1, 'Trip', 'adm'); INSERT INTO album_photos (album_id, photo_id, added_by, added_at) VALUES (1, 1, 'adm', '2001-01-01'), (1, 2, 'adm', '2001-01-02')");
  const call = async (who, method, path, body) => {
    const r = await worker.fetch(new Request(`https://x${path}`, { method, headers: { cookie: `ph=${await sign(env, { d: who, t: 1 })}`, "x-requested-with": "photos", "content-type": "application/json" }, body: body && JSON.stringify(body) }), env, { waitUntil() {} });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const post = (who, path, body = {}) => call(who, "POST", path, body);
  return {
    raw, env, call, post,
    inAlbum: (id = 1) => raw.prepare("SELECT photo_id FROM album_photos WHERE album_id = ? ORDER BY photo_id").all(id).map((r) => r.photo_id),
    albums: async () => (await call("ann", "GET", "/api/collections")).body.albums.map((a) => a.name).sort(),
    log: (where = "1") => raw.prepare(`SELECT entity, field, old_value AS old, new_value AS new, device_id AS who, status FROM edits WHERE ${where} ORDER BY id`).all().map((e) => ({ ...e })),
    lastEdit: () => raw.prepare("SELECT MAX(id) AS id FROM edits").get().id,
  };
}

test("making, renaming, filling and deleting an album are all in the edit log, with who did it", async () => {
  const { post, log, call, inAlbum, albums } = site();
  const made = (await post("ann", "/api/albums", { name: "Farm" })).body;
  assert.equal((await post("ann", `/api/albums/${made.id}/photos`, { add: [3, 4] })).status, 200);
  assert.equal((await post("ann", `/api/albums/${made.id}/photos`, { remove: [4] })).status, 200);
  assert.equal((await post("ann", `/api/albums/${made.id}`, { name: "The farm" })).status, 200);
  assert.deepEqual([inAlbum(made.id), await albums()], [[3], ["The farm", "Trip"]]);
  assert.equal((await post("ann", `/api/albums/${made.id}/delete`)).status, 200);
  const e = (entity, field, old, next) => ({ entity, field, old: JSON.stringify(old), new: JSON.stringify(next), who: "ann", status: "accepted" });
  assert.deepEqual(log(), [e("album", "created", null, "Farm"), e("album_photo", "in", false, true), e("album_photo", "in", false, true), e("album_photo", "in", true, false), e("album", "name", "Farm", "The farm"), e("album", "deleted", false, true)]);
  assert.deepEqual(await albums(), ["Trip"]);
  // The admin's Edit log and a photo's History can say which album, and which photo.
  const rows = (await call("adm", "GET", "/api/admin/edits")).body;
  assert.ok(rows.every((r) => r.album_name === "The farm"));
  assert.deepEqual(rows.filter((r) => r.entity === "album_photo").map((r) => [r.photo_id, r.thumb_key]), [[4, "t/thumb4"], [4, "t/thumb4"], [3, "t/thumb3"]]);
  const history = (await call("ann", "GET", "/api/photos/4/history")).body.history;
  assert.deepEqual(history.map((h) => [h.field, h.album_name, h.new_value]), [["album", "The farm", "false"], ["album", "The farm", "true"]]);
});

test("nothing is logged when nothing changes, and a photo in the trash is left alone", async () => {
  const { raw, post, log, inAlbum } = site();
  raw.exec("UPDATE photos SET deleted_at = datetime('now') WHERE id IN (2, 4)");
  await post("ann", "/api/albums/1/photos", { add: [1, 4, 99], remove: [2, 3] });
  await post("ann", "/api/albums/1", { name: " Trip " });
  assert.deepEqual([inAlbum(), log()], [[1, 2], []]);
});

test("an untrusted browser's album changes wait for review, and go with the rest of its edits", async () => {
  const { post, log, inAlbum, albums } = site();
  const made = (await post("b0b", "/api/albums", { name: "Joe's" })).body;
  await post("b0b", "/api/albums/1", { name: "Renamed" });
  await post("b0b", "/api/albums/1/photos", { add: [3], remove: [1] });
  assert.ok(log().every((e) => e.who === "b0b" && e.status === "provisional"));
  assert.deepEqual([inAlbum(), await albums()], [[2, 3], ["Joe's", "Renamed"]]);
  const r = await post("adm", "/api/admin/devices/b0b", { action: "revert" });
  assert.deepEqual([r.status, r.body.remaining], [200, 0]);
  assert.deepEqual([inAlbum(), await albums()], [[1, 2], ["Trip"]]);
  assert.equal((await post("ann", `/api/albums/${made.id}`, { name: "X" })).status, 404, "an album that was taken back is gone");
});

test("accepting keeps them; one alone can be accepted or reverted", async () => {
  const { raw, post, log, inAlbum, lastEdit, albums } = site();
  await post("b0b", "/api/albums/1/photos", { add: [3] });
  await post("adm", `/api/admin/edits/${lastEdit()}/accept`);
  assert.deepEqual([log()[0].status, inAlbum()], ["accepted", [1, 2, 3]]);
  await post("ann", "/api/albums/1/photos", { remove: [1] });
  await post("adm", `/api/admin/edits/${lastEdit()}/revert`);
  assert.deepEqual(inAlbum(), [1, 2, 3]);
  assert.equal(raw.prepare("SELECT added_at FROM album_photos WHERE photo_id = 1").get().added_at, "2001-01-01", "back where it was, not as the newest");
  await post("b0b", "/api/albums/1", { name: "Renamed" });
  await post("adm", "/api/admin/devices/b0b", { action: "accept" });
  assert.deepEqual([log("status = 'provisional'"), await albums()], [[], ["Renamed"]]);
});

test("a trusted browser deletes an album; an untrusted one asks, and an admin decides", async () => {
  const { post, log, lastEdit, albums, call, inAlbum } = site();
  assert.deepEqual((await post("b0b", "/api/albums/1/delete")).body, { ok: true, flagged: true, edits: [1] });
  assert.equal((await post("b0b", "/api/albums/1/delete")).status, 200);
  assert.deepEqual([await albums(), log().length], [["Trip"], 1], "asked once");
  await post("adm", `/api/admin/edits/${lastEdit()}/accept`);
  assert.deepEqual(await albums(), []);
  // Gone everywhere a member would meet it, with its photos as they were.
  assert.deepEqual((await call("ann", "GET", "/api/photos?album=1")).body.photos, []);
  assert.deepEqual((await call("ann", "GET", "/api/photos/1")).body.albums, []);
  for (const path of ["/api/albums/1/about", "/api/print/album/1"]) assert.equal((await call("ann", "GET", path)).status, 404, path);
  for (const path of ["/api/albums/1", "/api/albums/1/photos", "/api/albums/1/delete"]) assert.equal((await post("ann", path, { name: "X", add: [3] })).status, 404, path);
  // Revert brings it back whole.
  await post("adm", `/api/admin/edits/${lastEdit()}/revert`);
  assert.deepEqual([await albums(), inAlbum()], [["Trip"], [1, 2]]);
  assert.equal((await call("ann", "GET", "/api/photos?album=1")).body.photos.length, 2);
  assert.deepEqual((await post("ann", "/api/albums/1/delete")).body.flagged, false);
  assert.deepEqual(await albums(), []);
});

test("Undo takes back this browser's own album changes, unless someone changed the same thing since", async () => {
  const { post, inAlbum, call } = site();
  const out = (await post("ann", "/api/albums/1/photos", { remove: [1, 2] })).body;
  assert.equal(out.edits.length, 2);
  assert.ok((await call("ann", "GET", "/api/edits/mine")).body.edits.every((e) => e.undo === 1 && e.album_name === "Trip" && e.photo_id));
  assert.equal((await post("b0b", "/api/edits/undo", { ids: out.edits })).status, 403);
  assert.equal((await post("ann", "/api/edits/undo", { ids: out.edits })).status, 200);
  assert.deepEqual(inAlbum(), [1, 2]);
  const add = (await post("ann", "/api/albums/1/photos", { add: [3] })).body;
  await post("up", "/api/albums/1/photos", { remove: [3] });
  await post("up", "/api/albums/1/photos", { add: [3] });
  assert.equal((await post("ann", "/api/edits/undo", { ids: add.edits })).status, 409);
});

test("album changes count towards the same limit as other edits", async () => {
  const { raw, post, inAlbum, albums } = site();
  raw.exec("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, status) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 999) SELECT 'photo', 1, 'caption', '\"\"', '\"x\"', 'ann', 'accepted' FROM n");
  assert.equal((await post("ann", "/api/albums/1/photos", { add: [3, 4] })).status, 429);
  assert.equal((await post("ann", "/api/albums", { name: "Many", photos: [3] })).status, 429);
  assert.deepEqual([inAlbum(), await albums()], [[1, 2], ["Trip"]]);
  assert.equal((await post("ann", "/api/albums/1", { name: "One more" })).status, 200);
  assert.equal((await post("ann", "/api/albums/1", { name: "And another" })).status, 429);
  assert.equal((await post("ann", "/api/albums/1/delete")).status, 429);
});

test("the cover is one of the album's photos, and comes back with it", async () => {
  const { post, call } = site(), cover = async () => (await call("ann", "GET", "/api/collections")).body.albums[0].cover;
  assert.equal((await post("ann", "/api/albums/1", { cover: 4 })).status, 400, "not in the album");
  await post("ann", "/api/albums/1", { cover: 1 });
  assert.equal(await cover(), "thumb1");
  const out = (await post("ann", "/api/albums/1/photos", { remove: [1] })).body;
  assert.equal(await cover(), "thumb2");
  await post("ann", "/api/edits/undo", { ids: out.edits });
  assert.equal(await cover(), "thumb1");
});

test("deleting a photo forever takes its album entries out of the log too", async () => {
  const { raw, post, log } = site();
  await post("ann", "/api/albums/1/photos", { add: [3, 4] });
  raw.exec("UPDATE photos SET deleted_at = datetime('now') WHERE id = 3");
  assert.equal((await post("adm", "/api/admin/photos/3/purge", { confirm: true })).status, 200);
  assert.equal(log("entity = 'album_photo'").length, 1);
});
