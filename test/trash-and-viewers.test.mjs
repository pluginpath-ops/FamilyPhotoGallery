// What an answer about a photo says to whom: a photo in the trash is for those who can restore it, and who flagged a photo (or
// that a detail awaits a check) is for members, not for a view-only visitor.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { sign, forgetDevice, forgetLinks, forgetSetting } from "../src/auth.js";
import worker from "../src/index.js";

const BROWSERS = {
  untrusted: ["untrusted", 0, 0], trusted: ["trusted", 0, 0], untrustedUploader: ["untrusted", 1, 0], trustedUploader: ["trusted", 1, 0], admin: ["trusted", 1, 1],
};

/** Photo 1 is in the library, 2 is in the trash, 3 was flagged by "Pat" and has a detail waiting for a check. */
function site() {
  for (const k of ["warmup", "upload_mode", "view_mode"]) forgetSetting(k);
  forgetLinks();
  const env = { DB: testDb(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), BUCKET: { head: async () => ({ size: 1 }), delete: async () => {} } };
  const db = env.DB.raw;
  for (const [id, [status, up, admin]] of Object.entries(BROWSERS)) { forgetDevice(id); db.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)").run(id, id, status, up, admin); }
  db.prepare("INSERT INTO share_links (id, token, device_id, author_name) VALUES (1, 'made-up', 'admin', 'admin')").run();
  for (const n of [1, 2, 3]) {
    db.prepare("INSERT INTO photos (id, sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, caption, date_text, date_from, date_to) VALUES (?, ?, ?, ?, ?, 1, 1, 1, 1, 1, ?, '1950', '1950-01-01', '1950-12-31')")
      .run(n, String(n).repeat(64), `o/${String(n).repeat(64)}.jpg`, `d/${String(n).repeat(20)}.jpg`, `t/${String(n).repeat(20)}.jpg`, `Caption ${n}`);
  }
  db.prepare("UPDATE photos SET deleted_at = '2026-01-01' WHERE id = 2").run();
  db.prepare(`UPDATE photos SET delete_flagged_by = 'Pat', provisional_json = '{"caption":"Pat"}' WHERE id = 3`).run();
  const call = async (who, method, path, body) => {
    const cookie = `ph=${await sign(env, who === "viewer" ? { v: 1, t: 1 } : { d: who, t: 1 })}`;
    const res = await worker.fetch(new Request(`https://x${path}`, { method, headers: { cookie, "x-requested-with": "photos", "content-type": "application/json" }, body: body && JSON.stringify(body) }), env, { waitUntil() {} });
    return { status: res.status, body: await res.json(), etag: res.headers.get("etag") };
  };
  return { db, call };
}

test("editing a photo in the trash is for those who can restore it", async () => {
  for (const who of ["untrusted", "trusted", "untrustedUploader"]) for (const change of [{}, { caption: { value: "New" } }, { deleted: { value: true } }]) {
    const { db, call } = site(), what = `${who} ${JSON.stringify(change)}`;
    const r = await call(who, "POST", "/api/photos/2/edit", change);
    assert.equal(r.status, 404, what);
    assert.deepEqual(Object.keys(r.body), ["error"], what);
    assert.equal(db.prepare("SELECT caption FROM photos WHERE id = 2").get().caption, "Caption 2", what);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM edits").get().n, 0, what);
  }
  for (const who of ["trustedUploader", "admin"]) {
    const r = await site().call(who, "POST", "/api/photos/2/edit", { caption: { value: "New" } });
    assert.equal(r.status, 200, who);
    assert.equal(r.body.photo.caption, "New", who);
  }
});

test("editing several photos leaves out the ones in the trash, for those who can't open them there", async () => {
  const captions = (db) => db.prepare("SELECT caption FROM photos ORDER BY id").all().map((r) => r.caption);
  const change = { ids: [1, 2, 3], changes: { caption: { value: "New" }, people: { add: [{ name: "Made Up" }] } } };
  for (const who of ["untrusted", "trusted", "untrustedUploader"]) {
    const { db, call } = site(), r = await call(who, "POST", "/api/edit", change);
    assert.deepEqual([r.status, r.body.edits], [200, 4], who);
    assert.deepEqual(captions(db), ["New", "Caption 2", "New"], who);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM edits WHERE entity = 'photo' AND entity_id = 2").get().n, 0, who);
  }
  for (const who of ["trustedUploader", "admin"]) {
    const { db, call } = site();
    await call(who, "POST", "/api/edit", change);
    assert.deepEqual(captions(db), ["New", "New", "New"], who);
  }
  // Nobody is added to People for a change that was made nowhere.
  const { db, call } = site();
  assert.equal((await call("trusted", "POST", "/api/edit", { ...change, ids: [2] })).body.edits, 0);
  assert.equal((await call("trusted", "POST", "/api/photos/2/edit", change.changes)).status, 404);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM people WHERE name = 'Made Up'").get().n, 0);
});

test("deleting several photos, and taking it back, works for a browser that can't open the trash", async () => {
  const { db, call } = site(), gone = () => db.prepare("SELECT id FROM photos WHERE deleted_at IS NOT NULL ORDER BY id").all().map((r) => r.id);
  assert.equal((await call("trusted", "POST", "/api/edit", { ids: [1, 3], changes: { deleted: { value: true } } })).body.edits, 1, "3 is flagged already");
  assert.deepEqual(gone(), [1, 2]);
  const edits = db.prepare("SELECT id FROM edits WHERE field = 'deleted'").all().map((r) => r.id);
  assert.equal((await call("trusted", "POST", "/api/edits/undo", { ids: edits })).status, 200);
  assert.deepEqual(gone(), [2]);
});

test("the browser that deletes a photo still gets its answer", async () => {
  const { db, call } = site();
  const r = await call("trusted", "POST", "/api/photos/1/edit", { deleted: { value: true } });
  assert.equal(r.status, 200);
  assert.ok(r.body.photo.deleted_at && r.body.mine.deleted, "with what the grid and Undo need");
  assert.ok(db.prepare("SELECT deleted_at FROM photos WHERE id = 1").get().deleted_at);
});

test("a view-only visitor isn't told who flagged a photo, or that a detail awaits a check", async () => {
  const { call } = site(), flagsOf = (rows, id) => rows.find((r) => r[0] === id)[7];
  const photo = (await call("viewer", "GET", "/api/photos/3")).body, list = await call("viewer", "GET", "/api/photos");
  assert.equal(photo.caption, "Caption 3");
  assert.ok(!JSON.stringify([photo, list.body]).includes("Pat"));
  for (const [where, rows] of Object.entries({ list: list.body.photos, nearby: photo.nearby, taken: photo.taken, changes: (await call("viewer", "GET", "/api/changes?since=-1")).body.photos }))
    assert.equal(flagsOf(rows, 3) & 3, 0, where);
  assert.equal((await call("viewer", "GET", "/api/photos?provisional=1")).body.photos.length, list.body.photos.length, "nor by filtering for it");

  const member = await call("untrusted", "GET", "/api/photos/3"), theirs = await call("untrusted", "GET", "/api/photos");
  assert.equal(member.body.delete_flagged_by, "Pat", "members still see it");
  assert.equal(flagsOf(theirs.body.photos, 3) & 3, 3);
  assert.notEqual(theirs.etag, list.etag, "a browser that signs in later doesn't keep the visitor's list");
});
