// View-only share links: https://<site>/s/<token>. Made by signed-in people, revocable by their maker or the admin.
import { HttpError, json, body } from "./util.js";
import { readSession, wasBlocked, sign, cookieHeader, requireMember, requireAdmin, forgetCached } from "./auth.js";

const MAX_ACTIVE_PER_DEVICE = 50;
const token = () => {
  const b = crypto.getRandomValues(new Uint8Array(18)); // 144 bits
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_");
};
const FIELDS = "id, token, label, author_name, created_at, revoked_at, revoked_by, last_used, uses";

/** POST /api/shares { label? } — make a new view-only link. */
export async function createShare(request, env, device) {
  requireMember(device);
  if (device.status === "blocked") throw new HttpError(403, "Blocked");
  const { label } = await body(request);
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM share_links WHERE device_id = ? AND revoked_at IS NULL").bind(device.id).first();
  if (n.n >= MAX_ACTIVE_PER_DEVICE) throw new HttpError(429, "Too many active links from this browser. Turn some off first.");
  const row = await env.DB.prepare(`INSERT INTO share_links (token, device_id, author_name, label) VALUES (?, ?, ?, ?) RETURNING ${FIELDS}`)
    .bind(token(), device.id, device.name, String(label || "").trim().slice(0, 80) || null).first();
  return json(row, { status: 201 });
}

/** GET /api/shares — this browser's links. */
export async function myShares(env, device) {
  requireMember(device);
  const { results } = await env.DB.prepare(`SELECT ${FIELDS} FROM share_links WHERE device_id = ? ORDER BY revoked_at IS NOT NULL, id DESC LIMIT 100`).bind(device.id).all();
  return json(results);
}

/** POST /api/shares/:id/revoke — by the link's maker or the admin. */
export async function revokeShare(env, device, id) {
  requireMember(device);
  const link = await env.DB.prepare("SELECT id, device_id FROM share_links WHERE id = ?").bind(id).first();
  if (!link) throw new HttpError(404, "No such link");
  if (link.device_id !== device.id && !device.is_admin) throw new HttpError(403, "Only the person who made it, or the admin, can turn it off");
  await env.DB.prepare("UPDATE share_links SET revoked_at = datetime('now'), revoked_by = ? WHERE id = ? AND revoked_at IS NULL")
    .bind(device.is_admin && link.device_id !== device.id ? "admin" : device.name || "maker", id).run();
  forgetCached(`link:${id}`);
  return json({ ok: true });
}

/** GET /api/admin/shares — every link, newest first. */
export async function allShares(env, device) {
  requireAdmin(device);
  const { results } = await env.DB.prepare(`SELECT l.id, l.token, l.label, l.author_name, l.created_at, l.revoked_at, l.revoked_by, l.last_used, l.uses, l.device_id, d.name AS device_name
    FROM share_links l LEFT JOIN devices d ON d.id = l.device_id ORDER BY l.revoked_at IS NOT NULL, l.id DESC LIMIT 500`).all();
  return json(results);
}

/** Revoke every active link a device made (used when the admin blocks it). */
export const revokeDeviceShares = (env, deviceId) =>
  env.DB.prepare("UPDATE share_links SET revoked_at = datetime('now'), revoked_by = 'device blocked' WHERE device_id = ? AND revoked_at IS NULL").bind(deviceId);

// Colours are public/app.css's tokens (--fg, --bg, --action-text, light then dark), written out: this page has no app.css.
const page = (title, text) => new Response(
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0 16px;color:#1d1f24;background:#ffffff}a{color:#3568f0}
@media (prefers-color-scheme:dark){body{color:#eceef2;background:#16171a}a{color:#447aff}}main{max-width:420px;text-align:center}</style>
<main><h1>${title}</h1><p>${text}</p><p><a href="/">Sign in with the family password</a></p></main>`,
  { status: 410, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });

/**
 * GET /s/<token> — open a share link: remember it in a cookie and go to the photos.
 * A browser that is already signed in with the password keeps its own session.
 * (The #/?photo=… part of a link stays in the browser and survives the redirect.)
 */
export async function visitShare(request, env, tok) {
  const link = /^[A-Za-z0-9_-]{24}$/.test(tok)
    ? await env.DB.prepare("SELECT l.id, l.revoked_at, d.status AS device_status FROM share_links l LEFT JOIN devices d ON d.id = l.device_id WHERE l.token = ?").bind(tok).first()
    : null;
  if (!link || link.revoked_at || link.device_status === "blocked" || (await wasBlocked(request, env))) return page("This link has been turned off", "Ask whoever sent it to you for a new one.");
  await env.DB.prepare("UPDATE share_links SET uses = uses + 1, last_used = datetime('now') WHERE id = ?").bind(link.id).run();
  const headers = { location: "/", "cache-control": "no-store", "referrer-policy": "no-referrer" };
  const current = await readSession(request, env);
  if (!current?.d) headers["set-cookie"] = cookieHeader(await sign(env, { v: link.id, ...(current?.r ? { r: current.r } : {}), t: Math.floor(Date.now() / 1000) }), request);
  return new Response(null, { status: 302, headers });
}
