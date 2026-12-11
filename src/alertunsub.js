// The footer links of every alert message: signed tokens, and the public routes that act on them.
//
// A token is `purpose.syncId.switch.signature`: HMAC(ALERTS_KEY, purpose | sync group | switch | the group's current address hash).
// It holds no address and needs no stored row; it works until that address is removed or replaced (then it stops working, which is
// the point). Purposes: `all` (turn email off, keep the address), `type` (turn one switch off), `remove` (delete the address,
// the switches and the follows). A GET of the page only shows a button; a POST acts, so mail scanners that open links change nothing.
// The provider's one-click List-Unsubscribe POST (no custom header, so it sits outside the usual x-requested-with check) can only
// do `all`.
import { HttpError, json, body } from "./util.js";
import { hmacHex, alertsKeyOk } from "./alertskey.js";
import { forgetBoard } from "./sync.js";
import { UNSUB_TOKEN } from "./mail.js";
import { WORDING } from "./messages.js";

/** The switches a link or a person may turn off. (Later steps add theirs here.) */
export const SWITCHES = ["a_photos", "a_tags", "a_me_tagged", "a_answers", "a_about_me", "a_mine", "a_all_asks", "a_admin", "a_urgent"];
const WRONG_PER_IP_HOUR = 20;
const nowSec = () => Math.floor(Date.now() / 1000);
const clientIp = (request) => request.headers.get("cf-connecting-ip") || "local";

const sameText = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const macOf = (env, purpose, syncId, sw, emailHash) => hmacHex(env, `unsub:${purpose}:${syncId}:${sw}:${emailHash}`);

/** A signed token for this group's current address. */
export async function makeToken(env, purpose, syncId, emailHash, sw = "x") {
  if (!["all", "type", "remove"].includes(purpose)) throw new Error("bad purpose");
  if (purpose === "type" && !SWITCHES.includes(sw)) throw new Error("bad switch");
  return `${purpose}.${syncId}.${purpose === "type" ? sw : "x"}.${await macOf(env, purpose, syncId, purpose === "type" ? sw : "x", emailHash)}`;
}

/** All the footer tokens of a message: { all, remove, type: { a_photos, … } }. */
export async function linkTokens(env, syncId, emailHash) {
  const type = {};
  for (const sw of SWITCHES) type[sw] = await makeToken(env, "type", syncId, emailHash, sw);
  return { all: await makeToken(env, "all", syncId, emailHash), remove: await makeToken(env, "remove", syncId, emailHash), type };
}

/** Tokens of the right shape that point nowhere: for the admin's preview, which must never hold a working link. */
export function sampleTokens() {
  const z = "0".repeat(64), id = "0".repeat(32);
  const type = Object.fromEntries(SWITCHES.map((sw) => [sw, `type.${id}.${sw}.${z}`]));
  return { all: `all.${id}.x.${z}`, remove: `remove.${id}.x.${z}`, type };
}

/** { purpose, syncId, sw } when the signature is right for the group's current address, else null. */
async function readToken(env, t) {
  if (typeof t !== "string" || !UNSUB_TOKEN.test(t)) return null;
  const [purpose, syncId, sw, mac] = t.split(".");
  const row = await env.DB.prepare("SELECT email_hash FROM alert_email WHERE sync_id = ?").bind(syncId).first();
  if (!row) return null;
  if (purpose === "type" && !SWITCHES.includes(sw)) return null;
  return sameText(mac, await macOf(env, purpose, syncId, sw, row.email_hash)) ? { purpose, syncId, sw } : null;
}

async function act(env, { purpose, syncId, sw }) {
  if (purpose === "all") {
    await env.DB.prepare("UPDATE alert_prefs SET email_on = 0 WHERE sync_id = ?").bind(syncId).run();
  } else if (purpose === "type") {
    await env.DB.prepare(`UPDATE alert_prefs SET ${sw} = 0 WHERE sync_id = ?`).bind(syncId).run(); // sw is from SWITCHES, never from the request
  } else {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM alert_email WHERE sync_id = ?").bind(syncId),
      env.DB.prepare("DELETE FROM alert_email_pending WHERE sync_id = ?").bind(syncId),
      env.DB.prepare("DELETE FROM alert_follows WHERE sync_id = ?").bind(syncId),
      env.DB.prepare("DELETE FROM alert_me_requests WHERE sync_id = ?").bind(syncId),
      env.DB.prepare("DELETE FROM alert_prefs WHERE sync_id = ?").bind(syncId),
      env.DB.prepare("DELETE FROM alert_state WHERE sync_id = ?").bind(syncId),
      env.DB.prepare("DELETE FROM alert_urgent_state WHERE sync_id = ?").bind(syncId),
      forgetBoard(env), // the group is no longer "verified"
    ]);
  }
}

const tooMany = async (env, request) => (await env.DB.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND at > ?").bind(`unsub:i:${clientIp(request)}`, nowSec() - 3600).first()).n >= WRONG_PER_IP_HOUR;
const noteWrong = (env, request) => env.DB.prepare("INSERT INTO login_attempts (ip, at) VALUES (?, ?)").bind(`unsub:i:${clientIp(request)}`, nowSec()).run();
const BAD = "This link isn't valid any more. The address may have been removed. You can change your alerts any time on the Alerts page.";

/** POST /api/alerts/public/unsub { t, peek? } — the button on the page the footer links open. `peek` only says what the button will do. */
export async function unsubRoute(request, env) {
  if (!alertsKeyOk(env)) throw new HttpError(409, "Email alerts aren't available on this site right now.");
  if (await tooMany(env, request)) throw new HttpError(429, "Too many tries. Please wait an hour.");
  const { t, peek } = await body(request);
  const tok = await readToken(env, t);
  if (!tok) { await noteWrong(env, request); throw new HttpError(400, BAD); }
  const what = tok.purpose === "type" ? WORDING.switches[tok.sw] : null;
  if (peek === true) return json({ purpose: tok.purpose, what });
  await act(env, tok);
  return json({ ok: true, purpose: tok.purpose, what });
}

/** POST /api/alerts/public/one-click?t=… — the mail provider's List-Unsubscribe-Post. Only ever turns email off; keeps the address. */
export async function oneClickRoute(request, env, url) {
  if (!alertsKeyOk(env)) throw new HttpError(409, "Not available");
  if (await tooMany(env, request)) throw new HttpError(429, "Too many tries");
  const tok = await readToken(env, url.searchParams.get("t"));
  if (!tok || tok.purpose !== "all") { await noteWrong(env, request); throw new HttpError(400, "Not valid"); }
  await act(env, tok);
  return json({ ok: true });
}

/** GET of the same address (someone opened it in a browser): send them to the page with the button. Never acts. */
export function oneClickPage(url) {
  const t = url.searchParams.get("t") || "";
  if (!UNSUB_TOKEN.test(t)) throw new HttpError(404, "Not found");
  return new Response(null, { status: 302, headers: { location: `/#/alerts/unsub?t=${t}` } });
}
