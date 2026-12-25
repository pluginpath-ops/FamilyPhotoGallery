// After the family password changes: browsers an admin approved carry on, the others need the new one (or nobody does, by the setting).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { testDb } from "./d1.mjs";
import worker from "../src/index.js";
import { sign, forgetSetting, forgetDevice, forgetPasswordSeen } from "../src/auth.js";

const MIGRATIONS = new URL("../migrations/", import.meta.url), FILE = readdirSync(MIGRATIONS).find((f) => f.endsWith("_password_change.sql")); // whatever its number
const DEVICES = { ada: "'trusted', 1, 1, datetime('now')", fed: "'trusted', 0, 0, datetime('now')", bad: "'untrusted', 0, 0, NULL", cab: "'trusted', 0, 0, NULL", dab: "'viewonly', 0, 0, NULL", bed: "'blocked', 0, 0, NULL" };
function site(settings = {}) {
  const db = testDb(), raw = db.raw;
  const env = { DB: db, SESSION_SECRET: "s", ADMIN_PASSWORD: "a", FAMILY_PASSWORD: "f", BUCKET: { get: async () => null, head: async () => null } };
  for (const [id, v] of Object.entries(DEVICES)) raw.exec(`INSERT INTO devices (id, name, status, can_upload, is_admin, approved_at) VALUES ('${id}', '${id}', ${v})`);
  for (const [k, v] of Object.entries(settings)) raw.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
  const later = () => { forgetPasswordSeen(); forgetSetting("password_change"); forgetSetting("view_mode"); for (const id of Object.keys(DEVICES)) forgetDevice(id); }; // the caches ran out
  later();
  const call = async (who, method, path, body) => {
    const cookie = who.includes("=") ? who : `ph=${await sign(env, { d: who, t: 1 })}`;
    const r = await worker.fetch(new Request(`https://x${path}`, { method, headers: { cookie, "x-requested-with": "photos", "content-type": "application/json" }, body: body && JSON.stringify(body) }), env, { waitUntil() {} });
    return { status: r.status, body: await r.json().catch(() => null), cookie: r.headers.get("set-cookie")?.split(";")[0] };
  };
  const may = async (...who) => { const out = {}; for (const w of who) out[w] = (await call(w, "GET", "/api/collections")).status; return out; };
  return { raw, env, call, may, later, change: (p) => { env.FAMILY_PASSWORD = p; later(); } };
}

test("a new family password: approved browsers carry on, the others sign in again as the same browser", async () => {
  const { raw, call, may, change } = site();
  assert.deepEqual(await may("ada", "fed", "bad", "cab", "dab"), { ada: 200, fed: 200, bad: 200, cab: 200, dab: 200 }, "nothing has changed yet");
  change("g");
  assert.deepEqual(await may("ada", "fed", "bad", "cab", "dab"), { ada: 200, fed: 200, bad: 401, cab: 401, dab: 200 });
  const refused = await call("cab", "GET", "/api/collections");
  assert.equal(refused.body.error, "The family password has changed. Sign in with the new one.");
  assert.equal((await call("cab", "GET", "/img/d/0123456789abcdef0123456789abcdef.jpg")).status, 401, "pictures too");
  assert.equal((await call("fed", "GET", "/img/d/0123456789abcdef0123456789abcdef.jpg")).status, 404);
  assert.equal((await call("cab", "POST", "/api/login", { password: "f" })).status, 401);
  const back = await call("cab", "POST", "/api/login", { password: "g" });
  assert.equal(back.status, 200);
  assert.equal((await call(back.cookie, "GET", "/api/collections")).status, 200);
  assert.equal((await call(back.cookie, "GET", "/img/d/0123456789abcdef0123456789abcdef.jpg")).status, 404);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM devices").get().n, Object.keys(DEVICES).length, "no second browser was made");
});

test("the first look only takes note: a site that updates signs nobody out", async () => {
  const { raw, may, later } = site();
  await may("cab");
  assert.equal(JSON.parse(raw.prepare("SELECT value FROM private_settings WHERE key = 'family_password_seen'").get().value).at, 0);
  later();
  assert.deepEqual(await may("bad", "cab"), { bad: 200, cab: 200 });
});

test("an old copy of the Worker, still running just after the change, doesn't change it back", async () => {
  const { raw, call, may, change } = site();
  await may("cab");
  change("g");
  const back = await call("cab", "POST", "/api/login", { password: "g" }), at = () => JSON.parse(raw.prepare("SELECT value FROM private_settings").get().value).at, first = at();
  change("f");
  await may("ada");
  change("g");
  assert.deepEqual([at(), (await call(back.cookie, "GET", "/api/collections")).status], [first, 200]);
});

test("set to None, everyone signed in stays signed in", async () => {
  const { may, change } = site({ password_change: "none" });
  await may("cab");
  change("g");
  assert.deepEqual(await may("bad", "cab"), { bad: 200, cab: 200 });
});

test("on a public site a browser that needs the new password can still look", async () => {
  const { call, may, change } = site({ view_mode: "public" });
  await may("cab");
  change("g");
  assert.equal((await call("cab", "GET", "/api/collections")).status, 200);
  assert.equal((await call("cab", "POST", "/api/albums", { name: "X" })).status, 403);
});

test("what an admin does counts as approval, and Untrust and Block take it back", async () => {
  const { raw, call, may, change, later } = site({ request_access: "on" });
  const approved = (id) => !!raw.prepare("SELECT approved_at FROM devices WHERE id = ?").get(id).approved_at;
  const act = (id, action) => call("ada", "POST", `/api/admin/devices/${id}`, { action });
  for (const action of ["trust", "allow_upload", "make_admin", "approve"]) {
    raw.exec("UPDATE devices SET approved_at = NULL, status = 'untrusted' WHERE id = 'bad'");
    assert.equal((await act("bad", action)).status, 200, action);
    assert.equal(approved("bad"), true, action);
    for (const back of ["untrust", "block", "unapprove"]) {
      raw.exec("UPDATE devices SET approved_at = 'x' WHERE id = 'bad'");
      assert.equal((await act("bad", back)).status, 200, back);
      assert.equal(approved("bad"), false, back);
    }
    await act("bad", "unblock");
    assert.equal(approved("bad"), false, "unblocking isn't approval");
  }
  // Someone let in by request never knew a password.
  const asked = await call("x=y", "POST", "/api/access/request", { name: "Zed" });
  const id = raw.prepare("SELECT id FROM devices WHERE status = 'requested'").get().id;
  await call("ada", "POST", `/api/admin/access/${id}`, { action: "approve", level: "member" });
  const inside = (await call(asked.cookie, "GET", "/api/access/status")).cookie;
  await may("cab");
  change("g");
  later();
  assert.equal((await call(inside, "GET", "/api/collections")).status, 200);
});

test("a browser that needs the new password can ask for access instead", async () => {
  const { raw, call, may, change } = site({ request_access: "on" });
  await may("cab");
  change("g");
  assert.equal((await call("cab", "GET", "/api/access/status")).body.status, "none", "not 'approved', or its page would go round in circles");
  assert.equal((await call("cab", "POST", "/api/access/request", { name: "Cab" })).body.status, "requested");
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM devices WHERE status = 'requested'").get().n, 1);
});

test("the admin sees how many browsers it is about, and nothing the server keeps for itself", async () => {
  const { call, may, change } = site();
  await may("cab");
  const s = (await call("ada", "GET", "/api/admin/settings")).body;
  assert.deepEqual([s.password_change, s.unapproved], ["unapproved", 2]);
  assert.ok(!/family_password_seen|"mark"/.test(JSON.stringify(s)));
  assert.equal((await call("ada", "POST", "/api/admin/settings", { password_change: "all" })).status, 400);
  assert.equal((await call("ada", "POST", "/api/admin/settings", { password_change: "none" })).status, 200);
  change("g");
  assert.deepEqual(await may("cab"), { cab: 200 });
  const { devices } = (await call("ada", "GET", "/api/admin/devices")).body;
  assert.deepEqual(devices.filter((d) => d.approved).map((d) => d.id).sort(), ["ada", "fed"]);
});

test("the update counts as approved what it can tell an admin allowed", () => {
  const { raw } = testDb({ before: FILE });
  raw.exec(`INSERT INTO devices (id, status, can_upload, is_admin, note) VALUES ('a', 'trusted', 1, 1, NULL), ('b', 'trusted', 1, 0, NULL), ('c', 'viewonly', 0, 0, NULL), ('d', 'trusted', 0, 0, 'Hi'), ('e', 'trusted', 0, 0, NULL), ('f', 'blocked', 1, 0, NULL), ('g', 'trusted', -1, 0, NULL)`);
  raw.exec(readFileSync(new URL(FILE, MIGRATIONS), "utf8"));
  assert.deepEqual(raw.prepare("SELECT id FROM devices WHERE approved_at IS NOT NULL ORDER BY id").all().map((r) => r.id), ["a", "b", "c", "d"]);
});
