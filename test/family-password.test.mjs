// The family password set in Admin: how it is kept, when it applies, and the way back in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import worker from "../src/index.js";
import { sign, forgetSetting, forgetDevice, forgetPasswordSeen } from "../src/auth.js";

const NEW = "Blue Kayak 1984";
function site() {
  const db = testDb(), raw = db.raw;
  const env = { DB: db, SESSION_SECRET: "s", ADMIN_PASSWORD: "a", FAMILY_PASSWORD: "f" };
  raw.exec("INSERT INTO devices (id, name, status, can_upload, is_admin, approved_at) VALUES ('ada', 'Ada', 'trusted', 1, 1, 'x'), ('fed', 'Fed', 'trusted', 0, 0, 'x'), ('cab', 'Cab', 'trusted', 0, 0, NULL)");
  const later = () => { forgetPasswordSeen(); forgetSetting("password_change"); for (const id of ["ada", "fed", "cab"]) forgetDevice(id); };
  later();
  const call = async (who, method, path, body) => {
    const cookie = who && `ph=${await sign(env, { d: who, t: 1 })}`;
    const r = await worker.fetch(new Request(`https://x${path}`, { method, headers: { ...(cookie ? { cookie } : {}), "x-requested-with": "photos", "content-type": "application/json" }, body: body && JSON.stringify(body) }), env, { waitUntil() {} });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const signIn = async (password, who = null) => { const { status } = await call(who, "POST", "/api/login", { password }); raw.exec("DELETE FROM login_attempts"); return status; };
  const set = async (password, who = "ada") => { const r = await call(who, "POST", "/api/admin/family-password", { password }); raw.exec("DELETE FROM login_attempts"); return r; };
  const secret = (p) => { env.FAMILY_PASSWORD = p; later(); };
  const hourAgo = () => raw.exec("UPDATE private_settings SET value = json_set(value, '$.at', max(0, json_extract(value, '$.at') - 3600))");
  return { raw, env, call, signIn, set, secret, later, hourAgo };
}

test("the new password works and the old one doesn't; browsers not approved need it", async () => {
  const { call, signIn, set } = site();
  assert.equal(await signIn("f"), 200);
  assert.equal((await call("cab", "GET", "/api/collections")).status, 200);
  assert.equal((await set(NEW)).status, 200);
  assert.deepEqual([await signIn("f"), await signIn(NEW), await signIn(NEW.toLowerCase())], [401, 200, 401]);
  assert.deepEqual([(await call("fed", "GET", "/api/collections")).status, (await call("cab", "GET", "/api/collections")).status], [200, 401]);
  assert.equal(await signIn(NEW, "cab"), 200);
  assert.equal((await call("cab", "GET", "/api/collections")).status, 200);
});

test("typed on another phone it is still the same password", async () => {
  const { signIn, set } = site();
  await set("  Café au lait ");
  assert.deepEqual([await signIn("Cafe\u0301 au lait"), await signIn("Café au lait ")], [200, 200]);
});

test("only a salted hash is kept, and no route sends it out", async () => {
  const { raw, call, set } = site();
  await set(NEW);
  const kept = () => raw.prepare("SELECT value FROM private_settings WHERE key = 'family_password'").get().value;
  const first = JSON.parse(kept());
  assert.ok(!JSON.stringify(raw.prepare("SELECT * FROM private_settings").all()).includes("Kayak"));
  await set(NEW);
  assert.notEqual(JSON.parse(kept()).hash, first.hash, "a new salt each time");
  const s = (await call("ada", "GET", "/api/admin/settings")).body;
  assert.equal(s.family_password.by, "Ada");
  assert.ok(Math.abs(Date.now() / 1000 - s.family_password.at) < 60);
  const all = JSON.stringify(s);
  for (const secret of [JSON.parse(kept()).hash, JSON.parse(kept()).salt, "mark"]) assert.ok(!all.includes(secret), secret);
});

test("locked out: the admin password always signs in, and a new Worker secret takes over for good", async () => {
  const { signIn, set, secret, call, hourAgo } = site();
  await set(NEW);
  assert.equal(await signIn("a"), 200);
  hourAgo();
  secret("g");
  assert.deepEqual([await signIn("g"), await signIn(NEW), await signIn("f")], [200, 401, 401]);
  assert.equal((await call("ada", "GET", "/api/admin/settings")).body.family_password, null, "back to the one from the site's setup");
  hourAgo();
  secret("f");
  assert.deepEqual([await signIn("f"), await signIn(NEW)], [200, 401], "the one set in Admin doesn't come back");
});

test("another SESSION_SECRET (everyone is signed out) goes back to the Worker secret", async () => {
  const { env, signIn, set, later, hourAgo } = site();
  await set(NEW);
  hourAgo();
  env.SESSION_SECRET = "t";
  later();
  assert.deepEqual([await signIn("f"), await signIn(NEW)], [200, 401]);
});

test("what can't be a family password, and who can't set it", async () => {
  const { raw, env, set, call, signIn } = site();
  for (const bad of ["", "short", "  1234567  ", "x".repeat(201), 12345678, null]) assert.equal((await set(bad)).status, 400, String(bad));
  const both = "Admins only 1";
  env.ADMIN_PASSWORD = both;
  const same = await set(both);
  assert.deepEqual([same.status, same.body.error], [400, "Choose another password."]);
  for (const who of ["fed", "cab", null]) assert.ok([401, 403].includes((await set(NEW, who)).status), String(who));
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM private_settings WHERE key = 'family_password'").get().n, 0);
  assert.equal(await signIn("f"), 200);
  // Each try counts like one at sign-in, so this isn't a way to find the admin password.
  const tries = [];
  for (let i = 0; i < 11; i++) tries.push((await call("ada", "POST", "/api/admin/family-password", { password: `Wrong guess ${i}` })).status);
  assert.deepEqual([tries[9], tries[10]], [200, 429]);
});
