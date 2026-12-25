// Blocking a browser: what it can't get round without clearing its cookies, and the person's other browsers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import worker from "../src/index.js";
import { sign, forgetSetting, forgetDevice, forgetPasswordSeen } from "../src/auth.js";

const TOKEN = "abcdefghijklmnopqrstuvwx", IDS = ["ada", "bad", "b0b", "c0b", "cab"];
function site() {
  const db = testDb(), raw = db.raw;
  const env = { DB: db, SESSION_SECRET: "s", ADMIN_PASSWORD: "a", FAMILY_PASSWORD: "f" };
  raw.exec(`INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('ada', 'Ada', 'trusted', 1, 1), ('bad', 'Joe', 'trusted', 0, 0), ('b0b', 'Joe', 'trusted', 1, 0), ('c0b', 'Joe', 'untrusted', 0, 0), ('cab', 'Cab', 'trusted', 0, 0);
    INSERT INTO device_syncs (id, name) VALUES ('g', 'Joe'); INSERT INTO device_sync_members (device_id, sync_id, via) VALUES ('bad', 'g', 'first'), ('b0b', 'g', 'code'), ('c0b', 'g', 'code');
    INSERT INTO settings (key, value) VALUES ('request_access', 'on') ON CONFLICT(key) DO UPDATE SET value = 'on'`);
  raw.prepare("INSERT INTO share_links (token, label, device_id) VALUES (?, 'x', 'ada')").run(TOKEN);
  forgetPasswordSeen(); forgetSetting("request_access"); forgetSetting("view_mode"); IDS.forEach(forgetDevice);
  // One browser: it keeps the cookies it is sent, like a real one.
  const browser = async (id) => {
    const jar = new Map(id ? [["ph", await sign(env, { d: id, t: 1 })]] : []);
    const go = async (method, path, body) => {
      const r = await worker.fetch(new Request(`https://x${path}`, { method, headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "), "x-requested-with": "photos", "content-type": "application/json" }, body: body && JSON.stringify(body) }), env, { waitUntil() {} });
      for (const c of r.headers.getSetCookie()) { const [, k, v] = /^([^=]+)=([^;]*)/.exec(c); /Max-Age=0\b/.test(c) ? jar.delete(k) : jar.set(k, v); }
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    return { go, jar, look: async () => (await go("GET", "/api/collections")).status };
  };
  const status = (id) => raw.prepare("SELECT status FROM devices WHERE id = ?").get(id).status;
  return { raw, env, browser, status, devices: () => raw.prepare("SELECT COUNT(*) AS n FROM devices").get().n };
}
const act = (admin, id, body) => admin.go("POST", `/api/admin/devices/${id}`, body);

for (const [when, signOutFirst] of [["signs out after it", false], ["had signed out before it", true]]) {
  test(`a blocked browser that ${when} can't come back in with the password, a request or a link`, async () => {
    const { browser, devices } = site(), admin = await browser("ada"), joe = await browser("bad"), n = devices();
    if (signOutFirst) await joe.go("POST", "/api/logout");
    assert.equal((await act(admin, "bad", { action: "block" })).status, 200);
    if (!signOutFirst) { assert.equal(await joe.look(), 403); await joe.go("POST", "/api/logout"); }
    for (const password of ["f", "a"]) {
      const r = await joe.go("POST", "/api/login", { password });
      assert.deepEqual([r.status, r.body.error], [403, "This browser has been blocked by the admin."], password);
    }
    assert.equal((await joe.go("POST", "/api/access/request", { name: "Joe" })).body.status, "denied");
    assert.equal((await joe.go("GET", `/s/${TOKEN}`)).status, 410);
    assert.equal(await joe.look(), 401);
    assert.equal(devices(), n, "no new browser or request was made");
    await act(admin, "bad", { action: "unblock" });
    assert.equal((await joe.go("POST", "/api/login", { password: "f" })).status, 200, "unblocked, it can sign in");
    assert.equal(await joe.look(), 200);
  });
}

test("signing out leaves nothing that signs anyone in, and the next person can", async () => {
  const { env, browser } = site(), cab = await browser("cab");
  await cab.go("POST", "/api/logout");
  assert.equal(cab.jar.has("ph"), false);
  assert.equal(await cab.look(), 401);
  const [mark] = cab.jar.values();
  assert.ok(mark, "it is remembered which browser it was");
  cab.jar.set("ph", mark);
  assert.equal(await cab.look(), 401, "but that is no sign-in");
  cab.jar.delete("ph");
  assert.equal((await cab.go("POST", "/api/login", { password: "f" })).status, 200);
  assert.equal(await cab.look(), 200);
  assert.ok(env);
});

test("a request for access that was blocked isn't lost by opening a shared link", async () => {
  const { raw, browser } = site(), admin = await browser("ada"), zed = await browser(null);
  await zed.go("POST", "/api/access/request", { name: "Zed" });
  const { id } = raw.prepare("SELECT id FROM devices WHERE status = 'requested'").get();
  await zed.go("GET", `/s/${TOKEN}`);
  await act(admin, id, { action: "block" });
  assert.equal((await zed.go("POST", "/api/access/request", { name: "Zed" })).body.status, "denied");
  assert.equal((await zed.go("POST", "/api/login", { password: "f" })).status, 403);
});

test("the person's other browsers are blocked too when asked, never the admin's own", async () => {
  const { raw, browser, status } = site(), admin = await browser("ada");
  const link = raw.prepare("INSERT INTO share_links (token, label, device_id) VALUES ('t2', 'y', 'b0b') RETURNING id").get().id;
  await act(admin, "bad", { action: "block" });
  assert.deepEqual(["bad", "b0b", "c0b"].map(status), ["blocked", "trusted", "untrusted"], "only the one, unless asked");
  await act(admin, "bad", { action: "unblock" });
  raw.exec("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES ('ada', 'g', 'admin')");
  const r = await act(admin, "bad", { action: "block", together: true });
  assert.deepEqual([r.status, r.body.blocked], [200, 3]);
  assert.deepEqual(["bad", "b0b", "c0b", "cab", "ada"].map(status), ["blocked", "blocked", "blocked", "trusted", "trusted"]);
  assert.ok(raw.prepare("SELECT revoked_at FROM share_links WHERE id = ?").get(link).revoked_at, "their links stop too");
  assert.equal(raw.prepare("SELECT is_admin FROM devices WHERE id = 'ada'").get().is_admin, 1);
});
