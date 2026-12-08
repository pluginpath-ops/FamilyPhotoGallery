// "Request access": a visitor without the password asks, the admin approves at a level or denies (src/access.js).
// Runs the Worker's real SQL on node:sqlite (test/d1.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { sign, readSession, requireDevice, canView, login } from "../src/auth.js";
import { HttpError } from "../src/util.js";
import * as access from "../src/access.js";
import * as admin from "../src/admin.js";
import { meInfo, siteInfo } from "../src/boot.js";

function setup(on = true) {
  const env = { DB: testDb(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), SITE_TITLE: "Test Photos" };
  env.DB.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('adm', 'Admin', 'trusted', 1, 1)").run();
  env.DB.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('fam', 'Fam', 'trusted', 0, 0)").run();
  if (on) env.DB.raw.prepare("INSERT INTO settings (key, value) VALUES ('request_access', 'on')").run();
  return env;
}
const dev = (env, id) => env.DB.raw.prepare("SELECT * FROM devices WHERE id = ?").get(id);
const post = (b, headers = {}, url = "https://x/api/access/request") => new Request(url, { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", ...headers } });
const get = (headers = {}) => new Request("https://x/api/access/status", { headers });
const cookieOf = (res) => /ph=([^;]+)/.exec(res.headers.get("set-cookie"))?.[1];
const withCookie = (c) => ({ cookie: `ph=${c}` });
const err = async (p) => { try { await p; return 200; } catch (e) { assert.ok(e instanceof HttpError, e); return e.status; } };
const ask = async (env, b = {}, headers = {}) => access.requestAccessRoute(post(b, headers), env);
const adminDev = (env) => dev(env, "adm");

test("levels map to the roles the site already has, and admin is not one of them", () => {
  assert.deepEqual([access.levelFields("view").status, access.levelFields("view").can_upload], ["viewonly", 0]);
  assert.deepEqual([access.levelFields("member").status, access.levelFields("member").can_upload], ["trusted", 0]);
  assert.deepEqual([access.levelFields("contributor").status, access.levelFields("contributor").can_upload], ["trusted", 1]);
  for (const bad of ["admin", "", undefined, "__proto__", "toString"]) assert.throws(() => access.levelFields(bad), HttpError);
});

test("off by default: the endpoint refuses and the site says so", async () => {
  const env = setup(false);
  assert.equal(await err(ask(env, { name: "Pat" })), 403);
  assert.equal((await siteInfo(env)).request_access, false);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM devices").get().n, 2);
  await admin.putSettings(post({ request_access: "on" }), env, adminDev(env));
  assert.equal((await siteInfo(env)).request_access, true);
});

test("a request makes a waiting device whose cookie grants nothing", async () => {
  const env = setup();
  const res = await ask(env, { name: "  Pat   Lee ", note: "I'm Sam's cousin" }, { "user-agent": "TestBrowser" });
  assert.equal((await res.json()).status, "requested");
  const c = cookieOf(res);
  const row = env.DB.raw.prepare("SELECT * FROM devices WHERE status = 'requested'").get();
  assert.deepEqual([row.name, row.note, row.can_upload, row.is_admin, row.ua], ["Pat Lee", "I'm Sam's cousin", 0, 0, "TestBrowser"]);
  const req = new Request("https://x/api/photos", { headers: withCookie(c) });
  assert.equal((await readSession(req, env)).r, row.id);
  assert.equal(await err(requireDevice(req, env)), 401);
  assert.equal(await canView(req, env), false);
  // on a public site it is just a read-only visitor, like anyone else
  env.DB.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('view_mode', 'public')").run();
  const { forgetSetting } = await import("../src/auth.js"); forgetSetting("view_mode");
  assert.equal((await requireDevice(req, env)).viewer, true);
  forgetSetting("view_mode");
});

test("a signed-in browser can't ask, but a stale cookie for a vanished device can", async () => {
  const env = setup();
  const signed = withCookie;
  const real = await sign(env, { d: "fam", t: 1 }), gone = await sign(env, { d: "nobody", t: 1 });
  assert.equal(await err(ask(env, {}, signed(real))), 400);
  assert.equal((await (await ask(env, {}, signed(gone))).json()).status, "requested");
});

test("asking again from the same browser updates its one request", async () => {
  const env = setup();
  const c = cookieOf(await ask(env, { name: "Pat" }));
  await ask(env, { note: "second tap" }, withCookie(c));
  await ask(env, {}, withCookie(c));
  const rows = env.DB.raw.prepare("SELECT * FROM devices WHERE status = 'requested'").all();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].name, rows[0].note], ["Pat", "second tap"]);
});

test("one address can only ask a few times an hour, and the waiting list is capped", async () => {
  const env = setup();
  const ip = { "cf-connecting-ip": "203.0.113.9" };
  for (let i = 0; i < 3; i++) await ask(env, {}, ip);
  assert.equal(await err(ask(env, {}, ip)), 429);
  await ask(env, {}, { "cf-connecting-ip": "203.0.113.10" }); // someone else is fine
  const env2 = setup();
  const ins = env2.DB.raw.prepare("INSERT INTO devices (id, status) VALUES (?, 'requested')");
  for (let i = 0; i < access.MAX_WAITING; i++) ins.run(`w${i}`);
  assert.equal(await err(ask(env2, {}, { "cf-connecting-ip": "198.51.100.1" })), 429);
  // the login rate-limit table is shared: asking doesn't count as a wrong password
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE ip NOT LIKE 'req:%'").get().n, 0);
});

test("the waiting browser learns its answer; nobody else's", async () => {
  const env = setup();
  const res = await ask(env, { name: "Pat" });
  const c = cookieOf(res), id = env.DB.raw.prepare("SELECT id FROM devices WHERE status = 'requested'").get().id;
  assert.deepEqual(await (await access.accessStatus(get(withCookie(c)), env)).json(), { status: "requested" });
  assert.deepEqual(await (await access.accessStatus(get(), env)).json(), { status: "none" });
  const list = await (await access.listAccess(env, adminDev(env))).json();
  assert.equal(list.requests.length, 1);
  await access.decideAccess(post({ action: "approve", level: "contributor" }), env, adminDev(env), id);
  const done = await access.accessStatus(get(withCookie(c)), env);
  assert.equal((await done.json()).status, "approved");
  const d = cookieOf(done);
  const device = await requireDevice(new Request("https://x/api/photos", { headers: withCookie(d) }), env);
  assert.deepEqual([device.id, device.status, !!device.can_upload, !!device.is_admin, !!device.viewer], [id, "trusted", true, false, false]);
});

test("each level gives exactly its powers", async () => {
  const env = setup();
  const ids = {};
  for (const level of ["view", "member", "contributor"]) {
    const c = cookieOf(await ask(env, { name: level }, { "cf-connecting-ip": level }));
    const id = env.DB.raw.prepare("SELECT id FROM devices WHERE name = ?").get(level).id;
    ids[level] = id;
    await access.decideAccess(post({ action: "approve", level }), env, adminDev(env), id);
    const d = cookieOf(await access.accessStatus(get(withCookie(c)), env));
    const device = await requireDevice(new Request("https://x/api/x", { headers: withCookie(d) }), env);
    if (level === "view") {
      assert.equal(device.viewer, true); assert.equal(device.can_upload, 0);
      assert.equal((await meInfo(env, device)).viewer, true);
      assert.equal(await canView(new Request("https://x/", { headers: withCookie(d) }), env), true);
    } else assert.deepEqual([device.viewer, !!device.can_upload], [undefined, level === "contributor"]);
  }
  await ask(env, { name: "Wants admin" }, { "cf-connecting-ip": "z" });
  const sneaky = env.DB.raw.prepare("SELECT id FROM devices WHERE name = 'Wants admin'").get().id;
  assert.equal(await err(access.decideAccess(post({ action: "approve", level: "admin" }), env, adminDev(env), sneaky)), 400);
  assert.deepEqual([dev(env, sneaky).status, dev(env, sneaky).is_admin], ["requested", 0]);
  assert.equal(await err(access.decideAccess(post({ action: "approve", level: "view" }), env, adminDev(env), ids.view)), 404); // already answered
});

test("denied stays denied; remove clears it", async () => {
  const env = setup();
  const c = cookieOf(await ask(env, { name: "Pat" }));
  const id = env.DB.raw.prepare("SELECT id FROM devices WHERE name = 'Pat'").get().id;
  await access.decideAccess(post({ action: "deny" }), env, adminDev(env), id);
  assert.deepEqual(await (await access.accessStatus(get(withCookie(c)), env)).json(), { status: "denied" });
  assert.deepEqual(await (await ask(env, {}, withCookie(c))).json(), { status: "denied" });
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM devices WHERE status = 'requested'").get().n, 0);
  assert.equal(await err(requireDevice(new Request("https://x/api/x", { headers: withCookie(c) }), env)), 401);
  const list = await (await access.listAccess(env, adminDev(env))).json();
  assert.deepEqual([list.requests.length, list.denied.length], [0, 1]);
  await access.decideAccess(post({ action: "approve", level: "view" }), env, adminDev(env), id); // changed their mind
  assert.equal(dev(env, id).status, "viewonly");
  const c2 = cookieOf(await ask(env, { name: "Sam" }, { "cf-connecting-ip": "other" }));
  const id2 = env.DB.raw.prepare("SELECT id FROM devices WHERE name = 'Sam'").get().id;
  assert.equal(await err(access.decideAccess(post({ action: "remove" }), env, adminDev(env), id2)), 400); // deny first
  await access.decideAccess(post({ action: "deny" }), env, adminDev(env), id2);
  await access.decideAccess(post({ action: "remove" }), env, adminDev(env), id2);
  assert.equal(dev(env, id2), undefined);
  assert.deepEqual(await (await access.accessStatus(get(withCookie(c2)), env)).json(), { status: "none" });
});

test("only an admin sees or answers requests, and never an ordinary device through the request routes", async () => {
  const env = setup();
  await ask(env, {});
  const id = env.DB.raw.prepare("SELECT id FROM devices WHERE status = 'requested'").get().id;
  assert.equal(await err(access.listAccess(env, dev(env, "fam"))), 403);
  assert.equal(await err(access.decideAccess(post({ action: "approve", level: "view" }), env, dev(env, "fam"), id)), 403);
  assert.equal(await err(access.decideAccess(post({ action: "approve", level: "view" }), env, adminDev(env), "fam")), 404); // not a request
  assert.equal((await access.waitingCount(env)), 1);
  const devices = await (await admin.listDevices(env, adminDev(env))).json();
  assert.ok(!devices.devices.some((d) => d.id === id), "waiting requests are in the backlog, not the device list");
  assert.equal((await meInfo(env, adminDev(env))).access_waiting, 1);
  assert.equal("access_waiting" in (await meInfo(env, dev(env, "fam"))), false);
});

test("the family password still works for a waiting browser, and makes it a family browser", async () => {
  const env = setup();
  const c = cookieOf(await ask(env, { name: "Pat" }));
  const id = env.DB.raw.prepare("SELECT id FROM devices WHERE name = 'Pat'").get().id;
  const res = await login(post({ password: "f" }, withCookie(c), "https://x/api/login"), env);
  assert.equal(res.status, 200);
  assert.deepEqual([dev(env, id).status, dev(env, id).can_upload, dev(env, id).is_admin], ["trusted", 0, 0]);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM devices").get().n, 3); // no leftover row
});

test("the setting only accepts on or off", async () => {
  const env = setup(false);
  assert.equal(await err(admin.putSettings(post({ request_access: "maybe" }), env, adminDev(env))), 400);
});
