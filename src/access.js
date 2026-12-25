// "Request access": a visitor without the password asks to be let in, and the admin answers from a backlog.
//
// A request is a device row (the same table as every signed-in browser) with status 'requested'. The browser gets a
// cookie { r: deviceId } that grants nothing (see readSession): a waiting browser sees exactly what an unknown visitor
// sees. Approval picks a LEVEL (below), the browser's waiting screen notices, swaps the cookie for a normal device
// one ({ d }), and carries on. A request the admin denies stays as status 'denied', so the same browser can't ask again.
// A browser approved as View only can ask once more, to add and edit too: it stays 'viewonly' and keeps looking, and
// devices.more_access says where that request stands ('requested', 'denied'; NULL = hasn't asked).
// Off by default (setting request_access); no email or password is collected here. Where the browser asked from is noted for the admin
// until the request is answered (asking.js), so every way a request ends forgets it: here, the family password (auth.js), the Devices page (admin.js).
import { HttpError, json, body, randomId, clientIp } from "./util.js";
import { adminWaiting, ASKING_SQL } from "./nudge.js";
import { readSession, sign, cookieHeader, requireAdmin, requestAccess, siteSetting, forgetDevice, needsNewPassword, wasBlocked } from "./auth.js";
import { signal } from "./urgent.js";
import { linkDevicePerson } from "./alertme.js";
import { keepAskedFromStmt, forgetAskedFromStmt, detailsSql, withBrowser } from "./asking.js";

/** The levels an admin can approve a request at. Admin is deliberately not one of them. */
export const LEVELS = {
  view: { status: "viewonly", can_upload: 0, label: "View only" },
  member: { status: "trusted", can_upload: 0, label: "Family member (can tag and edit)" },
  contributor: { status: "trusted", can_upload: 1, label: "Contributor (can also upload)" },
};
export const levelFields = (level) => {
  if (!Object.hasOwn(LEVELS, level)) throw new HttpError(400, `level must be ${Object.keys(LEVELS).join(", ")}`);
  return LEVELS[level];
};

// Limits: a Worker var sets each site's default, an admin setting (Admin → Access requests) overrides it, both kept inside the bounds.
export const LIMITS = {
  per_hour: { key: "access_limit", env: "ACCESS_REQUEST_LIMIT_PER_HOUR", fallback: 3, min: 1, max: 20 },   // requests one address may make per hour
  waiting: { key: "access_max_waiting", env: "ACCESS_REQUEST_MAX_WAITING", fallback: 50, min: 5, max: 200 }, // requests waiting for an answer at once
};
const PER_IP_MS = 3600;
const inRange = (L, v) => (Number.isInteger(v) && v >= L.min && v <= L.max ? v : null);
export async function limit(env, name) {
  const L = LIMITS[name];
  return inRange(L, Number(await siteSetting(env, L.key, ""))) ?? inRange(L, Number(env[L.env])) ?? L.fallback;
}
const clean = (s, max) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().replace(/\s+/g, " ").slice(0, max);

/** Where a device's own request stands, for its page: "requested", "denied", "approved" (it can come in) or "view" (approved to look only). */
export function standing(row) {
  if (!row) return null;
  if (row.status === "requested") return "requested";
  if (row.status === "denied" || row.status === "blocked") return "denied";
  if (row.status === "viewonly") return row.more_access || "view";
  return "approved";
}

/** The signed-in browser of this session, as its devices row; null for one that needs the new family password (it can ask for access like anyone else). */
async function signedInRow(env, session) {
  const row = session?.d && (await env.DB.prepare("SELECT * FROM devices WHERE id = ?").bind(session.d).first());
  return row && !(await needsNewPassword(env, row)) ? row : null;
}

/** POST /api/access/request { name?, note? }: public. Idempotent for a browser that already asked. */
export async function requestAccessRoute(request, env, ctx) {
  if ((await requestAccess(env)) !== "on") throw new HttpError(403, "Requesting access isn't turned on for this site.");
  const b = await body(request);
  const name = clean(b.name, 60) || null, note = clean(b.note, 200) || null;
  const session = await readSession(request, env);
  // (A cookie for a device that no longer exists counts as not signed in, as it does on the sign-in page.)
  const signedIn = await signedInRow(env, session);
  if (signedIn && signedIn.status !== "viewonly") throw new HttpError(400, "This browser is already signed in.");
  // The same browser asking again (a reload, a second tap) updates its one request instead of adding another.
  const mine = signedIn || (session?.r && (await env.DB.prepare("SELECT id, status, more_access FROM devices WHERE id = ?").bind(session.r).first()));
  const stands = standing(mine);
  if (stands === "requested") {
    await env.DB.prepare("UPDATE devices SET name = COALESCE(?, name), note = COALESCE(?, note) WHERE id = ?").bind(name, note, mine.id).run();
    return json({ status: "requested" });
  }
  if (stands === "denied" || (await wasBlocked(request, env))) return json({ status: "denied" });
  if (stands && stands !== "view") return accessStatus(request, env); // already answered
  const ip = "req:" + clientIp(request), now = Math.floor(Date.now() / 1000);
  const [{ results: [recent] }, { results: [waiting] }] = await env.DB.batch([
    env.DB.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND at > ?").bind(ip, now - PER_IP_MS),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM devices WHERE ${ASKING_SQL}`),
  ]);
  if (recent.n >= (await limit(env, "per_hour"))) throw new HttpError(429, "Too many requests from here. Please try again in an hour.");
  if (waiting.n >= (await limit(env, "waiting"))) throw new HttpError(429, "There are already a lot of requests waiting. Please ask the admin directly.");
  if (stands === "view") { // approved to look, and asking to do more: the same row, so it keeps looking meanwhile
    await env.DB.batch([
      env.DB.prepare("UPDATE devices SET more_access = 'requested', more_at = datetime('now'), name = COALESCE(?, name), note = ? WHERE id = ?").bind(name, note, mine.id),
      keepAskedFromStmt(env.DB, request, mine.id),
      env.DB.prepare("INSERT INTO login_attempts (ip, at) VALUES (?, ?)").bind(ip, now),
    ]);
    await signal(env, ctx, request, "access", { deviceId: mine.id });
    return json({ status: "requested" });
  }
  const id = randomId();
  const ua = (request.headers.get("user-agent") || "").slice(0, 200);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO devices (id, status, can_upload, is_admin, ua, name, note) VALUES (?, 'requested', 0, 0, ?, ?, ?)").bind(id, ua, name, note),
    keepAskedFromStmt(env.DB, request, id),
    env.DB.prepare("INSERT INTO login_attempts (ip, at) VALUES (?, ?)").bind(ip, now),
  ]);
  await signal(env, ctx, request, "access", { deviceId: id }); // the admin's quick alert, after the response
  const cookie = await sign(env, { r: id, ...(Number.isInteger(session?.v) ? { v: session.v } : {}), t: now }); // keeps a view-only link working meanwhile
  return json({ status: "requested" }, { headers: { "set-cookie": cookieHeader(cookie, request) } });
}

/**
 * GET /api/access/status: public; tells a waiting browser where its request stands: "none", "requested", "denied", "view" (it may
 * look, and can ask for more) or "approved". On approval it swaps the browser's cookie for a normal one. Says nothing about
 * anyone else's request.
 */
export async function accessStatus(request, env) {
  const session = await readSession(request, env);
  const row = session?.d ? await signedInRow(env, session) : session?.r && (await env.DB.prepare("SELECT id, status, more_access FROM devices WHERE id = ?").bind(session.r).first());
  if (!row) return json({ status: "none" });
  if (session.d) return json({ status: standing(row) }); // it has its normal cookie already
  if (row.status !== "viewonly" && standing(row) !== "approved") return json({ status: standing(row) });
  const cookie = await sign(env, { d: row.id, t: Math.floor(Date.now() / 1000) });
  return json({ status: "approved" }, { headers: { "set-cookie": cookieHeader(cookie, request) } });
}

/** GET /api/admin/access/count: what is waiting for the admin (the badge, checked now and then): `n` access requests, `waiting` the full summary (see nudge.js). */
export async function accessCount(env, device) {
  requireAdmin(device);
  const waiting = await adminWaiting(env);
  return json({ n: waiting.access, waiting });
}

/** How many requests are waiting (for the admin's badge). */
export const waitingCount = async (env) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM devices WHERE ${ASKING_SQL}`).first()).n;

/**
 * GET /api/admin/access: waiting requests, oldest first, then the denied ones, each with what helps an admin judge it (asking.js).
 * `looking`: it is approved as View only already, and asks for more.
 */
export async function listAccess(env, device) {
  requireAdmin(device);
  const { results: rows } = await env.DB.prepare(`SELECT d.id, d.name, d.note, CASE WHEN d.status = 'viewonly' THEN d.more_access ELSE d.status END AS standing, d.status = 'viewonly' AS looking,
      CASE WHEN d.status = 'viewonly' THEN d.more_at ELSE d.created_at END AS asked_at, a.place, a.network, ${detailsSql("d.id")}
    FROM devices d LEFT JOIN asked_from a ON a.device_id = d.id
    WHERE ${ASKING_SQL} OR d.status = 'denied' OR (d.status = 'viewonly' AND d.more_access = 'denied') ORDER BY asked_at, d.rowid`).all();
  const results = rows.map(({ standing: status, asked_at: created_at, ...r }) => ({ ...withBrowser(r), status, created_at, looking: !!r.looking }));
  return json({ requests: results.filter((r) => r.status === "requested"), denied: results.filter((r) => r.status === "denied"), levels: Object.entries(LEVELS).map(([k, v]) => ({ level: k, label: v.label })),
    limits: Object.fromEntries(await Promise.all(Object.entries(LIMITS).map(async ([n, L]) => [n, { value: await limit(env, n), min: L.min, max: L.max }]))) });
}

/**
 * POST /api/admin/access/:id { action: 'approve', level, person_id? } | { action: 'deny' } | { action: 'remove' }. For a browser that is
 * View only and asked for more, deny leaves it View only and remove lets it ask again; neither takes away what it has.
 */
export async function decideAccess(request, env, device, id) {
  requireAdmin(device);
  const { action, level, person_id } = await body(request);
  const row = await env.DB.prepare("SELECT id, status, more_access FROM devices WHERE id = ?").bind(id).first();
  const looking = row?.status === "viewonly";
  if (!row || !["requested", "denied"].includes(standing(row)) || row.status === "blocked") throw new HttpError(404, "No such request");
  if (action === "approve") {
    const f = levelFields(level);
    await env.DB.prepare("UPDATE devices SET status = ?, can_upload = ?, is_admin = 0, more_access = NULL, more_at = NULL, approved_at = datetime('now') WHERE id = ?").bind(f.status, f.can_upload, id).run();
    if (level !== "view" && person_id !== undefined && person_id !== null && person_id !== "") await linkDevicePerson(env, id, person_id);
  } else if (action === "deny") {
    await env.DB.prepare(looking ? "UPDATE devices SET more_access = 'denied' WHERE id = ?" : "UPDATE devices SET status = 'denied' WHERE id = ?").bind(id).run();
  } else if (action === "remove") {
    if (standing(row) !== "denied") throw new HttpError(400, "Deny a request before removing it");
    await env.DB.prepare(looking ? "UPDATE devices SET more_access = NULL, more_at = NULL WHERE id = ?" : "DELETE FROM devices WHERE id = ?").bind(id).run();
  } else throw new HttpError(400, "Unknown action");
  await forgetAskedFromStmt(env.DB, id).run();
  forgetDevice(id);
  return json({ ok: true });
}
