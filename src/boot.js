// GET /api/boot: everything the page needs to start, in one answer: the site's name, who this browser is, and the
// shared lists (people, search facets, albums and groups). The lists come from the `cached` table (all three read in
// one query); one that isn't there or has gone stale is recomputed. A browser that already holds a version of a list
// says so (?people=<tag>&facets=<tag>&collections=<tag>, the ETag it was given), and that list then comes back as null
// instead of being sent again.
import { appShortName, shortcutName, iconTag } from "./webapp.js";
import { rawJson, cacheTag, computeCached, placeholders } from "./util.js";
import { uploadExif, viewMode, midSpec, requestAccess } from "./auth.js";
import { adminWaiting } from "./nudge.js";
import { answeredStatement } from "./questions.js";
import { computePeople, peopleForViewers, viewerPeopleTag, PEOPLE_MS } from "./people.js";
import { computeFacets, FACETS_MS, LIST_FORMAT } from "./photos.js";
import { computeCollections, COLLECTIONS_MS, collectionsLimited, limitedCollectionsTag } from "./collections.js";
import { isTrusted } from "./auth.js";

const LISTS = [
  { name: "people", max: PEOPLE_MS, compute: computePeople },
  { name: "facets", max: FACETS_MS, compute: computeFacets },
  { name: "collections", max: COLLECTIONS_MS, compute: computeCollections },
];

/** GET /api/site: public (no sign-in needed), for the sign-in page and "How this site works". */
export async function siteInfo(env) {
  return { title: env.SITE_TITLE || "Family Photos", short_name: appShortName(env), shortcut_name: shortcutName(env), icon: iconTag(env), admin: env.ADMIN_NAME || "the admin", upload_exif: await uploadExif(env), request_access: (await requestAccess(env)) === "on" };
}

/** What an admin is told is waiting: `admin_waiting` (counts, total, tab to open) and `access_waiting`, kept for older pages. */
async function waitingFields(env) {
  const w = await adminWaiting(env);
  return { admin_waiting: w, access_waiting: w.access };
}

/** GET /api/me: who this browser is. `trustMode` and `answered` are looked up by the caller (see bootAnswer). */
export async function meInfo(env, device, trustMode, answered) {
  if (device.viewer) return { viewer: true, via: device.via, shared_by: device.shared_by, status: "viewer", can_upload: false, is_admin: false, view_mode: await viewMode(env) };
  // Check if this device or any device in its sync group has points muted.
  let pointsMuted = !!device.points_muted;
  if (!pointsMuted) {
    const m = await env.DB.prepare(
      `SELECT 1 AS muted FROM device_sync_members m1
       JOIN device_sync_members m2 ON m2.sync_id = m1.sync_id
       JOIN devices d ON d.id = m2.device_id
       WHERE m1.device_id = ? AND COALESCE(d.points_muted, 0) = 1 LIMIT 1`
    ).bind(device.id).first();
    pointsMuted = !!m;
  }
  return { id: device.id, name: device.name, status: device.status, can_upload: !!device.can_upload, is_admin: !!device.is_admin, points_muted: pointsMuted, warmup: !!device.warmup, trust_mode: trustMode, view_mode: await viewMode(env), upload_exif: await uploadExif(env), mid: await midSpec(env), answered, ...(device.is_admin ? await waitingFields(env) : {}) };
}

/** The body of the answer: { site, me, tags: { name: tag }, <name>: the list, or null if the browser has this version }. */
export function bootBody(site, me, lists, rev = 0) {
  return `{"site":${JSON.stringify(site)},"me":${JSON.stringify(me)},"rev":${Number(rev) || 0},"list_format":${LIST_FORMAT},"tags":${JSON.stringify(Object.fromEntries(lists.map((l) => [l.name, l.tag])))},`
    + lists.map((l) => `${JSON.stringify(l.name)}:${l.value ?? "null"}`).join(",") + "}";
}

/** Which of the lists to send in full, given the tags the browser says it holds (and the current ones). */
export const staleLists = (have, current) => Object.keys(current).filter((name) => !have[name] || have[name] !== current[name]);

export async function boot(env, device, url) {
  const db = env.DB;
  const names = LISTS.map((l) => l.name);
  const mine = device.viewer ? [] : [db.prepare("SELECT value FROM settings WHERE key = 'trust_mode'"), answeredStatement(db, device)];
  const [site, [cached, ...rest]] = await Promise.all([
    siteInfo(env),
    // One round trip: the three cached lists, and (for a signed-in browser) the two things only the database knows about this browser.
    db.batch([db.prepare(`SELECT key, at, value FROM cached WHERE key IN (${placeholders(names.length)})`).bind(...names), ...mine, db.prepare("SELECT value FROM settings WHERE key = 'rev'")]),
  ]);
  const held = new Map(cached.results.map((r) => [r.key, r]));
  const [mode, answered] = device.viewer ? [null, 0] : [rest[0].results[0]?.value, rest[1].results[0]?.n || 0];
  const rev = Number(rest[rest.length - 1].results[0]?.value) || 0; // what the browser's photo list can be checked against (no separate /api/rev)
  const lists = await Promise.all(LISTS.map(async ({ name, max, compute }) => {
    let row = held.get(name);
    if (!row || Date.now() - row.at >= max) row = await computeCached(env, name, () => compute(env));
    // View-only visitors get the people list without face crops, so it has its own version tag.
    if (device.viewer && name === "people") return { name, tag: viewerPeopleTag(row.at), value: peopleForViewers(row.value) };
    // Groups made from a branch of the family are for trusted browsers only (collectionsLimited), so everyone else has a version of their own.
    if (name === "collections" && !isTrusted(device)) return { name, tag: limitedCollectionsTag(row.at), value: collectionsLimited(row.value) };
    return { name, tag: cacheTag(name, row.at), value: row.value };
  }));
  const have = Object.fromEntries(names.map((n) => [n, url.searchParams.get(n)]));
  const send = new Set(staleLists(have, Object.fromEntries(lists.map((l) => [l.name, l.tag]))));
  const me = await meInfo(env, device, mode, answered);
  return rawJson(bootBody(site, me, lists.map((l) => ({ ...l, value: send.has(l.name) ? l.value : null })), rev));
}
