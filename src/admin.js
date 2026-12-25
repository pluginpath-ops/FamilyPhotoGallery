// Admin: devices, the edit log, trust and revert, trash, settings, search index.
import { HttpError, json, body, placeholders, parseJson } from "./util.js";
import { photoEvent } from "./alertevents.js";
import { requireAdmin, requireTrusted, UPLOADS_STOPPED, forgetSetting, forgetDevice, forgetLinks, siteSetting, viewMode, uploadMode, uploadExif, warmup, requestAccess, passwordChange, familyPasswordSet, midSpec, MID_EDGES, MID_QUALITIES } from "./auth.js";
import { signal, coarseDevice } from "./urgent.js";
import { linkDevicePerson, linkedPeopleBySync } from "./alertme.js";
import { forgetAskedFromStmt } from "./asking.js";
import { recomputePhotos, recomputePeople, applyPhotoEdits, ftsStatements, bumpRev, FIELDS } from "./edits.js";
import { unusedKeys } from "./stored.js";
import { recomputeFaces, bumpFaces } from "./faces.js";
import { recomputePoints } from "./points.js";
import { recomputeRelations, recomputeDismissals } from "./family.js";
import { recomputeCircles, CIRCLE_ENTITIES } from "./circles.js";
import { recomputeStories, recomputeTextLinks, STORY_ENTITIES } from "./stories.js";
import { recomputeFiles, recomputeFileLinks, FILE_ENTITIES, settlePending } from "./files.js";
import { revokeDeviceShares } from "./shares.js";
import { recomputeAlbums, recomputeAlbumPhotos, ALBUM_ENTITIES } from "./collections.js";
import { undoReplace } from "./photos.js";
import { unmergePeople } from "./people.js";
import { forgetLeaderboard } from "./gamification.js";
import { SNOOZED_SQL } from "./nudge.js";
import { LIMITS } from "./access.js";
import { colorSetting, defaultAction } from "./webapp.js";
import { ROLE_DEFAULTS } from "../public/js/lib/colors.js";
import { SCRIPT_DEVICE_NAME_LIST } from "./script-devices.js";

const CHUNK = 25;

const SNOOZE_DAYS = 7;
export const IDLE_HOURS = 24;
const idleHours = (v) => Math.min(24 * 365, Math.max(1, Math.floor(Number(v)) || IDLE_HOURS));

/**
 * SQL: a browser that is only a visit. No name, no edits of any kind, nothing uploaded, no view-only links or share codes, not in a "together" group,
 * not asking to be linked to a person, not an admin, not one the admin stopped uploads for, not hidden already, and not seen for `hours`.
 * Anything that points at the device id keeps it out. `d` is the devices alias; binds: hours, then the asker's own device id.
 */
const IDLE_SQL = `(d.hidden_at IS NULL AND d.is_admin = 0 AND d.status IN ('trusted', 'untrusted') AND d.can_upload != ${UPLOADS_STOPPED}
  AND TRIM(COALESCE(d.name, '')) = '' AND d.last_seen < datetime('now', '-' || ? || ' hours') AND d.id != ?
  AND NOT EXISTS (SELECT 1 FROM edits e WHERE e.device_id = d.id)
  AND NOT EXISTS (SELECT 1 FROM photos p WHERE p.uploaded_by = d.id)
  AND NOT EXISTS (SELECT 1 FROM share_links l WHERE l.device_id = d.id)
  AND NOT EXISTS (SELECT 1 FROM share_codes c WHERE c.device_id = d.id)
  AND NOT EXISTS (SELECT 1 FROM share_claims c WHERE c.device_id = d.id)
  AND NOT EXISTS (SELECT 1 FROM alert_me_requests r WHERE r.device_id = d.id)
  AND NOT EXISTS (SELECT 1 FROM device_sync_members m WHERE m.device_id = d.id))`;

/**
 * SQL: an older copy of a script's browser (scripts/script-login.mjs; before it, each run signed in as a new one). Its name is exactly one
 * of SCRIPT_DEVICE_NAME_LIST, it is listed (not hidden, or seen again since), nothing points at it (as for IDLE_SQL), it is not the asker's
 * own, and a newer listed browser has the same name, so the newest per name always stays. Admin is allowed: script browsers are admin.
 * Binds: the names, then the asker's own device id.
 */
const LISTED = (a) => `(${a}.hidden_at IS NULL OR ${a}.last_seen > ${a}.hidden_at)`;
const DUP_SQL = `(${LISTED("d")} AND d.status IN ('trusted', 'untrusted') AND d.can_upload != ${UPLOADS_STOPPED}
  AND d.name IN (${placeholders(SCRIPT_DEVICE_NAME_LIST.length)}) AND d.id != ?
  AND EXISTS (SELECT 1 FROM devices n WHERE n.name = d.name AND n.id != d.id AND ${LISTED("n")} AND n.status NOT IN ('requested', 'denied')
    AND (n.last_seen > d.last_seen OR (n.last_seen = d.last_seen AND n.id > d.id)))
  AND NOT EXISTS (SELECT 1 FROM edits e WHERE e.device_id = d.id)
  AND NOT EXISTS (SELECT 1 FROM photos p WHERE p.uploaded_by = d.id)
  AND NOT EXISTS (SELECT 1 FROM share_links l WHERE l.device_id = d.id)
  AND NOT EXISTS (SELECT 1 FROM share_codes c WHERE c.device_id = d.id)
  AND NOT EXISTS (SELECT 1 FROM share_claims c WHERE c.device_id = d.id)
  AND NOT EXISTS (SELECT 1 FROM alert_me_requests r WHERE r.device_id = d.id)
  AND NOT EXISTS (SELECT 1 FROM device_sync_members m WHERE m.device_id = d.id))`;

/** GET /api/admin/devices/script-duplicates — how many browsers "Remove duplicate script browsers" would hide, and a sample. */
export async function scriptDuplicateDevices(env, device) {
  requireAdmin(device);
  const [n, sample] = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS n FROM devices d WHERE ${DUP_SQL}`).bind(...SCRIPT_DEVICE_NAME_LIST, device.id),
    env.DB.prepare(`SELECT d.id, d.name, d.ua, d.last_seen FROM devices d WHERE ${DUP_SQL} ORDER BY d.last_seen DESC LIMIT 8`).bind(...SCRIPT_DEVICE_NAME_LIST, device.id),
  ]);
  return json({ count: n.results[0].n, sample: sample.results });
}

/** POST /api/admin/devices/remove-script-duplicates — hides exactly those (see DUP_SQL). Rows are kept: other tables point at device ids. */
export async function removeScriptDuplicateDevices(env, device) {
  requireAdmin(device);
  // The ids first, then one UPDATE: deciding "newest per name" inside the UPDATE would see its own earlier changes.
  const { results } = await env.DB.prepare(`SELECT d.id FROM devices d WHERE ${DUP_SQL}`).bind(...SCRIPT_DEVICE_NAME_LIST, device.id).all();
  if (!results.length) return json({ removed: 0 });
  const ids = results.map((r) => r.id);
  const r = await env.DB.prepare(`UPDATE devices SET hidden_at = datetime('now') WHERE id IN (${placeholders(ids.length)})`).bind(...ids).run();
  return json({ removed: r.meta?.changes ?? 0 });
}

/** GET /api/admin/devices/idle?hours= — how many browsers "Remove idle browsers" would hide, and a sample. */
export async function idleDevices(env, device, url) {
  requireAdmin(device);
  const hours = idleHours(url.searchParams.get("hours"));
  const [n, sample] = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS n FROM devices d WHERE ${IDLE_SQL}`).bind(hours, device.id),
    env.DB.prepare(`SELECT d.id, d.ua, d.status, d.last_seen FROM devices d WHERE ${IDLE_SQL} ORDER BY d.last_seen DESC LIMIT 8`).bind(hours, device.id),
  ]);
  return json({ hours, count: n.results[0].n, sample: sample.results });
}

/** POST /api/admin/devices/remove-idle { hours } — hides exactly the idle browsers (see IDLE_SQL). Rows are kept: other tables point at device ids. */
export async function removeIdleDevices(request, env, device) {
  requireAdmin(device);
  const hours = idleHours((await body(request)).hours);
  const r = await env.DB.prepare(`UPDATE devices SET hidden_at = datetime('now') WHERE id IN (SELECT d.id FROM devices d WHERE ${IDLE_SQL})`).bind(hours, device.id).run();
  return json({ removed: r.meta?.changes ?? 0 });
}

export async function listDevices(env, device) {
  requireAdmin(device);
  const { results } = await env.DB.prepare(`
    SELECT d.id, d.name, d.status, d.can_upload, d.is_admin, d.is_admin = 1 OR d.approved_at IS NOT NULL AS approved, COALESCE(d.points_muted, 0) AS points_muted,
      COALESCE(pc.exclude_uploads, 0) AS exclude_uploads, pc.reset_at AS points_reset_at, COALESCE(pc.base_points, 0) AS points_base,
      d.ua, d.created_at, d.last_seen, m.sync_id, s.forced AS sync_forced,
      (SELECT COUNT(*) FROM edits e WHERE e.device_id = d.id) AS edits,
      (SELECT COUNT(*) FROM edits e WHERE e.device_id = d.id AND e.status = 'provisional') AS provisional,
      (SELECT COUNT(*) FROM edits e WHERE e.device_id = d.id AND e.status = 'reverted') AS reverted,
      (SELECT COUNT(*) FROM photos p WHERE p.uploaded_by = d.id) AS uploads,
      CASE WHEN ${SNOOZED_SQL} THEN d.snoozed_until END AS snoozed_until,
      (SELECT value FROM settings WHERE key = 'trust_mode') AS trust_mode,
      CASE WHEN ${IDLE_SQL} THEN 1 ELSE 0 END AS idle,
      CASE WHEN ${DUP_SQL} THEN 1 ELSE 0 END AS script_dupe
    FROM devices d LEFT JOIN device_sync_members m ON m.device_id = d.id LEFT JOIN device_syncs s ON s.id = m.sync_id
      LEFT JOIN points_controls pc ON pc.who = COALESCE('g:' || m.sync_id, 'd:' || d.id)
    WHERE d.status NOT IN ('requested', 'denied') AND (d.hidden_at IS NULL OR d.last_seen > d.hidden_at) ORDER BY d.last_seen DESC`).bind(IDLE_HOURS, device.id, ...SCRIPT_DEVICE_NAME_LIST, device.id).all();
  // What each browser can do now, as the server decides it (see loadDevice): "Stop uploads" wins; otherwise a browser may upload when allowed,
  // when the site lets everyone signed in, or when warm-up is on and it is trusted.
  const [mode, warm, linked] = await Promise.all([uploadMode(env), warmup(env), linkedPeopleBySync(env)]);
  const devices = results.map((d) => {
    const stopped = d.can_upload === UPLOADS_STOPPED;
    const can = !stopped && !!(d.can_upload || d.is_admin || mode === "everyone" || (warm === "on" && d.status === "trusted"));
    // Counted in the badge (nudge.js): untrusted in manual mode, or edits waiting for review. Only those can be snoozed.
    const waiting = (d.status === "untrusted" && d.trust_mode === "manual") || d.provisional > 0;
    const { trust_mode, ...rest } = d;
    const me = d.sync_id ? linked.get(d.sync_id) : null;
    return { ...rest, can_upload: can ? 1 : 0, uploads_stopped: stopped ? 1 : 0, waiting: waiting ? 1 : 0, me_person_id: me?.id ?? null, me_person_name: me?.name ?? null };
  });
  return json({ devices, me: device.id });
}

/**
 * Revert (or accept) a device's edits in chunks. Returns { remaining } (how many affected entities are left) and, for
 * a revert, `stuck`: photos whose replaced picture couldn't be put back (replaced again since, or the old file is now
 * another photo), so the admin can be told.
 */
async function processDeviceEdits(env, deviceId, action) {
  const db = env.DB;
  // Replaced files are undone one by one (newest first); one that can't be (replaced again since) is left as it is.
  const statusFilter = `${action === "revert" ? "status != 'reverted'" : "status = 'provisional'"} AND field NOT IN ('file', 'rotation_old')`;
  const newStatus = action === "revert" ? "reverted" : "accepted";
  const stuck = [];
  if (action === "revert") {
    const { results: files } = await db.prepare("SELECT * FROM edits WHERE device_id = ? AND entity = 'photo' AND field = 'file' AND status != 'reverted' ORDER BY id DESC").bind(deviceId).all();
    for (const e of files) await undoReplace(env, e).catch(() => stuck.push(e.entity_id));
  }
  const [{ results: photos }, { results: people }, { results: faces }, { results: points }, { results: relations }, { results: dismissals }] = await db.batch([
    db.prepare(`SELECT DISTINCT entity_id AS id FROM edits WHERE device_id = ? AND entity = 'photo' AND ${statusFilter} LIMIT ${CHUNK}`).bind(deviceId),
    db.prepare(`SELECT DISTINCT entity_id AS id FROM edits WHERE device_id = ? AND entity = 'person' AND ${statusFilter} LIMIT ${CHUNK}`).bind(deviceId),
    db.prepare(`SELECT DISTINCT entity_id AS id FROM edits WHERE device_id = ? AND entity = 'face' AND ${statusFilter} LIMIT ${CHUNK * 4}`).bind(deviceId),
    db.prepare(`SELECT DISTINCT entity_id AS id FROM edits WHERE device_id = ? AND entity = 'point' AND ${statusFilter} LIMIT ${CHUNK * 4}`).bind(deviceId),
    db.prepare(`SELECT DISTINCT entity_id AS id FROM edits WHERE device_id = ? AND entity = 'relation' AND ${statusFilter} LIMIT ${CHUNK * 4}`).bind(deviceId),
    db.prepare(`SELECT DISTINCT entity_id AS id FROM edits WHERE device_id = ? AND entity = 'dismissal' AND ${statusFilter} LIMIT ${CHUNK * 4}`).bind(deviceId),
  ]);
  const photoIds = photos.map((r) => r.id), personIds = people.map((r) => r.id), faceIds = faces.map((r) => r.id), pointIds = points.map((r) => r.id), relationIds = relations.map((r) => r.id), dismissalIds = dismissals.map((r) => r.id);
  // Alerts: a tag the admin accepts NOW is news (it was provisional until now). Read before the statuses change; written after.
  const accepted = [];
  if (action === "accept" && photoIds.length) {
    const { results } = await db.prepare(`SELECT entity_id, old_value, new_value FROM edits WHERE device_id = ? AND entity = 'photo' AND field = 'people' AND status = 'provisional' AND entity_id IN (${placeholders(photoIds.length)})`).bind(deviceId, ...photoIds).all();
    for (const e of results) {
      const before = new Set(parseJson(e.old_value, []));
      for (const personId of parseJson(e.new_value, [])) if (!before.has(personId)) accepted.push(photoEvent(db, "tag", { photoId: e.entity_id, personId, deviceId }));
    }
  }
  // Merges among them (people.js): read before the statuses change; their own edits are this device's, so reverted here anyway.
  const merges = action === "revert" && personIds.length
    ? (await db.prepare(`SELECT * FROM edits WHERE device_id = ? AND entity = 'person' AND field = 'merged' AND status != 'reverted' AND entity_id IN (${placeholders(personIds.length)})`).bind(deviceId, ...personIds).all()).results : [];
  const stmts = [];
  if (faceIds.length) stmts.push(db.prepare(`UPDATE edits SET status = ? WHERE device_id = ? AND entity = 'face' AND ${statusFilter} AND entity_id IN (${placeholders(faceIds.length)})`).bind(newStatus, deviceId, ...faceIds));
  if (relationIds.length) stmts.push(db.prepare(`UPDATE edits SET status = ? WHERE device_id = ? AND entity = 'relation' AND ${statusFilter} AND entity_id IN (${placeholders(relationIds.length)})`).bind(newStatus, deviceId, ...relationIds));
  if (dismissalIds.length) stmts.push(db.prepare(`UPDATE edits SET status = ? WHERE device_id = ? AND entity = 'dismissal' AND ${statusFilter} AND entity_id IN (${placeholders(dismissalIds.length)})`).bind(newStatus, deviceId, ...dismissalIds));
  if (pointIds.length) stmts.push(db.prepare(`UPDATE edits SET status = ? WHERE device_id = ? AND entity = 'point' AND ${statusFilter} AND entity_id IN (${placeholders(pointIds.length)})`).bind(newStatus, deviceId, ...pointIds));
  if (photoIds.length) stmts.push(db.prepare(`UPDATE edits SET status = ? WHERE device_id = ? AND entity = 'photo' AND ${statusFilter} AND entity_id IN (${placeholders(photoIds.length)})`).bind(newStatus, deviceId, ...photoIds));
  if (personIds.length) stmts.push(db.prepare(`UPDATE edits SET status = ? WHERE device_id = ? AND entity = 'person' AND ${statusFilter} AND entity_id IN (${placeholders(personIds.length)})`).bind(newStatus, deviceId, ...personIds));
  // Groups of friends and neighbours (circles.js): one entity per table.
  const circleIds = [];
  for (const entity of CIRCLE_ENTITIES) {
    const { results } = await db.prepare(`SELECT DISTINCT entity_id AS id FROM edits WHERE device_id = ? AND entity = ? AND ${statusFilter} LIMIT ${CHUNK * 4}`).bind(deviceId, entity).all();
    const ids = results.map((r) => r.id);
    if (ids.length) { circleIds.push([entity, ids]); stmts.push(db.prepare(`UPDATE edits SET status = ? WHERE device_id = ? AND entity = ? AND ${statusFilter} AND entity_id IN (${placeholders(ids.length)})`).bind(newStatus, deviceId, entity, ...ids)); }
  }
  // Stories and their links (stories.js), files and their links (files.js), albums and what is in them (collections.js).
  const storyIds = [];
  for (const entity of [...STORY_ENTITIES, ...FILE_ENTITIES, ...ALBUM_ENTITIES]) {
    const { results } = await db.prepare(`SELECT DISTINCT entity_id AS id FROM edits WHERE device_id = ? AND entity = ? AND ${statusFilter} LIMIT ${CHUNK * 4}`).bind(deviceId, entity).all();
    const ids = results.map((r) => r.id);
    if (ids.length) { storyIds.push([entity, ids]); stmts.push(db.prepare(`UPDATE edits SET status = ? WHERE device_id = ? AND entity = ? AND ${statusFilter} AND entity_id IN (${placeholders(ids.length)})`).bind(newStatus, deviceId, entity, ...ids)); }
  }
  stmts.push(settlePending(db, deviceId, action)); // this browser's files that were waiting for the admin: accepted, or thrown away with the rest
  if (stmts.length) await db.batch(stmts);
  if (merges.length) await unmergePeople(env, merges);
  await recomputePeople(env, personIds);
  await recomputePhotos(env, photoIds);
  for (let i = 0; i < accepted.length; i += 80) await db.batch(accepted.slice(i, i + 80));
  if (action === "revert") await recomputeFaces(env, faceIds);
  if (action === "revert") await recomputePoints(env, pointIds);
  if (action === "revert") await recomputeRelations(env, relationIds);
  if (action === "revert") await recomputeDismissals(env, dismissalIds);
  if (action === "revert") for (const [entity, ids] of circleIds) await recomputeCircles(env, entity, ids);
  const RECOMPUTE = { story: recomputeStories, text_link: recomputeTextLinks, file: recomputeFiles, file_link: recomputeFileLinks, album: recomputeAlbums, album_photo: recomputeAlbumPhotos };
  for (const [entity, ids] of storyIds) await RECOMPUTE[entity](env, ids); // accepting matters too: a flag becomes a deletion
  const left = await db.prepare(`SELECT COUNT(DISTINCT entity || entity_id) AS n FROM edits WHERE device_id = ? AND ${statusFilter}`).bind(deviceId).first();
  return { remaining: left.n, ...(stuck.length ? { stuck: [...new Set(stuck)] } : {}) };
}

/** POST /api/admin/devices/:id { action, person_id? } */
export async function deviceAction(request, env, device, id, ctx = null) {
  requireAdmin(device);
  const b = await body(request);
  const { action } = b;
  const target = await env.DB.prepare("SELECT * FROM devices WHERE id = ?").bind(id).first();
  if (!target) throw new HttpError(404, "No such device");
  if (id === device.id && ["block", "untrust", "remove_admin"].includes(action)) throw new HttpError(400, "You can't do that to your own browser");
  // Deciding about a browser ends its "Not now".
  if (["trust", "accept", "untrust", "revert", "block", "unsnooze"].includes(action)) await env.DB.prepare("UPDATE devices SET snoozed_until = NULL, snoozed_prov = 0 WHERE id = ?").bind(id).run();
  // And any request it had waiting (one that may only look and asked for more), so where it asked from goes too.
  if (["trust", "untrust", "block", "unblock", "make_admin"].includes(action)) await forgetAskedFromStmt(env.DB, id).run();
  const set = (sql, ...args) => env.DB.prepare(`UPDATE devices SET ${sql} WHERE id = ?`).bind(...args, id).run();
  switch (action) {
    case "trust":
      await set("status = 'trusted', approved_at = datetime('now')");
      forgetDevice(id);
      await forgetLeaderboard(env.DB).run();
      if (b.person_id !== undefined && b.person_id !== null && b.person_id !== "") await linkDevicePerson(env, id, b.person_id);
      return json(await processDeviceEdits(env, id, "accept"));
    case "accept": return json(await processDeviceEdits(env, id, "accept"));
    case "untrust": await set("status = 'untrusted', is_admin = 0, approved_at = NULL"); forgetDevice(id); break;
    case "block": {
      // `together`: the person's other browsers too (the same "Treat as one person" group), but never the one this admin is using.
      const { results } = b.together ? await env.DB.prepare("SELECT m2.device_id AS id FROM device_sync_members m1 JOIN device_sync_members m2 ON m2.sync_id = m1.sync_id WHERE m1.device_id = ?").bind(id).all() : { results: [] };
      const ids = [...new Set([id, ...results.map((r) => r.id)])].filter((x) => x !== device.id);
      await env.DB.batch(ids.flatMap((x) => [
        env.DB.prepare("UPDATE devices SET status = 'blocked', is_admin = 0, approved_at = NULL, snoozed_until = NULL, snoozed_prov = 0 WHERE id = ?").bind(x),
        revokeDeviceShares(env, x), forgetAskedFromStmt(env.DB, x)]));
      ids.forEach(forgetDevice);
      forgetLinks();
      return json({ remaining: 0, blocked: ids.length });
    }
    case "unblock": await set("status = 'untrusted', is_admin = 0"); forgetDevice(id); break;
    case "allow_upload": await set("can_upload = 1, approved_at = datetime('now')"); forgetDevice(id); break;
    // Whether it carries on after the family password changes (needsNewPassword in auth.js), and nothing else.
    case "approve": await set("approved_at = datetime('now')"); forgetDevice(id); break;
    case "unapprove": await set("approved_at = NULL"); forgetDevice(id); break;
    case "deny_upload": await set("can_upload = ?", UPLOADS_STOPPED); break;
    case "link_person":
      await linkDevicePerson(env, id, b.person_id ?? null);
      break;
    case "snooze":
      await env.DB.prepare(`UPDATE devices SET snoozed_until = datetime('now', '+${SNOOZE_DAYS} days'), snoozed_prov = (SELECT COUNT(*) FROM edits e WHERE e.device_id = devices.id AND e.status = 'provisional') WHERE id = ?`).bind(id).run();
      break;
    case "unsnooze": break;
    case "remove": {
      // Only a browser that is idle (IDLE_SQL, at the default age), never the asker's own.
      const r = await env.DB.prepare(`UPDATE devices SET hidden_at = datetime('now') WHERE id IN (SELECT d.id FROM devices d WHERE d.id = ? AND ${IDLE_SQL})`).bind(id, IDLE_HOURS, device.id).run();
      if (!(r.meta?.changes)) throw new HttpError(400, "That browser isn't idle: it has a name, edits, uploads, links, or was seen recently");
      forgetDevice(id);
      break;
    }
    case "make_admin":
      await set("is_admin = 1, can_upload = 1, status = 'trusted', approved_at = datetime('now')");
      forgetDevice(id);
      if (!target.is_admin) await signal(env, ctx, request, "elevate", { detail: coarseDevice(target.ua), deviceId: id });
      break;
    case "remove_admin": await set("is_admin = 0"); forgetDevice(id); break;
    case "mute_points": case "unmute_points": {
      // The whole "Treat as one person" group, so its points, popups and card go (or come back) together.
      const { results } = await env.DB.prepare("SELECT ? AS id UNION SELECT m2.device_id FROM device_sync_members m1 JOIN device_sync_members m2 ON m2.sync_id = m1.sync_id WHERE m1.device_id = ?").bind(id, id).all();
      const ids = results.map((r) => r.id);
      await env.DB.batch([
        env.DB.prepare(`UPDATE devices SET points_muted = ? WHERE id IN (${placeholders(ids.length)})`).bind(b.action === "mute_points" ? 1 : 0, ...ids),
        forgetLeaderboard(env.DB),
      ]);
      ids.forEach(forgetDevice);
      break;
    }
    case "revert": return json(await processDeviceEdits(env, id, "revert"));
    default: throw new HttpError(400, "Unknown action");
  }
  return json({ remaining: 0 });
}

/** GET /api/admin/edits?device=&before= — the edit log, newest first. */
export async function listEdits(env, device, url) {
  requireAdmin(device);
  const sp = url.searchParams;
  const where = ["1"], binds = [];
  if (sp.get("device")) { where.push("e.device_id = ?"); binds.push(sp.get("device")); }
  // One person: the browser named and every browser put together with it (the same sync group), so a person with a phone and a laptop is one list.
  if (sp.get("person")) {
    where.push("(e.device_id = ? OR e.device_id IN (SELECT m2.device_id FROM device_sync_members m1 JOIN device_sync_members m2 ON m2.sync_id = m1.sync_id WHERE m1.device_id = ?))");
    binds.push(sp.get("person"), sp.get("person"));
  }
  if (sp.get("before")) { where.push("e.id < ?"); binds.push(Number(sp.get("before"))); }
  if (sp.get("status")) { where.push("e.status = ?"); binds.push(sp.get("status")); }
  // Private drafts stay private to their author (and their sync group), even in the admin's Edit log.
  const myDraft = `(SELECT ? UNION SELECT device_id FROM device_sync_members WHERE sync_id = (SELECT sync_id FROM device_sync_members WHERE device_id = ?))`;
  where.push(`NOT (e.entity = 'story' AND st.draft = 1 AND st.created_by NOT IN ${myDraft})`);
  where.push(`NOT (e.entity = 'text_link' AND tl.src_kind = 'story' AND tst.draft = 1 AND tst.created_by NOT IN ${myDraft})`);
  where.push(`NOT (e.entity = 'file_link' AND fl.target_kind = 'story' AND COALESCE(fls.draft, 0) = 1 AND fls.created_by NOT IN ${myDraft})`);
  binds.push(...Array(6).fill(device.id));
  const { results } = await env.DB.prepare(`
    SELECT e.*, d.name AS device_name, rl.kind AS rel_kind, rla.name AS rel_a, rlb.name AS rel_b, COALESCE(p.thumb_key, fc.crop_key, ptp.thumb_key, flp.thumb_key, tlp.thumb_key, aep.thumb_key) AS thumb_key, al.name AS album_name, COALESCE(pe.name, ptpe.name) AS person_name,
      cc.name AS circle_name, cc.label AS circle_label, ccm.name AS circle_member, cct.name AS circle_person, COALESCE(st.title, tst.title) AS story_title, COALESCE(fi.name, fli.name) AS file_name,
      CASE WHEN e.entity = 'text_link' THEN tl.target_kind END AS link_kind, CASE WHEN e.entity = 'text_link' THEN tl.target_id END AS link_id,
      fl.target_kind AS file_target_kind, COALESCE(fls.title, flpe.name) AS file_target_name, tlsp.name AS bio_person,
      CASE WHEN e.entity = 'face' THEN fc.photo_id WHEN e.entity = 'point' THEN pt.photo_id WHEN e.entity = 'file_link' THEN CASE WHEN fl.target_kind = 'photo' THEN fl.target_id END
        WHEN e.entity = 'text_link' THEN CASE WHEN tl.target_kind = 'photo' THEN tl.target_id END WHEN e.entity = 'album_photo' THEN ae.photo_id ELSE e.entity_id END AS photo_id
    FROM edits e LEFT JOIN devices d ON d.id = e.device_id
    LEFT JOIN photos p ON e.entity = 'photo' AND p.id = e.entity_id
    LEFT JOIN faces fc ON e.entity = 'face' AND fc.id = e.entity_id
    LEFT JOIN people pe ON e.entity = 'person' AND pe.id = e.entity_id
    LEFT JOIN photo_points pt ON e.entity = 'point' AND pt.id = e.entity_id
    LEFT JOIN photos ptp ON ptp.id = pt.photo_id
    LEFT JOIN people ptpe ON ptpe.id = pt.person_id
    LEFT JOIN relations rl ON e.entity = 'relation' AND rl.id = e.entity_id
    LEFT JOIN family_dismissals fd ON e.entity = 'dismissal' AND fd.id = e.entity_id
    LEFT JOIN people rla ON rla.id = COALESCE(rl.a, fd.a)
    LEFT JOIN people rlb ON rlb.id = COALESCE(rl.b, fd.b)
    LEFT JOIN circle_members cm ON e.entity = 'circle_member' AND cm.id = e.entity_id
    LEFT JOIN circle_ties ct ON e.entity = 'circle_tie' AND ct.id = e.entity_id
    LEFT JOIN circles cc ON cc.id = CASE WHEN e.entity = 'circle' THEN e.entity_id ELSE COALESCE(cm.circle_id, ct.circle_id) END
    LEFT JOIN people ccm ON ccm.id = COALESCE(cm.person_id, ct.member_id)
    LEFT JOIN people cct ON cct.id = ct.person_id
    LEFT JOIN stories st ON e.entity = 'story' AND st.id = e.entity_id
    LEFT JOIN text_links tl ON e.entity = 'text_link' AND tl.id = e.entity_id
    LEFT JOIN stories tst ON tst.id = tl.src_id AND tl.src_kind = 'story'
    LEFT JOIN people tlsp ON tlsp.id = tl.src_id AND tl.src_kind = 'person'
    LEFT JOIN files fi ON e.entity = 'file' AND fi.id = e.entity_id
    LEFT JOIN file_links fl ON e.entity = 'file_link' AND fl.id = e.entity_id
    LEFT JOIN files fli ON fli.id = fl.file_id
    LEFT JOIN photos flp ON flp.id = fl.target_id AND fl.target_kind = 'photo'
    LEFT JOIN stories fls ON fls.id = fl.target_id AND fl.target_kind = 'story'
    LEFT JOIN people flpe ON flpe.id = fl.target_id AND fl.target_kind = 'person'
    LEFT JOIN photos tlp ON tlp.id = tl.target_id AND tl.target_kind = 'photo'
    LEFT JOIN album_entries ae ON e.entity = 'album_photo' AND ae.id = e.entity_id
    LEFT JOIN photos aep ON aep.id = ae.photo_id
    LEFT JOIN albums al ON al.id = CASE WHEN e.entity = 'album' THEN e.entity_id ELSE ae.album_id END
    WHERE ${where.join(" AND ")} ORDER BY e.id DESC LIMIT 100`).bind(...binds).all();
  return json(results);
}

/** POST /api/admin/edits/:id/revert */
export async function revertEdit(env, device, id) {
  requireAdmin(device);
  const e = await env.DB.prepare("SELECT * FROM edits WHERE id = ?").bind(id).first();
  if (!e) throw new HttpError(404, "No such edit");
  if (e.status === "reverted") return json({ ok: true });
  if (e.field === "file") { await undoReplace(env, e); return json({ ok: true }); }
  if (e.field === "rotation_old") throw new HttpError(409, "That rotation was of an earlier copy of the photo, since replaced");
  await revertEdits(env, [e]);
  return json({ ok: true });
}

/**
 * POST /api/admin/edits/:id/accept — the admin accepts one edit that is waiting for review (an untrusted browser's, shown as provisional):
 * it counts from now on, without making the browser trusted. Accepting a name on a photo is news for alerts, as in "Trust & accept".
 */
export async function acceptEdit(env, device, id) {
  requireAdmin(device);
  const e = await env.DB.prepare("SELECT * FROM edits WHERE id = ?").bind(id).first();
  if (!e) throw new HttpError(404, "No such edit");
  if (e.status !== "provisional") return json({ ok: true });
  await env.DB.prepare("UPDATE edits SET status = 'accepted' WHERE id = ?").bind(id).run();
  const one = [e.entity_id];
  if (e.entity === "photo") {
    await recomputePhotos(env, one);
    if (e.field === "people") {
      const before = new Set(parseJson(e.old_value, []));
      const news = parseJson(e.new_value, []).filter((personId) => !before.has(personId));
      if (news.length) await env.DB.batch(news.map((personId) => photoEvent(env.DB, "tag", { photoId: e.entity_id, personId, deviceId: e.device_id })));
    }
  } else if (e.entity === "person") await recomputePeople(env, one);
  else if (e.entity === "face") { await recomputeFaces(env, one); await bumpFaces(env.DB).run(); }
  else if (e.entity === "point") await recomputePoints(env, one);
  else if (e.entity === "relation") await recomputeRelations(env, one);
  else if (e.entity === "dismissal") await recomputeDismissals(env, one);
  else if (CIRCLE_ENTITIES.includes(e.entity)) await recomputeCircles(env, e.entity, one);
  else if (e.entity === "story") await recomputeStories(env, one); // accepting matters: a flag becomes a deletion, a draft's text becomes the story's
  else if (e.entity === "text_link") await recomputeTextLinks(env, one);
  else if (e.entity === "file") await recomputeFiles(env, one);
  else if (e.entity === "file_link") await recomputeFileLinks(env, one);
  else if (e.entity === "album") await recomputeAlbums(env, one); // a deletion asked for becomes one
  return json({ ok: true });
}

/** Admin → Site → Appearance: the site's own action and attention colours ("#rrggbb"; "" = the default). */
export const COLOR_KEYS = { action: "color_action", attention: "color_attention" };
/** The stored colours, { action, attention } ("" where not set), cached like other settings (a change shows within 20 s). */
export async function colorSettings(env) {
  if (!env.DB) return { action: "", attention: "" };
  const [action, attention] = await Promise.all(Object.values(COLOR_KEYS).map((k) => siteSetting(env, k, "").catch(() => "")));
  return { action: colorSetting(action), attention: colorSetting(attention) };
}

/** Mark edits (rows from `edits`) reverted, and work out again what each thing they changed is now. */
async function revertEdits(env, edits) {
  if (!edits.length) return;
  const ids = edits.map((e) => e.id);
  await env.DB.prepare(`UPDATE edits SET status = 'reverted' WHERE id IN (${placeholders(ids.length)})`).bind(...ids).run();
  const of = (entity) => [...new Set(edits.filter((e) => e.entity === entity).map((e) => e.entity_id))];
  await recomputePhotos(env, of("photo"));
  if (of("face").length) { await recomputeFaces(env, of("face")); await bumpFaces(env.DB).run(); } // the face groups learn from names
  if (of("point").length) await recomputePoints(env, of("point"));
  if (of("relation").length) await recomputeRelations(env, of("relation"));
  if (of("dismissal").length) await recomputeDismissals(env, of("dismissal"));
  for (const entity of CIRCLE_ENTITIES) if (of(entity).length) await recomputeCircles(env, entity, of(entity));
  if (of("text_link").length) await recomputeTextLinks(env, of("text_link"));
  if (of("story").length) await recomputeStories(env, of("story"));
  if (of("file_link").length) await recomputeFileLinks(env, of("file_link"));
  if (of("file").length) await recomputeFiles(env, of("file"));
  if (of("album").length) await recomputeAlbums(env, of("album"));
  if (of("album_photo").length) await recomputeAlbumPhotos(env, of("album_photo"));
  // A merge's own row takes the whole merge back: the merged person, what moved to the kept person, and its edits.
  const merges = edits.filter((e) => e.entity === "person" && e.field === "merged");
  if (merges.length) await unmergePeople(env, merges, { withEdits: true, revert: revertEdits });
  await recomputePeople(env, of("person"));
}

export const UNDO_MINUTES = 10;
/** SQL (edit row `e`): a photo's people edit that took off someone since merged away, i.e. part of a merge. Never undone on its own. */
const PART_OF_MERGE = `(e.entity = 'photo' AND e.field = 'people' AND EXISTS (SELECT 1 FROM json_each(e.old_value) o JOIN people mp ON mp.id = o.value AND mp.merged_into IS NOT NULL
  WHERE o.value NOT IN (SELECT value FROM json_each(e.new_value))))`;

/**
 * POST /api/edits/undo { ids: [edit ids] } — the save pill's Undo: a browser takes back its own edits from the last
 * few minutes (a field it saved, a face it named or dismissed), without the admin. All of them or none:
 *  - each edit must be this browser's own (edits.device_id, from its signed cookie), made in the last 10 minutes;
 *  - only a photo's details, a face's name, words, files and albums can be taken back this way (not a replaced picture, people, points…);
 *  - nobody (this browser included, in another save) may have changed the same thing since, or the undo would quietly
 *    not show (the value would stay theirs): then it's refused, and the admin's Edit log can still revert it.
 * Edits already reverted are skipped.
 */
export async function undoOwnEdits(request, env, device) {
  if (device.viewer) throw new HttpError(403, "View only");
  const b = await body(request);
  const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Number.isInteger))];
  if (!ids.length) throw new HttpError(400, "Nothing to undo");
  if (ids.length > 50) throw new HttpError(400, "Too many to undo at once");
  const { results } = await env.DB.prepare(`SELECT id, entity, entity_id, field, device_id, status, created_at > datetime('now', ?) AS recent, ${PART_OF_MERGE} AS merged
    FROM edits e WHERE id IN (${placeholders(ids.length)})`).bind(`-${UNDO_MINUTES} minutes`, ...ids).all();
  if (results.length !== ids.length) throw new HttpError(404, "No such change");
  for (const e of results) {
    if (e.device_id !== device.id) throw new HttpError(403, "Only the browser that made a change can undo it here");
    if (!(e.entity === "photo" && FIELDS[e.field]) && !(e.entity === "face" && e.field === "person") && !(e.entity === "person" && e.field === "bio") && ![...STORY_ENTITIES, ...FILE_ENTITIES, ...ALBUM_ENTITIES].includes(e.entity)) throw new HttpError(400, "That change can't be undone here");
    if (!e.recent) throw new HttpError(409, "Too late to undo here. The admin can still take it back from the Edit log.");
    if (e.merged) throw new HttpError(409, "That was part of merging two people. The admin can take the whole merge back from the Edit log.");
  }
  const live = results.filter((e) => e.status !== "reverted");
  for (const e of live) {
    const later = await env.DB.prepare(`SELECT 1 FROM edits WHERE entity = ? AND entity_id = ? AND field = ? AND id > ? AND status != 'reverted' AND id NOT IN (${placeholders(ids.length)}) LIMIT 1`)
      .bind(e.entity, e.entity_id, e.field, e.id, ...ids).first();
    if (later) throw new HttpError(409, "It has been changed again since, so it can't be undone here");
  }
  await revertEdits(env, live);
  return json({ ok: true, undone: live.length });
}

/**
 * GET /api/edits/mine — Manage → My edits: this browser's own edits from the last day, newest first (at most 100), with
 * what the photo or face looks like, and `undo` (1 or 0): whether POST /api/edits/undo would take it back now (the same
 * rules: a photo's detail or a face's name, from the last 10 minutes, nobody's changed it since, not part of a merge). Read-only.
 */
export async function listOwnEdits(env, device) {
  if (device.viewer || !device.id) throw new HttpError(403, "View only");
  requireTrusted(device);
  const fields = Object.keys(FIELDS);
  const { results } = await env.DB.prepare(`
    SELECT e.id, e.entity, e.entity_id, e.field, e.old_value, e.new_value, e.status, e.created_at,
      CASE WHEN e.entity = 'face' THEN fc.photo_id WHEN e.entity = 'photo' THEN e.entity_id WHEN e.entity = 'file_link' THEN CASE WHEN fl.target_kind = 'photo' THEN fl.target_id END
        WHEN e.entity = 'text_link' THEN CASE WHEN tl.target_kind = 'photo' THEN tl.target_id END WHEN e.entity = 'album_photo' THEN ae.photo_id END AS photo_id,
      fl.target_kind AS file_target_kind, COALESCE(fls.title, flpe.name) AS file_target_name, tlsp.name AS bio_person,
      COALESCE(p.thumb_key, fc.crop_key, flp.thumb_key, tlp.thumb_key, aep.thumb_key) AS thumb_key, al.name AS album_name, pe.name AS person_name, COALESCE(st.title, tst.title) AS story_title, COALESCE(fi.name, fli.name) AS file_name,
      (e.status != 'reverted' AND e.created_at > datetime('now', ?)
        AND ((e.entity = 'photo' AND e.field IN (SELECT value FROM json_each(?))) OR (e.entity = 'face' AND e.field = 'person') OR (e.entity = 'person' AND e.field = 'bio') OR e.entity IN ('story', 'text_link', 'file', 'file_link', 'album', 'album_photo'))
        AND NOT EXISTS (SELECT 1 FROM edits l WHERE l.entity = e.entity AND l.entity_id = e.entity_id AND l.field = e.field AND l.id > e.id AND l.status != 'reverted')
        AND NOT ${PART_OF_MERGE}) AS undo
    FROM edits e
    LEFT JOIN photos p ON e.entity = 'photo' AND p.id = e.entity_id
    LEFT JOIN faces fc ON e.entity = 'face' AND fc.id = e.entity_id
    LEFT JOIN people pe ON e.entity = 'person' AND pe.id = e.entity_id
    LEFT JOIN stories st ON e.entity = 'story' AND st.id = e.entity_id
    LEFT JOIN text_links tl ON e.entity = 'text_link' AND tl.id = e.entity_id
    LEFT JOIN stories tst ON tst.id = tl.src_id AND tl.src_kind = 'story'
    LEFT JOIN people tlsp ON tlsp.id = tl.src_id AND tl.src_kind = 'person'
    LEFT JOIN files fi ON e.entity = 'file' AND fi.id = e.entity_id
    LEFT JOIN file_links fl ON e.entity = 'file_link' AND fl.id = e.entity_id
    LEFT JOIN files fli ON fli.id = fl.file_id
    LEFT JOIN photos flp ON flp.id = fl.target_id AND fl.target_kind = 'photo'
    LEFT JOIN stories fls ON fls.id = fl.target_id AND fl.target_kind = 'story'
    LEFT JOIN people flpe ON flpe.id = fl.target_id AND fl.target_kind = 'person'
    LEFT JOIN photos tlp ON tlp.id = tl.target_id AND tl.target_kind = 'photo'
    LEFT JOIN album_entries ae ON e.entity = 'album_photo' AND ae.id = e.entity_id
    LEFT JOIN photos aep ON aep.id = ae.photo_id
    LEFT JOIN albums al ON al.id = CASE WHEN e.entity = 'album' THEN e.entity_id ELSE ae.album_id END
    WHERE e.device_id = ? AND e.created_at > datetime('now', '-1 day')
    ORDER BY e.id DESC LIMIT 100`).bind(`-${UNDO_MINUTES} minutes`, JSON.stringify(fields), device.id).all();
  return json({ edits: results, minutes: UNDO_MINUTES });
}

export async function getSettings(env, device) {
  requireAdmin(device);
  const { results } = await env.DB.prepare("SELECT key, value FROM settings").all();
  // Browsers that would need a new family password: signed in at some time, seen since they were last hidden, and not approved by an admin.
  const { unapproved } = await env.DB.prepare(`SELECT COUNT(*) AS unapproved FROM devices WHERE status IN ('trusted', 'untrusted') AND is_admin = 0 AND approved_at IS NULL
    AND (hidden_at IS NULL OR last_seen > hidden_at)`).first();
  // colors: what Appearance starts from, and what "Reset" goes back to.
  const colors = { ...(await colorSettings(env)), default_action: defaultAction(env), default_attention: ROLE_DEFAULTS.attention, default_is_icon: !!colorSetting(env.SITE_COLOR) };
  return json({ ...Object.fromEntries(results.map((r) => [r.key, r.value])), view_mode: await viewMode(env), upload_mode: await uploadMode(env), upload_exif: await uploadExif(env), warmup: await warmup(env), request_access: await requestAccess(env), files_enabled: await siteSetting(env, "files_enabled", "on"), files_raw_viewers: await siteSetting(env, "files_raw_viewers", "off"), bios_viewers: await siteSetting(env, "bios_viewers", "off"), files_max_gb: await siteSetting(env, "files_max_gb", "0"), mid: await midSpec(env), colors, password_change: await passwordChange(env), unapproved, family_password: await familyPasswordSet(env) });
}

export async function putSettings(request, env, device) {
  requireAdmin(device);
  const b = await body(request);
  const { trust_mode } = b;
  if (trust_mode !== undefined) {
    if (!["auto", "manual"].includes(trust_mode)) throw new HttpError(400, "trust_mode must be auto or manual");
    await env.DB.prepare("UPDATE settings SET value = ? WHERE key = 'trust_mode'").bind(trust_mode).run();
  }
  for (const L of Object.values(LIMITS)) {
    if (b[L.key] === undefined) continue;
    const n = b[L.key] === "" || b[L.key] === null ? "" : Number(b[L.key]); // "" goes back to the site's default
    if (n !== "" && !(Number.isInteger(n) && n >= L.min && n <= L.max)) throw new HttpError(400, `${L.key} must be a whole number from ${L.min} to ${L.max}`);
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(L.key, String(n)).run();
    forgetSetting(L.key);
  }
  if (b.files_max_gb !== undefined) {
    const n = b.files_max_gb === "" || b.files_max_gb === null ? 0 : Number(b.files_max_gb);
    if (!(n >= 0 && n <= 10000)) throw new HttpError(400, "files_max_gb must be 0 (no limit) to 10000");
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('files_max_gb', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(String(n)).run();
    forgetSetting("files_max_gb");
  }
  const pointInts = {
    upload_points_cap_per_day: [0, 1000000, 0],
    points_age_per_decade: [0, 100, 10],
    points_streak_threshold: [10, 10000, 100],
  };
  let boardDirty = false;
  for (const [key, [min, max, def]] of Object.entries(pointInts)) {
    if (b[key] === undefined) continue;
    const n = b[key] === "" || b[key] === null ? def : Number(b[key]);
    if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${key} must be a whole number from ${min} to ${max}`);
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, String(n)).run();
    boardDirty = true;
  }
  if (b.points_bounty_mult !== undefined) {
    const v = b.points_bounty_mult === "" || b.points_bounty_mult === null ? "2" : String(b.points_bounty_mult);
    if (!["1.5", "2", "3"].includes(v)) throw new HttpError(400, "points_bounty_mult must be 1.5, 2 or 3");
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('points_bounty_mult', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(v).run();
    boardDirty = true;
  }
  if (boardDirty) await forgetLeaderboard(env.DB).run();
  const choices = { view_mode: ["link", "public"], upload_mode: ["allowed", "everyone"], upload_exif: ["ignore", "use"], warmup: ["off", "on"], request_access: ["off", "on"], files_enabled: ["on", "off"], files_raw_viewers: ["off", "on"], bios_viewers: ["off", "on"], password_change: ["unapproved", "none"], mid_edge: MID_EDGES, mid_quality: MID_QUALITIES };
  for (const [key, allowed] of Object.entries(choices)) {
    if (b[key] === undefined) continue;
    if (!allowed.includes(b[key])) throw new HttpError(400, `${key} must be ${allowed.join(" or ")}`);
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, b[key]).run();
    forgetSetting(key);
  }
  // Colours are stored as picked (the page fits them to stay readable); "" or null goes back to the default.
  // Both are checked before either is saved, so a bad one leaves the pair as it was.
  const colors = Object.values(COLOR_KEYS).filter((key) => b[key] !== undefined).map((key) => {
    const v = b[key] === null ? "" : String(b[key]).trim().toLowerCase();
    if (v !== "" && !colorSetting(v)) throw new HttpError(400, `${key} must be a colour like #3a6ff7, or empty for the default`);
    return [key, v];
  });
  for (const [key, v] of colors) {
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, v).run();
    forgetSetting(key);
  }
  return json({ ok: true });
}

/**
 * POST /api/photos/:id/restore — take a photo out of the trash (a trusted uploader or the admin) or clear a deletion flag
 * (the admin only). applyPhotoEdits makes both checks for every un-delete, so the ordinary edit route is held to the same rule.
 */
export async function restorePhoto(env, device, id) {
  await applyPhotoEdits(env, device, [id], { deleted: { value: false } });
  return json({ ok: true });
}

/** POST /api/admin/photos/:id/purge { confirm: true } — permanently delete a trashed photo and its files. */
export async function purgePhoto(request, env, device, id) {
  requireAdmin(device);
  const { confirm } = await body(request);
  if (confirm !== true) throw new HttpError(400, "Confirmation required");
  const p = await env.DB.prepare("SELECT * FROM photos WHERE id = ?").bind(id).first();
  if (!p) throw new HttpError(404, "No such photo");
  if (!p.deleted_at) throw new HttpError(400, "Move the photo to the trash first");
  const { results: rot } = await env.DB.prepare("SELECT old_value, new_value FROM edits WHERE entity = 'photo' AND entity_id = ? AND field IN ('rotation', 'rotation_old', 'file')").bind(id).all();
  const { results: faces } = await env.DB.prepare("SELECT crop_key FROM faces WHERE photo_id = ?").bind(id).all().catch(() => ({ results: [] }));
  const keys = new Set([p.orig_key, p.source_key, p.display_key, p.mid_key, p.thumb_key].filter(Boolean)); // source_key: the HEIC a photo's JPEG was made from
  for (const r of rot) for (const v of [r.old_value, r.new_value]) { try { const o = JSON.parse(v); if (o?.t) keys.add(o.t); if (o?.d) keys.add(o.d); if (o?.m) keys.add(o.m); if (o?.orig) keys.add(o.orig); if (o?.sk) keys.add(o.sk); } catch {} }
  for (const f of faces) if (f.crop_key) keys.add(f.crop_key);
  const files = await unusedKeys(env.DB, [...keys], id); // not a file another photo shows too
  if (files.length) await env.BUCKET.delete(files);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM photos_fts WHERE rowid = ?").bind(id),
    env.DB.prepare("DELETE FROM photo_people WHERE photo_id = ?").bind(id),
    env.DB.prepare("DELETE FROM photo_tags WHERE photo_id = ?").bind(id),
    env.DB.prepare("DELETE FROM face_not WHERE face_id IN (SELECT id FROM faces WHERE photo_id = ?)").bind(id),
    env.DB.prepare("DELETE FROM faces WHERE photo_id = ?").bind(id),
    env.DB.prepare("DELETE FROM edits WHERE entity = 'point' AND entity_id IN (SELECT id FROM photo_points WHERE photo_id = ?)").bind(id),
    env.DB.prepare("DELETE FROM photo_points WHERE photo_id = ?").bind(id),
    env.DB.prepare("DELETE FROM stars WHERE photo_id = ?").bind(id),
    env.DB.prepare("DELETE FROM downs WHERE photo_id = ?").bind(id),
    env.DB.prepare("DELETE FROM photo_requests WHERE photo_id = ?").bind(id),
    env.DB.prepare("DELETE FROM photo_questions WHERE photo_id = ?").bind(id),
    env.DB.prepare("DELETE FROM album_photos WHERE photo_id = ?").bind(id),
    env.DB.prepare("DELETE FROM edits WHERE entity = 'album_photo' AND entity_id IN (SELECT id FROM album_entries WHERE photo_id = ?)").bind(id),
    env.DB.prepare("DELETE FROM album_entries WHERE photo_id = ?").bind(id),
    env.DB.prepare("UPDATE albums SET cover_photo_id = NULL WHERE cover_photo_id = ?").bind(id),
    env.DB.prepare("DELETE FROM dupe_pairs WHERE a = ? OR b = ?").bind(id, id),
    env.DB.prepare("DELETE FROM edits WHERE entity = 'photo' AND entity_id = ?").bind(id),
    env.DB.prepare("DELETE FROM photos WHERE id = ?").bind(id),
    bumpRev(env.DB),
    // A purged photo leaves no row for /api/changes to report: browsers holding an older list must fetch it again.
    env.DB.prepare("INSERT INTO settings (key, value) VALUES ('purge_rev', (SELECT value FROM settings WHERE key = 'rev')) ON CONFLICT(key) DO UPDATE SET value = excluded.value"),
  ]);
  return json({ ok: true, deleted: files.length });
}

/** POST /api/admin/reindex { after } — rebuild the search index in chunks. */
export async function reindex(request, env, device) {
  requireAdmin(device);
  const { after = 0 } = await body(request);
  const { results } = await env.DB.prepare("SELECT * FROM photos WHERE id > ? ORDER BY id LIMIT 100").bind(after).all();
  if (results.length) await env.DB.batch(results.flatMap((p) => ftsStatements(env.DB, p)));
  return json({ next: results.length === 100 ? results[results.length - 1].id : null, done: results.length });
}
