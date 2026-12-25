// Password sign-in, signed device cookies and per-request device checks.
import { HttpError, json, body, randomId, nowIso, clientIp, parseJson } from "./util.js";
import { signal } from "./urgent.js";
import { coarseDevice } from "./alertevents.js";
import { forgetAskedFromStmt } from "./asking.js";

const COOKIE = "ph";
const WAS = "phw"; // which browser this was, left when it signs out ({ w: deviceId }); it signs nobody in (see wasBlocked)
const MAX_AGE = 400 * 24 * 3600; // browsers cap cookies at 400 days
const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

let keyCache = { secret: null, key: null };
async function hmacKey(secret) {
  if (keyCache.secret !== secret) {
    keyCache = { secret, key: await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]) };
  }
  return keyCache.key;
}

export function requireConfigured(env) {
  const missing = ["FAMILY_PASSWORD", "ADMIN_PASSWORD", "SESSION_SECRET"].filter((k) => !env[k]);
  if (missing.length) throw new HttpError(503, `Not set up yet: run \`npx wrangler secret put ${missing[0]}\` (missing: ${missing.join(", ")})`);
}

export async function sign(env, payload) {
  const data = b64url(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(env.SESSION_SECRET), enc.encode(data));
  return `${data}.${b64url(sig)}`;
}

/**
 * Verify the cookie signature only (no database). Returns { d: deviceId } for a signed-in browser,
 * { v: shareLinkId } for someone who opened a view-only share link, { r: deviceId } for a browser waiting for its
 * access request to be answered (that grants nothing; see src/access.js), or null.
 */
export async function readSession(request, env) {
  const payload = await readCookie(request, env, COOKIE);
  // d: a signed-in device. v: a view-only share link. r: a browser that has asked for access and is waiting (it grants nothing).
  return typeof payload?.d === "string" || Number.isInteger(payload?.v) || typeof payload?.r === "string" ? payload : null;
}
async function readCookie(request, env, name) {
  if (!env.SESSION_SECRET) return null;
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(request.headers.get("cookie") || "");
  if (!m) return null;
  const [data, sig] = m[1].split(".");
  if (!data || !sig) return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(env.SESSION_SECRET), unb64url(sig), enc.encode(data));
    if (!ok) return null;
    return JSON.parse(new TextDecoder().decode(unb64url(data)));
  } catch {
    return null;
  }
}

/** Whether this browser was signed in here as one that is blocked now: signing out, or asking anew, doesn't make it another browser. */
export async function wasBlocked(request, env) {
  const was = await readCookie(request, env, WAS);
  return typeof was?.w === "string" && (await env.DB.prepare("SELECT status FROM devices WHERE id = ?").bind(was.w).first())?.status === "blocked";
}
const BLOCKED = "This browser has been blocked by the admin.";

export function cookieHeader(value, request, name = COOKIE) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE}${secure}`;
}

/** Constant-time password comparison (hash both, then compare digests). */
async function passwordMatches(input, secret) {
  if (typeof input !== "string" || !secret) return false;
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(input)), crypto.subtle.digest("SHA-256", enc.encode(secret))]);
  if (crypto.subtle.timingSafeEqual) return crypto.subtle.timingSafeEqual(a, b);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/**
 * Before a password is looked at: note the try, or refuse it if there were ten wrong ones from here in 15 minutes. In one
 * statement, so tries sent at the same moment each count. Returns { row, n }: the note, which a right password takes back
 * (forgetTry), and how many there are with it.
 */
async function takeTry(env, ip) {
  const now = Math.floor(Date.now() / 1000), since = now - 15 * 60;
  const [noted, count] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO login_attempts (ip, at) SELECT ?1, ?2
      WHERE (SELECT COUNT(*) FROM login_attempts WHERE ip = ?1 AND at > ?3) < 10 RETURNING rowid AS id`).bind(ip, now, since),
    env.DB.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND at > ?").bind(ip, since),
  ]);
  if (!noted.results.length) throw new HttpError(429, "Too many wrong passwords. Try again in 15 minutes.");
  return { row: noted.results[0].id, n: count.results[0].n };
}
const forgetTry = (env, { row }) => env.DB.prepare("DELETE FROM login_attempts WHERE rowid = ?").bind(row).run();

/** POST /api/login { password } — family or admin password. Reuses the device if the browser already has one. */
export async function login(request, env, ctx) {
  requireConfigured(env);
  const { password } = await body(request);
  const attempt = await takeTry(env, clientIp(request));
  forgetPasswordSeen(); // changed a moment ago somewhere else: the new one works here at once
  const isAdmin = await passwordMatches(password, env.ADMIN_PASSWORD);
  const isFamily = isAdmin || (await isFamilyPassword(env, password));
  if (!isFamily) {
    await env.DB.prepare("DELETE FROM login_attempts WHERE at < ?").bind(Math.floor(Date.now() / 1000) - 86400).run();
    await noteWrongPasswords(env, ctx, request, attempt);
    throw new HttpError(401, "Wrong password");
  }
  await forgetTry(env, attempt);
  const existing = await readSession(request, env);
  const deviceId = existing?.d || existing?.r;
  let news = null; // what this sign-in means for the admin's alerts (told after the response, see signal)
  let device = deviceId && (await env.DB.prepare("SELECT * FROM devices WHERE id = ?").bind(deviceId).first());
  if (device?.status === "blocked" || (await wasBlocked(request, env))) throw new HttpError(403, BLOCKED);
  // A browser that asked for access (waiting, denied or approved for viewing only) and now has the password is a family browser.
  const asked = device && ["requested", "denied", "viewonly"].includes(device.status);
  if (!device || asked) {
    const mode = await env.DB.prepare("SELECT value FROM settings WHERE key = 'trust_mode'").first();
    const status = isAdmin || mode?.value !== "manual" ? "trusted" : "untrusted";
    if (asked) {
      await env.DB.prepare("UPDATE devices SET status = ?, can_upload = ?, is_admin = ? WHERE id = ?").bind(status, isAdmin ? 1 : 0, isAdmin ? 1 : 0, device.id).run();
      await forgetAskedFromStmt(env.DB, device.id).run(); // its request, if one was waiting, is settled
      news = { status, isAdmin, ua: device.ua };
    } else {
      const id = randomId();
      const ua = (request.headers.get("user-agent") || "").slice(0, 200);
      await env.DB.prepare("INSERT INTO devices (id, status, can_upload, is_admin, ua) VALUES (?, ?, ?, ?, ?)").bind(id, status, isAdmin ? 1 : 0, isAdmin ? 1 : 0, ua).run();
      device = { id };
      news = { status, isAdmin, ua };
    }
  } else if (isAdmin) {
    await env.DB.prepare("UPDATE devices SET is_admin = 1, can_upload = 1, status = 'trusted' WHERE id = ?").bind(device.id).run();
    if (!device.is_admin) news = { status: "trusted", isAdmin: true, ua: device.ua };
  }
  await familyPassword(env); // a change is noticed before this sign-in is noted, so it counts as after it
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare("UPDATE devices SET password_at = ? WHERE id = ?").bind(now, device.id).run();
  const cookie = await sign(env, { d: device.id, t: now });
  forgetDevice(device.id);
  if (news) await tellAdmins(env, ctx, request, device.id, news);
  return json({ ok: true }, { headers: { "set-cookie": cookieHeader(cookie, request) } });
}

/** Alerts for admins about this sign-in. Never throws and never waits for mail: signal() works after the response, inside a try/catch. */
async function tellAdmins(env, ctx, request, deviceId, { status, isAdmin, ua }) {
  const detail = coarseDevice(ua);
  if (isAdmin) return signal(env, ctx, request, "elevate", { detail, deviceId });
  // A new family browser: in manual trust mode it waits for the admin (quick alert); in auto mode it is ordinary news for the digest.
  return status === "untrusted" ? signal(env, ctx, request, "newdev", { detail, deviceId }) : signal(env, ctx, request, "admin", { detail: "newbrowser", deviceId });
}

/** Five wrong passwords from one address in 15 minutes is one "burst" event (counted at exactly five, so it fires once). */
async function noteWrongPasswords(env, ctx, request, { n }) {
  if (n === 5) await signal(env, ctx, request, "badlogin");
}

export async function logout(request, env) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  const res = json({ ok: true }, { headers: { "set-cookie": `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}` } });
  const session = await readSession(request, env), was = session?.d || session?.r;
  if (was) res.headers.append("set-cookie", cookieHeader(await sign(env, { w: was }), request, WAS));
  return res;
}

/** POST /api/elevate { password } — turn this device into an admin device. */
export async function elevate(request, env, device, ctx) {
  const { password } = await body(request);
  const attempt = await takeTry(env, clientIp(request));
  if (!(await passwordMatches(password, env.ADMIN_PASSWORD))) {
    await noteWrongPasswords(env, ctx, request, attempt);
    throw new HttpError(401, "Wrong admin password");
  }
  await forgetTry(env, attempt);
  await env.DB.prepare("UPDATE devices SET is_admin = 1, can_upload = 1, status = 'trusted' WHERE id = ?").bind(device.id).run();
  if (!device.is_admin) await tellAdmins(env, ctx, request, device.id, { status: "trusted", isAdmin: true, ua: device.ua });
  return json({ ok: true });
}

// ---------- the family password: the Worker secret, or one set in Admin ----------
/** Which signed-in browsers need the new family password: "unapproved" (those no admin has approved, the default) or "none". */
export const passwordChange = (env) => siteSetting(env, "password_change", "unapproved");
export const NEW_PASSWORD = "The family password has changed. Sign in with the new one.";
const SEEN = "family_password_seen", SET = "family_password", OVERLAP = 600; // seconds an old copy of the Worker may still run after its secret was changed
export const forgetPasswordSeen = () => forgetCached(SEEN);

/**
 * The family password in force: { at, set }. Whichever changed last counts: the Worker secret FAMILY_PASSWORD, or the one set in Admin
 * (`set`, its row in private_settings; null while the secret counts). So a new secret is always a way back in.
 * `at`: when it last changed (unix seconds; 0: not since this was first looked at).
 */
const familyPassword = (env) => cached(SEEN, 20_000, async () => {
  const secretAt = await secretChangedAt(env);
  const set = parseJson((await env.DB.prepare("SELECT value FROM private_settings WHERE key = ?").bind(SET).first())?.value, null);
  return set && set.at >= secretAt ? { at: set.at, set } : { at: secretAt, set: null };
});

/**
 * When the Worker secret last changed. It is noticed here, by a keyed hash of it in private_settings (never the password itself), so
 * changing the secret is all it takes. (Another SESSION_SECRET counts as a change too: the one set in Admin can't be checked with it.)
 */
async function secretChangedAt(env) {
  const mark = b64url(await keyed(env, "family password", env.FAMILY_PASSWORD));
  const look = async () => (await env.DB.prepare("SELECT value FROM private_settings WHERE key = ?").bind(SEEN).first())?.value;
  const now = Math.floor(Date.now() / 1000), was = await look(), seen = parseJson(was, null);
  if (seen?.mark === mark || (seen?.before === mark && now - seen.at < OVERLAP)) return seen.at;
  // Two requests may notice at once: the first one's note stands.
  await (was
    ? env.DB.prepare("UPDATE private_settings SET value = ? WHERE key = ? AND value = ?").bind(JSON.stringify({ mark, before: seen?.mark, at: now }), SEEN, was)
    : env.DB.prepare("INSERT OR IGNORE INTO private_settings (key, value) VALUES (?, ?)").bind(SEEN, JSON.stringify({ mark, at: 0 }))).run();
  return parseJson(await look(), { at: now }).at;
}

const keyed = async (env, what, text) => crypto.subtle.sign("HMAC", await hmacKey(env.SESSION_SECRET), enc.encode(`${what}\n${text}`));
/** The same password however a phone or keyboard writes it: composed letters, no spaces around it. */
const plainPassword = (s) => s.normalize("NFKC").trim();
/**
 * What is kept of a password set in Admin: a slow, salted hash (PBKDF2) of its HMAC with SESSION_SECRET. The key isn't in the database,
 * so a copy of the database alone can't be used to guess it; that is also why ROUNDS can stay within a free Worker's 10 ms.
 */
const ROUNDS = 20_000;
async function hashPassword(env, password, salt, rounds) {
  const key = await crypto.subtle.importKey("raw", await keyed(env, "set in admin", password), "PBKDF2", false, ["deriveBits"]);
  return b64url(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unb64url(salt), iterations: rounds }, key, 256));
}
async function isFamilyPassword(env, input) {
  const { set } = await familyPassword(env);
  if (!set) return passwordMatches(input, env.FAMILY_PASSWORD);
  return typeof input === "string" && input.length <= 1000 && passwordMatches(await hashPassword(env, plainPassword(input), set.salt, set.rounds), set.hash);
}

/** For Admin -> General: when the password was set there and by whom, or null while the Worker secret counts. */
export async function familyPasswordSet(env) {
  const { set } = await familyPassword(env);
  if (!set) return null;
  const by = await env.DB.prepare("SELECT name FROM devices WHERE id = ?").bind(set.by).first();
  return { at: set.at, by: by?.name || null };
}

/** POST /api/admin/family-password { password }: from now on this is the family password. Who then has to sign in again: needsNewPassword. */
export async function setFamilyPassword(request, env, device) {
  requireAdmin(device);
  const { password: typed } = await body(request);
  const password = typeof typed === "string" ? plainPassword(typed) : "";
  if (password.length < 8 || password.length > 200) throw new HttpError(400, "The password needs 8 to 200 characters.");
  await takeTry(env, clientIp(request)); // counted, so that the next line isn't a way to guess the admin password
  if (await passwordMatches(password, plainPassword(env.ADMIN_PASSWORD))) throw new HttpError(400, "Choose another password.");
  forgetPasswordSeen();
  await familyPassword(env); // a new secret is noticed before this one is set, so this one counts
  const salt = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const set = { salt, rounds: ROUNDS, hash: await hashPassword(env, password, salt, ROUNDS), at: Math.floor(Date.now() / 1000), by: device.id };
  await env.DB.prepare("INSERT INTO private_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(SET, JSON.stringify(set)).run();
  forgetPasswordSeen();
  return json({ ok: true, family_password: await familyPasswordSet(env) });
}

/** Whether this signed-in browser (a devices row) has to give the new family password first. An approved one never does, nor one that may only look. */
export async function needsNewPassword(env, d) {
  if (d.is_admin || d.approved_at || !["trusted", "untrusted"].includes(d.status)) return false;
  return (d.password_at || 0) < (await familyPassword(env)).at && (await passwordChange(env)) !== "none";
}

// ---------- view-only access (share links and public viewing) ----------
const cache = new Map(); // small per-isolate cache: key -> { value, at }
async function cached(key, ms, load) {
  const c = cache.get(key);
  if (c && Date.now() - c.at < ms) return c.value;
  const value = await load();
  cache.set(key, { value, at: Date.now() });
  return value;
}
export const forgetCached = (key) => cache.delete(key);

/** A row of the settings table, cached for 20 s per isolate (so a change reaches every visitor within 20 s). */
export const siteSetting = (env, key, fallback) => cached(`setting:${key}`, 20_000, async () =>
  (await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first())?.value || fallback);
export const forgetSetting = (key) => forgetCached(`setting:${key}`);

/** 'public' (anyone can view) or 'link' (family password or a share link). */
export const viewMode = (env) => siteSetting(env, "view_mode", "link");
/** 'allowed' (only browsers the admin allows, the default) or 'everyone' (every signed-in browser can upload). */
/** devices.can_upload: 0 = not specially allowed (the site's upload mode decides), 1 = allowed, -1 = stopped by the admin (always wins). */
export const UPLOADS_STOPPED = -1;
export const uploadMode = (env) => siteSetting(env, "upload_mode", "allowed");
/** Warm-up mode: while "on", every trusted family-password browser gets the helper powers (see requireDevice). */
export const warmup = (env) => siteSetting(env, "warmup", "off");
/** 'on' lets a visitor without the password ask to be let in (Request access); 'off' (the default) hides the button and refuses. */
export const requestAccess = (env) => siteSetting(env, "request_access", "off");
/** 'use' copies the camera's date and location into new uploads; 'ignore' (for scans) doesn't. Default per site from UPLOAD_EXIF. */
export const uploadExif = (env) => siteSetting(env, "upload_exif", env.UPLOAD_EXIF === "use" ? "use" : "ignore");

/** Phone-size copy settings (Admin → Library tools → Phone-size copies): the choices offered, and the current { edge, quality }. */
export const MID_EDGES = ["768", "1024", "1280", "1600"];
export const MID_QUALITIES = ["0.6", "0.65", "0.7", "0.75", "0.8", "0.85", "0.9"];
export const midSpec = async (env) => ({
  edge: Number(await siteSetting(env, "mid_edge", "1024")),
  quality: Number(await siteSetting(env, "mid_quality", "0.75")),
});

/** The share link row if it is still active (cached for 20 s, so a revoke takes effect within 20 s). */
export const activeLink = (env, id) => cached(`link:${id}`, 20_000, () =>
  env.DB.prepare("SELECT l.*, d.status AS device_status FROM share_links l LEFT JOIN devices d ON d.id = l.device_id WHERE l.id = ? AND l.revoked_at IS NULL").bind(id).first());
/** Whether a signed-in browser is still allowed to view images (not blocked, removed, requested, denied or in need of the new password; cached 20 s per isolate). */
export async function deviceCanView(env, id) {
  const look = () => cached(`dev:${id}`, 20_000, () => env.DB.prepare("SELECT status, is_admin, approved_at, password_at FROM devices WHERE id = ?").bind(id).first());
  const row = await look();
  if (!row || !["trusted", "untrusted", "viewonly"].includes(row.status)) return false;
  if (!(await needsNewPassword(env, row))) return true;
  forgetDevice(id); // it may have signed in again since that was kept
  return !(await needsNewPassword(env, await look()));
}
export const forgetDevice = (id) => forgetCached(`dev:${id}`);
export const forgetLinks = () => { for (const k of cache.keys()) if (k.startsWith("link:")) cache.delete(k); };

/** A view-only pseudo-device: can read, never write. `asked`: the device row of this browser's own access request, for telling it where that stands. */
const viewer = (link, asked = null) => ({ id: null, viewer: true, asked, via: link ? "link" : "public", link_id: link?.id ?? null, shared_by: link?.author_name ?? null, name: null, status: "viewer", can_upload: 0, is_admin: 0 });

/** Can this request see images? Active signed-in browsers, active unblocked share links, or anyone when the site is public. */
export async function canView(request, env) {
  const s = await readSession(request, env);
  if (s?.d && (await deviceCanView(env, s.d))) return true;
  if (s?.v) {
    const link = await activeLink(env, s.v);
    if (link && link.device_status !== "blocked") return true;
  }
  return (await viewMode(env)) === "public";
}

/**
 * Load the device for an API request; rejects missing, unknown and blocked devices.
 * Share-link visitors and (on a public site) anyone else get a read-only viewer instead.
 */
export async function requireDevice(request, env) {
  requireConfigured(env);
  const session = await readSession(request, env);
  if (!session?.d) {
    if (session?.v) {
      const link = await activeLink(env, session.v);
      if (link && link.device_status !== "blocked") {
        if (!link.last_used || Date.now() - Date.parse(link.last_used.replace(" ", "T") + "Z") > 10 * 60 * 1000) {
          await env.DB.prepare("UPDATE share_links SET last_used = datetime('now') WHERE id = ?").bind(link.id).run();
          link.last_used = new Date().toISOString().slice(0, 19).replace("T", " ");
        }
        return viewer(link, session.r);
      }
    }
    if ((await viewMode(env)) === "public") return viewer(null, session?.r);
    throw new HttpError(401, session?.v ? "This share link has been turned off. Ask whoever sent it for a new one." : "Sign in required");
  }
  try { return await loadDevice(env, session.d); }
  catch (e) {
    if (e.message === NEW_PASSWORD && (await viewMode(env)) === "public") return viewer(null); // it can look, like anyone
    throw e;
  }
}

/**
 * A signed-in browser's device row with its powers worked out (blocked refused, upload mode and warm-up applied). Also
 * used for a Share code (src/share.js), which acts for the browser that made it, so blocking it or taking away its
 * uploads stops its codes too.
 */
export async function loadDevice(env, id) {
  const device = await env.DB.prepare("SELECT d.*, m.sync_id FROM devices d LEFT JOIN device_sync_members m ON m.device_id = d.id WHERE d.id = ?").bind(id).first();
  if (!device) throw new HttpError(401, "Sign in required");
  if (device.status === "blocked") throw new HttpError(403, BLOCKED);
  if (await needsNewPassword(env, device)) throw new HttpError(401, NEW_PASSWORD);
  // Update last_seen at most every 10 minutes, to save database writes.
  if (!(Date.now() - Date.parse(device.last_seen.replace(" ", "T") + "Z") < 10 * 60 * 1000)) {
    await env.DB.prepare("UPDATE devices SET last_seen = datetime('now') WHERE id = ?").bind(device.id).run();
  }
  // Approved to look but not to change anything (Request access → "View only"): the same read-only visitor as a share link.
  if (device.status === "viewonly") return { ...viewer(null, device.id), via: "approved", name: device.name };
  if (device.status === "requested" || device.status === "denied") throw new HttpError(401, "Sign in required");
  // "Stop uploads" (can_upload = UPLOADS_STOPPED) is an explicit decision about this browser: it wins over "Everyone signed in" and warm-up.
  if (device.can_upload === UPLOADS_STOPPED) { device.can_upload = 0; device.uploads_stopped = 1; return device; }
  if (!device.can_upload && (await uploadMode(env)) === "everyone") device.can_upload = 1;
  // Warm-up: trusted browsers can upload, rotate, find faces and merge people, with no edit rate limit.
  // The admin page itself (devices, settings, trash, reverting) still needs the admin password.
  // Untrusting or blocking a browser takes it away from that browser; switching warm-up off takes it from all.
  if (!device.is_admin && device.status === "trusted" && (await warmup(env)) === "on") { device.can_upload = 1; device.warmup = 1; }
  return device;
}

export const requireAdmin = (device) => { if (!device.is_admin) throw new HttpError(403, "Admin only"); };
export const requireMember = (device) => { if (device.viewer) throw new HttpError(403, "View only. Sign in with the family password to make changes."); };
export const requireUploader = (device) => { if (!device.is_admin && !device.can_upload) throw new HttpError(403, "This browser isn't allowed to upload. Ask the admin."); };
/** A trusted contributor: can upload AND the admin has not made their edits provisional (an admin always qualifies). */
export const requireTrustedUploader = (device) => {
  requireUploader(device);
  if (!device.is_admin && device.status !== "trusted") throw new HttpError(403, "Only trusted browsers can do this.");
};
/**
 * The family tree, the map and everything that carries relations (links, groups of friends, "branch" filters) is for trusted
 * browsers and the admin only: who is related to whom, and who is living, is not for a share link or a browser nobody has vouched for.
 * A view-only visitor is never trusted. Same wording as the "Trusted browsers only" status on the Manage page.
 */
export const TREE_REFUSAL = "Trusted browsers only. The family tree and map are kept for browsers the admin has trusted.";
export const isTrusted = (device) => !device.viewer && (!!device.is_admin || device.status === "trusted");
export const requireTrusted = (device) => { if (!isTrusted(device)) throw new HttpError(403, TREE_REFUSAL); };
export { nowIso };
