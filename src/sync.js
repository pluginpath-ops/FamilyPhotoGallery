// Device sync: one person's browsers put together in a "sync group", with no accounts.
//
// A browser is a device row (cookie { d }). A sync group lets several of one person's browsers (phone, laptop, the Home
// Screen app) count as ONE person on the leaderboard and in "added since my last edit". It shares only that (and later
// alert settings). It never shares permissions, upload rights, sign-in or the name in the edit log: each device keeps its
// own level. A group has ONE name (owner decision): every browser in it is called that, devices.name is kept in step, so
// everything that reads a device's name (new edits, uploads, the leaderboard) follows. Past edits keep the author_name
// they were made under; nothing in the edit log is rewritten.
//
// How a device joins (it must prove it belongs): a pairing code shown on a device already in the group (6 characters,
// 5 minutes, once, only a salted hash is stored), or the admin puts devices together (the members are told, and can
// always Leave). Viewers (share links, public viewing, view-only approvals) and "request access" browsers can't take part.
import { HttpError, json, body, randomId } from "./util.js";
import { requireAdmin, requireMember } from "./auth.js";
import { forgetCachedJson } from "./util.js";

export const MAX_MEMBERS = 8;
export const CODE_MINUTES = 5;
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // 31 characters: no 0, O, 1, I, L
const CODE_LENGTH = 6;
export const WRONG_PER_DEVICE_HOUR = 5;
export const WRONG_PER_ADDRESS_DAY = 20;
const STARTS_PER_DEVICE_HOUR = 10;
const enc = new TextEncoder();

const clientIp = (request) => request.headers.get("cf-connecting-ip") || "local";
const nowSec = () => Math.floor(Date.now() / 1000);
/** The cleaning every device name gets: no control characters, one space between words, at most 60 characters. */
export const cleanName = (s) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().replace(/\s+/g, " ").slice(0, 60);
const RENAMES_PER_HOUR = 10;

/** A new code: CODE_LENGTH characters, drawn without bias from a 31-character alphabet. */
export function newCode() {
  let out = "";
  const bytes = new Uint8Array(32);
  while (out.length < CODE_LENGTH) {
    crypto.getRandomValues(bytes);
    for (const b of bytes) if (b < 248 && out.length < CODE_LENGTH) out += CODE_ALPHABET[b % 31]; // 248 = 31 × 8
  }
  return out;
}
/** "K7Q-2M9" for showing. */
export const showCode = (code) => `${code.slice(0, 3)}-${code.slice(3)}`;
/** What someone typed -> the 6 characters, or null if it can't be a code (capitals, spaces and dashes don't matter). */
export function cleanCode(input) {
  const s = String(input ?? "").toUpperCase().replace(/[\s-]+/g, "");
  return s.length === CODE_LENGTH && [...s].every((c) => CODE_ALPHABET.includes(c)) ? s : null;
}
async function hashCode(env, code) {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(`sync-code|${env.SESSION_SECRET}|${code}`));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Drop the cached leaderboard (legacy + week/all ranges): who counts as whom just changed. */
export const forgetBoard = (env) => env.DB.prepare("DELETE FROM cached WHERE key IN ('leaderboard', 'leaderboard:week', 'leaderboard:all')");

/**
 * Groups with a confirmed email ("verified"), by their name (same letters, capitals and end spaces ignored). A name held by
 * exactly one verified group is that person's: an unpaired browser with the same name counts as them. Where two verified
 * groups (different emails) hold the same name they stay separate, and so does the unpaired browser. Used as a WITH clause;
 * the leaderboard reads it, the email tables themselves stay in the alerts code.
 */
export const VERIFIED_NAMES = `vname AS (SELECT lower(trim(s.name)) AS k, MIN(s.id) AS sync_id FROM device_syncs s JOIN alert_email ae ON ae.sync_id = s.id
  WHERE trim(COALESCE(s.name, '')) != '' GROUP BY lower(trim(s.name)) HAVING COUNT(*) = 1)`;

/** Is this name held by a verified group other than the device's own? (Only said, never blocked: names are visible in the site already.) */
export async function nameTaken(env, device, name) {
  const k = cleanName(name).toLowerCase();
  if (!k) return false;
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM device_syncs s JOIN alert_email ae ON ae.sync_id = s.id
    WHERE lower(trim(s.name)) = ?1 AND s.id NOT IN (SELECT sync_id FROM device_sync_members WHERE device_id = ?2)`).bind(k, device.id).first();
  return row.n > 0;
}

export async function membership(env, deviceId) {
  return env.DB.prepare("SELECT m.sync_id, s.name, s.forced FROM device_sync_members m JOIN device_syncs s ON s.id = m.sync_id WHERE m.device_id = ?").bind(deviceId).first();
}
const memberCount = async (env, syncId) => (await env.DB.prepare("SELECT COUNT(*) AS n FROM device_sync_members WHERE sync_id = ?").bind(syncId).first()).n;

/** Statements moving personal state (stars, downs, questions, requests) from one whoKey to another when sync membership changes. */
function migrateWhoStmts(db, fromWho, toWho, onlyDeviceId = null) {
  if (!fromWho || !toWho || fromWho === toWho) return [];
  const devFilter = onlyDeviceId ? " AND device_id = ?" : "";
  const binds = onlyDeviceId ? [toWho, fromWho, onlyDeviceId] : [toWho, fromWho];
  const delBinds = onlyDeviceId ? [fromWho, onlyDeviceId] : [fromWho];
  return [
    db.prepare(`INSERT OR IGNORE INTO stars (photo_id, who, device_id, created_at) SELECT photo_id, ?, device_id, created_at FROM stars WHERE who = ?${devFilter}`).bind(...binds),
    db.prepare(`DELETE FROM stars WHERE who = ?${devFilter}`).bind(...delBinds),
    db.prepare(`INSERT OR IGNORE INTO downs (photo_id, who, device_id, created_at) SELECT photo_id, ?, device_id, created_at FROM downs WHERE who = ?${devFilter}`).bind(...binds),
    db.prepare(`DELETE FROM downs WHERE who = ?${devFilter}`).bind(...delBinds),
    db.prepare(`UPDATE photos SET stars = (SELECT COUNT(*) FROM stars s WHERE s.photo_id = photos.id) WHERE id IN (SELECT photo_id FROM stars WHERE who = ?)`).bind(toWho),
    db.prepare(`UPDATE photos SET downs = (SELECT COUNT(*) FROM downs d WHERE d.photo_id = photos.id) WHERE id IN (SELECT photo_id FROM downs WHERE who = ?)`).bind(toWho),
    db.prepare(`UPDATE photo_questions SET who = ? WHERE who = ?${devFilter}`).bind(...binds),
    db.prepare(`UPDATE photo_requests SET who = ? WHERE who = ?${devFilter}`).bind(...binds),
  ];
}

/** The device's group, made if it has none (a group of one, so a code can be shown and a name kept). */
export async function ensureGroup(env, deviceId) {
  const have = await membership(env, deviceId);
  if (have) return have.sync_id;
  const id = randomId();
  const mine = await env.DB.prepare("SELECT name FROM devices WHERE id = ?").bind(deviceId).first();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO device_syncs (id, name) VALUES (?, ?)").bind(id, cleanName(mine?.name) || null),
    env.DB.prepare("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES (?, ?, 'first')").bind(deviceId, id),
    ...migrateWhoStmts(env.DB, `d:${deviceId}`, `g:${id}`),
  ]);
  return id;
}

/** Take a device out of its group; an emptied group (or a forced one left with a single device) goes too. */
async function removeMember(env, deviceId) {
  const m = await membership(env, deviceId);
  if (!m) return false;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM device_sync_members WHERE device_id = ?").bind(deviceId),
    ...migrateWhoStmts(env.DB, `g:${m.sync_id}`, `d:${deviceId}`, deviceId),
  ]);
  const left = await memberCount(env, m.sync_id);
  const stmts = [forgetBoard(env)];
  if (left === 0 || (left === 1 && m.forced)) {
    if (left === 1) {
      const rem = await env.DB.prepare("SELECT device_id FROM device_sync_members WHERE sync_id = ?").bind(m.sync_id).first();
      if (rem) stmts.push(...migrateWhoStmts(env.DB, `g:${m.sync_id}`, `d:${rem.device_id}`));
    }
    stmts.push(env.DB.prepare("DELETE FROM device_syncs WHERE id = ?").bind(m.sync_id)); // cascades its members and codes
  }
  await env.DB.batch(stmts);
  return true;
}

// ---------- rate limits (login_attempts keeps the counts, as it does for access requests) ----------
async function wrongCount(env, key, sinceSec) {
  return (await env.DB.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND at > ?").bind(key, nowSec() - sinceSec).first()).n;
}
const note = (env, key) => env.DB.prepare("INSERT INTO login_attempts (ip, at) VALUES (?, ?)").bind(key, nowSec()).run();

/**
 * Join a group because the device proved it owns the group's confirmed email (alerts/email link). The device leaves the group it
 * was in (its settings are replaced by this group's) and takes this group's one name. Same limits as every other way in.
 */
export async function joinGroupByEmail(env, deviceId, syncId) {
  const dev = await env.DB.prepare("SELECT status FROM devices WHERE id = ?").bind(deviceId).first();
  if (!dev || !["trusted", "untrusted"].includes(dev.status)) throw new HttpError(400, "That browser can't join a group any more.");
  const have = await membership(env, deviceId);
  if (have?.sync_id === syncId) return;
  if ((await memberCount(env, syncId)) >= MAX_MEMBERS) throw new HttpError(409, `That group already holds ${MAX_MEMBERS} devices.`);
  await removeMember(env, deviceId);
  const joined = await env.DB.prepare(`INSERT INTO device_sync_members (device_id, sync_id, via)
    SELECT ?1, ?2, 'email' WHERE (SELECT COUNT(*) FROM device_sync_members WHERE sync_id = ?2) < ${MAX_MEMBERS} RETURNING device_id`).bind(deviceId, syncId).first();
  if (!joined) throw new HttpError(409, `That group already holds ${MAX_MEMBERS} devices.`);
  await env.DB.batch(migrateWhoStmts(env.DB, `d:${deviceId}`, `g:${syncId}`));
  const name = await groupName(env, syncId); // brings every member (the newcomer too) to the group's one name
  if (name) await renameGroup(env, syncId, name);
}

/** Give the group, and every browser in it, one name. Past edits keep the name they were made under. */
async function renameGroup(env, syncId, name) {
  await env.DB.batch([
    env.DB.prepare("UPDATE device_syncs SET name = ? WHERE id = ?").bind(name, syncId),
    env.DB.prepare("UPDATE devices SET name = ? WHERE id IN (SELECT device_id FROM device_sync_members WHERE sync_id = ?)").bind(name, syncId),
    forgetBoard(env),
  ]);
}
/**
 * The group's one name. A group made before names were shared (its members may be called different things, or it may have
 * no name yet) is brought into line the first time it is looked at: its own name if it has one, else the most recently
 * active member's. Returns the name ("" if nobody in it has one).
 */
async function groupName(env, syncId) {
  const { results } = await env.DB.prepare(`SELECT d.name, s.name AS gname FROM device_sync_members m JOIN devices d ON d.id = m.device_id JOIN device_syncs s ON s.id = m.sync_id
    WHERE m.sync_id = ? ORDER BY d.last_seen DESC`).bind(syncId).all();
  if (!results.length) return "";
  const want = cleanName(results[0].gname) || results.map((r) => cleanName(r.name)).find(Boolean) || "";
  if (want && results.some((r) => r.name !== want || r.gname !== want)) await renameGroup(env, syncId, want);
  return want;
}

// ---------- what a browser sees ----------
/** "Chrome on Mac": a coarse label so a person can tell their own browsers apart (every member has the same name now). */
export function shortUa(ua = "") {
  const os = /iPhone|iPad|Android|Mac OS X|Windows|Linux/.exec(ua || "")?.[0]?.replace("Mac OS X", "Mac") || "";
  const br = /Edg|Firefox|CriOS|Chrome|Safari/.exec(ua || "")?.[0]?.replace("Edg", "Edge").replace("CriOS", "Chrome") || "";
  return [br, os].filter(Boolean).join(" on ");
}

/** GET /api/sync — this browser's group: its one name and its members' browser kind and last seen (never ids, permissions or anything else). */
export async function getSync(env, device) {
  requireMember(device);
  const m = await membership(env, device.id);
  if (!m) return json({ group: null, max: MAX_MEMBERS });
  const name = await groupName(env, m.sync_id);
  const { results } = await env.DB.prepare(`SELECT d.id, d.ua, d.last_seen FROM device_sync_members x JOIN devices d ON d.id = x.device_id
    WHERE x.sync_id = ? ORDER BY d.last_seen DESC`).bind(m.sync_id).all();
  return json({
    max: MAX_MEMBERS,
    group: {
      name, forced: !!m.forced,
      members: results.map((r) => ({ device: shortUa(r.ua), last_seen: r.last_seen, this: r.id === device.id })),
    },
  });
}

/** POST /api/sync/pair/start — a code to type on the other device. One live code per group; a new one replaces it. */
export async function startPairing(request, env, device) {
  requireMember(device);
  const key = `syncstart:${device.id}`;
  if ((await wrongCount(env, key, 3600)) >= STARTS_PER_DEVICE_HOUR) throw new HttpError(429, "That's a lot of codes. Try again in an hour.");
  const syncId = await ensureGroup(env, device.id);
  if ((await memberCount(env, syncId)) >= MAX_MEMBERS) throw new HttpError(409, `A group holds at most ${MAX_MEMBERS} devices. Remove one first (it can tap Leave).`);
  const code = newCode();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM device_sync_codes WHERE sync_id = ?").bind(syncId),
    env.DB.prepare(`INSERT INTO device_sync_codes (code_hash, sync_id, expires_at) VALUES (?, ?, datetime('now', '+${CODE_MINUTES} minutes'))`).bind(await hashCode(env, code), syncId),
    env.DB.prepare("INSERT INTO login_attempts (ip, at) VALUES (?, ?)").bind(key, nowSec()),
  ]);
  return json({ code: showCode(code), minutes: CODE_MINUTES });
}

const BAD_CODE = "That code didn't work. Check it, or ask for a new one on the other device.";

/** POST /api/sync/pair/join { code } — join the group the code came from. Wrong, expired and used codes look the same. */
export async function joinWithCode(request, env, device) {
  requireMember(device);
  const dKey = `syncwrong:d:${device.id}`, aKey = `syncwrong:a:${clientIp(request)}`;
  // Over the limit even the right code is refused, so the limit can't be used to tell right from wrong.
  if ((await wrongCount(env, dKey, 3600)) >= WRONG_PER_DEVICE_HOUR) throw new HttpError(429, "Too many wrong codes from this browser. Try again in an hour.");
  if ((await wrongCount(env, aKey, 86400)) >= WRONG_PER_ADDRESS_DAY) throw new HttpError(429, "Too many wrong codes from here today. Try again tomorrow.");
  const { code, check, name: chosen } = await body(request);
  const clean = cleanCode(code);
  const fail = async () => { await Promise.all([note(env, dKey), note(env, aKey)]); throw new HttpError(400, BAD_CODE); };
  if (!clean) return fail();
  const hash = await hashCode(env, clean);
  const row = await env.DB.prepare("SELECT sync_id FROM device_sync_codes WHERE code_hash = ? AND expires_at > datetime('now')").bind(hash).first();
  if (!row) return fail();
  // Checked before the code is used up, so a refusal below doesn't burn a good code.
  const mine = await membership(env, device.id);
  if (mine) throw new HttpError(409, mine.sync_id === row.sync_id ? "This browser is already in that group." : "This browser is already in a group of devices. Tap Leave first, then enter the code.");
  if ((await memberCount(env, row.sync_id)) >= MAX_MEMBERS) throw new HttpError(409, `That group already holds ${MAX_MEMBERS} devices.`);
  const current = (await groupName(env, row.sync_id)) || cleanName(device.name);
  // check: only say what the group is called and what this browser is called now (the screen asks which to use). The code is not used up.
  if (check) return json({ name: current, mine: cleanName(device.name) });
  // The name the whole group will use: the one this person chose (the group's, their own, or a new one), else the group's.
  const name = cleanName(chosen) || current;
  // Single use: whoever deletes the row owns the code.
  const used = await env.DB.prepare("DELETE FROM device_sync_codes WHERE code_hash = ? AND expires_at > datetime('now') RETURNING sync_id").bind(hash).first();
  if (!used) return fail();
  const joined = await env.DB.prepare(`INSERT INTO device_sync_members (device_id, sync_id, via)
    SELECT ?1, ?2, 'code' WHERE (SELECT COUNT(*) FROM device_sync_members WHERE sync_id = ?2) < ${MAX_MEMBERS} RETURNING device_id`).bind(device.id, used.sync_id).first();
  if (!joined) throw new HttpError(409, `That group already holds ${MAX_MEMBERS} devices.`);
  await env.DB.batch(migrateWhoStmts(env.DB, `d:${device.id}`, `g:${used.sync_id}`));
  // Whichever name was chosen applies to the whole group; what was done before keeps the name it was made under.
  await renameGroup(env, used.sync_id, name);
  device.name = name;
  return getSync(env, device);
}

/** POST /api/sync/leave — a member can always step out (also of a group the admin made). */
export async function leave(env, device) {
  requireMember(device);
  if (!(await removeMember(env, device.id))) throw new HttpError(400, "This browser isn't in a group of devices.");
  return json({ ok: true });
}

/**
 * POST /api/me { name } — change this browser's name. In a sync group it renames every browser in the group (and the
 * group), so there is only ever one name; the same cleaning as before, and at most 10 renames of a group an hour.
 */
export async function renameMe(request, env, device) {
  requireMember(device);
  const { name } = await body(request);
  const clean = cleanName(name);
  if (!clean) throw new HttpError(400, "Please enter your name");
  const m = await membership(env, device.id);
  if (!m) { await env.DB.prepare("UPDATE devices SET name = ? WHERE id = ?").bind(clean, device.id).run(); return json({ ok: true, taken: await nameTaken(env, device, clean) }); }
  const key = `syncname:${m.sync_id}`;
  if ((await wrongCount(env, key, 3600)) >= RENAMES_PER_HOUR) throw new HttpError(429, "That's a lot of name changes. Try again in an hour.");
  await note(env, key);
  await renameGroup(env, m.sync_id, clean);
  return json({ ok: true, taken: await nameTaken(env, device, clean) });
}

// ---------- admin ----------
/** POST /api/admin/sync/group { device_ids } — treat these browsers as one person (alerts and leaderboard); the members are told. */
export async function adminGroup(request, env, admin) {
  requireAdmin(admin);
  const { device_ids, name } = await body(request);
  const shared = cleanName(name);
  if (!shared) throw new HttpError(400, "Choose the name they will all use.");
  const ids = [...new Set(Array.isArray(device_ids) ? device_ids.filter((x) => typeof x === "string") : [])];
  if (ids.length < 2) throw new HttpError(400, "Pick at least two browsers.");
  if (ids.length > MAX_MEMBERS) throw new HttpError(400, `Pick at most ${MAX_MEMBERS} browsers.`);
  const marks = ids.map(() => "?").join(",");
  const { results: found } = await env.DB.prepare(`SELECT d.id, d.status, m.sync_id FROM devices d LEFT JOIN device_sync_members m ON m.device_id = d.id WHERE d.id IN (${marks})`).bind(...ids).all();
  if (found.length !== ids.length) throw new HttpError(404, "No such browser.");
  // Only browsers that can edit take part: the same rule as for the people themselves.
  if (found.some((d) => !["trusted", "untrusted"].includes(d.status))) throw new HttpError(400, "Only browsers that are signed in with the family password can be put together.");
  // Keep the biggest group among them; the others (all their members) move into it.
  const groups = new Map();
  for (const d of found) if (d.sync_id) groups.set(d.sync_id, 0);
  for (const g of groups.keys()) groups.set(g, await memberCount(env, g));
  const target = [...groups.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || randomId();
  const others = [...groups.keys()].filter((g) => g !== target);
  const all = [target, ...others];
  const { results: members } = await env.DB.prepare(`SELECT device_id FROM device_sync_members WHERE sync_id IN (${all.map(() => "?").join(",")})`).bind(...all).all();
  const total = new Set([...ids, ...members.map((r) => r.device_id)]).size;
  if (total > MAX_MEMBERS) throw new HttpError(400, `That would make ${total} devices in one group; a group holds at most ${MAX_MEMBERS}.`);
  // Email addresses: an admin's click never moves a mailbox into someone else's hands. If only one of the merged groups has a
  // confirmed address it stays with the merged group; if two or more do, none is kept (the people add theirs again).
  const { results: mails } = await env.DB.prepare(`SELECT sync_id FROM alert_email WHERE sync_id IN (${all.map(() => "?").join(",")})`).bind(...all).all();
  const keepMail = mails.length === 1 ? mails[0].sync_id : null;
  const stmts = [];
  if (!groups.has(target)) stmts.push(env.DB.prepare("INSERT INTO device_syncs (id) VALUES (?)").bind(target));
  if (mails.length > 1) stmts.push(env.DB.prepare(`DELETE FROM alert_email WHERE sync_id IN (${all.map(() => "?").join(",")})`).bind(...all));
  stmts.push(env.DB.prepare(`DELETE FROM alert_email_pending WHERE sync_id IN (${all.map(() => "?").join(",")})`).bind(...all)); // a link asked for before the merge isn't good any more
  if (keepMail && keepMail !== target) stmts.push(env.DB.prepare("UPDATE alert_email SET sync_id = ? WHERE sync_id = ?").bind(target, keepMail));
  if (keepMail) stmts.push(env.DB.prepare("INSERT INTO alert_prefs (sync_id, email_on) VALUES (?, 1) ON CONFLICT(sync_id) DO UPDATE SET email_on = 1").bind(target));
  if (mails.length > 1) stmts.push(env.DB.prepare("UPDATE alert_prefs SET email_on = 0 WHERE sync_id = ?").bind(target));
  for (const g of others) stmts.push(env.DB.prepare("UPDATE device_sync_members SET sync_id = ?, via = 'admin' WHERE sync_id = ?").bind(target, g));
  for (const g of others) stmts.push(...migrateWhoStmts(env.DB, `g:${g}`, `g:${target}`));
  for (const d of found.filter((x) => !x.sync_id)) stmts.push(env.DB.prepare("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES (?, ?, 'admin')").bind(d.id, target));
  for (const d of found.filter((x) => !x.sync_id)) stmts.push(...migrateWhoStmts(env.DB, `d:${d.id}`, `g:${target}`));
  for (const g of others) stmts.push(env.DB.prepare("DELETE FROM device_syncs WHERE id = ?").bind(g));
  stmts.push(env.DB.prepare("DELETE FROM device_sync_codes WHERE sync_id = ?").bind(target)); // a code shown before the merge isn't good any more
  stmts.push(env.DB.prepare("UPDATE device_syncs SET forced = 1 WHERE id = ?").bind(target));
  await env.DB.batch(stmts);
  await renameGroup(env, target, shared); // everyone in the merged group, the ones who were already in it too
  return json({ ok: true, emails_removed: mails.length > 1 ? mails.length : 0 });
}

/** POST /api/admin/sync/separate { device_id } — take one browser out of its group. */
export async function adminSeparate(request, env, admin) {
  requireAdmin(admin);
  const { device_id } = await body(request);
  if (typeof device_id !== "string" || !(await removeMember(env, device_id))) throw new HttpError(400, "That browser isn't in a group.");
  return json({ ok: true });
}

/** Daily: forget pairing codes that ran out, and groups left with no browser at all (a removed device's row takes its membership with it; this takes the rest, address included). */
export async function cleanup(env) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM device_sync_codes WHERE expires_at <= datetime('now')"),
    env.DB.prepare("DELETE FROM device_syncs WHERE id NOT IN (SELECT sync_id FROM device_sync_members)"),
  ]);
}
