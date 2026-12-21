// scripts/script-login.mjs: a script signs in once per site + name and reuses the saved cookie, so each run is not a new
// device on Admin → Browsers & devices. A refused cookie signs in again; the file is 0600; --forget-login deletes it; no secrets printed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, stat, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptLogin, forgetLogin, cachePath } from "../scripts/script-login.mjs";

const URL_ = "https://photos.example.test";
const PASSWORD = "adm1n-pw-shh";

/** A stand-in site: valid cookies in `valid`; each sign-in mints a new cookie (or keeps the device of a valid one it was sent). */
function fakeSite({ admin = true } = {}) {
  const calls = [], valid = new Map();
  let n = 0;
  const reply = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  const f = async (url, init = {}) => {
    const path = new URL(url).pathname, method = init.method || "GET", cookie = init.headers?.cookie || "";
    calls.push({ path, method, cookie });
    if (path === "/api/login") {
      if (JSON.parse(init.body).password !== PASSWORD) return reply(401, { error: "Wrong password" });
      const device = valid.get(cookie)?.device || `dev${++n}`;
      const c = `ph=secret-cookie-${device}-${calls.length}`;
      valid.set(c, { device, admin });
      return reply(200, { ok: true }, { "set-cookie": `${c}; Path=/; HttpOnly` });
    }
    if (path === "/api/me") {
      const d = valid.get(cookie);
      if (!d) return reply(401, { error: "Sign in" });
      return reply(200, method === "POST" ? { ok: true } : { id: d.device, is_admin: d.admin, name: "x" });
    }
    return reply(404, {});
  };
  return { f, calls, valid, devices: () => new Set([...valid.values()].map((v) => v.device)) };
}
const tmp = () => mkdtemp(join(tmpdir(), "script-login-"));

test("a saved sign-in is reused without calling /api/login, and the file is private (0600 in a 0700 folder)", async () => {
  const dir = join(await tmp(), "cache");
  const site = fakeSite();
  let asked = 0;
  const password = () => { asked++; return PASSWORD; };
  try {
    const first = await scriptLogin({ url: URL_, name: "Raw archive script", password, admin: true, fetch: site.f, dir });
    assert.equal(first.reused, false);
    assert.equal(asked, 1);
    assert.ok(site.calls.some((c) => c.path === "/api/me" && c.method === "POST"), "named on sign-in");
    assert.equal((await stat(cachePath(dir))).mode & 0o777, 0o600);
    assert.equal((await stat(dir)).mode & 0o777, 0o700);

    site.calls.length = 0;
    const again = await scriptLogin({ url: URL_ + "/some/path", name: "Raw archive script", password, admin: true, fetch: site.f, dir });
    assert.equal(again.reused, true);
    assert.equal(again.cookie, first.cookie);
    assert.equal(asked, 1, "no password needed");
    assert.ok(!site.calls.some((c) => c.path === "/api/login"));
    assert.equal(site.devices().size, 1);

    // Another script name, or another site, is a separate entry.
    const other = await scriptLogin({ url: URL_, name: "Archive script", password, fetch: site.f, dir });
    assert.equal(other.reused, false);
    assert.equal(Object.keys(JSON.parse(await readFile(cachePath(dir), "utf8"))).length, 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a refused cookie signs in again (sending it, so the site can keep the device) and overwrites the cache", async () => {
  const dir = await tmp();
  const site = fakeSite();
  try {
    const first = await scriptLogin({ url: URL_, name: "s", password: PASSWORD, fetch: site.f, dir });
    site.valid.delete(first.cookie); // the admin removed it, or the site's secret changed
    site.calls.length = 0;
    const next = await scriptLogin({ url: URL_, name: "s", password: PASSWORD, fetch: site.f, dir });
    assert.equal(next.reused, false);
    assert.notEqual(next.cookie, first.cookie);
    const login = site.calls.find((c) => c.path === "/api/login");
    assert.equal(login.cookie, first.cookie, "the old cookie goes along with the sign-in");
    assert.equal(JSON.parse(await readFile(cachePath(dir), "utf8"))[`${URL_} s`].cookie, next.cookie);

    // A sign-in that is no longer admin is signed in again when the script needs admin; the site reuses the same device.
    site.valid.get(next.cookie).admin = false;
    const before = site.devices().size;
    const adm = await scriptLogin({ url: URL_, name: "s", password: PASSWORD, admin: true, fetch: site.f, dir });
    assert.equal(adm.reused, false);
    assert.equal(site.devices().size, before);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("signIn: true always signs in with the password, but keeps the same device", async () => {
  const dir = await tmp();
  const site = fakeSite();
  try {
    await scriptLogin({ url: URL_, name: "Smoke test script", password: PASSWORD, signIn: true, fetch: site.f, dir });
    await scriptLogin({ url: URL_, name: "Smoke test script", password: PASSWORD, signIn: true, fetch: site.f, dir });
    assert.equal(site.calls.filter((c) => c.path === "/api/login").length, 2);
    assert.equal(site.devices().size, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a wrong password throws without the password, and saves nothing", async () => {
  const dir = await tmp();
  try {
    await assert.rejects(scriptLogin({ url: URL_, name: "s", password: "nope-pw-123", fetch: fakeSite().f, dir }), (e) => /Sign-in failed: Wrong password/.test(e.message) && !e.message.includes("nope-pw-123") && e.status === 401);
    await assert.rejects(stat(cachePath(dir)));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("forgetLogin removes only that entry", async () => {
  const dir = await tmp();
  const site = fakeSite();
  try {
    await scriptLogin({ url: URL_, name: "a", password: PASSWORD, fetch: site.f, dir });
    await scriptLogin({ url: URL_, name: "b", password: PASSWORD, fetch: site.f, dir });
    assert.equal(await forgetLogin({ url: URL_, name: "a", dir }), true);
    assert.equal(await forgetLogin({ url: URL_, name: "a", dir }), false);
    assert.deepEqual(Object.keys(JSON.parse(await readFile(cachePath(dir), "utf8"))), [`${URL_} b`]);
    assert.equal((await stat(cachePath(dir))).mode & 0o777, 0o600);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("every converted script's --forget-login deletes its own entry, makes no request, and prints no secret", async () => {
  const dir = await tmp();
  const scripts = {
    "scripts/archive.mjs": "Archive script",
    "scripts/raw-archive.mjs": "Raw archive script",
    "scripts/seed-site.mjs": "Seed script",
    "scripts/seed-test-names.mjs": "Names seed script (test)",
    "scripts/smoke-test.mjs": "Smoke test script",
  };
  // Unreachable on purpose (port 9): any request the scripts made would fail.
  const site = "http://127.0.0.1:9";
  const entries = Object.fromEntries([...Object.values(scripts), "Someone else"].map((name) => [`${site} ${name}`, { cookie: `ph=secret-cookie-${name.length}` }]));
  try {
    await writeFile(cachePath(dir), JSON.stringify(entries), { mode: 0o600 });
    // Every script's password variable is set, so a script that wrongly tried to sign in would get as far as the (unreachable) site.
    const passwords = Object.fromEntries(["PHOTOS_ADMIN_PASSWORD", "ADMIN_PASSWORD", "SEED_PASSWORD", "SMOKE_PASSWORD"].map((k) => [k, PASSWORD]));
    for (const [script, name] of Object.entries(scripts)) {
      const r = spawnSync(process.execPath, [script, "--forget-login", "--url", site], { encoding: "utf8", env: { ...process.env, FAMILY_PHOTOS_CACHE_DIR: dir, ...passwords } });
      assert.equal(r.status, 0, `${script}: ${r.stderr}`);
      assert.match(r.stdout, new RegExp(`Forgot the saved sign-in for "${name.replace(/[()]/g, "\\$&")}"`));
      assert.doesNotMatch(r.stdout + r.stderr, /secret-cookie|adm1n-pw/);
      assert.ok(!(`${site} ${name}` in JSON.parse(await readFile(cachePath(dir), "utf8"))), script);
    }
    assert.deepEqual(Object.keys(JSON.parse(await readFile(cachePath(dir), "utf8"))), [`${site} Someone else`]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
