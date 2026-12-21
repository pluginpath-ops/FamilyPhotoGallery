// Sign a script in to a site once, and reuse that sign-in on later runs, so the site's Admin → Browsers & devices list gets one
// row per script instead of one per run.
//
// The session cookie is kept in ~/.cache/family-photos/script-logins.json (folder 0700, file 0600), one entry per site + script
// name. It is an admin credential for as long as the site honours it (the cookie lasts about 400 days): anyone who can read
// the file can act as that script. `--forget-login` on each script deletes its entry (forgetLogin below).
// FAMILY_PHOTOS_CACHE_DIR moves the folder (the tests use it). Nothing here ever prints the cookie or the password.
import { readFile, writeFile, mkdir, chmod, rename } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";

const H = { "x-requested-with": "photos" };

export const cacheDir = () => process.env.FAMILY_PHOTOS_CACHE_DIR || join(homedir(), ".cache", "family-photos");
export const cachePath = (dir = cacheDir()) => join(dir, "script-logins.json");
const keyOf = (url, name) => `${new URL(url).origin} ${name}`;

async function readAll(dir) {
  try { const j = JSON.parse(await readFile(cachePath(dir), "utf8")); return j && typeof j === "object" ? j : {}; } catch { return {}; }
}

async function writeAll(dir, all) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const file = cachePath(dir), tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(all, null, 1), { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, file);
}

/** The session cookie(s) a response sets, as a Cookie header ("name=value; ..."), or "". */
export function cookieFrom(res) {
  const set = res.headers.getSetCookie?.() || [res.headers.get("set-cookie")].filter(Boolean);
  return set.map((c) => c.split(";")[0]).filter((c) => /=./.test(c)).join("; ");
}

/**
 * A signed-in session cookie for this site and script name.
 *   url        the site (only its origin is used)
 *   name       what the site calls this browser (Admin → Browsers & devices); also the cache key with the site
 *   password   the password, or a function returning it (called only when a sign-in is needed, so a reused sign-in never asks)
 *   admin      true: a saved sign-in that the site says is not admin (is_admin === false) is signed in again
 *   signIn     true: always sign in with the password (sending the saved cookie, so the site reuses the same device)
 * Returns { cookie, me, reused }: me is GET /api/me's answer (or null), reused is true when no sign-in was needed.
 */
export async function scriptLogin({ url, name, password, admin = false, signIn = false, fetch: f = globalThis.fetch, dir = cacheDir() }) {
  const origin = new URL(url).origin, key = keyOf(url, name);
  const all = await readAll(dir);
  const saved = typeof all[key]?.cookie === "string" ? all[key].cookie : "";
  const getMe = async (cookie) => {
    const r = await f(`${origin}/api/me`, { headers: { ...H, cookie }, redirect: "manual" });
    if (r.status === 401 || r.status === 403) return null;
    if (!r.ok) throw new Error(`GET /api/me: HTTP ${r.status}`);
    return r.json().catch(() => ({}));
  };
  if (saved && !signIn) {
    const me = await getMe(saved);
    if (me && !me.viewer && !(admin && me.is_admin === false)) return { cookie: saved, me, reused: true };
  }
  const pw = typeof password === "function" ? await password() : password;
  // The saved cookie goes along: the site then reuses its device (and makes it admin again) instead of adding a new one.
  const res = await f(`${origin}/api/login`, { method: "POST", redirect: "manual", headers: { ...H, "content-type": "application/json", ...(saved ? { cookie: saved } : {}) }, body: JSON.stringify({ password: pw }) });
  if (!res.ok) {
    const msg = await res.json().then((j) => j?.error, () => null);
    const err = new Error(`Sign-in failed: ${msg || `HTTP ${res.status}`}`);
    err.status = res.status;
    throw err;
  }
  const cookie = cookieFrom(res);
  if (!cookie) throw new Error("Sign-in failed: no session cookie came back");
  // Label it on the admin page (a no-op rename when the site reused the device).
  await f(`${origin}/api/me`, { method: "POST", redirect: "manual", headers: { ...H, cookie, "content-type": "application/json" }, body: JSON.stringify({ name }) });
  const me = await getMe(cookie).catch(() => null);
  all[key] = { cookie, saved_at: new Date().toISOString() };
  await writeAll(dir, all);
  return { cookie, me, reused: false };
}

/** Delete the saved sign-in for this site and script name. Returns true if there was one. */
export async function forgetLogin({ url, name, dir = cacheDir() }) {
  const all = await readAll(dir), key = keyOf(url, name);
  if (!(key in all)) return false;
  delete all[key];
  await writeAll(dir, all);
  return true;
}

/** For a script's --forget-login: forget, say so (no secrets), and return. */
export async function forgetLoginAndSay(url, name) {
  const had = await forgetLogin({ url, name });
  console.log(had ? `Forgot the saved sign-in for "${name}" at ${new URL(url).origin}.` : `No saved sign-in for "${name}" at ${new URL(url).origin}.`);
}
