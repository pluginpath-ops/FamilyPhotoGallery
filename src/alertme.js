// "This is me" for someone WITHOUT a confirmed email: they ask an admin to link them to a person, the admin approves or denies
// (a small cousin of Access requests and of the admin grouping browsers). Until approved, "this is me" stays unset.
// With a confirmed email a person chooses for themselves (src/alertprefs.js putMe).
// Limits, as for access requests: one pending request per sync group (a new one replaces it), 3 asks a day per browser, at most
// LINK_MAX_WAITING waiting at once. Nothing here holds an address or free text. A request does note roughly where it was made and whose
// internet connection it came over (askedFrom), for the admin to judge by, until it is answered.
import { HttpError, json, body } from "./util.js";
import { requireMember, requireAdmin, isTrusted } from "./auth.js";
import { ensureGroup, membership, shortUa } from "./sync.js";

export const LINK_MAX_WAITING = 50;
export const LINK_PER_DAY = 3;
const nowSec = () => Math.floor(Date.now() / 1000);

/**
 * The one way a group's "this is me" is set (or cleared, with null): by the person, by an admin's yes, or by an admin. The answer
 * about the face belongs to that person, so it is forgotten when the link changes to someone else or to nobody, and kept when
 * the same person is linked again. (A merge moves the link itself, moveAlertPerson in alertprefs.js, and keeps the answer.)
 */
export const linkPersonStmt = (db, syncId, personId) => db.prepare(`UPDATE alert_prefs SET show_face = CASE WHEN me_person_id IS ?1 THEN show_face ELSE NULL END,
    a_me_tagged = CASE WHEN ?1 IS NULL THEN 0 ELSE a_me_tagged END, a_about_me = CASE WHEN ?1 IS NULL THEN 0 ELSE a_about_me END,
    me_person_id = ?1, updated_at = datetime('now') WHERE sync_id = ?2`).bind(personId, syncId);

const hasEmail = async (env, syncId) => !!(await env.DB.prepare("SELECT 1 AS x FROM alert_email WHERE sync_id = ?").bind(syncId).first());

/** Roughly where a request came from, as Cloudflare tells the Worker: { place: "Springfield, Oregon, US", network: "Example Cable" }, each null if unknown. No IP address. */
export function askedFrom(request) {
  const cf = request.cf || {}, clean = (s) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  const place = [...new Set([cf.city, cf.region, cf.country].map(clean).filter(Boolean))].join(", ").slice(0, 120); // (some cities are their own region)
  return { place: place || null, network: clean(cf.asOrganization).slice(0, 80) || null };
}
export const ASKED_FROM_DAYS = 30; // how long that is kept if nobody answers
/** Daily: forget where old, unanswered requests came from. The request itself stays. */
export const cleanAskedFromStmt = (db) => db.prepare(`UPDATE alert_me_requests SET place = NULL, network = NULL WHERE created_at < datetime('now', '-${ASKED_FROM_DAYS} days') AND (place IS NOT NULL OR network IS NOT NULL)`);

/** POST /api/alerts/me/request { person_id } — only when this group has no confirmed address. */
export async function requestLink(request, env, device) {
  requireMember(device);
  const { person_id } = await body(request);
  if (!Number.isInteger(person_id) || !(await env.DB.prepare("SELECT 1 AS x FROM people WHERE id = ? AND hidden = 0").bind(person_id).first())) throw new HttpError(400, "That person isn't in the family list.");
  const syncId = await ensureGroup(env, device.id);
  if (await hasEmail(env, syncId)) throw new HttpError(409, "You have a confirmed email, so you can choose who you are yourself.");
  const key = `alerts-link:${device.id}`;
  const asked = (await env.DB.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND at > ?").bind(key, nowSec() - 86400).first()).n;
  if (asked >= LINK_PER_DAY) throw new HttpError(429, "That's enough requests for today. Try again tomorrow.");
  const mine = await env.DB.prepare("SELECT 1 AS x FROM alert_me_requests WHERE sync_id = ?").bind(syncId).first();
  if (!mine && (await env.DB.prepare("SELECT COUNT(*) AS n FROM alert_me_requests").first()).n >= LINK_MAX_WAITING) throw new HttpError(429, "Too many requests are waiting for an admin right now. Please try again later.");
  const { place, network } = askedFrom(request);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO login_attempts (ip, at) VALUES (?, ?)").bind(key, nowSec()),
    env.DB.prepare(`INSERT INTO alert_me_requests (sync_id, person_id, device_id, place, network) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(sync_id) DO UPDATE SET person_id = excluded.person_id, device_id = excluded.device_id, place = excluded.place, network = excluded.network,
          created_at = datetime('now')`).bind(syncId, person_id, device.id, place, network),
  ]);
  return json({ ok: true });
}

/** POST /api/alerts/me/request/cancel */
export async function cancelLink(env, device) {
  requireMember(device);
  const syncId = await ensureGroup(env, device.id);
  await env.DB.prepare("DELETE FROM alert_me_requests WHERE sync_id = ?").bind(syncId).run();
  return json({ ok: true });
}

/** The pending request of a group, for its own Alerts screen: { person_id, name } or null. */
export async function pendingLink(env, syncId) {
  const r = await env.DB.prepare("SELECT r.person_id, p.name FROM alert_me_requests r JOIN people p ON p.id = r.person_id WHERE r.sync_id = ? AND p.hidden = 0").bind(syncId).first();
  return r ? { person_id: r.person_id, name: r.name } : null;
}

/**
 * GET /api/admin/alerts/links — who asks to be who, oldest first, with what helps an admin judge it: { id, created_at, person_id, person, who (the
 * browser's name, as Devices shows it), browser ("Chrome on Mac"), browsers (how many are joined), status, since (its first visit), edits,
 * uploads, place, network, taken (someone else is linked to this person already) and taken_by (their name) }.
 */
export async function listLinks(env, device) {
  requireAdmin(device);
  const { results } = await env.DB.prepare(`SELECT r.id, r.created_at, p.id AS person_id, p.name AS person, d.name AS who, d.ua, d.status, d.created_at AS since, r.place, r.network,
      (SELECT COUNT(*) FROM edits e WHERE e.device_id IN (SELECT device_id FROM device_sync_members WHERE sync_id = r.sync_id) AND e.status != 'reverted') AS edits,
      (SELECT COUNT(*) FROM photos ph WHERE ph.uploaded_by IN (SELECT device_id FROM device_sync_members WHERE sync_id = r.sync_id)) AS uploads,
      (SELECT s.name FROM alert_prefs a JOIN device_syncs s ON s.id = a.sync_id WHERE a.me_person_id = r.person_id AND a.sync_id != r.sync_id LIMIT 1) AS taken_by,
      (SELECT COUNT(*) FROM device_sync_members m WHERE m.sync_id = r.sync_id) AS browsers,
      EXISTS (SELECT 1 FROM alert_prefs a WHERE a.me_person_id = r.person_id AND a.sync_id != r.sync_id) AS taken
    FROM alert_me_requests r JOIN people p ON p.id = r.person_id AND p.hidden = 0 LEFT JOIN devices d ON d.id = r.device_id ORDER BY r.id`).all();
  return json({ requests: results.map(({ ua, ...r }) => ({ ...r, browser: shortUa(ua) || null, taken: !!r.taken })), max: LINK_MAX_WAITING }, { headers: { "cache-control": "private, no-store" } });
}

/** POST /api/admin/alerts/links/:id { action: 'approve' | 'deny' } */
export async function decideLink(request, env, device, id) {
  requireAdmin(device);
  const { action } = await body(request);
  const r = await env.DB.prepare("SELECT id, sync_id, person_id FROM alert_me_requests WHERE id = ?").bind(Number(id)).first();
  if (!r) throw new HttpError(404, "No such request");
  if (action === "approve") {
    if (!(await env.DB.prepare("SELECT 1 AS x FROM people WHERE id = ? AND hidden = 0").bind(r.person_id).first())) throw new HttpError(409, "That person is no longer in the family list.");
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO alert_prefs (sync_id) VALUES (?)").bind(r.sync_id),
      linkPersonStmt(env.DB, r.sync_id, r.person_id),
      env.DB.prepare("DELETE FROM alert_me_requests WHERE id = ?").bind(r.id),
    ]);
  } else if (action === "deny") {
    await env.DB.prepare("DELETE FROM alert_me_requests WHERE id = ?").bind(r.id).run();
  } else throw new HttpError(400, "Approve or deny.");
  return json({ ok: true });
}

/**
 * GET /api/me/person — who this browser's group says it is, for Profile & Theme: { me: { id, name } | null, show_face: null (not answered) | 0 | 1, request: { person_id, name } | null,
 * can_choose } (can_choose: a confirmed email, so the person picks for themselves; otherwise they ask an admin). Works whether or not email alerts are on.
 */
export async function myPerson(env, device) {
  requireMember(device);
  const syncId = await ensureGroup(env, device.id);
  const row = await env.DB.prepare("SELECT p.id, p.name, a.show_face FROM alert_prefs a JOIN people p ON p.id = a.me_person_id AND p.hidden = 0 WHERE a.sync_id = ?").bind(syncId).first();
  return json({ me: row ? { id: row.id, name: row.name } : null, show_face: row ? row.show_face : null, request: await pendingLink(env, syncId), can_choose: isTrusted(device) && (await hasEmail(env, syncId)) });
}

/** POST /api/me/face { on }: show the linked person's face on your own circle, or your initial. Only for your own group: an admin can't answer for someone. */
export async function setFace(request, env, device) {
  requireMember(device);
  const { on } = await body(request);
  if (typeof on !== "boolean") throw new HttpError(400, "On or off.");
  const m = await membership(env, device.id);
  const saved = m && (await env.DB.prepare(`UPDATE alert_prefs SET show_face = ?, updated_at = datetime('now')
    WHERE sync_id = ? AND me_person_id IN (SELECT id FROM people WHERE hidden = 0) RETURNING show_face`).bind(on ? 1 : 0, m.sync_id).first());
  if (!saved) throw new HttpError(409, "Choose who you are first.");
  return json({ ok: true, show_face: saved.show_face });
}

/** Who this browser's group says it is, and how many browsers are in it, for `me` in the boot answer: { person_id | null, show_face, devices }. One row, always. */
export const linkedStatement = (db, device) => db.prepare(`SELECT p.id AS person_id, CASE WHEN p.id IS NULL THEN NULL ELSE a.show_face END AS show_face, (SELECT COUNT(*) FROM device_sync_members WHERE sync_id = g.id) AS devices
  FROM (SELECT ? AS id) g LEFT JOIN alert_prefs a ON a.sync_id = g.id LEFT JOIN people p ON p.id = a.me_person_id AND p.hidden = 0`).bind(device.sync_id || null);

/**
 * Admin helper: proactively link a browser (its sync group) to a person in the family list, or clear the link when
 * `personId` is null. Kept in alertme.js so alert_prefs stays inside the alerts code.
 */
export async function linkDevicePerson(env, deviceId, personId) {
  if (personId === null || personId === "") {
    const m = await membership(env, deviceId);
    if (!m) return;
    await linkPersonStmt(env.DB, m.sync_id, null).run();
    return;
  }
  const pid = Number(personId);
  if (!Number.isInteger(pid) || !(await env.DB.prepare("SELECT 1 AS x FROM people WHERE id = ? AND hidden = 0").bind(pid).first())) throw new HttpError(400, "That person isn't in the family list.");
  const syncId = await ensureGroup(env, deviceId);
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO alert_prefs (sync_id) VALUES (?)").bind(syncId),
    linkPersonStmt(env.DB, syncId, pid),
    env.DB.prepare("DELETE FROM alert_me_requests WHERE sync_id = ?").bind(syncId),
  ]);
}

/** Admin helper: Map(sync_id -> { id, name }) for sync groups linked to a person, for Admin → Devices. */
export async function linkedPeopleBySync(env) {
  const { results } = await env.DB.prepare("SELECT a.sync_id, p.id, p.name FROM alert_prefs a JOIN people p ON p.id = a.me_person_id AND p.hidden = 0 WHERE a.me_person_id IS NOT NULL").all();
  return new Map(results.map((r) => [r.sync_id, { id: r.id, name: r.name }]));
}
