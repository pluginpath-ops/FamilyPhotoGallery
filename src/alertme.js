// "This is me" for someone WITHOUT a confirmed email: they ask an admin to link them to a person, the admin approves or denies
// (a small cousin of Access requests and of the admin grouping browsers). Until approved, "this is me" stays unset.
// With a confirmed email a person chooses for themselves (src/alertprefs.js putMe).
// Limits, as for access requests: one pending request per sync group (a new one replaces it), 3 asks a day per browser, at most
// LINK_MAX_WAITING waiting at once. Nothing here holds an address or free text.
import { HttpError, json, body } from "./util.js";
import { requireMember, requireAdmin, isTrusted } from "./auth.js";
import { ensureGroup, membership } from "./sync.js";

export const LINK_MAX_WAITING = 50;
export const LINK_PER_DAY = 3;
const nowSec = () => Math.floor(Date.now() / 1000);

const hasEmail = async (env, syncId) => !!(await env.DB.prepare("SELECT 1 AS x FROM alert_email WHERE sync_id = ?").bind(syncId).first());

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
  await env.DB.batch([
    env.DB.prepare("INSERT INTO login_attempts (ip, at) VALUES (?, ?)").bind(key, nowSec()),
    env.DB.prepare(`INSERT INTO alert_me_requests (sync_id, person_id, device_id) VALUES (?, ?, ?)
        ON CONFLICT(sync_id) DO UPDATE SET person_id = excluded.person_id, device_id = excluded.device_id, created_at = datetime('now')`).bind(syncId, person_id, device.id),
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

/** GET /api/admin/alerts/links — [{ id, person, who, browsers, taken, created_at }] oldest first. `who` is a browser's name (as Devices shows it). */
export async function listLinks(env, device) {
  requireAdmin(device);
  const { results } = await env.DB.prepare(`SELECT r.id, r.created_at, p.id AS person_id, p.name AS person, d.name AS who,
      (SELECT COUNT(*) FROM device_sync_members m WHERE m.sync_id = r.sync_id) AS browsers,
      EXISTS (SELECT 1 FROM alert_prefs a WHERE a.me_person_id = r.person_id AND a.sync_id != r.sync_id) AS taken
    FROM alert_me_requests r JOIN people p ON p.id = r.person_id AND p.hidden = 0 LEFT JOIN devices d ON d.id = r.device_id ORDER BY r.id`).all();
  return json({ requests: results.map((r) => ({ ...r, taken: !!r.taken })), max: LINK_MAX_WAITING });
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
      env.DB.prepare("UPDATE alert_prefs SET me_person_id = ?, updated_at = datetime('now') WHERE sync_id = ?").bind(r.person_id, r.sync_id),
      env.DB.prepare("DELETE FROM alert_me_requests WHERE id = ?").bind(r.id),
    ]);
  } else if (action === "deny") {
    await env.DB.prepare("DELETE FROM alert_me_requests WHERE id = ?").bind(r.id).run();
  } else throw new HttpError(400, "Approve or deny.");
  return json({ ok: true });
}

/**
 * GET /api/me/person — who this browser's group says it is, for Profile & Theme: { me: { id, name } | null, request: { person_id, name } | null,
 * can_choose } (can_choose: a confirmed email, so the person picks for themselves; otherwise they ask an admin). Works whether or not email alerts are on.
 */
export async function myPerson(env, device) {
  requireMember(device);
  const syncId = await ensureGroup(env, device.id);
  const row = await env.DB.prepare("SELECT p.id, p.name FROM alert_prefs a JOIN people p ON p.id = a.me_person_id AND p.hidden = 0 WHERE a.sync_id = ?").bind(syncId).first();
  return json({ me: row ? { id: row.id, name: row.name } : null, request: await pendingLink(env, syncId), can_choose: isTrusted(device) && (await hasEmail(env, syncId)) });
}

/** Who this browser's group says it is, and how many browsers are in it, for `me` in the boot answer: { person_id | null, devices }. One row, always. */
export const linkedStatement = (db, device) => db.prepare(`SELECT p.id AS person_id, (SELECT COUNT(*) FROM device_sync_members WHERE sync_id = g.id) AS devices
  FROM (SELECT ? AS id) g LEFT JOIN alert_prefs a ON a.sync_id = g.id LEFT JOIN people p ON p.id = a.me_person_id AND p.hidden = 0`).bind(device.sync_id || null);

/**
 * Admin helper: proactively link a browser (its sync group) to a person in the family list, or clear the link when
 * `personId` is null. Kept in alertme.js so alert_prefs stays inside the alerts code.
 */
export async function linkDevicePerson(env, deviceId, personId) {
  if (personId === null || personId === "") {
    const m = await membership(env, deviceId);
    if (!m) return;
    await env.DB.prepare("UPDATE alert_prefs SET me_person_id = NULL, a_me_tagged = 0, a_about_me = 0, updated_at = datetime('now') WHERE sync_id = ?").bind(m.sync_id).run();
    return;
  }
  const pid = Number(personId);
  if (!Number.isInteger(pid) || !(await env.DB.prepare("SELECT 1 AS x FROM people WHERE id = ? AND hidden = 0").bind(pid).first())) throw new HttpError(400, "That person isn't in the family list.");
  const syncId = await ensureGroup(env, deviceId);
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO alert_prefs (sync_id) VALUES (?)").bind(syncId),
    env.DB.prepare("UPDATE alert_prefs SET me_person_id = ?, updated_at = datetime('now') WHERE sync_id = ?").bind(pid, syncId),
    env.DB.prepare("DELETE FROM alert_me_requests WHERE sync_id = ?").bind(syncId),
  ]);
}

/** Admin helper: Map(sync_id -> { id, name }) for sync groups linked to a person, for Admin → Devices. */
export async function linkedPeopleBySync(env) {
  const { results } = await env.DB.prepare("SELECT a.sync_id, p.id, p.name FROM alert_prefs a JOIN people p ON p.id = a.me_person_id AND p.hidden = 0 WHERE a.me_person_id IS NOT NULL").all();
  return new Map(results.map((r) => [r.sync_id, { id: r.id, name: r.name }]));
}
