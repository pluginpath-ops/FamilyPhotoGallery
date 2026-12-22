// Export all metadata is on the Manage page, so anyone who can upload may fetch the full export (GET /api/export), file
// names included and output unchanged; members and view-only visitors still get a 403. Through the Worker's real router.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { sign, forgetSetting } from "../src/auth.js";
import worker from "../src/index.js";

const DEVICES = {
  untrusted: [0, "untrusted"], trusted: [0, "trusted"], untrustedUploader: [1, "untrusted"], trustedUploader: [1, "trusted"],
};

async function get(role, path = "/api/export") {
  for (const k of ["warmup", "upload_mode", "view_mode"]) forgetSetting(k); // settings are cached per process
  const env = { DB: testDb(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), BUCKET: {} };
  const db = env.DB.raw;
  db.prepare("INSERT INTO devices (id, name, status, can_upload) VALUES ('maker', 'maker', 'trusted', 1)").run();
  db.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_by, original_filename) VALUES (?, 'o/1', 'd/1', 't/1', 10, 10, 1, 1, 1, 'maker', 'IMG_0001.CR2')").run("1".repeat(64));
  db.prepare("UPDATE photos SET uploaded_at = '2026-01-02 03:04:05', updated_at = '2026-01-02 03:04:05'").run(); // each call has its own database: made a second apart, the two exports would differ
  db.prepare("INSERT INTO share_links (token, device_id, author_name) VALUES ('tok', 'maker', 'maker')").run();
  let cookie;
  if (role === "viewer") cookie = await sign(env, { v: 1, t: 1 });
  else {
    const [upload, status] = role === "admin" ? [1, "trusted"] : DEVICES[role];
    db.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)").run(role, role, status, upload, role === "admin" ? 1 : 0);
    cookie = await sign(env, { d: role, t: 1 });
  }
  const res = await worker.fetch(new Request(`https://x${path}`, { headers: { cookie: `ph=${cookie}`, "x-requested-with": "photos" } }), env, { waitUntil() {}, passThroughOnException() {} });
  return { status: res.status, text: await res.text() };
}

test("the full export is open to uploaders (trusted or not) and the admin, and still refused to members and viewers", async () => {
  for (const role of ["admin", "trustedUploader", "untrustedUploader"]) assert.equal((await get(role)).status, 200, role);
  for (const role of ["trusted", "untrusted", "viewer"]) {
    const r = await get(role);
    assert.equal(r.status, 403, role);
    assert.ok(!r.text.includes("IMG_0001"), `${role} saw a file name`);
  }
});

test("an uploader's export is the admin's export, original file names included", async () => {
  const admin = await get("admin"), up = await get("trustedUploader");
  assert.equal(up.text, admin.text);
  assert.equal(JSON.parse(up.text)[0].original_filename, "IMG_0001.CR2");
});
