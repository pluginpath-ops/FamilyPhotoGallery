import { HttpError, json, rawJson, body, parseJson, placeholders, randomId, cleanMidSpec, cachedResponse, cachedRow, computeCached, forgetCachedJson } from "./util.js";
import { MINE, BY_OTHERS } from "./seen.js";
import { requireUploader, requireAdmin, requireTrustedUploader, requireTrusted, isTrusted, requireDevice, canView, uploadExif, midSpec } from "./auth.js";
import { buildFtsQuery, applyPhotoEdits, ftsStatements, bumpRev, currentValue, IN_TRASH } from "./edits.js";
import { buildHeader, pointRegion } from "./metadata.js";
import { checkStripped, stripJpeg, swapsAxes } from "../public/js/lib/jpeg.js";
import { sniff, checkPhotoStripped, EXT, NATIVE } from "../public/js/lib/formats.js";
import { photoFilename, nameKey } from "../public/js/lib/names.js";
import { parseWhen } from "../public/js/lib/dates.js";
import { toUpright, pointToUpright } from "../public/js/lib/faces.js";
import { photoPoints, photoPointsStatement } from "./points.js";
import { cleanFingerprint, cleanMatches, pairStatements, lookalikesStatement } from "./dupes.js";
import { whoKey } from "./collections.js";
import { publicVouches, vouchStatements, vouchableFrom, agePerDecadeSetting } from "./gamification.js";
import { ageBonus } from "../public/js/lib/scoring.js";
import { storyVisibility } from "./stories.js";
import { trustLevel } from "./privacy.js";
import { fileVisibility, rawViewersOn } from "./files.js";
import { rawArchiveFor } from "./rawarchive.js";
import { DATE_ORDER, datedAroundSql } from "./dateorder.js";
import { betterCopyDone, openRequests, openRequestsStatement, shapeRequests } from "./requests.js";
import { photoQuestions, photoQuestionsStatement, shapeQuestions, askedFilter } from "./questions.js";
import { NO_ONE } from "../public/js/lib/noone.js";
import { peopleInRule, peopleClauses, peopleInGroup } from "./family.js";
import { ruleFromParams, hasBranches } from "../public/js/lib/group.js";
import { unusedKeys } from "./stored.js";

/** Fit w × h in a box (same arithmetic as imaging.js drawOriented). */
const fit = (w, h, box) => { const s = Math.min(1, box / w, box / h); return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) }; };
/** Pixel size of the upright display copy (2048 px box). */
function displaySize(p) {
  if (!p.width || !p.height) return { width: null, height: null };
  const sw = swapsAxes(p.orientation || 1);
  return fit(sw ? p.height : p.width, sw ? p.width : p.height, 2048);
}
/** Pixel size of the phone-size copy (made from the display copy, in a box of its own size). */
function midSize(p) {
  const d = displaySize(p);
  return d.width ? fit(d.width, d.height, p.mid_edge || 1024) : d;
}

const IMMUTABLE = "private, max-age=31536000, immutable";
const KEY_RE = { o: /^o\/[0-9a-f]{64}\.(jpg|png|gif|webp|avif)$/, s: /^s\/[0-9a-f]{64}\.heic$/, d: /^d\/[0-9a-f]{20}\.jpg$/, m: /^m\/[0-9a-f]{20}\.jpg$/, t: /^t\/[0-9a-f]{20}\.jpg$/, f: /^f\/[0-9a-f]{20}\.jpg$/ };
const MAX_UPLOAD = 90 * 1024 * 1024;
// A HEIC is read into memory to be converted (a Worker has 128 MB, and the Images binding takes about 20 MB), so it has a smaller cap.
const MAX_HEIC = 20 * 1024 * 1024;
const MAX_BLOB = { o: MAX_UPLOAD, s: MAX_HEIC, d: 20 * 1024 * 1024, m: 10 * 1024 * 1024, t: 2 * 1024 * 1024, f: 2 * 1024 * 1024 };
/** The key of a photo's own file: o/<sha>.jpg, or .png/.gif/.webp/.avif for those formats (browsers open them, so the file itself is the photo). */
const origKey = (sha, ext) => `o/${sha}.${["png", "gif", "webp", "avif"].includes(ext) ? ext : "jpg"}`;
/** The extension a key ends in ("jpg", "png", "heic"...). */
const keyExt = (key) => /\.([a-z]+)$/.exec(key || "")?.[1] || "jpg";
const CONTENT_TYPE = { jpg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", avif: "image/avif", heic: "image/heic" };

export const getRev = async (env) => Number((await env.DB.prepare("SELECT value FROM settings WHERE key = 'rev'").first()).value);

// ---------- images ----------
/** GET /img/{o|d|m|t|f}/<hash>.jpg — cookie signature check only (no database), cached forever. */
export async function serveImage(request, env, path) {
  if (!(await canView(request, env))) return new Response("Sign in required", { status: 401 });
  // Face crops belong to the face tools: members only (view-only visitors, share links and public sites, never get them).
  if (path.startsWith("/img/f/") && (await requireDevice(request, env)).viewer) return new Response("Not found", { status: 404 });
  const key = path.slice("/img/".length);
  const kind = key[0];
  if (!KEY_RE[kind]?.test(key)) return new Response("Not found", { status: 404 });
  const etag = `"${key.slice(2, 22)}"`;
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { etag, "cache-control": IMMUTABLE } });
  const obj = await env.BUCKET.get(key);
  if (!obj) return new Response("Not found", { status: 404 });
  return new Response(obj.body, { headers: { "content-type": CONTENT_TYPE[keyExt(key)], "content-length": String(obj.size), "cache-control": IMMUTABLE, etag, "x-content-type-options": "nosniff" } });
}

// ---------- listing and search ----------
// Search finds a person by every name they go by, but only for a trusted caller: matching "Palmer" to Sue would tell anyone else her
// maiden name (src/privacy.js). Everyone else matches the display name and the "Also known as" names, as before.
async function visiblePeople(env, device) {
  const { results } = await env.DB.prepare(trustLevel(device) === "trusted" ? "SELECT id, name, aliases, birth_name, other_names FROM people WHERE hidden = 0" : "SELECT id, name, aliases FROM people WHERE hidden = 0").all();
  return results;
}

// What Needs info looks for (needs=1, "All"), and what it can be narrowed to (needs=people, date, place, caption): missing, or asked
// about. A missing place or caption doesn't put a photo in "All", or nearly everything would need info.
const NEEDS_ALL = "p.date_from IS NULL OR p.people_json = '[]' OR p.asked IS NOT NULL";
const NEEDS_FIELDS = {
  people: "p.people_json = '[]' OR p.asked LIKE '%people%'",
  date: "p.date_from IS NULL OR p.asked LIKE '%date%'",
  // Any of a place, city, state, country or map pin is a place.
  place: "(COALESCE(p.place, '') || COALESCE(p.city, '') || COALESCE(p.state, '') || COALESCE(p.country, '') = '' AND p.lat IS NULL) OR p.asked LIKE '%place%'",
  caption: "COALESCE(p.caption, '') = '' OR p.asked LIKE '%caption%'",
};
// with=noface: looked at for faces and none found, still with nobody named and nobody asking who (checked together on Needs info).
const NO_FACE = "p.faces_scanned IS NOT NULL AND p.people_json = '[]' AND (p.asked IS NULL OR p.asked NOT LIKE '%people%') AND NOT EXISTS (SELECT 1 FROM faces f WHERE f.photo_id = p.id)";

/**
 * WHERE clause for list filters. Returns { where, binds }.
 * Filters that look photos up in another table (people, tags, albums, groups, stars) are written `p.id IN (SELECT photo_id
 * FROM … WHERE <indexed column> = ?)`, which walks that table's own index. The "EXISTS (… WHERE x.photo_id = p.id AND …)" form
 * made SQLite read every photo and probe the table once per photo (and, with a branch's list of people in json_each, re-read
 * that list for every probe).
 */
async function filters(env, device, sp) {
  const where = [], binds = [];
  if (sp.get("trash") === "1") {
    // The admin reviews deleted and flagged photos. A trusted uploader sees only the deleted ones (they may restore those, not
    // flagged ones: a flag is an untrusted browser's delete request and the admin decides it). Everyone else is refused.
    requireTrustedUploader(device);
    where.push(`p.id IN (SELECT id FROM photos WHERE deleted_at IS NOT NULL${device.is_admin ? " UNION ALL SELECT id FROM photos WHERE delete_flagged_by IS NOT NULL AND deleted_at IS NULL" : ""})`);
  } else where.push("p.deleted_at IS NULL");
  const q = (sp.get("q") || "").trim();
  if (q) {
    const match = buildFtsQuery(q, await visiblePeople(env, device));
    if (match) { where.push("p.id IN (SELECT rowid FROM photos_fts WHERE photos_fts MATCH ?)"); binds.push(match); }
  }
  // person=…&person=…: everyone together; with pmode=any, any of them.
  const persons = sp.getAll("person").map(Number).filter(Number.isInteger).slice(0, 50);
  // descendants_of / ancestors_of / siblings_of / tree_of=<id> (and partners=1): a rule, worked out here from the family
  // links, so a big branch isn't held to the 50 people above and people added later are included. Each branch and each
  // person= is one part: with pmode=any a photo needs someone from any part, otherwise someone from every part.
  const rule = ruleFromParams(sp);
  if (hasBranches(rule) || rule.partners) requireTrusted(device); // a branch of the family is a relation: only trusted browsers may ask for one
  if (hasBranches(rule)) {
    const parts = rule.any ? [await peopleInRule(env, rule)] : await peopleClauses(env, rule);
    for (const set of parts) {
      where.push(`p.id IN (SELECT photo_id FROM photo_people WHERE person_id IN (SELECT value FROM json_each(?)))`);
      binds.push(JSON.stringify([...set]));
    }
  } else if (persons.length && sp.get("pmode") === "any") {
    where.push(`p.id IN (SELECT photo_id FROM photo_people WHERE person_id IN (${placeholders(persons.length)}))`); binds.push(...persons);
  } else for (const id of persons) { where.push("p.id IN (SELECT photo_id FROM photo_people WHERE person_id = ?)"); binds.push(id); }
  // group=<id>: anyone in that people group.
  for (const g of sp.getAll("group")) {
    const ruled = await env.DB.prepare("SELECT 1 AS x FROM person_groups WHERE id = ? AND rule IS NOT NULL").bind(Number(g)).first();
    if (ruled) { // a group with a rule: its hand-picked people and whatever the rule stands for now (a relation, so trusted browsers only)
      requireTrusted(device);
      where.push("p.id IN (SELECT photo_id FROM photo_people WHERE person_id IN (SELECT value FROM json_each(?)))");
      binds.push(JSON.stringify([...(await peopleInGroup(env, Number(g)))]));
      continue;
    }
    where.push("p.id IN (SELECT pp.photo_id FROM person_group_members gm JOIN photo_people pp ON pp.person_id = gm.person_id WHERE gm.group_id = ?)"); binds.push(Number(g));
  }
  // newer=<id>: photos added after that one (the "new since you last looked" view, with uploaded=others).
  if (sp.get("newer")) { where.push("p.id > ?"); binds.push(Number(sp.get("newer")) || 0); }
  // near=<id>: uploaded around the same time as that photo (ids are in upload order).
  if (sp.get("near")) { const n = Number(sp.get("near")) || 0; where.push("p.id BETWEEN ? AND ?"); binds.push(n - NEAR_RANGE, n + NEAR_RANGE); }
  if (sp.get("album")) { where.push("p.id IN (SELECT photo_id FROM album_photos WHERE album_id = ?)"); binds.push(Number(sp.get("album"))); }
  // story=<id>: the photos a story links to, only for a story this browser may read (a draft is its author's; a view-only visitor's are the ones marked for them).
  if (sp.get("story")) {
    const vis = storyVisibility(device);
    where.push(`p.id IN (SELECT l.target_id FROM text_links l JOIN stories s ON s.id = l.src_id WHERE l.src_kind = 'story' AND l.src_id = ? AND l.target_kind = 'photo' AND l.live = 1 AND ${vis.sql})`);
    binds.push(Number(sp.get("story")) || 0, ...vis.binds);
  }
  // has=raw: photos with a RAW file kept beside them or in the raw archive (view-only visitors only when the admin lets them have RAWs).
  if (sp.get("has") === "raw") {
    if (device.viewer && !(await rawViewersOn(env))) where.push("0");
    else where.push("(p.raw_archive_key IS NOT NULL OR p.id IN (SELECT l.target_id FROM file_links l JOIN files f ON f.id = l.file_id WHERE l.target_kind = 'photo' AND l.role = 'raw' AND l.live = 1 AND f.deleted_at IS NULL AND f.status = 'live'))");
  }
  if (sp.get("starred") === "any") where.push("p.stars > 0");
  if (sp.get("starred") === "me" && !device.viewer) { where.push("p.id IN (SELECT photo_id FROM stars WHERE who = ?)"); binds.push(whoKey(device)); }
  // down=any / me: photos voted down (by anyone, or by you); down=hide leaves them out.
  if (sp.get("down") === "any") where.push("p.downs > 0");
  if (sp.get("down") === "hide") where.push("p.downs = 0");
  if (sp.get("down") === "me" && !device.viewer) { where.push("p.id IN (SELECT photo_id FROM downs WHERE who = ?)"); binds.push(whoKey(device)); }
  // uploaded=me: photos uploaded from this browser or any browser in the same sync group (one person, as on the leaderboard).
  if (sp.get("uploaded") === "me" && !device.viewer) {
    where.push(`p.uploaded_by IN ${MINE}`);
    binds.push(device.id, device.id);
  }
  // uploaded=others: everyone else's (a view-only visitor has uploaded nothing, so for them it is every photo).
  if (sp.get("uploaded") === "others" && !device.viewer) { where.push(BY_OTHERS); binds.push(device.id, device.id); }
  // when=<text>: dated within a span ("August 1993", "the 1970s"), and/or in given months of any year ("June", "summer",
  // "Christmas"): the photo's whole date range has to fall in those months, and span no more than a season.
  const when = parseWhen(sp.get("when"));
  if (when?.from) { where.push("p.date_from >= ? AND p.date_to <= ?"); binds.push(when.from, when.to); }
  if (when?.months) {
    const ms = when.months.join(",");
    where.push(`p.date_from IS NOT NULL AND julianday(p.date_to) - julianday(p.date_from) <= 92
      AND CAST(strftime('%m', p.date_from) AS INTEGER) IN (${ms}) AND CAST(strftime('%m', p.date_to) AS INTEGER) IN (${ms})`);
  }
  // dnear=<id>: dated around the same time as that photo (this many either side of it in date order).
  if (sp.get("dnear")) {
    where.push(`p.id IN (${datedAroundSql(NEAR_RANGE, NEAR_RANGE)})`);
    const d = Number(sp.get("dnear")) || 0; binds.push(d, d);
  }
  // requests=open: photos someone asked about (a better copy, or keep the slide).
  if (sp.get("requests") === "open") where.push("p.requests > 0");
  // asked=open: photos with questions about their details; asked=answered: yours that were answered since you looked.
  const asked = askedFilter(sp.get("asked"), device);
  if (asked) { where.push(asked.sql); binds.push(...asked.binds); }
  for (const t of sp.getAll("tag")) { where.push("p.id IN (SELECT photo_id FROM photo_tags WHERE tag = ?)"); binds.push(t); }
  if (sp.get("place")) { where.push("p.place = ? COLLATE NOCASE"); binds.push(sp.get("place")); }
  if (sp.get("decade")) {
    const d = Number(sp.get("decade"));
    where.push("p.date_from <= ? AND p.date_to >= ?"); binds.push(`${d + 9}-12-31`, `${d}-01-01`);
  }
  // with=people / with=nobody: photos with (or without) anyone named in them ("No one to name", stored alone as [-1], is nobody).
  if (sp.get("with") === "people") where.push(`p.people_json NOT IN ('[]', '[${NO_ONE}]')`);
  if (sp.get("with") === "nobody") where.push(`p.people_json IN ('[]', '[${NO_ONE}]')`);
  if (sp.get("with") === "noface") where.push(NO_FACE);
  // added=edit (since your last edits, see uploadedSince) or added=<n>d (the last n days).
  let since = null;
  if (sp.get("added")) {
    since = await uploadedSince(env, device, sp.get("added"));
    if (since) { where.push("p.uploaded_at > ?"); binds.push(since.at); }
  }
  if (sp.get("needs") === "1") where.push(`(${NEEDS_ALL})`);
  if (Object.hasOwn(NEEDS_FIELDS, sp.get("needs"))) where.push(`(${NEEDS_FIELDS[sp.get("needs")]})`);
  if (sp.get("batch")) { where.push("p.batch_id = ?"); binds.push(sp.get("batch")); }
  if (sp.get("provisional") === "1" && !device.viewer) where.push("p.provisional_json != '{}'");
  if (sp.get("ids")) {
    const ids = sp.get("ids").split(",").map(Number).filter(Number.isInteger).slice(0, 100);
    where.push(`p.id IN (${placeholders(ids.length || 1)})`); binds.push(...(ids.length ? ids : [0]));
  }
  return { where: where.join(" AND "), binds, since };
}

const DAY_RANGES = { "1d": 1, "7d": 7, "30d": 30, "90d": 90, "365d": 365 };
/**
 * Where an "uploaded since" filter starts: { at: 'YYYY-MM-DD HH:MM:SS', how }.
 * "edit": your last edit from before the last 24 hours (so today's own session doesn't hide what's new), counting
 * every browser signed in under your name and every browser in your device-sync group (src/sync.js); with no edits that old, since you first signed in.
 */
async function uploadedSince(env, device, added) {
  if (DAY_RANGES[added]) return { at: new Date(Date.now() - DAY_RANGES[added] * 864e5).toISOString().slice(0, 19).replace("T", " "), how: added };
  if (added !== "edit" || device.viewer) return null;
  const r = await env.DB.prepare(`WITH mine AS (SELECT id, created_at FROM devices WHERE id = ?1
      OR id IN (SELECT device_id FROM device_sync_members WHERE sync_id = (SELECT sync_id FROM device_sync_members WHERE device_id = ?1)))
    SELECT (SELECT MAX(e.created_at) FROM edits e WHERE e.device_id IN (SELECT id FROM mine) AND e.created_at < datetime('now', '-1 day')) AS edit,
      (SELECT MIN(created_at) FROM mine) AS first`).bind(device.id).first();
  return r.edit ? { at: r.edit, how: "edit" } : { at: r.first || "1970-01-01 00:00:00", how: "first" };
}

// Compact row: [id, thumbHash, thumbW, thumbH, dateFrom, dateTo, uploadedDay, flags, sortKey, place, peopleCount, asked, batchId]
// (asked: the details someone asked about, "date,people", or null)
// flags: 1 = has provisional values, 2 = flagged for deletion, 4 = deleted (trash), 8 = starred by someone, 16 = voted down,
// 32 = someone asked for a better copy or for the slide/print to be kept, 64 = "No one to name" (peopleCount is 1 for it; grid.js reads it as nobody)
// A view-only visitor's rows leave out 1 and 2.
const rowSql = (viewer) => `json_array(p.id, substr(p.thumb_key, 3, 20), p.thumb_w, p.thumb_h, p.date_from, p.date_to, substr(p.uploaded_at, 1, 10),
  ${viewer ? "" : "(p.provisional_json != '{}') + 2 * (p.delete_flagged_by IS NOT NULL) + "}4 * (p.deleted_at IS NOT NULL) + 8 * (p.stars > 0) + 16 * (p.downs > 0) + 32 * (p.requests > 0) + 64 * (p.people_json = '[${NO_ONE}]'), COALESCE(p.scanned_at, p.uploaded_at),
  p.place, json_array_length(p.people_json), p.asked, p.batch_id)`;
const ROW = rowSql(false), VIEWER_ROW = rowSql(true);
/** Bump when the compact row's shape or meaning changes: browsers keep the list (see public/js/lib/photocache.js) and drop it when this differs. */
export const LIST_FORMAT = 2;
const NEARBY = 6; // photos either side in a photo's "uploaded around then" and "taken around then" strips
const NEAR_RANGE = 150; // near=<id>: this many uploads either side
// The browser puts the list in order itself (grid.js compareRows); these just send it roughly right.
const ORDER = {
  date: "ORDER BY p.date_from IS NULL, p.date_from, p.date_to, COALESCE(p.scanned_at, p.uploaded_at), p.id",
  date_desc: "ORDER BY p.date_from IS NULL, p.date_to DESC, p.date_from DESC, COALESCE(p.scanned_at, p.uploaded_at) DESC, p.id DESC",
  added: "ORDER BY p.id DESC",
  upload: "ORDER BY p.id",
};

/**
 * How many photos each Needs info choice would list, keeping any other filters: { all, people, date, place, caption, noface }.
 * One pass over the photos, sent with the list it belongs to.
 */
async function needsCounts(env, device, sp) {
  const rest = new URLSearchParams(sp);
  rest.delete("needs"); rest.delete("asked"); rest.delete("ids"); // (a list catching up asks about a few photos: the counts are of them all)
  const { where, binds } = await filters(env, device, rest);
  const sums = Object.entries({ all: NEEDS_ALL, ...NEEDS_FIELDS, noface: NO_FACE }).map(([k, sql]) => `COALESCE(SUM(${sql}), 0) AS "${k}"`);
  return env.DB.prepare(`SELECT ${sums.join(", ")} FROM photos p WHERE ${where}`).bind(...binds).first();
}

/** GET /api/photos — the whole (filtered) list in one compact JSON array, built by D1. ETag'd on the global rev. */
export async function listPhotos(request, env, device, url) {
  const sp = url.searchParams;
  const rev = await getRev(env);
  const { where, binds, since } = await filters(env, device, sp);
  // "Mine" and "others'" depend on which browsers are joined, and joining doesn't change rev.
  const etag = `W/"r5-${rev}-${device.viewer ? "v" : device.is_admin}-${url.search}${since ? `-${since.at}` : ""}${sp.get("uploaded") ? `-${device.sync_id || ""}` : ""}"`;
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { etag } });
  const order = ORDER[sp.get("sort")] || ""; // the gallery sorts them itself and asks for no order: SQLite is free to read them the shortest way
  // newer=: also say how far this answer goes, read before the list, so a photo that arrives in between isn't marked as seen.
  const newest = sp.get("newer") ? (await env.DB.prepare("SELECT MAX(id) AS id FROM photos").first())?.id || 0 : null;
  // The lists of questions say the newest question the same way, for the dot on Needs info (seen.js).
  const question = !device.viewer && (sp.get("needs") === "1" || sp.get("asked") === "open") ? (await env.DB.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM photo_questions").first()).id : null;
  const row = await env.DB.prepare(`SELECT json_group_array(json(r)) AS j FROM (SELECT ${device.viewer ? VIEWER_ROW : ROW} AS r FROM photos p WHERE ${where} ${order})`).bind(...binds).first();
  // Needs info shows a count on each of its choices (not on the screen that checks the photos with no faces together).
  const counted = !device.viewer && (sp.get("needs") || sp.get("asked") === "open") && sp.get("with") !== "noface";
  const counts = counted ? await needsCounts(env, device, sp) : null;
  return rawJson(`{"rev":${rev},"since":${JSON.stringify(since)},${counts ? `"counts":${JSON.stringify(counts)},` : ""}${newest === null ? "" : `"newest":${newest},`}${question === null ? "" : `"newest_question":${question},`}"photos":${row.j}}`, { etag, "cache-control": "private, no-cache" });
}

/** GET /api/photos/count?<the same filters as the list> — { n, people }: how many photos match, and how many people a group rule stands for. */
export async function countPhotos(env, device, url) {
  const sp = url.searchParams;
  const { where, binds } = await filters(env, device, sp);
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM photos p WHERE ${where}`).bind(...binds).first();
  const rule = ruleFromParams(sp);
  const people = hasBranches(rule) || rule.partners ? (await peopleInRule(env, rule)).size : null;
  return json({ n: row.n, people }, { headers: { "cache-control": "private, no-cache" } });
}

/**
 * GET /api/upload-batches — when each upload batch started and who uploaded it: { id: [firstUploadedAt, who] }, for the
 * upload-order dividers. The names stay hidden from view-only links. ETag'd on the global rev.
 */
export async function uploadBatches(request, env, device) {
  const rev = await getRev(env);
  const etag = `W/"ub1-${rev}-${!!device.viewer}"`;
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { etag } });
  // The grouped scan reads about two rows per photo, so it is kept (table `cached`) with the rev it was made at: the first browser
  // after an edit works it out, the rest read one row. (Not cleared by any edit: a stale rev is simply not used.)
  const compute = async () => {
    const { results } = await env.DB.prepare(`SELECT p.batch_id AS id, MIN(p.uploaded_at) AS at, MIN(d.name) AS who
      FROM photos p LEFT JOIN devices d ON d.id = p.uploaded_by WHERE p.batch_id IS NOT NULL GROUP BY p.batch_id`).all();
    return JSON.stringify({ rev, rows: results.map((r) => [r.id, r.at, r.who || null]) });
  };
  let kept = JSON.parse((await cachedRow(env, "upload-batches", 6 * 3600_000, compute)).value);
  if (String(kept.rev) !== String(rev)) kept = JSON.parse((await computeCached(env, "upload-batches", compute)).value);
  const batches = {};
  for (const [id, at, who] of kept.rows) batches[id] = [at, device.viewer ? null : who];
  return json({ batches }, { headers: { etag, "cache-control": "private, no-cache" } });
}

/** GET /api/rev — cheap poll for live updates. */
export async function revision(env) {
  return json({ rev: await getRev(env) });
}

/**
 * GET /api/changes?since=N — photos changed since rev N (compact rows; trashed photos are minimal tombstones so their
 * thumbnail keys and details aren't exposed), at most 500.
 * `floor`: the rev of the last permanent deletion. A permanently deleted photo has no row left to report, so a list
 * held from before `floor` can't be brought up to date from these rows: the browser fetches the whole list instead.
 */
export async function changes(env, device, url) {
  // Support older 2-arg callers in tests: changes(env, url)
  if (device instanceof URL) { url = device; device = null; }
  const since = Number(url.searchParams.get("since")) || 0;
  const rev = await getRev(env);
  const liveRow = device?.viewer ? VIEWER_ROW : ROW;
  const changeRow = `CASE WHEN p.deleted_at IS NOT NULL THEN json_array(p.id, NULL, 0, 0, NULL, NULL, NULL, 4, NULL, NULL, 0, NULL, NULL) ELSE ${liveRow} END`;
  const [row, floor] = await Promise.all([
    env.DB.prepare(`SELECT json_group_array(json(r)) AS j FROM (SELECT ${changeRow} AS r FROM photos p WHERE p.rev > ? ORDER BY p.rev LIMIT 500)`).bind(since).first(),
    env.DB.prepare("SELECT value FROM settings WHERE key = 'purge_rev'").first(),
  ]);
  return rawJson(`{"rev":${rev},"floor":${Number(floor?.value) || 0},"photos":${row.j}}`);
}

/** GET /api/facets — search chips and suggestions. Kept until a photo changes (each computation scans every photo; a safety net expires it after 6 hours). */
export const facets = (request, env) => cachedResponse(request, env, "facets", FACETS_MS, () => computeFacets(env));
export const FACETS_MS = 6 * 60 * 60_000; // a safety net only: photo edits, uploads, questions and requests clear it
export async function computeFacets(env) {
  const [places, tags, decades] = await env.DB.batch([
    env.DB.prepare("SELECT place AS v, COUNT(*) AS n FROM photos WHERE deleted_at IS NULL AND place IS NOT NULL GROUP BY place COLLATE NOCASE ORDER BY n DESC LIMIT 300"),
    // Every tag from its index, less the ones on photos in the trash (few), rather than looking up the photo of each tag.
    env.DB.prepare(`SELECT a.tag AS v, a.n - COALESCE(g.n, 0) AS n FROM (SELECT tag, COUNT(*) AS n FROM photo_tags GROUP BY tag) a
      LEFT JOIN (SELECT tag, COUNT(*) AS n FROM photo_tags WHERE photo_id IN (SELECT id FROM photos WHERE deleted_at IS NOT NULL) GROUP BY tag) g ON g.tag = a.tag
      WHERE a.n > COALESCE(g.n, 0) ORDER BY n DESC, a.tag LIMIT 300`),
    // The decades and the counts, from one look at the photos: a row for each decade (null: no date), added up below.
    env.DB.prepare(`SELECT CAST(substr(date_from, 1, 3) AS INTEGER) * 10 AS v, COUNT(*) AS total, SUM(${NEEDS_ALL}) AS needs, SUM(asked IS NOT NULL) AS questions, SUM(downs > 0) AS downs, SUM(requests > 0) AS requests, SUM(people_json = '[-1]') AS no_one, MAX(id) AS latest_id FROM photos p WHERE deleted_at IS NULL GROUP BY v ORDER BY v`),
  ]);
  const rows = decades.results, sum = (k) => (rows.length ? rows.reduce((n, r) => n + r[k], 0) : null);
  return JSON.stringify({
    places: places.results, tags: tags.results, decades: rows.filter((r) => r.v !== null).map((r) => ({ v: r.v, n: r.total })),
    total: sum("total") || 0, needs: sum("needs"), questions: sum("questions"), downs: sum("downs"), requests: sum("requests"), no_one: sum("no_one"),
    latest_id: rows.length ? Math.max(...rows.map((r) => r.latest_id)) : null,
  });
}

// ---------- one photo ----------
async function loadPhoto(env, id) {
  const p = await env.DB.prepare("SELECT * FROM photos WHERE id = ?").bind(id).first();
  if (!p) throw new HttpError(404, "No such photo");
  return p;
}

async function peopleFor(env, ids) {
  if (!ids.length) return [];
  const { results } = await env.DB.prepare(`SELECT id, name, aliases FROM people WHERE id IN (${placeholders(ids.length)})`).bind(...ids).all();
  const byId = new Map(results.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

// The photo's own edits, and where people were marked on it (field 'point', with the person).
const historyQuery = (env, id) => env.DB.prepare(`SELECT * FROM (SELECT id, field, old_value, new_value, author_name, status, created_at, NULL AS person_id FROM edits WHERE entity = 'photo' AND entity_id = ?1
  UNION ALL SELECT e.id, 'point', e.old_value, e.new_value, e.author_name, e.status, e.created_at, pt.person_id FROM edits e JOIN photo_points pt ON pt.id = e.entity_id
    WHERE e.entity = 'point' AND pt.photo_id = ?1) ORDER BY id DESC LIMIT 40`).bind(id);
const historyCountQuery = (env, id) => env.DB.prepare(`SELECT
  (SELECT COUNT(*) FROM edits WHERE entity = 'photo' AND entity_id = ?1) +
  (SELECT COUNT(*) FROM edits e JOIN photo_points pt ON pt.id = e.entity_id WHERE e.entity = 'point' AND pt.photo_id = ?1) AS n`).bind(id);
// A replaced picture's record holds file names, which only the admin sees.
const shapeHistory = (device, rows) => (device.is_admin ? rows : rows.map((e) => (e.field === "file" ? { ...e, old_value: null, new_value: null } : e)));

/** GET /api/photos/:id/history — edit history for one photo, loaded on demand when the user opens History (trusted browsers and admin only). */
export async function getPhotoHistory(env, device, id) {
  const p = await loadPhoto(env, id);
  if (p.deleted_at && !canSeeDeleted(device)) throw new HttpError(404, IN_TRASH);
  if (!isTrusted(device)) return json({ history: [] });
  const { results } = await historyQuery(env, id).all();
  return json({ history: shapeHistory(device, results) });
}

/** A photo's own fields as GET /api/photos/:id gives them (without its faces, strips, albums and so on). */
function coreFields(p, people) {
  const out = {
    id: p.id, sha256: p.sha256, width: p.width, height: p.height, bytes: p.bytes, orientation: p.orientation,
    orig_key: p.orig_key, display_key: p.display_key, mid_key: p.mid_key, mid_edge: p.mid_edge, thumb_key: p.thumb_key, thumb_w: p.thumb_w, thumb_h: p.thumb_h,
    caption: p.caption, date_text: p.date_text, date_from: p.date_from, date_to: p.date_to, date_precision: p.date_precision, date_iso: p.date_iso,
    place: p.place, city: p.city, state: p.state, country: p.country, lat: p.lat, lng: p.lng,
    people, tags: parseJson(p.tags_json, []), provisional: parseJson(p.provisional_json, {}),
    deleted_at: p.deleted_at, delete_flagged_by: p.delete_flagged_by, uploaded_at: p.uploaded_at, batch_id: p.batch_id, faces_scanned: p.faces_scanned, faces_scan_o: p.faces_scan_o,
    stars: p.stars || 0, downs: p.downs || 0, replaced_at: p.replaced_at,
  };
  // What the photo's own file is (the copies the site shows are always JPEG), and the HEIC it was made from, if any.
  out.original_ext = keyExt(p.orig_key);
  out.source_ext = p.source_key ? keyExt(p.source_key) : null;
  out.source_bytes = p.source_bytes ?? null;
  out.filename = photoFilename({ ...out, people: people.map((x) => x.name), ext: out.original_ext });
  return out;
}

/**
 * GET /api/photos/copies?ids=5,6 — which image files these photos show: { "5": { d: display_key, m: mid_key|null } }.
 * What the viewer needs to start fetching the next and previous photo's picture, without loading their details.
 * Photos in the bin are left out for anyone but the admin, as in getPhoto. At most 4 at a time.
 */
export async function photoCopies(env, device, url) {
  const ids = [...new Set((url.searchParams.get("ids") || "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 4);
  const out = {};
  if (ids.length) {
    const { results } = await env.DB.prepare(`SELECT id, display_key, mid_key, deleted_at FROM photos WHERE id IN (${placeholders(ids.length)})`).bind(...ids).all();
    for (const r of results) if (!r.deleted_at || canSeeDeleted(device)) out[r.id] = { d: r.display_key, m: r.mid_key };
  }
  return json(out);
}

/**
 * The faces a view-only visitor gets: only the named ones, and only what the photo's name outline needs: where (x, y, w, h),
 * who (person_id, name) and a number to point at it (not the face's id). No status, picture (`f/` key), suggestion or cluster.
 */
export const faceOutlines = (faces) => faces.filter((f) => f.status === "named").map((f, i) => ({ id: `v${i + 1}`, x: f.x, y: f.y, w: f.w, h: f.h, person_id: f.person_id, name: f.name }));

/** Deleted photos (not flagged ones, which are still visible) may be opened by the admin and by trusted uploaders, who can restore them. */
const canSeeDeleted = (device) => !!(device.is_admin || (device.can_upload && device.status === "trusted"));

/** GET /api/photos/:id */
export async function getPhoto(env, device, id) {
  const p = await loadPhoto(env, id);
  if (p.deleted_at && !canSeeDeleted(device)) throw new HttpError(404, IN_TRASH);
  const ids = parseJson(p.people_json, []);
  const db = env.DB, row = device.viewer ? VIEWER_ROW : ROW;
  // Everything the panel shows, in ONE round trip to the database (a batch), not a dozen. Statements that don't apply
  // to this viewer or photo are left out, and `at` remembers where each answer sits.
  const list = [], at = {};
  const add = (name, st) => { if (st) { at[name] = list.length; list.push(st); } };
  add("people", ids.length ? db.prepare(`SELECT id, name, aliases FROM people WHERE id IN (${placeholders(ids.length)})`).bind(...ids) : null);
  // Edit history is for trusted browsers and the admin only (never view-only visitors or untrusted browsers).
  add("historyCount", isTrusted(device) ? historyCountQuery(env, id) : null);
  add("faces", db.prepare(`SELECT f.id, f.x, f.y, f.w, f.h, f.status, f.crop_key, f.person_id, pe.name, ps.id AS suggest_id, ps.name AS suggest_name
      FROM faces f LEFT JOIN people pe ON pe.id = f.person_id
      LEFT JOIN face_clusters c ON c.id = f.cluster_id LEFT JOIN people ps ON ps.id = c.person_id AND ps.hidden = 0 AND f.status = 'detected'
      WHERE f.photo_id = ? AND f.status != 'rejected' ORDER BY f.x`).bind(id));
  add("dupes", device.viewer ? null : lookalikesStatement(db, id));
  add("sizes", db.prepare("SELECT key, bytes FROM file_sizes WHERE key IN (?, ?)").bind(p.display_key, p.mid_key || p.display_key));
  add("albums", db.prepare("SELECT a.id, a.name FROM album_photos ap JOIN albums a ON a.id = ap.album_id WHERE ap.photo_id = ? ORDER BY a.name COLLATE NOCASE").bind(id));
  // The stories this photo is in (the same visibility as the Stories list: a view-only visitor sees only those marked for them).
  const vis = storyVisibility(device);
  add("stories", db.prepare(`SELECT s.id, s.title, s.draft FROM text_links l JOIN stories s ON s.id = l.src_id
      WHERE l.src_kind = 'story' AND l.target_kind = 'photo' AND l.target_id = ? AND l.live = 1 AND ${vis.sql} ORDER BY s.title COLLATE NOCASE`).bind(id, ...vis.binds));
  // The RAW file kept beside this photo, if any (a view-only visitor sees it only when the admin allows RAW downloads).
  const fvis = fileVisibility(device);
  add("raw", device.viewer && !(await rawViewersOn(env)) ? null : db.prepare(`SELECT f.id, f.name, f.ext, f.bytes, f.status FROM file_links l JOIN files f ON f.id = l.file_id
      WHERE l.target_kind = 'photo' AND l.target_id = ? AND l.role = 'raw' AND l.live = 1 AND ${fvis.sql} LIMIT 1`).bind(id, ...fvis.binds));
  add("mine", device.viewer ? null : db.prepare("SELECT EXISTS (SELECT 1 FROM stars WHERE photo_id = ?1 AND who = ?2) AS star, EXISTS (SELECT 1 FROM downs WHERE photo_id = ?1 AND who = ?2) AS down").bind(id, whoKey(device)));
  // Uploaded around the same time: the photos just before and after this one in upload order (compact rows).
  add("nearby", db.prepare(`SELECT json_group_array(json(r)) AS j FROM (SELECT ${row} AS r FROM photos p WHERE p.id IN (
        SELECT id FROM (SELECT id FROM photos WHERE id < ?1 AND deleted_at IS NULL ORDER BY id DESC LIMIT ${NEARBY})
        UNION ALL SELECT id FROM (SELECT id FROM photos WHERE id >= ?1 AND deleted_at IS NULL ORDER BY id LIMIT ${NEARBY + 1})) ORDER BY p.id)`).bind(id));
  add("requests", device.viewer ? null : openRequestsStatement(db, id));
  // Taken around the same time: the photos just before and after this one in date order (only for dated photos).
  add("taken", p.date_from ? db.prepare(`SELECT json_group_array(json(x.r)) AS j FROM (SELECT ${row} AS r FROM photos p
      WHERE p.id IN (${datedAroundSql(NEARBY, NEARBY)}) ${DATE_ORDER}) x`).bind(id, id) : null);
  add("points", photoPointsStatement(db, id, ids));
  add("questions", device.viewer ? null : photoQuestionsStatement(db, device, id));
  add("bounty", db.prepare("SELECT 1 AS b FROM album_photos ap JOIN albums a ON a.id = ap.album_id WHERE ap.photo_id = ? AND a.is_bounty = 1 LIMIT 1").bind(id));
  const vouch = vouchStatements(db, device, p); // trusted browsers only: "Looks right" is theirs
  add("vouch_me", vouch?.me);
  add("vouch_edits", vouch?.edits);
  add("vouch_up", vouch?.uploader);
  const res = await db.batch(list);
  const rows = (name) => (name in at ? res[at[name]].results : []);
  const byId = new Map(rows("people").map((r) => [r.id, r]));
  const people = ids.map((i) => byId.get(i)).filter(Boolean);
  // File sizes for the download buttons (the downloaded file is these plus a few KB of metadata). Each file is looked
  // up in R2 once, ever (its name never changes what's in it); after that the size comes from the database.
  const known = new Map(rows("sizes").map((r) => [r.key, r.bytes]));
  const found = [];
  const sizeOf = async (key) => {
    if (!key) return null;
    if (known.has(key)) return known.get(key);
    const head = await env.BUCKET.head(key).catch(() => null);
    if (head) found.push(db.prepare("INSERT OR IGNORE INTO file_sizes (key, bytes) VALUES (?, ?)").bind(key, head.size));
    return head ? head.size : null;
  };
  const [displaySize, midSize] = await Promise.all([sizeOf(p.display_key), sizeOf(p.mid_key)]);
  if (found.length) await db.batch(found).catch(() => {});
  const trusted = isTrusted(device);
  const historyCount = trusted ? (rows("historyCount")[0]?.n || 0) : 0;
  const faces = { results: rows("faces") }, dupes = rows("dupes"), albums = { results: rows("albums") }, storyRows = rows("stories"), rawRows = rows("raw");
  const mine = rows("mine")[0], nearby = rows("nearby")[0], taken = rows("taken")[0], points = rows("points");
  const requests = shapeRequests(device, rows("requests")), questions = shapeQuestions(device, rows("questions"));
  const heads = [{ size: displaySize }, { size: midSize }];
  const rawArchive = await rawArchiveFor(env, device, p);
  const out = {
    ...coreFields(p, people),
    history: trusted ? null : [], history_count: historyCount, faces: faces.results, points, dupes, albums: albums.results, stories: storyRows.map((r) => ({ id: r.id, title: r.title, draft: !!r.draft })), raw: rawRows[0] ? { id: rawRows[0].id, name: rawRows[0].name, ext: rawRows[0].ext, bytes: rawRows[0].bytes, pending: rawRows[0].status === "pending" } : null, raw_archive: rawArchive, starred: !!mine?.star, downed: !!mine?.down,
    sizes: { original: p.bytes, display: heads[0]?.size ?? null, mid: heads[1]?.size ?? null },
    nearby: parseJson(nearby?.j, []), taken: parseJson(taken?.j, []),
    requests, questions,
    is_bounty: rows("bounty").length > 0,
    ...(vouch ? { vouches: publicVouches(p.vouches_json), vouchable: vouchableFrom(device, p, [rows("vouch_me"), rows("vouch_edits"), rows("vouch_up")]) } : {}),
  };
  if (device.is_admin) Object.assign(out, { original_filename: p.original_filename, raw_filename: p.raw_filename, source: parseJson(p.source_json, null), scanned_at: p.scanned_at });
  // View-only visitors don't see who edited or flagged what, or unconfirmed suggestions.
  if (device.viewer) Object.assign(out, { history: [], history_count: 0, provisional: {}, delete_flagged_by: null, dupes: [], faces: faceOutlines(out.faces), faces_scanned: undefined, faces_scan_o: undefined });
  return json(out);
}

/**
 * POST /api/photos/:id/edit { field: change, ... }  and  POST /api/edit { ids: [...], changes: {...} }
 * For one photo the answer also carries what its details panel and grid tile need, so the browser can show the
 * change without loading the whole photo again: `photo` (its own fields), `history`, `questions`, `row` (the compact
 * list row) and `rev`. With ?since=<rev> it also says whether any other photo changed since then (`others`), so the
 * browser knows whether it needs to ask what else changed. `mine` ({ field: edit id }) is what this save logged, for
 * the save pill's Undo (POST /api/edits/undo). A photo already in the trash is only for those who may open it there.
 */
export async function editPhotos(request, env, device, id, url) {
  const b = await body(request);
  const ids = id ? [id] : (b.ids || []).map(Number).filter(Number.isInteger);
  const changes = id ? b : b.changes || {};
  if (!ids.length) throw new HttpError(400, "No photos");
  const logged = [];
  const liveOnly = !!id && !canSeeDeleted(device);
  const count = await applyPhotoEdits(env, device, ids, changes, { logged, liveOnly });
  if (!id) return json({ ok: true, edits: count, rev: await getRev(env) });
  const since = Number(url?.searchParams.get("since"));
  const db = env.DB;
  const [rows, history, list, rev, others] = await db.batch([
    db.prepare("SELECT * FROM photos WHERE id = ?").bind(id),
    historyQuery(env, id),
    db.prepare(`SELECT ${ROW} AS r FROM photos p WHERE p.id = ?`).bind(id),
    db.prepare("SELECT value FROM settings WHERE key = 'rev'"),
    db.prepare("SELECT EXISTS (SELECT 1 FROM photos WHERE rev > ? AND id != ?) AS x").bind(Number.isFinite(since) && since > 0 ? since : 0, id),
  ]);
  const p = rows.results[0];
  if (!p) throw new HttpError(404, "No such photo");
  if (liveOnly && p.deleted_at && !logged.some((e) => e.field === "deleted")) throw new HttpError(404, IN_TRASH); // unless this is what deleted it
  const [people, questions] = await Promise.all([peopleFor(env, parseJson(p.people_json, [])), photoQuestions(env, device, id)]);
  return json({
    ok: true, edits: count, mine: Object.fromEntries(logged.map((e) => [e.field, e.id])), rev: Number(rev.results[0].value), others: Number.isFinite(since) && since > 0 ? !!others.results[0].x : null,
    photo: { ...coreFields(p, people), ...(isTrusted(device) ? { vouches: publicVouches(p.vouches_json) } : {}) }, history: isTrusted(device) ? shapeHistory(device, history.results) : [], questions, row: parseJson(list.results[0]?.r, null),
  });
}

const COPY_FIELDS = ["date_text", "place", "city", "state", "country", "geo", "caption"];

/**
 * POST /api/photos/:id/take-over { from, prefer: 'from' | 'keep' }
 * Of two copies of the same picture, photo :id stays and `from` goes: its details are copied over first, then it's
 * deleted (to the trash, or flagged for deletion from an untrusted browser). People and tags are added together; for
 * the other fields `prefer` says whose value wins when both have one ('from' when a new upload replaces an older copy,
 * whose details were filled in by hand; 'keep' fills only what the kept photo is missing). Both steps are ordinary
 * edits, so they show in each photo's history and can be undone.
 */
export async function takeOver(request, env, device, id) {
  const b = await body(request);
  const from = Number(b.from);
  if (!Number.isInteger(from) || from === id) throw new HttpError(400, "Which photo should it take over from?");
  const [keep, old] = await Promise.all([loadPhoto(env, id), loadPhoto(env, from)]);
  if (keep.deleted_at) throw new HttpError(409, `#${id} is in the trash`);
  if (old.deleted_at && !canSeeDeleted(device)) throw new HttpError(404, IN_TRASH);
  const preferOld = b.prefer === "from";
  const changes = {};
  for (const f of COPY_FIELDS) {
    const o = currentValue(old, f), k = currentValue(keep, f);
    if (o !== null && (k === null || preferOld)) changes[f] = { value: o };
  }
  for (const f of ["people", "tags"]) {
    const add = currentValue(old, f);
    if (add.length) changes[f] = { add };
  }
  const copied = await applyPhotoEdits(env, device, [id], changes);
  if (!old.deleted_at) await applyPhotoEdits(env, device, [from], { deleted: { value: true } });
  return json({ ok: true, copied: Object.keys(changes), rev: await getRev(env), edits: copied });
}

// ---------- download with metadata written in ----------
export async function exportRecord(env, p) {
  const ids = parseJson(p.people_json, []);
  const [people, faces, points] = await Promise.all([
    peopleFor(env, ids),
    env.DB.prepare("SELECT f.x, f.y, f.w, f.h, f.person_id, pe.name FROM faces f JOIN people pe ON pe.id = f.person_id WHERE f.photo_id = ? AND f.status = 'named'").bind(p.id).all(),
    photoPoints(env, p.id, ids),
  ]);
  const rw = swapsAxes(p.orientation || 1) ? p.height : p.width, rh = swapsAxes(p.orientation || 1) ? p.width : p.height;
  const named = new Set(faces.results.map((f) => f.person_id));
  const byId = new Map(people.map((x) => [x.id, x.name]));
  const r = {
    id: p.id, caption: p.caption, date_text: p.date_text, date_from: p.date_from, date_to: p.date_to, date_precision: p.date_precision, date_iso: p.date_iso,
    place: p.place, city: p.city, state: p.state, country: p.country, lat: p.lat, lng: p.lng,
    people: people.map((x) => x.name), tags: parseJson(p.tags_json, []), width: p.width, height: p.height, orientation: p.orientation,
    // MWG regions are written relative to the upright (displayed) image.
    // Points (someone marked where no face was found) go in as a small square region around the point.
    faces: [...faces.results.map((f) => ({ ...toUpright(f, p.orientation), name: f.name })),
      ...points.filter((pt) => !named.has(pt.person_id)).map((pt) => ({ ...pointRegion(pointToUpright(pt, p.orientation), rw, rh), name: byId.get(pt.person_id) }))],
    region_w: rw,
    region_h: rh,
  };
  r.ext = keyExt(p.orig_key);
  r.filename = photoFilename(r);
  return r;
}

/**
 * GET /api/photos/:id/download?size=original|display|mid|source
 * A JPEG photo's original, and every smaller copy, is a JPEG with the photo's details written in. A HEIC photo's original
 * is the full-size JPEG made from it, so the same; `size=source` gives the HEIC itself, as uploaded. A PNG, GIF, WebP or
 * AVIF can't take the details with our metadata writer, so its original is the file as uploaded (the details are in the
 * metadata.json/csv beside it in a ZIP); its smaller copies are JPEGs with the details written in.
 */
export async function download(env, ctx, device, id, url) {
  const p = await loadPhoto(env, id);
  if (p.deleted_at && !canSeeDeleted(device)) throw new HttpError(404, IN_TRASH);
  const size = url.searchParams.get("size");
  const inline = url.searchParams.get("inline") === "1";
  const copy = size === "display" ? { key: p.display_key, ...displaySize(p) } : size === "mid" && p.mid_key ? { key: p.mid_key, ...midSize(p) } : null;
  const rec = { ...(await exportRecord(env, p)), source: url.host };
  const disposition = (name) => `${inline ? "inline" : "attachment"}; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`;
  // A file sent as it is stored (no details written in): the HEIC source, or a PNG/GIF/WebP/AVIF original.
  const asStored = size === "source" && p.source_key ? p.source_key : !copy && keyExt(p.orig_key) !== "jpg" ? p.orig_key : null;
  if (asStored) {
    const obj = await env.BUCKET.get(asStored);
    if (!obj) throw new HttpError(404, "File missing from storage");
    const ext = keyExt(asStored);
    return new Response(obj.body, { headers: { "content-type": CONTENT_TYPE[ext], "content-length": String(obj.size), "content-disposition": disposition(photoFilename({ ...rec, ext })), "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
  }
  // The smaller copies are already upright: orientation 1, and the (upright) face regions apply to them as they are.
  const header = buildHeader(copy ? { ...rec, orientation: 1, width: copy.width, height: copy.height, region_w: copy.width, region_h: copy.height } : rec);
  const obj = await env.BUCKET.get(copy ? copy.key : p.orig_key, { range: { offset: 2 } });
  if (!obj) throw new HttpError(404, "File missing from storage");
  const total = header.length + obj.size - 2;
  const { readable, writable } = new FixedLengthStream(total);
  ctx.waitUntil((async () => {
    const w = writable.getWriter();
    await w.write(header);
    w.releaseLock();
    await obj.body.pipeTo(writable);
  })());
  const name = copy ? photoFilename({ ...rec, ext: "jpg" }, `_${Math.max(copy.width, copy.height)}`) : rec.filename;
  return new Response(readable, {
    headers: {
      "content-type": "image/jpeg",
      "content-length": String(total),
      "content-disposition": disposition(name),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

// ---------- uploads ----------
/** POST /api/upload/check { hashes: [sha256...] } -> { existing: { sha: { id, trashed } } } */
export async function uploadCheck(request, env, device) {
  requireUploader(device);
  const { hashes = [] } = await body(request);
  const list = hashes.filter((h) => /^[0-9a-f]{64}$/.test(h)).slice(0, 100);
  const existing = {};
  if (list.length) {
    const { results } = await env.DB.prepare(`SELECT id, sha256, source_sha256, deleted_at FROM photos WHERE sha256 IN (SELECT value FROM json_each(?1)) OR source_sha256 IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(list)).all();
    // A HEIC photo is found by the HEIC's own hash as well as the hash of the JPEG made from it.
    for (const r of results) for (const h of [r.sha256, r.source_sha256]) if (h) existing[h] = { id: r.id, trashed: !!r.deleted_at };
  }
  return json({ existing });
}

/**
 * POST /api/upload/check-names { names: [file name...] } -> { matches: { name: [{ id, thumb_key, date_text, place, trashed }] } }
 * Photos already here whose file had the same name (ignoring case and .jpg/.jpeg), so the uploader can skip them.
 */
export async function uploadCheckNames(request, env, device) {
  requireUploader(device);
  const { names = [] } = await body(request);
  const byKey = new Map();
  for (const n of names.slice(0, 2000)) { const k = nameKey(n); if (k) (byKey.get(k) || byKey.set(k, []).get(k)).push(String(n)); }
  const matches = {};
  if (byKey.size) {
    const { results } = await env.DB.prepare(`SELECT id, name_key, thumb_key, date_text, place, deleted_at FROM photos
      WHERE name_key IN (SELECT value FROM json_each(?)) ORDER BY id LIMIT 6000`).bind(JSON.stringify([...byKey.keys()])).all();
    for (const r of results) for (const n of byKey.get(r.name_key) || []) {
      const list = (matches[n] ||= []);
      if (list.length < 3) list.push({ id: r.id, thumb_key: r.thumb_key, date_text: r.date_text, place: r.place, trashed: !!r.deleted_at });
    }
  }
  return json({ matches });
}

/**
 * PUT /api/upload/{o|s|d|m|t|f}/<sha256>[?ext=png] — raw body streamed straight into R2 (R2 checks the hash).
 * `o` is a photo's own file (JPEG, or with ext=png|gif|webp|avif that format), `s` a HEIC to be converted (see convertSource);
 * the rest are JPEG copies. Originals and sources must have no metadata left (the uploading browser blanks it).
 */
export async function uploadBlob(request, env, device, kind, sha) {
  if (kind === "f") { if (!device.is_admin && !device.can_upload) throw new HttpError(403, "Not allowed"); }
  else requireUploader(device);
  if (!/^[0-9a-f]{64}$/.test(sha) || !KEY_RE[kind]) throw new HttpError(400, "Bad upload path");
  const len = Number(request.headers.get("content-length"));
  const cap = MAX_BLOB[kind] || MAX_UPLOAD;
  if (!len || len > cap) {
    if (kind === "s") throw new HttpError(413, "This HEIC is too large to convert here (max 20 MB). Export it as JPEG.");
    throw new HttpError(413, `File too large (max ${cap >> 20} MB)`);
  }
  const ext = kind === "s" ? "heic" : kind === "o" ? new URL(request.url).searchParams.get("ext") || "jpg" : "jpg";
  if (kind === "o" && ![ "jpg", ...NATIVE ].includes(ext)) throw new HttpError(400, "Bad file type");
  const key = kind === "o" ? origKey(sha, ext) : kind === "s" ? `s/${sha}.heic` : `${kind}/${sha.slice(0, 20)}.jpg`;
  if (await env.BUCKET.head(key)) { await request.body?.cancel(); return json({ key, existed: true }); }
  try {
    await env.BUCKET.put(key, request.body, { sha256: sha, httpMetadata: { contentType: CONTENT_TYPE[ext] } });
  } catch (e) {
    throw new HttpError(400, `Upload failed: ${e.message}`);
  }
  const head = new Uint8Array(await (await env.BUCKET.get(key, { range: { offset: 0, length: 262144 } })).arrayBuffer());
  const format = ext === "jpg" ? "jpeg" : ext;
  const problem = format === "jpeg" ? checkStripped(head)
    : await checkPhotoStripped(format, head, async (offset, length) => {
      const part = await env.BUCKET.get(key, { range: { offset, length } });
      return part ? new Uint8Array(await part.arrayBuffer()) : null;
    });
  if (problem) {
    await env.BUCKET.delete(key);
    throw new HttpError(422, `Rejected: ${problem}`);
  }
  return json({ key });
}

// ---------- HEIC: converted by Cloudflare Images ----------
/** What a HEIC's JPEG copies are made at (long edge in pixels, quality 1–100). */
const FULL_JPEG = { edge: 12000, quality: 90 }; // Cloudflare Images' own limit is 12,000 px
const DISPLAY_JPEG = { edge: 2048, quality: 82 };

/** Run bytes through the Images binding to a JPEG no bigger than `edge`, as bytes. */
async function toJpeg(env, bytes, { edge, quality }) {
  if (!env.IMAGES) throw new HttpError(501, "This site isn't set up to convert HEIC photos (the \"images\" binding in wrangler.jsonc). Export them as JPEG, or ask the admin.");
  try {
    const out = await env.IMAGES.input(new Response(bytes).body).transform({ width: edge, height: edge, fit: "scale-down" }).output({ format: "image/jpeg", quality });
    return new Uint8Array(await out.response().arrayBuffer());
  } catch (e) {
    throw new HttpError(422, `Couldn't convert this HEIC photo: ${e.message}`);
  }
}

const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");

/**
 * POST /api/upload/convert { source_sha256, display: bool } — the HEIC uploaded as s/<sha>.heic becomes a full-size JPEG
 * (stored as the photo's own file, o/<its sha>.jpg, metadata removed) and, if `display`, the 2048 px JPEG too, which is sent
 * back for the browser to make the smaller copies from: the answer is that JPEG's bytes, with the details in headers
 * (x-orig-sha, x-width, x-height); without `display` it's JSON { orig_sha, width, height }. Browsers that can open HEIC
 * (Safari) make their own copies and only ask for the full-size JPEG.
 */
export async function convertSource(request, env, device) {
  requireUploader(device);
  const b = await body(request);
  const ssha = String(b.source_sha256 || "");
  if (!/^[0-9a-f]{64}$/.test(ssha)) throw new HttpError(400, "Bad hash");
  const src = await env.BUCKET.get(`s/${ssha}.heic`);
  if (!src) throw new HttpError(400, "Upload the file first");
  if (src.size > MAX_HEIC) throw new HttpError(413, "This HEIC is too large to convert here (max 20 MB). Export it as JPEG.");
  let full;
  try { full = stripJpeg(await toJpeg(env, await src.arrayBuffer(), FULL_JPEG)); } // Images drops metadata; this also drops the JFIF header
  catch (e) { throw e instanceof HttpError ? e : new HttpError(422, "The converted picture couldn't be read"); }
  const sha = hex(await crypto.subtle.digest("SHA-256", full.bytes));
  const key = origKey(sha, "jpg");
  if (!(await env.BUCKET.head(key))) await env.BUCKET.put(key, full.bytes, { sha256: sha, httpMetadata: { contentType: "image/jpeg" } });
  const info = { orig_sha: sha, width: full.width, height: full.height };
  if (!b.display) return json(info);
  const display = await toJpeg(env, full.bytes, DISPLAY_JPEG);
  return new Response(display, { headers: { "content-type": "image/jpeg", "x-orig-sha": sha, "x-width": String(full.width), "x-height": String(full.height), "cache-control": "no-store" } });
}

/**
 * POST /api/upload/discard { source_sha256, orig_sha? } — an upload that was skipped or is waiting on a decision: remove the
 * HEIC and its full-size JPEG from storage, unless a photo uses them.
 */
export async function discardSource(request, env, device) {
  requireUploader(device);
  const b = await body(request);
  const ssha = String(b.source_sha256 || ""), osha = String(b.orig_sha || "");
  const keys = [];
  if (/^[0-9a-f]{64}$/.test(ssha)) keys.push([`s/${ssha}.heic`, "source_key"]);
  if (/^[0-9a-f]{64}$/.test(osha)) keys.push([origKey(osha, "jpg"), "orig_key"]);
  for (const [key, col] of keys) {
    // Not while a photo uses it, nor while the edit log does (a replaced picture's files stay so the admin can undo the replacement).
    const used = await env.DB.prepare(`SELECT 1 FROM photos WHERE ${col} = ?1 UNION ALL SELECT 1 FROM edits WHERE field = 'file' AND (old_value LIKE '%' || ?1 || '%' OR new_value LIKE '%' || ?1 || '%') LIMIT 1`).bind(key).first();
    if (!used) await env.BUCKET.delete(key).catch(() => {});
  }
  return json({ ok: true });
}

// ---------- phone-size copies (made in a browser for photos that don't have one at the current setting) ----------
/** SQL for "made at a different setting than the current one" (binds: edge, quality). */
const OUTDATED = "(mid_key IS NOT NULL AND (mid_edge IS NOT ? OR mid_quality IS NULL OR abs(mid_quality - ?) > 0.001))";

/**
 * GET /api/mid/todo?after=N[&outdated=1] — photos needing a phone-size copy: those without one, plus (with outdated=1)
 * those made at an older setting. { missing, outdated, spec, photos: [[id, display_key]] }
 */
export async function midTodo(env, device, url) {
  requireTrustedUploader(device); // making copies replaces files every browser shows, so it is for trusted browsers and the admin
  const after = Number(url.searchParams.get("after")) || 0; // lets a run skip photos that failed
  const spec = await midSpec(env);
  const all = url.searchParams.get("outdated") === "1";
  const which = all ? `(mid_key IS NULL OR ${OUTDATED})` : "mid_key IS NULL";
  const [list, n] = await env.DB.batch([
    env.DB.prepare(`SELECT json_group_array(json_array(id, display_key)) AS j FROM
      (SELECT id, display_key FROM photos WHERE ${which} AND deleted_at IS NULL AND id > ? ORDER BY id LIMIT 50)`).bind(...(all ? [spec.edge, spec.quality] : []), after),
    env.DB.prepare(`SELECT SUM(mid_key IS NULL) AS missing, SUM(${OUTDATED}) AS outdated, COUNT(*) AS total FROM photos WHERE deleted_at IS NULL`).bind(spec.edge, spec.quality),
  ]);
  const c = n.results[0];
  return rawJson(`{"missing":${c.missing || 0},"outdated":${c.outdated || 0},"total":${c.total || 0},"spec":${JSON.stringify(spec)},"photos":${list.results[0].j}}`);
}

/** GET /api/mid/sample?n=6 — random photos for trying settings out (admin): [{ id, display_key, mid_key, mid_edge, mid_quality }]. */
export async function midSample(env, device, url) {
  requireAdmin(device);
  const n = Math.min(24, Math.max(1, Number(url.searchParams.get("n")) || 6));
  const { results } = await env.DB.prepare("SELECT id, display_key, mid_key, mid_edge, mid_quality FROM photos WHERE deleted_at IS NULL ORDER BY random() LIMIT ?").bind(n).all();
  return json(results);
}

/**
 * POST /api/photos/:id/mid { display_key, mid_key, mid_edge, mid_quality } — record a phone-size copy made from that
 * display copy. Not an edit (nothing about the photo changes), so it isn't logged. Ignored if the photo was rotated
 * meanwhile. A copy it replaces is deleted from storage unless a photo, or the history of a rotation, still points at it.
 */
export async function saveMid(request, env, device, id) {
  requireTrustedUploader(device); // it swaps a photo's phone-size copy for any file already in storage, and deletes the old one
  const b = await body(request);
  if (!KEY_RE.d.test(b.display_key || "") || !KEY_RE.m.test(b.mid_key || "")) throw new HttpError(400, "Bad keys");
  const spec = cleanMidSpec(b.mid_edge, b.mid_quality);
  if (!(await env.BUCKET.head(b.mid_key))) throw new HttpError(400, "Upload the file first");
  const old = await env.DB.prepare("SELECT mid_key FROM photos WHERE id = ? AND display_key = ?").bind(id, b.display_key).first();
  if (!old) return json({ ok: true, saved: false });
  await env.DB.prepare("UPDATE photos SET mid_key = ?, mid_edge = ?, mid_quality = ? WHERE id = ? AND display_key = ?")
    .bind(b.mid_key, spec.edge, spec.quality, id, b.display_key).run();
  if (old.mid_key && old.mid_key !== b.mid_key) {
    const unused = await unusedKeys(env.DB, [old.mid_key]);
    if (unused.length) await env.BUCKET.delete(unused);
  }
  return json({ ok: true, saved: true });
}

/** The raw-file link an upload sent (see readXmpSource), trimmed to sane values: { raw, json } (nulls if none). */
function cleanSource(s) {
  if (!s || typeof s !== "object") return { raw: null, json: null };
  const raw = typeof s.raw === "string" ? s.raw.split(/[\\/]/).pop().trim().slice(0, 255) || null : null;
  const id = (v) => (typeof v === "string" && /^[\w:.\-]{1,120}$/.test(v.trim()) ? v.trim() : null);
  const ids = { document_id: id(s.document_id), original_document_id: id(s.original_document_id) };
  return { raw, json: ids.document_id || ids.original_document_id ? JSON.stringify(ids) : null };
}

/** The HEIC a photo's JPEG was made from, as the client names it: { key, sha } (checked to exist by the caller), or null. */
function sourceFrom(b) {
  const sha = String(b.source_sha256 || "");
  return /^[0-9a-f]{64}$/.test(sha) ? { key: `s/${sha}.heic`, sha } : null;
}

/** POST /api/photos — register an uploaded photo once its three files are in R2. */
export async function registerPhoto(request, env, device) {
  requireUploader(device);
  const b = await body(request);
  const sha = String(b.sha256 || "");
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new HttpError(400, "Bad sha256");
  const orig = origKey(sha, b.orig_ext);
  if (!KEY_RE.d.test(b.display_key) || !KEY_RE.t.test(b.thumb_key)) throw new HttpError(400, "Bad keys");
  const mid = b.mid_key === undefined || b.mid_key === null ? null : String(b.mid_key); // optional: older upload pages don't send one
  if (mid !== null && !KEY_RE.m.test(mid)) throw new HttpError(400, "Bad keys");
  const midSpecUsed = mid ? cleanMidSpec(b.mid_edge, b.mid_quality) : { edge: null, quality: null };
  const src = cleanSource(b.source);
  const source = sourceFrom(b); // the HEIC this photo's JPEG was made from, if any: { key, sha } or null
  const heads = await Promise.all([orig, b.display_key, b.thumb_key, ...(mid ? [mid] : []), ...(source ? [source.key] : [])].map((k) => env.BUCKET.head(k)));
  if (heads.some((h) => !h)) throw new HttpError(400, "Upload the files first");
  const existing = await env.DB.prepare("SELECT id FROM photos WHERE sha256 = ? OR (?2 IS NOT NULL AND source_sha256 = ?2)").bind(sha, source?.sha ?? null).first();
  if (existing) return json({ id: existing.id, existed: true });
  const ints = ["width", "height", "thumb_w", "thumb_h"].map((k) => Number(b[k]) | 0);
  if (ints.some((n) => n <= 0 || n > 100000)) throw new HttpError(400, "Bad dimensions");
  const orientation = Number(b.orientation) >= 1 && Number(b.orientation) <= 8 ? Number(b.orientation) : 1;
  const scanned = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(b.scanned_at || "") ? String(b.scanned_at).slice(0, 19) : null;
  const batch = /^[0-9a-z-]{1,40}$/.test(b.batch_id || "") ? b.batch_id : null;
  const row = await env.DB.prepare(
    `INSERT INTO photos (sha256, source_key, source_sha256, source_bytes, orig_key, display_key, mid_key, mid_edge, mid_quality, raw_filename, source_json, thumb_key, width, height, thumb_w, thumb_h, bytes, orientation, original_filename, name_key, scanned_at, uploaded_by, batch_id, phash, rev)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT CAST(value AS INTEGER) + 1 FROM settings WHERE key = 'rev')) RETURNING id`
  ).bind(sha, source?.key ?? null, source?.sha ?? null, source ? heads[heads.length - 1].size : null, orig, b.display_key, mid, midSpecUsed.edge, midSpecUsed.quality, src.raw, src.json, b.thumb_key, ...ints, heads[0].size, orientation, String(b.original_filename || "").slice(0, 255) || null, nameKey(String(b.original_filename || "").slice(0, 255)), scanned, device.id, batch, cleanFingerprint(b.phash)).first();
  // `dupes`: photos this one looks like, which the uploader chose to upload anyway ("possible duplicate of #id").
  await env.DB.batch([bumpRev(env.DB), ...ftsStatements(env.DB, { id: row.id, people_json: "[]", tags_json: "[]" }),
    ...pairStatements(env.DB, row.id, cleanMatches(b.dupes, row.id), "upload", device.id)]);
  // The photo's first edits (so they show in its history and can be undone): on sites set to use camera data, the date taken
  // and location; then any details the uploader set for the whole batch, which win over the camera's.
  // The uploader can override the site's default for their upload (camera_mode "use" | "ignore").
  const keepCamera = ["use", "ignore"].includes(b.camera_mode) ? b.camera_mode === "use" : (await uploadExif(env)) === "use";
  const camera = b.camera && keepCamera ? cameraChanges(b.camera) : {};
  const batchEdits = batchChanges(b.edits);
  const changes = { ...camera, ...batchEdits };
  let editError = null;
  if (Object.keys(changes).length) {
    try { await applyPhotoEdits(env, device, [row.id], changes, { rateLimit: false }); }
    catch (e) {
      editError = e.message;
      // Don't lose the camera data because of a bad batch value (or the other way round).
      for (const part of [camera, batchEdits]) if (Object.keys(part).length) await applyPhotoEdits(env, device, [row.id], part, { rateLimit: false }).catch(() => {});
    }
  }
  // The album chosen for the upload batch, if any.
  if (Number.isInteger(b.album_id)) {
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO album_photos (album_id, photo_id, added_by) SELECT id, ?, ? FROM albums WHERE id = ?").bind(row.id, device.id, b.album_id),
      env.DB.prepare("UPDATE albums SET updated_at = datetime('now') WHERE id = ?").bind(b.album_id),
      forgetCachedJson(env.DB, "collections"),
    ]).catch(() => {});
  }
  await forgetCachedJson(env.DB, "facets").run().catch(() => {}); // the counts include it now
  let age_points = 0;
  if (changes.date_text) {
    const [dated, perDecade] = await Promise.all([
      env.DB.prepare("SELECT date_from FROM photos WHERE id = ?").bind(row.id).first(),
      agePerDecadeSetting(env),
    ]);
    age_points = ageBonus(dated?.date_from, undefined, perDecade);
  }
  return json({ id: row.id, camera: Object.keys(camera).filter((k) => !(k in batchEdits)), batch: Object.keys(batchEdits), edit_error: editError, age_points }, { status: 201 });
}

/** Details set for a whole upload batch (the bulk-edit fields only; values are checked again by applyPhotoEdits). */
export function batchChanges(e) {
  const out = {};
  if (!e || typeof e !== "object") return out;
  for (const k of ["date_text", "place", "caption"]) if (typeof e[k]?.value === "string" && e[k].value.trim()) out[k] = { value: e[k].value.trim() };
  if (Array.isArray(e.people?.add)) { const add = e.people.add.filter((x) => Number.isInteger(x) && x > 0).slice(0, 50); if (add.length) out.people = { add }; }
  if (Array.isArray(e.tags?.add)) { const add = e.tags.add.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()).slice(0, 50); if (add.length) out.tags = { add }; }
  return out;
}

// ---------- replacing a photo's file with a better copy ----------
// The photo stays the same photo (id, details, people, albums, stars, requests); only its picture changes. It's logged
// as a 'file' edit holding the old and new files (their file names are only shown to the admin: see getPhoto), and
// the old files stay in storage, so the admin can undo it from the edit log. Faces are found again in the new picture.

/** A photo's file, as recorded in a 'file' edit. */
const fileState = (p) => ({ sha: p.sha256, orig: p.orig_key, sk: p.source_key ?? null, ssha: p.source_sha256 ?? null, sb: p.source_bytes ?? null, w: p.width, h: p.height, bytes: p.bytes, o: p.orientation, t: p.thumb_key, d: p.display_key,
  m: p.mid_key ?? null, me: p.mid_edge ?? null, mq: p.mid_quality ?? null, tw: p.thumb_w, th: p.thumb_h, phash: p.phash ?? null,
  name: p.original_filename ?? null, raw: p.raw_filename ?? null, src: p.source_json ?? null, scanned: p.scanned_at ?? null });
const fileColumns = (s) => ({ sha256: s.sha, orig_key: s.orig, source_key: s.sk ?? null, source_sha256: s.ssha ?? null, source_bytes: s.sb ?? null, width: s.w, height: s.h, bytes: s.bytes, orientation: s.o, thumb_key: s.t, display_key: s.d,
  mid_key: s.m, mid_edge: s.me, mid_quality: s.mq, thumb_w: s.tw, thumb_h: s.th, phash: s.phash,
  original_filename: s.name ?? null, name_key: nameKey(s.name || ""), raw_filename: s.raw ?? null, source_json: s.src ?? null, scanned_at: s.scanned ?? null });

/** Statements that set the photo's file columns (plus `extra`) and mark it for face finding again. */
function setFile(db, id, cols) {
  const keys = Object.keys(cols);
  return db.prepare(`UPDATE photos SET ${keys.map((k) => `${k} = ?`).join(", ")}, faces_scanned = NULL, faces_scan_o = NULL, updated_at = datetime('now'),
    rev = (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'rev') WHERE id = ?`).bind(...keys.map((k) => cols[k]), id);
}

/** The faces found in a photo's old picture go (they don't fit the new one): statements, and their crops to delete. */
async function dropFaces(env, id) {
  const db = env.DB;
  const { results } = await db.prepare("SELECT crop_key FROM faces WHERE photo_id = ? AND crop_key IS NOT NULL").bind(id).all();
  return {
    crops: results.map((r) => r.crop_key),
    stmts: [
      db.prepare(`UPDATE face_clusters SET count = MAX(0, count - (SELECT COUNT(*) FROM faces f WHERE f.cluster_id = face_clusters.id AND f.photo_id = ?1))
        WHERE id IN (SELECT cluster_id FROM faces WHERE photo_id = ?1 AND cluster_id IS NOT NULL)`).bind(id),
      db.prepare("DELETE FROM face_not WHERE face_id IN (SELECT id FROM faces WHERE photo_id = ?)").bind(id),
      db.prepare("DELETE FROM faces WHERE photo_id = ?").bind(id),
      // It looks different now: earlier "possibly the same as" pairs no longer apply.
      db.prepare("DELETE FROM dupe_pairs WHERE a = ?1 OR b = ?1").bind(id),
      forgetCachedJson(db, "people"),
    ],
  };
}

/** Face pictures no face shows any more. */
async function deleteCrops(env, crops) {
  const unused = await unusedKeys(env.DB, crops);
  if (unused.length) await env.BUCKET.delete(unused).catch(() => {});
}

/**
 * POST /api/photos/:id/replace — the same fields as registering an upload (files already in R2). Its "better copy"
 * requests are marked done. Rotations of the old picture are set aside (they'd put its copies back if undone).
 */
export async function replacePhoto(request, env, device, id) {
  requireTrustedUploader(device); // a better copy replaces the picture itself: not something an untrusted browser's provisional edits may do
  const b = await body(request);
  const sha = String(b.sha256 || "");
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new HttpError(400, "Bad sha256");
  const orig = origKey(sha, b.orig_ext);
  if (!KEY_RE.d.test(b.display_key || "") || !KEY_RE.t.test(b.thumb_key || "") || !KEY_RE.m.test(b.mid_key || "")) throw new HttpError(400, "Bad keys");
  const p = await loadPhoto(env, id);
  if (p.deleted_at) throw new HttpError(409, "This photo is in the trash");
  if (p.sha256 === sha) throw new HttpError(409, "That's the same file as the one already here");
  const other = await env.DB.prepare("SELECT id FROM photos WHERE sha256 = ?").bind(sha).first();
  if (other) throw new HttpError(409, `That file is already on the site, as photo #${other.id}`);
  const source = sourceFrom(b);
  const heads = await Promise.all([orig, b.display_key, b.thumb_key, b.mid_key, ...(source ? [source.key] : [])].map((k) => env.BUCKET.head(k)));
  if (heads.some((x) => !x)) throw new HttpError(400, "Upload the files first");
  if (source && (await env.DB.prepare("SELECT id FROM photos WHERE source_sha256 = ? AND id != ?").bind(source.sha, id).first())) throw new HttpError(409, "That HEIC is already on the site");
  const [w, hgt, tw, th] = ["width", "height", "thumb_w", "thumb_h"].map((k) => Number(b[k]) | 0);
  if ([w, hgt, tw, th].some((n) => n <= 0 || n > 100000)) throw new HttpError(400, "Bad dimensions");
  const mid = cleanMidSpec(b.mid_edge, b.mid_quality);
  const src = cleanSource(b.source);
  const next = { sha, orig, sk: source?.key ?? null, ssha: source?.sha ?? null, sb: source ? heads[4].size : null, w, h: hgt, bytes: heads[0].size, o: Number(b.orientation) >= 1 && Number(b.orientation) <= 8 ? Number(b.orientation) : 1,
    t: b.thumb_key, d: b.display_key, m: b.mid_key, me: mid.edge, mq: mid.quality, tw, th, phash: cleanFingerprint(b.phash),
    name: String(b.original_filename || "").slice(0, 255) || null, raw: src.raw, src: src.json,
    scanned: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(b.scanned_at || "") ? String(b.scanned_at).slice(0, 19) : null };
  const db = env.DB;
  const faces = await dropFaces(env, id);
  await db.batch([
    bumpRev(db),
    db.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('photo', ?, 'file', ?, ?, ?, ?, 'accepted')")
      .bind(id, JSON.stringify(fileState(p)), JSON.stringify(next), device.id, device.name),
    db.prepare("UPDATE edits SET field = 'rotation_old' WHERE entity = 'photo' AND entity_id = ? AND field = 'rotation'").bind(id),
    setFile(db, id, { ...fileColumns(next),
      replaced_at: new Date().toISOString().slice(0, 19).replace("T", " "), replaced_by: device.id }),
    ...faces.stmts,
    ...betterCopyDone(db, id, device.name, device),
  ]);
  await deleteCrops(env, faces.crops);
  return json({ ok: true, id });
}

/** Undo a replacement (admin, from the edit log): the old picture comes back, with its rotation history. */
export async function undoReplace(env, e) {
  const p = await loadPhoto(env, e.entity_id);
  const prev = parseJson(e.old_value, null), next = parseJson(e.new_value, null);
  if (!prev?.sha || !next?.sha) throw new HttpError(400, "Not a replacement");
  if (p.sha256 !== next.sha) throw new HttpError(409, "This photo's file has been replaced again since. Undo the later one first.");
  const clash = await env.DB.prepare("SELECT id FROM photos WHERE sha256 = ? AND id != ?").bind(prev.sha, p.id).first();
  if (clash) throw new HttpError(409, `The old file is now photo #${clash.id}`);
  const db = env.DB;
  // The replacement before this one (if any): the picture coming back is its file, so it was replaced then, by them.
  const earlier = await db.prepare("SELECT id, created_at, device_id FROM edits WHERE entity = 'photo' AND entity_id = ? AND field = 'file' AND id < ? AND status != 'reverted' ORDER BY id DESC LIMIT 1").bind(p.id, e.id).first();
  const before = { id: earlier?.id ?? 0 };
  const faces = await dropFaces(env, p.id);
  await db.batch([
    bumpRev(db),
    db.prepare("UPDATE edits SET status = 'reverted' WHERE id = ?").bind(e.id),
    // Rotations of the new picture are set aside, and those of the old one come back.
    db.prepare("UPDATE edits SET field = 'rotation_old' WHERE entity = 'photo' AND entity_id = ? AND field = 'rotation' AND id > ?").bind(p.id, e.id),
    db.prepare("UPDATE edits SET field = 'rotation' WHERE entity = 'photo' AND entity_id = ? AND field = 'rotation_old' AND id > ? AND id < ?").bind(p.id, before.id, e.id),
    setFile(db, p.id, { ...fileColumns(prev), replaced_at: earlier?.created_at ?? null, replaced_by: earlier?.device_id ?? null }),
    ...faces.stmts,
  ]);
  await deleteCrops(env, faces.crops);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Camera metadata read by the uploading browser -> edits. Anything malformed is simply left out. */
export function cameraChanges(c) {
  const out = {};
  const d = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(c.date || ""));
  if (d && +d[1] >= 1826 && +d[2] >= 1 && +d[2] <= 12 && +d[3] >= 1 && +d[3] <= 31) out.date_text = { value: `${+d[3]} ${MONTHS[d[2] - 1]} ${d[1]}` };
  const lat = Number(c.lat), lng = Number(c.lng);
  if (c.lat !== null && c.lat !== undefined && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng)) out.geo = { value: { lat, lng } };
  const text = (v) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null);
  for (const k of ["city", "state", "country"]) if (text(c[k])) out[k] = { value: text(c[k]) };
  const place = text(c.location) || text(c.city);
  if (place) out.place = { value: place };
  return out;
}

// ---------- "When" from each file's own date ----------
/** A file's date (its camera's "date taken", or else when the file was last changed) as a When value: "4 Jul 1998". */
export function fileDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || "");
  return m && +m[1] >= 1826 && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31 ? `${+m[3]} ${MONTHS[m[2] - 1]} ${m[1]}` : null;
}

/**
 * POST /api/photos/file-dates { ids (≤ 100), apply: bool, replace: bool } — set When from each photo's file date.
 * Only the admin's photos, or the uploader's own (the file dates are theirs; nobody else sees them).
 * Without `apply`: { asked, usable, without_when, from, to, years: { "2023": n }, conflicts: [{ id, old, value, thumb }] (a When
 * that says something else) } to show first. With it: { changed }.
 * `replace` also overwrites a When that's already set. Each change is an ordinary edit, so it can be undone.
 */
export async function useFileDates(request, env, device) {
  requireUploader(device);
  const b = await body(request);
  const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Number.isInteger))].slice(0, 100);
  if (!ids.length) throw new HttpError(400, "No photos");
  const { results } = await env.DB.prepare(`SELECT id, scanned_at, date_text, thumb_key, uploaded_by, replaced_by FROM photos WHERE deleted_at IS NULL AND id IN (${placeholders(ids.length)})`).bind(...ids).all();
  const usable = results.filter((p) => (device.is_admin || (p.replaced_by || p.uploaded_by) === device.id) && fileDay(p.scanned_at));
  const todo = usable.filter((p) => b.replace || !p.date_text);
  if (!b.apply) {
    const days = usable.map((p) => p.scanned_at.slice(0, 10)).sort();
    const years = {};
    for (const d of days) years[d.slice(0, 4)] = (years[d.slice(0, 4)] || 0) + 1;
    const conflicts = usable.filter((p) => p.date_text && p.date_text !== fileDay(p.scanned_at)).map((p) => ({ id: p.id, old: p.date_text, value: fileDay(p.scanned_at), thumb: p.thumb_key }));
    return json({ asked: ids.length, usable: usable.length, without_when: usable.filter((p) => !p.date_text).length, from: days[0] || null, to: days.at(-1) || null, years, conflicts });
  }
  const byDay = new Map();
  for (const p of todo) { const d = fileDay(p.scanned_at); (byDay.get(d) || byDay.set(d, []).get(d)).push(p.id); }
  let changed = 0;
  for (const [day, list] of byDay) changed += await applyPhotoEdits(env, device, list, { date_text: { value: day } });
  return json({ changed });
}

const CURRENT = ["date_text", "place", "caption"];

/**
 * POST /api/edit/current { ids, fields } — before editing many photos at once: what the selected ones already say in the
 * fields about to be replaced, however many are selected. { photos: [{ id, thumb, ...fields }] } (only those saying something),
 * and `gone`: ids in the trash that this browser may not see.
 */
export async function currentValues(request, env, device) {
  const b = await body(request);
  const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Number.isInteger))];
  const fields = CURRENT.filter((f) => Array.isArray(b.fields) && b.fields.includes(f));
  if (!ids.length || !fields.length) throw new HttpError(400, "No photos");
  // One bound parameter however many ids (D1 allows 100 per statement).
  const { results } = await env.DB.prepare(`SELECT id, thumb_key, deleted_at, ${fields.join(", ")} FROM photos WHERE id IN (SELECT value FROM json_each(?))
    AND (deleted_at IS NOT NULL OR ${fields.map((f) => `COALESCE(${f}, '') != ''`).join(" OR ")})`).bind(JSON.stringify(ids)).all();
  const hidden = (p) => p.deleted_at && !canSeeDeleted(device);
  return json({
    photos: results.filter((p) => !hidden(p)).map((p) => ({ id: p.id, thumb: p.thumb_key, ...Object.fromEntries(fields.map((f) => [f, p[f]])) })),
    gone: results.filter(hidden).map((p) => p.id),
  });
}

export const newBatchId = () => `${new Date().toISOString().slice(0, 10)}-${randomId(3)}`;

// ---------- export ----------
const EXPORT_SQL = `SELECT json_group_array(json_object(
  'id', p.id, 'date_text', p.date_text, 'date_from', p.date_from, 'date_to', p.date_to, 'date_precision', p.date_precision, 'date_iso', p.date_iso,
  'caption', p.caption, 'place', p.place, 'city', p.city, 'state', p.state, 'country', p.country, 'lat', p.lat, 'lng', p.lng,
  'people', (SELECT json_group_array(pe.name) FROM (SELECT pe.name FROM photo_people pp JOIN people pe ON pe.id = pp.person_id WHERE pp.photo_id = p.id ORDER BY pp.pos) pe),
  'tags', json(p.tags_json), 'width', p.width, 'height', p.height, 'orientation', p.orientation, 'sha256', p.sha256,
  'bytes', p.bytes, 'updated_at', p.updated_at, 'provisional', %PROV%,
  'ext', CASE WHEN p.orig_key LIKE '%.png' THEN 'png' WHEN p.orig_key LIKE '%.gif' THEN 'gif' WHEN p.orig_key LIKE '%.webp' THEN 'webp' WHEN p.orig_key LIKE '%.avif' THEN 'avif' ELSE 'jpg' END%ADMIN%
)) AS j FROM (SELECT * FROM photos p WHERE %WHERE% ORDER BY p.id) p`;

/** GET /api/export (admin or anyone who can upload: everything, file names included) or POST /api/export { ids } (anyone: a selection). JSON records; clients add file names. */
export async function exportMetadata(request, env, device) {
  let where = "p.deleted_at IS NULL", binds = [];
  if (request.method === "POST") {
    const { ids = [] } = await body(request);
    const list = ids.map(Number).filter(Number.isInteger).slice(0, 5000);
    if (!list.length) return rawJson("[]");
    // D1 allows 100 bound parameters per statement, so inline the (validated integer) ids.
    where += ` AND p.id IN (${list.join(",")})`;
  } else requireUploader(device);
  // The full export (admin and uploaders only) also says where each photo came from: file names and the raw-file link.
  const admin = request.method === "GET" ? `, 'original_filename', p.original_filename, 'raw_filename', p.raw_filename,
    'scanned_at', p.scanned_at, 'source', json(p.source_json),
    'raw_file', json((SELECT json_object('id', f.id, 'name', f.name, 'bytes', f.bytes, 'ext', f.ext) FROM file_links l JOIN files f ON f.id = l.file_id
      WHERE l.target_kind = 'photo' AND l.target_id = p.id AND l.role = 'raw' AND l.live = 1 AND f.deleted_at IS NULL AND f.status = 'live' LIMIT 1)),
    'raw_archive', CASE WHEN p.raw_archive_key IS NOT NULL THEN json_object('key', p.raw_archive_key, 'name', p.raw_archive_name, 'bytes', p.raw_archive_bytes) END` : "";
  const prov = device?.viewer ? "json('{}')" : "json(p.provisional_json)";
  const row = await env.DB.prepare(EXPORT_SQL.replace("%WHERE%", where).replace("%ADMIN%", admin).replace("%PROV%", prov)).bind(...binds).first();
  return rawJson(row.j);
}
