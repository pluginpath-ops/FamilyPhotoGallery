// Sending email, in one small place. Two adapters behind one function, chosen by the MAIL_PROVIDER var:
//   "cloudflare" (default): Cloudflare Email Service through a `send_email` binding named EMAIL (env.EMAIL.send). No key to keep.
//   "resend": Resend's HTTPS API over fetch, with the RESEND_API_KEY secret. Only if Cloudflare's mail doesn't deliver well.
//   "fake": local development only (needs ALLOW_HTTP=1): sends nothing, keeps the message in memory, and lets the dev panel
//           show every status (an address whose name part contains `needs_paid`, `domain_unverified` and so on fails that way).
// MAIL_FROM (var) is the sending address, e.g. alerts@mail.example.com. Names only here: values live in the Wrangler config
// (vars) or `wrangler secret put` (RESEND_API_KEY), never in this repo.
//
// Rules this file keeps for everything that will be sent (see docs/plans/alerts-plan.md, sections 4.2 and 6.2):
//   - no raw MIME and no header built from free text: both adapters take structured fields; addresses and header values
//     with a line break or control character are refused;
//   - a message holds fixed wording plus the recipient's own display name (escaped); links are only the site's own;
//   - nothing in the last-result record or the logs holds an address.
import { HttpError, nowIso } from "./util.js";

/** What went wrong, in our own words. `ok` is the all-clear; `not_configured` is worked out live, never stored. */
export const MAIL_CODES = ["ok", "needs_paid", "domain_unverified", "binding_misconfigured", "limited", "suppressed", "failed"];

/** The plain-words status shown to the admin. The one for needs_paid is the owner-approved wording (alerts plan, PR 2). */
export const MAIL_STATUS_TEXT = {
  ok: "The last message was accepted by the mail service.",
  needs_paid: "Your Cloudflare account needs the Workers Paid plan to email people whose addresses aren't verified on this account. Messages to your own verified address still work. See “What to do by hand” in the README.",
  domain_unverified: "The sending address isn't verified yet. In the Cloudflare dashboard (Email Service, Email Sending), the sending subdomain must show as verified, and MAIL_FROM must be an address on it. See “What to do by hand” in the README.",
  binding_misconfigured: "This site's mail setup doesn't match the account: the send_email binding may limit who it can email or send as, or the Resend key is wrong. Check the binding or key in your Wrangler config. See “What to do by hand” in the README.",
  limited: "The mail service says too many messages were sent. Wait a while and try again. Cloudflare can raise the limit on request.",
  suppressed: "The mail service has that address on its do-not-send list (an earlier message bounced or was reported). Try another address.",
  failed: "The mail service refused the message for another reason. The error code is in the Worker's logs (never an address).",
  not_configured: "Email isn't set up on this site yet. Add the send_email binding and MAIL_FROM to the Wrangler config. See “What to do by hand” in the README.",
};

/** What a family member is told when a real send fails: never the cause. */
export const MAIL_UNAVAILABLE = "Email isn't available on this site right now.";

/** Cloudflare's send errors (their `code`) -> our codes. Anything else is `failed`. */
const CLOUDFLARE_CODES = {
  E_RECIPIENT_PLAN_RESTRICTED: "needs_paid",
  E_SENDER_NOT_VERIFIED: "domain_unverified",
  E_RECIPIENT_NOT_ALLOWED: "binding_misconfigured",
  E_DAILY_LIMIT_EXCEEDED: "limited",
  E_RATE_LIMIT_EXCEEDED: "limited",
  E_RECIPIENT_SUPPRESSED: "suppressed",
};

/** The E_… code of an error thrown by env.EMAIL.send (its `code`, or the first one named in its message). */
export function cloudflareErrorCode(e) {
  const direct = typeof e?.code === "string" ? e.code : "";
  const found = direct || /\bE_[A-Z_]+\b/.exec(String(e?.message || ""))?.[0] || "";
  return CLOUDFLARE_CODES[found] || "failed";
}

/** Resend's HTTP answers -> our codes. */
export function resendErrorCode(status, name = "") {
  if (status === 429) return "limited";
  if (status === 401) return "binding_misconfigured"; // missing or wrong API key
  if (status === 403 || /domain/i.test(name)) return "domain_unverified";
  return "failed";
}

// ---------- addresses and text ----------
const LOCAL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

/** One plain address, trimmed and lower-cased, or null. Refuses names, lists, quotes, spaces, control characters and
 * line breaks (header injection), non-ASCII, and anything over 254 characters (64 before the @). */
export function cleanAddress(value) {
  if (typeof value !== "string") return null;
  const s = value.trim().toLowerCase();
  if (!s || s.length > 254) return null;
  const parts = s.split("@");
  if (parts.length !== 2) return null;
  const [local, domain] = parts;
  if (!local || local.length > 64 || !LOCAL.test(local) || local.startsWith(".") || local.endsWith(".") || local.includes("..")) return null;
  const labels = domain.split(".");
  if (labels.length < 2 || !labels.every((l) => l.length >= 1 && l.length <= 63 && LABEL.test(l))) return null;
  if (!/^[a-z]{2,}$|^xn--[a-z0-9-]+$/.test(labels[labels.length - 1])) return null;
  return s;
}

/** A display name made safe for a header or a line of text: no control characters, no quotes or angle brackets, one line, capped. */
export function cleanText(value, max = 40) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029"<>\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();
}

export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Only these headers may be set by a caller; anything else is dropped. (Cloudflare signs them; From/To/Subject/Date are set by the adapter.)
const HEADER_OK = /^(List-Unsubscribe|List-Unsubscribe-Post|List-Id|Precedence|Auto-Submitted|X-[A-Za-z0-9-]+)$/i;
export function cleanHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (!HEADER_OK.test(k) || typeof v !== "string" || /[\u0000-\u001f\u007f]/.test(v) || v.length > 1000) continue;
    out[k] = v;
  }
  return out;
}

// ---------- configuration ----------
export function mailConfig(env) {
  const provider = String(env.MAIL_PROVIDER || "cloudflare").toLowerCase();
  const from = cleanAddress(env.MAIL_FROM || "");
  const dev = env.ALLOW_HTTP === "1";
  let known = ["cloudflare", "resend"].includes(provider) || (provider === "fake" && dev);
  let ready = false;
  if (provider === "cloudflare") ready = typeof env.EMAIL?.send === "function";
  else if (provider === "resend") ready = !!env.RESEND_API_KEY;
  else if (provider === "fake") ready = dev;
  return { provider: known ? provider : "unknown", from, configured: known && ready && !!from };
}

/** Messages the fake adapter kept (local development and tests only). */
export const fakeOutbox = [];

// ---------- the adapters ----------
async function sendCloudflare(env, m) {
  await env.EMAIL.send({ from: m.fromName ? { email: m.from, name: m.fromName } : m.from, to: m.to, subject: m.subject, text: m.text, html: m.html, headers: m.headers });
  return "ok";
}

async function sendResend(env, m) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: m.fromName ? `${m.fromName} <${m.from}>` : m.from, to: [m.to], subject: m.subject, text: m.text, html: m.html, headers: m.headers }),
  });
  if (res.ok) return "ok";
  const detail = await res.json().catch(() => ({}));
  return resendErrorCode(res.status, String(detail?.name || ""));
}

async function sendFake(env, m) {
  const local = m.to.split("@")[0];
  const code = MAIL_CODES.find((c) => c !== "ok" && local.includes(c));
  if (code) return code;
  fakeOutbox.push({ ...m });
  if (fakeOutbox.length > 50) fakeOutbox.shift();
  return "ok";
}

/** { ok, code }. Never throws, never logs or returns an address. Records the result as the site's last mail status. */
export async function sendMail(env, message) {
  const cfg = mailConfig(env);
  const to = cleanAddress(message?.to);
  const subject = cleanText(message?.subject, 200);
  let code;
  if (!cfg.configured) code = "not_configured";
  else if (!to || !subject || typeof message.text !== "string" || typeof message.html !== "string") code = "failed";
  else {
    const m = { from: cfg.from, fromName: cleanText(message.fromName, 60), to, subject, text: message.text, html: message.html, headers: cleanHeaders(message.headers) };
    try {
      code = await ({ cloudflare: sendCloudflare, resend: sendResend, fake: sendFake }[cfg.provider])(env, m);
    } catch (e) {
      code = cfg.provider === "cloudflare" ? cloudflareErrorCode(e) : "failed";
    }
  }
  // Log the code only: the error object can carry the recipient, so it is never printed.
  if (code !== "ok") console.error(`mail: not sent (${code}, ${cfg.provider})`);
  if (code !== "not_configured") await recordMailStatus(env, code);
  return { ok: code === "ok", code };
}

// ---------- the last result (settings.alerts_mail_status: { code, at } and nothing else) ----------
export async function recordMailStatus(env, code, at = nowIso()) {
  if (!MAIL_CODES.includes(code)) code = "failed";
  try {
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('alerts_mail_status', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(JSON.stringify({ code, at })).run();
  } catch (e) { console.error("mail: could not record status"); }
}

/** { code, at, message } for the admin panel; `not_configured` first, then the last stored result, else null (nothing sent yet). */
export async function mailStatus(env) {
  if (!mailConfig(env).configured) return { code: "not_configured", at: null, message: MAIL_STATUS_TEXT.not_configured };
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'alerts_mail_status'").first();
  let s = null;
  try { s = row ? JSON.parse(row.value) : null; } catch { /* unreadable: treated as nothing sent */ }
  if (!s || !MAIL_CODES.includes(s.code)) return { code: null, at: null, message: "Nothing has been sent yet. Send a test below." };
  return { code: s.code, at: typeof s.at === "string" ? s.at : null, message: MAIL_STATUS_TEXT[s.code] };
}

// ---------- the site's own links ----------
/** https://<site host>, from the SITE_URL var, else the request's own host (https, or http when ALLOW_HTTP=1 for local dev). Never from stored data. */
export function siteBase(env, request) {
  const candidate = env.SITE_URL || (request ? new URL(request.url).origin : "");
  let u;
  try { u = new URL(candidate); } catch { throw new HttpError(500, "SITE_URL is not a web address"); }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && env.ALLOW_HTTP === "1")) throw new HttpError(500, "The site address must be https");
  return u.origin;
}

/** The only places a message may link to. Anything variable is an integer or one of a fixed list of words. */
const GALLERY_PARAMS = ["person", "group", "descendants_of", "ancestors_of", "siblings_of", "tree_of", "partners", "pmode", "asked", "requests"];
const GALLERY_WORDS = ["open", "answered", "any"];
export const ROUTES = {
  home: () => "/",
  alerts: () => "/#/alerts",
  photo: (id) => `/#/?photo=${intId(id)}`,
  person: (id) => `/#/?person=${intId(id)}`, // the gallery filtered to one person
  // The gallery with filters: [[name, value]] from a fixed list of names, values whole numbers or fixed words. Never stored text.
  gallery: (pairs) => {
    if (!Array.isArray(pairs) || !pairs.length || pairs.length > 16) throw new Error("not a gallery filter");
    return `/#/?${pairs.map(([k, v]) => {
      if (!GALLERY_PARAMS.includes(k) || !(/^[0-9]{1,9}$/.test(String(v)) || GALLERY_WORDS.includes(v))) throw new Error("not a gallery filter");
      return `${k}=${v}`;
    }).join("&")}`;
  },
  adminAccess: () => "/#/admin/access",
  adminDevices: () => "/#/admin/devices",
  adminEdits: () => "/#/admin/edits",
  adminRequests: () => "/#/admin/requests",
  // One-use links in the address-confirmation message. The token is random letters and digits made by the server, checked here.
  confirmEmail: (t) => `/#/alerts/confirm?t=${linkToken(t, /^[A-Za-z0-9_-]{43}$/)}`,
  neverEmail: (t) => `/#/alerts/never?t=${linkToken(t, /^[0-9a-f]{64}\.[0-9a-f]{64}$/)}`,
  adminTrash: () => "/#/admin/tools?open=trash",
  // The footer links of every alert message. The token is made by the server (src/alertunsub.js) and its shape is checked here.
  unsub: (t) => `/#/alerts/unsub?t=${linkToken(t, UNSUB_TOKEN)}`,
  oneClick: (t) => `/api/alerts/public/one-click?t=${linkToken(t, UNSUB_TOKEN)}`,
};
/** purpose.sync group.switch (or x).keyed signature — no address and nothing readable inside. */
export const UNSUB_TOKEN = /^(all|type|remove)\.[0-9a-f]{32}\.(x|a_[a-z_]{1,20})\.[0-9a-f]{64}$/;
const linkToken = (t, shape) => { if (typeof t !== "string" || !shape.test(t)) throw new Error("not a link token"); return t; };
const intId = (n) => { const v = Number(n); if (!Number.isSafeInteger(v) || v < 1) throw new Error("not an id"); return String(v); };
export function siteLink(base, route, id) {
  const make = ROUTES[route];
  if (!make) throw new Error(`no such route: ${route}`);
  return base + make(id);
}

// ---------- the message layout ----------
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const mustBeSite = (base, href) => { if (typeof href !== "string" || !href.startsWith(`${base}/`) || /[\s<>"]/.test(href)) throw new Error("link is not the site's own"); return href; };

/**
 * { subject?, text, html, headers } from fixed pieces. Callers pass only fixed wording (never stored text): the layout
 * escapes everything anyway, and refuses any link that isn't `${base}/…`.
 *   site: { title, base }   name: the recipient's own display name (optional)   lines: [{ text, href?, offHref? }]
 *   notes: [fixed sentences]   footer: [{ label, href }]   unsubscribe: https URL for List-Unsubscribe (optional)
 */
export function renderEmail({ site, name, heading, lines = [], notes = [], footer = [], unsubscribe }) {
  const title = cleanText(site.title, 80) || "Family Photos";
  const base = site.base;
  const hi = cleanText(name, 40);
  const icon = `${base}/api/app/icon-192.png`;
  const L = lines.map((l) => ({ text: String(l.text), href: l.href ? mustBeSite(base, l.href) : null, offHref: l.offHref ? mustBeSite(base, l.offHref) : null }));
  const F = footer.map((f) => ({ label: String(f.label), href: mustBeSite(base, f.href) }));

  const text = [
    hi ? `Hi ${hi},` : null,
    heading || null,
    ...L.map((l) => [`- ${l.text}`, l.href ? `  ${l.href}` : null, l.offHref ? `  Turn off this type: ${l.offHref}` : null].filter(Boolean).join("\n")),
    ...notes,
    F.length ? F.map((f) => `${f.label}: ${f.href}`).join("\n") : null,
    title,
  ].filter((x) => x !== null && x !== "").join("\n\n");

  const link = (href, label, style = "") => `<a href="${escapeHtml(href)}" style="color:#1a56b0;${style}">${escapeHtml(label)}</a>`;
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f4f4f2;">
<div style="max-width:560px;margin:0 auto;padding:20px 16px;font-family:${FONT};font-size:16px;line-height:1.5;color:#222;">
<div style="margin-bottom:16px;"><img src="${escapeHtml(icon)}" width="48" height="48" alt="${escapeHtml(title)}" style="border-radius:10px;vertical-align:middle;"> <strong style="vertical-align:middle;margin-left:8px;">${escapeHtml(title)}</strong></div>
${hi ? `<p style="margin:0 0 12px;">Hi ${escapeHtml(hi)},</p>` : ""}
${heading ? `<p style="margin:0 0 12px;">${escapeHtml(heading)}</p>` : ""}
${L.length ? `<ul style="padding-left:20px;margin:0 0 12px;">${L.map((l) => `<li style="margin-bottom:8px;">${l.href ? link(l.href, l.text) : escapeHtml(l.text)}${l.offHref ? ` <span style="font-size:13px;">(${link(l.offHref, "Turn off")})</span>` : ""}</li>`).join("")}</ul>` : ""}
${notes.map((n) => `<p style="margin:0 0 12px;">${escapeHtml(n)}</p>`).join("")}
${F.length ? `<p style="margin:16px 0 0;font-size:13px;color:#555;">${F.map((f) => link(f.href, f.label)).join(" &middot; ")}</p>` : ""}
</div></body></html>`;

  const headers = {};
  if (unsubscribe) {
    headers["List-Unsubscribe"] = `<${mustBeSite(base, unsubscribe)}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  return { text, html, headers };
}

/** The admin's test message: clearly labelled, fixed wording, no unsubscribe (nobody is subscribed to anything). */
export function testMessage(site) {
  const title = cleanText(site.title, 80) || "Family Photos";
  const m = renderEmail({
    site,
    heading: "This is a test message.",
    notes: [
      `The admin of ${title} asked for it from the Alerts panel, to check that email works.`,
      "If you can read this, it does. Nothing has been signed up and you won't get more.",
    ],
  });
  return { subject: `${title}: test message`, fromName: title, ...m };
}
