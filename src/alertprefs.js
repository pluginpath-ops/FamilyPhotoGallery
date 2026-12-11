// What a person chooses to hear about (alert_prefs, per sync group) and "Send me a test". Everything is off until switched on, and
// nothing can be switched on without a confirmed address. Turning a switch on never brings a backlog: it starts from now.
import { HttpError, json, body } from "./util.js";
import { requireMember } from "./auth.js";
import { membership, ensureGroup } from "./sync.js";
import { mailConfig, sendMail, MAIL_UNAVAILABLE } from "./mail.js";
import { myTestMessage } from "./messages.js";
import { linkTokens, SWITCHES } from "./alertunsub.js";
import { siteOf, addressOf, readSetting, debounceDays } from "./alertsend.js";
import { sqlTime } from "./alertevents.js";

const ADMIN_SWITCHES = ["a_admin", "a_urgent"];
const nowSec = () => Math.floor(Date.now() / 1000);

const hasAdmin = async (env, syncId) => !!(await env.DB.prepare("SELECT 1 AS x FROM device_sync_members m JOIN devices d ON d.id = m.device_id WHERE m.sync_id = ? AND d.is_admin = 1 AND d.status = 'trusted'").bind(syncId).first());

/** { email_on, a_photos, a_admin, a_urgent, is_admin, debounce_days } for this group: all off when there is no row. */
export async function readPrefs(env, syncId) {
  const [p, admin, days] = await Promise.all([
    env.DB.prepare("SELECT email_on, a_photos, a_admin, a_urgent FROM alert_prefs WHERE sync_id = ?").bind(syncId).first(),
    hasAdmin(env, syncId),
    debounceDays(env),
  ]);
  return { email_on: !!p?.email_on, a_photos: !!p?.a_photos, a_admin: !!p?.a_admin, a_urgent: !!p?.a_urgent, is_admin: admin, debounce_days: days };
}

/** POST /api/alerts/prefs { email_on?, a_photos?, a_admin?, a_urgent? } — booleans; anything else is refused. */
export async function putPrefs(request, env, device) {
  requireMember(device);
  const b = await body(request);
  const keys = Object.keys(b);
  const allowed = ["email_on", ...SWITCHES];
  if (!keys.length || keys.some((k) => !allowed.includes(k) || typeof b[k] !== "boolean")) throw new HttpError(400, "Those choices aren't valid.");
  const syncId = await ensureGroup(env, device.id);
  const mine = await env.DB.prepare("SELECT 1 AS x FROM alert_email WHERE sync_id = ?").bind(syncId).first();
  const turningOn = keys.some((k) => b[k]);
  if (turningOn && !mine) throw new HttpError(409, "Add and confirm your email address first.");
  if (keys.some((k) => b[k] && ADMIN_SWITCHES.includes(k)) && !(await hasAdmin(env, syncId))) throw new HttpError(403, "That one is for admins.");

  const before = await env.DB.prepare("SELECT email_on, a_photos, a_admin, a_urgent FROM alert_prefs WHERE sync_id = ?").bind(syncId).first();
  const was = (k) => !!before?.[k];
  await env.DB.prepare("INSERT OR IGNORE INTO alert_prefs (sync_id) VALUES (?)").bind(syncId).run();
  for (const k of keys) await env.DB.prepare(`UPDATE alert_prefs SET ${k} = ?, updated_at = datetime('now') WHERE sync_id = ?`).bind(b[k] ? 1 : 0, syncId).run(); // k is from the fixed list above

  // Start from now: a switch turned on picks up only what happens after it.
  const nowSql = sqlTime(Date.now());
  await env.DB.prepare(`INSERT OR IGNORE INTO alert_state (sync_id, event_cursor, photo_cursor, since)
      VALUES (?, (SELECT COALESCE(MAX(id), 0) FROM alert_events), (SELECT COALESCE(MAX(id), 0) FROM photos), ?)`).bind(syncId, nowSql).run();
  if (b.a_photos && !was("a_photos")) await env.DB.prepare("UPDATE alert_state SET photo_cursor = (SELECT COALESCE(MAX(id), 0) FROM photos) WHERE sync_id = ?").bind(syncId).run();
  if (b.a_admin && !was("a_admin")) await env.DB.prepare("UPDATE alert_state SET event_cursor = (SELECT COALESCE(MAX(id), 0) FROM alert_events), since = ? WHERE sync_id = ?").bind(nowSql, syncId).run();
  if (b.a_urgent && !was("a_urgent")) {
    for (const cls of ["security", "access"]) {
      await env.DB.prepare("INSERT INTO alert_urgent_state (sync_id, class, cursor) VALUES (?, ?, (SELECT COALESCE(MAX(id), 0) FROM alert_events)) ON CONFLICT(sync_id, class) DO UPDATE SET cursor = excluded.cursor").bind(syncId, cls).run();
    }
  }
  return json({ ok: true, prefs: await readPrefs(env, syncId) });
}

const TEST_LIMITS = [[86400, 3]]; // [window in seconds, allowed] per browser

/** POST /api/alerts/test — one test message to this group's own confirmed address. Skips the debounce, not the confirmation. */
export async function sendMyTest(request, env, device) {
  requireMember(device);
  const m = await membership(env, device.id);
  const row = m && (await env.DB.prepare("SELECT email_enc, email_hash FROM alert_email WHERE sync_id = ?").bind(m.sync_id).first());
  if (!row) throw new HttpError(409, "Add and confirm your email address first.");
  if (!mailConfig(env).configured || (await readSetting(env, "alerts_enabled", "off")) !== "on") throw new HttpError(409, "Email alerts aren't available on this site right now.");
  const key = `alerts-mytest:${device.id}`;
  for (const [secs, max] of TEST_LIMITS) {
    const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND at > ?").bind(key, nowSec() - secs).first()).n;
    if (n >= max) throw new HttpError(429, "That's enough tests for today. Try again tomorrow.");
  }
  await env.DB.prepare("INSERT INTO login_attempts (ip, at) VALUES (?, ?)").bind(key, nowSec()).run();
  const to = await addressOf(env, row);
  if (!to) throw new HttpError(503, MAIL_UNAVAILABLE);
  const r = await sendMail(env, { to, ...myTestMessage({ site: siteOf(env, request), name: m.name, links: await linkTokens(env, m.sync_id, row.email_hash) }) });
  if (!r.ok) throw new HttpError(503, MAIL_UNAVAILABLE); // never the cause
  return json({ ok: true });
}

/**
 * POST /api/visit — the page calls this when it is opened or its tab comes back to the front: a real visit, the only thing that
 * cancels an alert about what the person already saw. (devices.last_seen can't be used: any request refreshes it, including a
 * tab left open in the background.) At most one write every 5 minutes per browser. Viewers have no browser row, so they are refused.
 */
export async function noteVisit(env, device) {
  requireMember(device);
  await env.DB.prepare(`INSERT INTO device_visits (device_id, at) VALUES (?1, datetime('now'))
      ON CONFLICT(device_id) DO UPDATE SET at = excluded.at WHERE device_visits.at <= datetime('now', '-5 minutes')`).bind(device.id).run();
  return json({ ok: true });
}
