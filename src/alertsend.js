// What the sweep and the quick alerts share: settings, who may be mailed, and the site's own title and address.
// Only CONFIRMED addresses are ever returned (the join on alert_email), never one on the do-not-send list, and only for a group
// that still has a browser that could use the site. Addresses are decrypted one at a time, only to send, and never logged.
import { decryptText } from "./alertskey.js";
import { siteBase } from "./mail.js";

/** A setting, read fresh (cron runs are short-lived; nothing here is hot). */
export async function readSetting(env, key, fallback) {
  return (await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first())?.value ?? fallback;
}
export const writeSetting = (env, key, value) =>
  env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, String(value)).run();

export const enabled = async (env) => (await readSetting(env, "alerts_enabled", "off")) === "on";
export const dryRun = async (env) => (await readSetting(env, "alerts_dry_run", "off")) === "on";
export const intSetting = async (env, key, fallback, min, max) => {
  const n = Number(await readSetting(env, key, ""));
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};
export const debounceDays = (env) => intSetting(env, "alerts_debounce_days", 7, 1, 30);

/** { title, base } for links and layout. The address comes only from SITE_URL (the hourly run has no request) or, in a request, the request's own host. */
export function siteOf(env, request) {
  return { title: env.SITE_TITLE || "Family Photos", base: siteBase(env, request) };
}

/**
 * Groups that may be mailed for a switch, one row each: { sync_id, name, email_enc, email_hash }.
 * `flag` is a column name from a fixed list, never from a request. Admin-only switches need a trusted admin browser in the group.
 */
export async function recipients(env, flag, { adminOnly = false } = {}) {
  if (!["a_photos", "a_admin", "a_urgent"].includes(flag)) throw new Error("bad flag");
  const member = adminOnly ? "d.is_admin = 1 AND d.status = 'trusted'" : "d.status IN ('trusted', 'untrusted')";
  const { results } = await env.DB.prepare(`SELECT p.sync_id, s.name, ae.email_enc, ae.email_hash
      FROM alert_prefs p JOIN device_syncs s ON s.id = p.sync_id JOIN alert_email ae ON ae.sync_id = p.sync_id
      WHERE p.email_on = 1 AND p.${flag} = 1
        AND NOT EXISTS (SELECT 1 FROM alert_suppressed x WHERE x.email_hash = ae.email_hash)
        AND EXISTS (SELECT 1 FROM device_sync_members m JOIN devices d ON d.id = m.device_id WHERE m.sync_id = p.sync_id AND ${member})`).all();
  return results;
}

/** Every "what" switch the hourly digest reads (the quick one, a_urgent, has its own path in src/urgent.js). */
export const DIGEST_FLAGS = ["a_photos", "a_tags", "a_me_tagged", "a_answers", "a_about_me", "a_mine", "a_all_asks", "a_admin"];

/**
 * Groups that may get the ordinary digest, one row each: { sync_id, name, email_enc, email_hash, me_person_id, <every flag>, has_admin }.
 * Same rules as recipients(): the channel on, a CONFIRMED address, not on the do-not-send list, a browser that is still a member
 * (not blocked, not view-only). The admin-only and "about me" switches are checked by the caller against has_admin / me_person_id.
 */
export async function digestRecipients(env) {
  const { results } = await env.DB.prepare(`SELECT p.sync_id, s.name, ae.email_enc, ae.email_hash, p.me_person_id, ${DIGEST_FLAGS.map((f) => `p.${f}`).join(", ")},
        EXISTS (SELECT 1 FROM device_sync_members m JOIN devices d ON d.id = m.device_id WHERE m.sync_id = p.sync_id AND d.is_admin = 1 AND d.status = 'trusted') AS has_admin
      FROM alert_prefs p JOIN device_syncs s ON s.id = p.sync_id JOIN alert_email ae ON ae.sync_id = p.sync_id
      WHERE p.email_on = 1 AND (${DIGEST_FLAGS.map((f) => `p.${f} = 1`).join(" OR ")})
        AND NOT EXISTS (SELECT 1 FROM alert_suppressed x WHERE x.email_hash = ae.email_hash)
        AND EXISTS (SELECT 1 FROM device_sync_members m JOIN devices d ON d.id = m.device_id WHERE m.sync_id = p.sync_id AND d.status IN ('trusted', 'untrusted'))`).all();
  return results;
}

/** The address, only inside the sender. A key problem or a damaged value returns null (that group is skipped, nothing is logged). */
export async function addressOf(env, row) {
  try { return await decryptText(env, row.email_enc); } catch { return null; }
}

// ---------- the site-wide daily count of alert messages (login_attempts holds it, as the other limits do; keys never hold an address) ----------
const nowSec = () => Math.floor(Date.now() / 1000);
export const sentToday = async (env) => (await env.DB.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE ip = 'alertsent:all' AND at > ?").bind(nowSec() - 86400).first()).n;
export const noteSent = (env) => env.DB.prepare("INSERT INTO login_attempts (ip, at) VALUES ('alertsent:all', ?)").bind(nowSec()).run();
