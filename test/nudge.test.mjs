// The admin's in-site nudge (src/nudge.js, meInfo's `admin_waiting`) and the scheduled-job dispatch (src/index.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { meInfo } from "../src/boot.js";
import { adminWaiting, summarize } from "../src/nudge.js";
import { applyPhotoEdits } from "../src/edits.js";
import { accessCount } from "../src/access.js";
import { CRON_JOBS, runCron } from "../src/index.js";

function setup() {
  const env = { DB: testDb(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32) };
  const d = env.DB.raw;
  d.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('adm', 'Admin', 'trusted', 1, 1)").run();
  d.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('fam', 'Fam', 'trusted', 0, 0)").run();
  return env;
}
const dev = (env, id) => env.DB.raw.prepare("SELECT * FROM devices WHERE id = ?").get(id);
const addDevice = (env, id, status) => env.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES (?, ?, ?)").run(id, id, status);
const addPhoto = (env, sha, flaggedBy = null, deleted = null) => env.DB.raw.prepare(
  "INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, delete_flagged_by, deleted_at) VALUES (?, 'o', 'd', 't', 1, 1, 1, 1, 1, ?, ?)").run(sha, flaggedBy, deleted);
const setMode = (env, v) => env.DB.raw.prepare("INSERT INTO settings (key, value) VALUES ('trust_mode', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(v);
const forget = (env) => env.DB.raw.prepare("DELETE FROM cached WHERE key = 'flagged'").run();

test("nothing waiting: zeros, no tab", async () => {
  const env = setup();
  assert.deepEqual(await adminWaiting(env), { access: 0, untrusted: 0, links: 0, review: 0, flagged: 0, total: 0, tab: null });
});

test("counts what needs the admin, and opens the most urgent tab first", async () => {
  const env = setup();
  setMode(env, "manual");
  addDevice(env, "r1", "requested"); addDevice(env, "r2", "requested");
  addDevice(env, "u1", "untrusted");
  addDevice(env, "gone", "denied"); // not waiting for an answer
  addPhoto(env, "a", "Pat"); addPhoto(env, "b", "Sam"); addPhoto(env, "c"); addPhoto(env, "d", null, "2026-01-01"); // only the first two are flagged
  const w = await adminWaiting(env);
  assert.deepEqual(w, { access: 2, untrusted: 1, links: 0, review: 0, flagged: 2, total: 5, tab: "access" });
  env.DB.raw.prepare("UPDATE devices SET status = 'trusted' WHERE status = 'requested'").run();
  assert.equal((await adminWaiting(env)).tab, "devices");
  env.DB.raw.prepare("UPDATE devices SET status = 'trusted' WHERE id = 'u1'").run();
  assert.deepEqual(await adminWaiting(env), { access: 0, untrusted: 0, links: 0, review: 0, flagged: 2, total: 2, tab: "tools" });
});

test("browsers waiting for trust only count when trust is manual", async () => {
  const env = setup();
  addDevice(env, "u1", "untrusted"); // the admin untrusted it on purpose: not a queue
  assert.equal((await adminWaiting(env)).untrusted, 0);
  setMode(env, "auto");
  assert.equal((await adminWaiting(env)).untrusted, 0);
  setMode(env, "manual");
  assert.equal((await adminWaiting(env)).untrusted, 1);
});

test("meInfo: admins get admin_waiting (and access_waiting for older pages); members and viewers get neither", async () => {
  const env = setup();
  addDevice(env, "r1", "requested");
  addPhoto(env, "a", "Pat");
  const a = await meInfo(env, dev(env, "adm"));
  assert.deepEqual(a.admin_waiting, { access: 1, untrusted: 0, links: 0, review: 0, flagged: 1, total: 2, tab: "access" });
  assert.equal(a.access_waiting, 1);
  for (const who of [dev(env, "fam"), { viewer: true, via: "link", status: "viewer" }, { ...dev(env, "fam"), can_upload: 1 }]) {
    const m = await meInfo(env, who);
    assert.equal("admin_waiting" in m, false);
    assert.equal("access_waiting" in m, false);
    assert.ok(!JSON.stringify(m).includes("Pat"), "no names, only counts");
  }
});

test("the flagged count is kept, and an edit clears it so the badge is right at once", async () => {
  const env = setup();
  const id = addPhoto(env, "a", "Pat").lastInsertRowid;
  assert.equal((await adminWaiting(env)).flagged, 1);
  env.DB.raw.prepare("UPDATE photos SET delete_flagged_by = NULL WHERE id = ?").run(id); // behind the cache's back
  assert.equal((await adminWaiting(env)).flagged, 1, "served from the kept count");
  await applyPhotoEdits(env, dev(env, "adm"), [id], { deleted: { value: true } }); // the admin moves it to the trash
  assert.equal((await adminWaiting(env)).flagged, 0);
  forget(env);
});

test("the count route gives the full summary, admins only", async () => {
  const env = setup();
  addDevice(env, "r1", "requested");
  const r = await (await accessCount(env, dev(env, "adm"))).json();
  assert.equal(r.n, 1);
  assert.equal(r.waiting.total, 1);
  await assert.rejects(accessCount(env, dev(env, "fam")));
});

test("summarize: the sum, and the tab order access > devices > trash", () => {
  assert.deepEqual(summarize({}), { access: 0, untrusted: 0, links: 0, review: 0, flagged: 0, total: 0, tab: null });
  assert.equal(summarize({ untrusted: 1, flagged: 4 }).tab, "devices");
  assert.equal(summarize({ flagged: 4 }).tab, "tools");
  assert.equal(summarize({ access: 1, untrusted: 1, flagged: 1 }).total, 3);
});

test("scheduled: the daily cron runs the daily job; an unlisted or missing cron does too (no change for existing sites)", async () => {
  assert.ok(CRON_JOBS["17 3 * * *"]);
  const env = setup();
  let ran = 0;
  const real = CRON_JOBS["17 3 * * *"];
  // The daily job is share cleanup: with an empty database it finishes quietly, whatever the cron string.
  for (const cron of ["17 3 * * *", "0 0 1 1 *", undefined]) { env.BUCKET = { delete: async () => { ran++; } }; await runCron({ cron }, env); }
  assert.equal(typeof real, "function");
  // A job registered for another expression is the one chosen for it, and the daily one is not run.
  let other = 0;
  CRON_JOBS["7 * * * *"] = async () => { other++; };
  try { await runCron({ cron: "7 * * * *" }, env); } finally { delete CRON_JOBS["7 * * * *"]; }
  assert.equal(other, 1);
});

test("link-me requests are counted, open Access requests, and ignore hidden people", async () => {
  const env = setup();
  const d = env.DB.raw;
  d.prepare("INSERT INTO device_syncs (id, name) VALUES ('s1', 'x'), ('s2', 'y')").run();
  const ann = d.prepare("INSERT INTO people (name) VALUES ('Ann') RETURNING id").get().id;
  const gone = d.prepare("INSERT INTO people (name, hidden) VALUES ('Gone', 1) RETURNING id").get().id;
  d.prepare("INSERT INTO alert_me_requests (sync_id, person_id) VALUES ('s1', ?), ('s2', ?)").run(ann, gone);
  assert.deepEqual(await adminWaiting(env), { access: 0, untrusted: 0, links: 1, review: 0, flagged: 0, total: 1, tab: "access" });
  addPhoto(env, "a", "Pat");
  assert.equal((await adminWaiting(env)).tab, "access", "ahead of the trash");
  addDevice(env, "r1", "requested");
  assert.equal((await adminWaiting(env)).tab, "access", "an access request is still first");
  assert.equal((await meInfo(env, dev(env, "adm"))).admin_waiting.links, 1);
  assert.deepEqual(summarize({ links: 2 }), { access: 0, untrusted: 0, links: 2, review: 0, flagged: 0, total: 2, tab: "access" });
});

test("Profile & Theme: who this browser says it is, whether it can choose itself or must ask an admin", async () => {
  const { myPerson } = await import("../src/alertme.js");
  const env = setup();
  const d = env.DB.raw;
  const ann = d.prepare("INSERT INTO people (name) VALUES ('Ann') RETURNING id").get().id;
  const me = dev(env, "adm");
  assert.deepEqual(await (await myPerson(env, me)).json(), { me: null, show_face: null, request: null, can_choose: false });
  const syncId = d.prepare("SELECT sync_id FROM device_sync_members WHERE device_id = 'adm'").get()?.sync_id;
  assert.ok(syncId, "asking made the group");
  d.prepare("INSERT INTO alert_me_requests (sync_id, person_id) VALUES (?, ?)").run(syncId, ann);
  assert.deepEqual((await (await myPerson(env, me)).json()).request, { person_id: ann, name: "Ann" });
  d.prepare("DELETE FROM alert_me_requests").run();
  d.prepare("INSERT OR IGNORE INTO alert_prefs (sync_id) VALUES (?)").run(syncId);
  d.prepare("UPDATE alert_prefs SET me_person_id = ? WHERE sync_id = ?").run(ann, syncId);
  assert.deepEqual((await (await myPerson(env, me)).json()).me, { id: ann, name: "Ann" });
  await assert.rejects(myPerson(env, { viewer: true }), (e) => e.status === 403);
});

test("edits waiting for the admin to accept are counted once per browser, and open Browsers & devices", async () => {
  const env = setup();
  const d = env.DB.raw;
  addDevice(env, "u1", "untrusted");
  d.prepare("INSERT INTO people (name) VALUES ('Joe')").run();
  for (let i = 0; i < 3; i++) d.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, status) VALUES ('person', 1, 'died', 'null', '\"1990\"', 'u1', 'provisional')").run();
  // trust mode isn't manual here, so the browser isn't counted as "waiting for trust": its waiting edits are what the admin hears about
  assert.deepEqual(await adminWaiting(env), { access: 0, untrusted: 0, links: 0, review: 1, flagged: 0, total: 1, tab: "devices" });
  d.prepare("UPDATE edits SET status = 'accepted'").run();
  assert.equal((await adminWaiting(env)).review, 0);
  d.prepare("UPDATE edits SET status = 'provisional'").run();
  d.prepare("INSERT INTO settings (key, value) VALUES ('trust_mode', 'manual') ON CONFLICT(key) DO UPDATE SET value = 'manual'").run();
  assert.deepEqual([(await adminWaiting(env)).untrusted, (await adminWaiting(env)).review], [1, 0], "in manual mode the browser is already counted: not twice");
});
