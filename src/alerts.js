// Admin → Site settings → Alerts: the site-wide switch, the mail status, and "Send a test". Nothing here sends to a family member:
// the only message is the admin's own test, to an address the admin types (never stored, never logged, never returned).
import { HttpError, json, body } from "./util.js";
import { requireAdmin, siteSetting, forgetSetting } from "./auth.js";
import { mailConfig, mailStatus, sendMail, siteBase, testMessage, cleanAddress, MAIL_STATUS_TEXT } from "./mail.js";
import { alertsKeyOk } from "./alertskey.js";
import { emailCounts } from "./alertemail.js";
import { sweep, lastRun } from "./sweep.js";
import { readSetting, debounceDays, siteOf } from "./alertsend.js";

export const alertsEnabled = async (env) => (await siteSetting(env, "alerts_enabled", "off")) === "on";

const nowSec = () => Math.floor(Date.now() / 1000);
const TEST_LIMITS = [[3600, 5], [86400, 20]]; // [window in seconds, tests allowed] per admin browser

/** GET /api/admin/alerts */
export async function getAlerts(env, device) {
  requireAdmin(device);
  const cfg = mailConfig(env);
  return json({
    enabled: await alertsEnabled(env),
    provider: cfg.provider,
    from: cfg.from, // the sending address (a site address, not a person's)
    configured: cfg.configured,
    key_set: alertsKeyOk(env), // yes or no; the key itself never leaves the Worker
    status: await mailStatus(env),
    counts: await emailCounts(env), // how many addresses are confirmed or waiting for their link: numbers only, never who
    debounce_days: await debounceDays(env),
    dry_run: (await readSetting(env, "alerts_dry_run", "off")) === "on",
    site_url_set: siteUrlOk(env), // the hourly run has no request, so it needs SITE_URL to build links
    last_run: await lastRun(env), // numbers from the last hourly run (never who)
  });
}

const siteUrlOk = (env) => { try { return !!env.SITE_URL && !!siteOf(env); } catch { return false; } };

/** POST /api/admin/alerts { enabled?: boolean, dry_run?: boolean, debounce_days?: 1 to 30 } */
export async function putAlerts(request, env, device) {
  requireAdmin(device);
  const b = await body(request);
  const keys = ["enabled", "dry_run", "debounce_days"].filter((k) => b[k] !== undefined);
  if (!keys.length) throw new HttpError(400, "Nothing to save");
  if (b.enabled !== undefined && typeof b.enabled !== "boolean") throw new HttpError(400, "enabled must be true or false");
  if (b.dry_run !== undefined && typeof b.dry_run !== "boolean") throw new HttpError(400, "dry_run must be true or false");
  if (b.debounce_days !== undefined && !(Number.isInteger(b.debounce_days) && b.debounce_days >= 1 && b.debounce_days <= 30)) throw new HttpError(400, "debounce_days must be a whole number from 1 to 30");
  const save = (key, value) => env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, value).run();
  if (b.enabled !== undefined) { await save("alerts_enabled", b.enabled ? "on" : "off"); forgetSetting("alerts_enabled"); }
  if (b.dry_run !== undefined) await save("alerts_dry_run", b.dry_run ? "on" : "off");
  if (b.debounce_days !== undefined) await save("alerts_debounce_days", String(b.debounce_days));
  return json({ ok: true });
}

/** GET /api/admin/alerts/preview — what the next hourly run WOULD send, worked out now, sending and changing nothing. Numbers and sample wording only. */
export async function preview(request, env, device) {
  requireAdmin(device);
  let site;
  try { site = siteOf(env, request); } catch (e) { return json({ ok: false, message: e.message }); }
  const r = await sweep(env, { dry: true, site, record: false });
  return json({ ok: true, enabled: await alertsEnabled(env), ...r });
}

/** POST /api/admin/alerts/test { to } — one clearly labelled test message, to an address the admin owns. */
export async function sendTest(request, env, device) {
  requireAdmin(device);
  const b = await body(request);
  const to = cleanAddress(b.to);
  if (!to) throw new HttpError(400, "That doesn't look like an email address");
  const key = `alerts-test:${device.id}`; // the browser, never the address
  for (const [secs, max] of TEST_LIMITS) {
    const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND at > ?").bind(key, nowSec() - secs).first()).n;
    if (n >= max) throw new HttpError(429, "Too many test messages. Try again later.");
  }
  await env.DB.prepare("INSERT INTO login_attempts (ip, at) VALUES (?, ?)").bind(key, nowSec()).run();
  const cfg = mailConfig(env);
  if (!cfg.configured) return json({ ok: false, code: "not_configured", message: MAIL_STATUS_TEXT.not_configured });
  const site = { title: env.SITE_TITLE || "Family Photos", base: siteBase(env, request) };
  const r = await sendMail(env, { to, ...testMessage(site) });
  return json({ ok: r.ok, code: r.code, message: r.ok ? "Sent. Check that mailbox, including its spam folder." : MAIL_STATUS_TEXT[r.code] });
}
