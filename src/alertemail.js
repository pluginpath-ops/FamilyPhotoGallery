// An optional email address for a sync group, confirmed by a link before anything is ever sent to it (alerts plan, PR 3).
//
// How it works:
//   - A signed-in family browser types an address. We keep it encrypted (ALERTS_KEY) in `alert_email_pending` together with a
//     keyed hash of a random one-use token, and send ONE message: the confirmation link. Nothing else goes to an unconfirmed address.
//   - The link (`/#/alerts/confirm?t=…`) opens a page of the site that shows a button; only the button (a POST) confirms, so a mail
//     scanner that opens the link changes nothing. The token works once, for 24 hours, and only its keyed hash is stored.
//   - "Confirmed" is shown only once that has happened. Until then the screen says the link was sent and is waiting.
//   - If the address is already confirmed for ANOTHER group, using the link offers to join that group (the browser that asked
//     leaves its own group and takes this one's settings and name): that is how a new phone joins a person's alerts without the old one.
//   - Addresses are never returned by any route (only a masked hint such as j***@g***.com), never logged, never in a message
//     except as the recipient, and never used by the sweep before confirmation.
//   - Everything is off unless the admin turned Alerts on, mail is set up, and ALERTS_KEY is set.
import { HttpError, json, body } from "./util.js";
import { requireMember, siteSetting } from "./auth.js";
import { encryptText, decryptText, hmacHex, addressHash, alertsKeyOk } from "./alertskey.js";
import { alertsEnabled } from "./alerts.js";
import { mailConfig, sendMail, siteBase, siteLink, renderEmail, cleanAddress, cleanText, MAIL_UNAVAILABLE } from "./mail.js";
import { ensureGroup, membership, joinGroupByEmail, forgetBoard } from "./sync.js";
import { shortUa } from "../public/js/lib/useragent.js";
import { readPrefs } from "./alertprefs.js";

export const TOKEN_HOURS = 24;
// Sending a link to a stranger's address is the abuse to guard against (someone types another person's address), so the
// limits are tight and counted before the send. Keys go in login_attempts (as sync codes and access requests do): they hold
// a browser id, an IP or a keyed hash, never an address.
const NEED = [ // [what, window seconds, allowed]
  ["d", 600, 1], ["d", 86400, 3], // per browser: one in 10 minutes, three a day
  ["i", 86400, 10], // per network address: ten a day
  ["a", 1800, 1], ["a", 86400, 2], // per typed address (hashed): one in 30 minutes, two a day, whoever asks
];
const CONFIRM_WRONG_PER_IP_HOUR = 20;
const TOO_MANY = "Too many links asked for. Please wait a while before asking again. If you didn't get one, check your junk folder first.";

const nowSec = () => Math.floor(Date.now() / 1000);
const clientIp = (request) => request.headers.get("cf-connecting-ip") || "local";
const count = async (env, key, secs) => (await env.DB.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND at > ?").bind(key, nowSec() - secs).first()).n;
const note = (env, key) => env.DB.prepare("INSERT INTO login_attempts (ip, at) VALUES (?, ?)").bind(key, nowSec());

/** j***@g***.com: enough for the person to tell which address it is, no more. */
export function maskAddress(address) {
  const [local, domain] = String(address).split("@");
  if (!local || !domain) return "";
  const dot = domain.lastIndexOf(".");
  return `${local[0]}***@${domain[0]}***${dot > 0 ? domain.slice(dot) : ""}`;
}
const hintOf = async (env, enc) => { try { return maskAddress(await decryptText(env, enc)); } catch { return null; } };

/** Why email can't be used on this site right now (null when it can). Plain words; nothing here is about a person. */
async function unavailable(env) {
  if ((await alertsEnabled(env)) !== true) return "Email alerts aren't turned on for this site.";
  if (!mailConfig(env).configured || !alertsKeyOk(env)) return "Email isn't set up on this site yet.";
  return null;
}

// ---------- tokens ----------
const newToken = () => { const b = new Uint8Array(32); crypto.getRandomValues(b); return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }; // 43 characters
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const tokenHash = (env, t) => hmacHex(env, `confirm-token:${t}`);
const neverMac = (env, emailHash) => hmacHex(env, `never:${emailHash}`);
const sameText = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };

// ---------- what a browser sees ----------
/** GET /api/alerts — the email part of this person's alerts. Never the address: a masked hint, and whether it is confirmed. */
export async function getAlerts(env, device) {
  requireMember(device);
  const why = await unavailable(env);
  const m = await membership(env, device.id);
  let email = { state: "none" };
  if (m) {
    const [ok, wait] = await Promise.all([
      env.DB.prepare("SELECT email_enc FROM alert_email WHERE sync_id = ?").bind(m.sync_id).first(),
      env.DB.prepare("SELECT email_enc, expires_at FROM alert_email_pending WHERE sync_id = ? AND expires_at > datetime('now')").bind(m.sync_id).first(),
    ]);
    if (ok) email = { state: "confirmed", hint: await hintOf(env, ok.email_enc) };
    if (wait) email = { ...email, state: ok ? "confirmed" : "waiting", pending: { hint: await hintOf(env, wait.email_enc), expires_at: wait.expires_at } };
  }
  const prefs = await readPrefs(env, m ? m.sync_id : "none");
  if (device.is_admin) prefs.is_admin = true; // an admin without a group yet still sees the admin switches
  return json({ available: !why, why, email, prefs, sender: mailConfig(env).from, hours: TOKEN_HOURS });
}

// ---------- asking for the link ----------
/** The confirmation message: fixed wording only, the one link, and a way to say "never this address". */
export function confirmMessage(site, confirmUrl, neverUrl) {
  const title = cleanText(site.title, 80) || "Family Photos";
  const m = renderEmail({
    site,
    heading: `Someone, probably you, asked to get email alerts from ${title}.`,
    lines: [{ text: "Confirm my email address", href: confirmUrl }],
    notes: [
      `The link works once and stops working after ${TOKEN_HOURS} hours. Nothing will be sent to this address unless you use it.`,
      "Please check your junk or spam folder. If this message landed there, open it, choose “Not junk” (or “Mark as safe”), and add this sender to your contacts. Otherwise later messages may land in junk too. Some school and work mail does this to new senders.",
      "If you didn't ask for this, just ignore this message: nothing will be sent. To make sure of it, use the link below.",
    ],
    footer: [{ label: "Never email this address", href: neverUrl }],
  });
  return { subject: `${title}: please confirm your email`, fromName: title, ...m };
}

/** POST /api/alerts/email { address } — send the confirmation link. The answer is the same whoever the address belongs to. */
export async function requestEmail(request, env, device) {
  requireMember(device);
  const why = await unavailable(env);
  if (why) throw new HttpError(409, why);
  const b = await body(request);
  const address = cleanAddress(b.address);
  if (!address) throw new HttpError(400, "That doesn't look like an email address. Check it and try again.");
  const hash = await addressHash(env, address);
  const group = await ensureGroup(env, device.id);

  // Already confirmed for this very group: nothing to send.
  const mine = await env.DB.prepare("SELECT 1 AS x FROM alert_email WHERE sync_id = ? AND email_hash = ?").bind(group, hash).first();
  if (mine) return json({ ok: true, already: true });

  const keys = { d: `mailreq:d:${device.id}`, i: `mailreq:i:${clientIp(request)}`, a: `mailreq:a:${hash}` };
  for (const [k, secs, max] of NEED) if ((await count(env, keys[k], secs)) >= max) throw new HttpError(429, TOO_MANY);
  const cap = Math.max(1, Number(await siteSetting(env, "alerts_max_per_day", "300")) || 300);
  if ((await count(env, "mailreq:all", 86400)) >= cap) throw new HttpError(429, "Email is at its limit for today. Please try again tomorrow.");
  await env.DB.batch([note(env, keys.d), note(env, keys.i), note(env, keys.a), note(env, "mailreq:all")]);

  const answer = json({ ok: true, hint: maskAddress(address) });
  // An address that asked never to be emailed gets nothing, and the answer looks the same.
  if (await env.DB.prepare("SELECT 1 AS x FROM alert_suppressed WHERE email_hash = ?").bind(hash).first()) return answer;

  const token = newToken();
  const th = await tokenHash(env, token);
  const expires = new Date(Date.now() + TOKEN_HOURS * 3600_000).toISOString().slice(0, 19).replace("T", " ");
  await env.DB.prepare(`INSERT INTO alert_email_pending (sync_id, device_id, email_enc, email_hash, token_hash, expires_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(sync_id) DO UPDATE SET device_id = excluded.device_id, email_enc = excluded.email_enc, email_hash = excluded.email_hash,
      token_hash = excluded.token_hash, expires_at = excluded.expires_at, created_at = datetime('now')`)
    .bind(group, device.id, await encryptText(env, address), hash, th, expires).run();

  const base = siteBase(env, request);
  const site = { title: env.SITE_TITLE || "Family Photos", base };
  const never = `${hash}.${await neverMac(env, hash)}`;
  const r = await sendMail(env, { to: address, ...confirmMessage(site, siteLink(base, "confirmEmail", token), siteLink(base, "neverEmail", never)) });
  if (!r.ok) {
    await env.DB.prepare("DELETE FROM alert_email_pending WHERE sync_id = ? AND token_hash = ?").bind(group, th).run();
    if (r.code === "suppressed") return answer; // the mail service's own do-not-send list: looks the same too
    throw new HttpError(503, MAIL_UNAVAILABLE); // never the cause
  }
  return answer;
}

/** POST /api/alerts/email/cancel — drop an address that is waiting for its link. */
export async function cancelPending(env, device) {
  requireMember(device);
  const m = await membership(env, device.id);
  if (m) await env.DB.prepare("DELETE FROM alert_email_pending WHERE sync_id = ?").bind(m.sync_id).run();
  return json({ ok: true });
}

/** POST /api/alerts/email/delete — delete this group's address (confirmed and waiting) and turn email off. Any member may. */
export async function deleteEmail(env, device) {
  requireMember(device);
  const m = await membership(env, device.id);
  if (m) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM alert_email WHERE sync_id = ?").bind(m.sync_id),
      env.DB.prepare("DELETE FROM alert_email_pending WHERE sync_id = ?").bind(m.sync_id),
      env.DB.prepare("UPDATE alert_prefs SET email_on = 0 WHERE sync_id = ?").bind(m.sync_id),
      forgetBoard(env), // the group is no longer "verified"
    ]);
  }
  return json({ ok: true });
}

// ---------- the public links (no sign-in: the one-use token is the credential) ----------
const BAD_LINK = "This link has expired or was already used. Ask for a new one on the Alerts page.";

/**
 * POST /api/alerts/public/confirm { t, join? } — the button on the confirm page.
 * → { state: "confirmed", hint } | { state: "join", device, last_seen } (the address already belongs to another group; ask first).
 * Wrong, expired and used tokens look the same, and wrong tries are limited per network address.
 */
export async function confirmEmail(request, env) {
  const ipKey = `mailconfirm:i:${clientIp(request)}`;
  if ((await count(env, ipKey, 3600)) >= CONFIRM_WRONG_PER_IP_HOUR) throw new HttpError(429, "Too many tries. Please wait an hour.");
  const fail = async () => { await note(env, ipKey).run(); throw new HttpError(400, BAD_LINK); };
  if ((await unavailable(env)) !== null) throw new HttpError(409, "Email alerts aren't available on this site right now.");
  const { t, join, peek } = await body(request);
  if (typeof t !== "string" || !TOKEN.test(t)) return fail();
  const th = await tokenHash(env, t);
  const row = await env.DB.prepare("SELECT sync_id, device_id, email_hash, created_at FROM alert_email_pending WHERE token_hash = ? AND expires_at > datetime('now')").bind(th).first();
  if (!row) return fail();
  if (await env.DB.prepare("SELECT 1 AS x FROM alert_suppressed WHERE email_hash = ?").bind(row.email_hash).first()) {
    await env.DB.prepare("DELETE FROM alert_email_pending WHERE token_hash = ?").bind(th).run();
    return fail();
  }
  const other = await env.DB.prepare("SELECT sync_id FROM alert_email WHERE email_hash = ?").bind(row.email_hash).first();
  const elsewhere = other && other.sync_id !== row.sync_id ? other.sync_id : null;

  // Which browser asked, and when, so the person can tell whether it was them (the link is not used up by looking).
  const asker = shortUa((await env.DB.prepare("SELECT ua FROM devices WHERE id = ?").bind(row.device_id).first())?.ua) || "a browser";
  if (peek === true && !elsewhere) return json({ state: "ask", asker, asked_at: row.created_at });
  if (elsewhere && join !== true) {
    // Ask first: it replaces the asking browser's own alert settings.
    const d = await env.DB.prepare(`SELECT d.ua, d.last_seen FROM device_sync_members x JOIN devices d ON d.id = x.device_id WHERE x.sync_id = ? ORDER BY d.last_seen DESC LIMIT 1`).bind(elsewhere).first();
    return json({ state: "join", device: shortUa(d?.ua) || "another browser", last_seen: d?.last_seen || null, asker, asked_at: row.created_at });
  }
  // Single use: whoever deletes the row owns the link.
  const used = await env.DB.prepare("DELETE FROM alert_email_pending WHERE token_hash = ? AND expires_at > datetime('now') RETURNING sync_id, device_id, email_enc, email_hash").bind(th).first();
  if (!used) return fail();
  try {
    if (elsewhere) {
      await joinGroupByEmail(env, used.device_id, elsewhere);
    } else {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM alert_email WHERE sync_id = ?").bind(used.sync_id), // a new address replaces the old one
        env.DB.prepare("INSERT INTO alert_email (sync_id, email_enc, email_hash) VALUES (?, ?, ?)").bind(used.sync_id, used.email_enc, used.email_hash),
        env.DB.prepare("INSERT INTO alert_prefs (sync_id, email_on) VALUES (?, 1) ON CONFLICT(sync_id) DO UPDATE SET email_on = 1").bind(used.sync_id), // the channel only: every "what" switch stays off
        forgetBoard(env), // the group is now "verified"
      ]);
    }
  } catch (e) {
    if (e instanceof HttpError) throw e;
    return fail(); // e.g. the same address was confirmed elsewhere a moment ago
  }
  return json({ state: "confirmed", joined: !!elsewhere, hint: await hintOf(env, used.email_enc) });
}

/** POST /api/alerts/public/never { t } — "Never email this address": keeps only the hash, drops any address waiting or confirmed. */
export async function neverEmail(request, env) {
  const ipKey = `mailconfirm:i:${clientIp(request)}`;
  if ((await count(env, ipKey, 3600)) >= CONFIRM_WRONG_PER_IP_HOUR) throw new HttpError(429, "Too many tries. Please wait an hour.");
  if (!alertsKeyOk(env)) throw new HttpError(409, "Email alerts aren't available on this site right now.");
  const { t } = await body(request);
  const m = /^([0-9a-f]{64})\.([0-9a-f]{64})$/.exec(typeof t === "string" ? t : "");
  if (!m || !sameText(m[2], await neverMac(env, m[1]))) { await note(env, ipKey).run(); throw new HttpError(400, "That link isn't valid."); }
  const hash = m[1];
  const groups = (await env.DB.prepare("SELECT sync_id FROM alert_email WHERE email_hash = ?").bind(hash).all()).results;
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO alert_suppressed (email_hash, reason) VALUES (?, 'never')").bind(hash),
    env.DB.prepare("DELETE FROM alert_email_pending WHERE email_hash = ?").bind(hash),
    env.DB.prepare("DELETE FROM alert_email WHERE email_hash = ?").bind(hash),
    ...groups.map((g) => env.DB.prepare("UPDATE alert_prefs SET email_on = 0 WHERE sync_id = ?").bind(g.sync_id)),
    forgetBoard(env),
  ]);
  return json({ ok: true });
}

/** Daily: forget links that ran out. */
export async function cleanup(env) {
  await env.DB.prepare("DELETE FROM alert_email_pending WHERE expires_at <= datetime('now')").run();
}

/** Admin panel: counts only. */
export async function emailCounts(env) {
  const [a, b] = await Promise.all([env.DB.prepare("SELECT COUNT(*) AS n FROM alert_email").first(), env.DB.prepare("SELECT COUNT(*) AS n FROM alert_email_pending WHERE expires_at > datetime('now')").first()]);
  return { confirmed: a.n, waiting: b.n };
}
