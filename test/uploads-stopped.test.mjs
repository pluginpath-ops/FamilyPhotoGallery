// "Stop uploads" on a browser is an explicit decision: it holds even when the site lets everyone signed in upload, and during warm-up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { loadDevice, requireUploader } from "../src/auth.js";
import * as admin from "../src/admin.js";
import { HttpError } from "../src/util.js";

const setup = (settings = {}) => {
  const env = { DB: testDb(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32) };
  const run = (sql, ...b) => env.DB.raw.prepare(sql).run(...b);
  run("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('adm', 'Admin', 'trusted', 1, 1)");
  run("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('pat', 'Pat', 'trusted', 1, 0)");
  run("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('sam', 'Sam', 'untrusted', 0, 0)");
  for (const [k, v] of Object.entries(settings)) run("INSERT INTO settings (key, value) VALUES (?, ?)", k, v);
  return env;
};
const post = (b) => new Request("https://x/api/admin/devices/x", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json" } });
const act = async (env, id, action) => admin.deviceAction(post({ action }), env, await loadDevice(env, "adm"), id);
const canUpload = async (env, id) => { try { requireUploader(await loadDevice(env, id)); return true; } catch (e) { assert.ok(e instanceof HttpError); return false; } };
const listed = async (env) => Object.fromEntries((await (await admin.listDevices(env, await loadDevice(env, "adm"))).json()).devices.map((d) => [d.id, d]));

test("Stop uploads wins over 'Everyone signed in' and warm-up; Allow uploads brings it back", async () => {
  for (const settings of [{}, { upload_mode: "everyone" }, { warmup: "on" }, { upload_mode: "everyone", warmup: "on" }]) {
    const env = setup(settings);
    assert.equal(await canUpload(env, "pat"), true, JSON.stringify(settings));
    await act(env, "pat", "deny_upload");
    assert.equal(await canUpload(env, "pat"), false, `stopped: ${JSON.stringify(settings)}`);
    const d = await loadDevice(env, "pat");
    assert.equal(d.can_upload, 0, "never a truthy -1 for the code that checks can_upload");
    assert.equal(d.uploads_stopped, 1);
    await act(env, "pat", "allow_upload");
    assert.equal(await canUpload(env, "pat"), true, `allowed again: ${JSON.stringify(settings)}`);
  }
});

test("stopping an untrusted browser in 'Everyone signed in' mode stops it; others in that mode still upload", async () => {
  const env = setup({ upload_mode: "everyone" });
  assert.equal(await canUpload(env, "sam"), true);
  await act(env, "sam", "deny_upload");
  assert.equal(await canUpload(env, "sam"), false);
  assert.equal(await canUpload(env, "pat"), true);
});

test("the device list shows what a browser can really do, and which are stopped", async () => {
  const env = setup({ upload_mode: "everyone" });
  let l = await listed(env);
  assert.deepEqual([l.sam.can_upload, l.sam.uploads_stopped], [1, 0], "Sam uploads because everyone may: the button offers Stop");
  await act(env, "sam", "deny_upload");
  l = await listed(env);
  assert.deepEqual([l.sam.can_upload, l.sam.uploads_stopped, l.pat.can_upload], [0, 1, 1]);
  env.DB.raw.prepare("DELETE FROM settings WHERE key = 'upload_mode'").run();
  await act(env, "sam", "allow_upload");
  l = await listed(env);
  assert.deepEqual([l.sam.can_upload, l.sam.uploads_stopped], [1, 0]);
});

test("a stopped browser is refused by the upload and file routes", async () => {
  const env = setup({ upload_mode: "everyone" });
  await act(env, "sam", "deny_upload");
  assert.equal(await canUpload(env, "sam"), false);
  const { uploadBlob } = await import("../src/photos.js");
  const req = new Request("https://x/api/upload/orig/" + "a".repeat(64), { method: "PUT", body: "x" });
  await assert.rejects(uploadBlob(req, { ...env, PHOTOS: {} }, await loadDevice(env, "sam"), "orig", "a".repeat(64)), (e) => e.status === 403);
});
