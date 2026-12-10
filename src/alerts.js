// Admin → Alerts: the site-wide switch, the mail status, and "Send a test". Nothing here sends to a family member:
// the only message is the admin's own test, to an address the admin types (never stored, never logged, never returned).
import { HttpError, json, body } from "./util.js";
import { requireAdmin, siteSetting, forgetSetting } from "./auth.js";
import { mailConfig, mailStatus, sendMail, siteBase, testMessage, cleanAddress, MAIL_STATUS_TEXT } from "./mail.js";
import { alertsKeyOk } from "./alertskey.js";
import { emailCounts } from "./alertemail.js";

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
  });
}

/** POST /api/admin/alerts { enabled: boolean } */
export async function putAlerts(request, env, device) {
  requireAdmin(device);
  const b = await body(request);
  if (typeof b.enabled !== "boolean") throw new HttpError(400, "enabled must be true or false");
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('alerts_enabled', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(b.enabled ? "on" : "off").run();
  forgetSetting("alerts_enabled");
  return json({ ok: true });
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
