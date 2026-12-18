// Gamification: unified points leaderboard (week + all-time), escalating weekly streaks,
// lagging 1-week closeout freeze, bounty album 2x multiplier, age bonus, photo-less person bounty,
// and per-field boolean vouching ("Looks right ✓").
import { HttpError, body, json, rawJson, cachedJson, forgetCachedJson, parseJson } from "./util.js";
import { VERIFIED_NAMES } from "./sync.js";
import {
  POINTS,
  weekStart,
  addWeeks,
  ageBonus,
  computeWeekStreak,
  streakBonusFor,
  applyUploadBonusCap,
} from "../public/js/lib/scoring.js";

const EFF = "COALESCE(m.sync_id, v.sync_id)";
const WHO = `COALESCE('g:' || ${EFF}, 'n:' || lower(trim(d.name)))`;
const SHOWN = `CASE WHEN ${EFF} IS NULL THEN MAX(d.name) ELSE COALESCE(NULLIF(trim(s.name), ''),
  (SELECT x.name FROM devices x WHERE trim(COALESCE(x.name, '')) != '' AND x.id IN (SELECT xm.device_id FROM device_sync_members xm WHERE xm.sync_id = ${EFF}) ORDER BY x.last_seen DESC LIMIT 1)) END`;
const SHOWN_ROW = `CASE WHEN ${EFF} IS NULL THEN d.name ELSE COALESCE(NULLIF(trim(s.name), ''),
  (SELECT x.name FROM devices x WHERE trim(COALESCE(x.name, '')) != '' AND x.id IN (SELECT xm.device_id FROM device_sync_members xm WHERE xm.sync_id = ${EFF}) ORDER BY x.last_seen DESC LIMIT 1)) END`;
const PERSON = `LEFT JOIN device_sync_members m ON m.device_id = d.id LEFT JOIN vname v ON m.sync_id IS NULL AND v.k = lower(trim(d.name)) LEFT JOIN device_syncs s ON s.id = ${EFF}`;
// Exclude a device if it OR any browser in its sync group has points_muted = 1.
const NOT_MUTED = `COALESCE(d.points_muted, 0) = 0
  AND (${EFF} IS NULL OR NOT EXISTS (SELECT 1 FROM device_sync_members xm JOIN devices xd ON xd.id = xm.device_id WHERE xm.sync_id = ${EFF} AND COALESCE(xd.points_muted, 0) = 1))
  AND (${EFF} IS NOT NULL OR trim(COALESCE(d.name, '')) != '')`;

const BOARD_CACHE_MS = 30_000; // 30s so tagging sprees show up promptly without hammering D1
const VOUCH_FIELDS = new Set(["date_text", "place", "city", "state", "country", "geo", "caption", "people", "tags"]);

/** Public view of photos.vouches_json: boolean map only (never exposes who vouched). */
export function publicVouches(vouchesJson) {
  const raw = parseJson(vouchesJson, {});
  const out = {};
  for (const [k, v] of Object.entries(raw || {})) {
    if (v) out[k] = true;
  }
  return out;
}

/** Resolve a device's sync group id (if any) and normalized name for identity comparisons. */
async function deviceIdentity(db, device) {
  const row = await db.prepare("SELECT sync_id FROM device_sync_members WHERE device_id = ?").bind(device.id).first();
  return {
    id: device.id,
    syncId: row?.sync_id ?? null,
    name: (device.name || "").trim().toLowerCase(),
  };
}

/** Check whether two devices belong to the same person (same device, same sync group, or same typed name). */
function samePerson(me, otherDeviceId, otherSyncId, otherName) {
  if (!otherDeviceId) return false;
  if (me.id === otherDeviceId) return true;
  if (me.syncId && otherSyncId && me.syncId === otherSyncId) return true;
  const oName = (otherName || "").trim().toLowerCase();
  if (me.name && oName && me.name === oName) return true;
  return false;
}

function isFieldPopulated(photo, field) {
  if (field === "people") return parseJson(photo.people_json, []).length > 0;
  if (field === "tags") return parseJson(photo.tags_json, []).length > 0;
  if (field === "geo") return photo.lat !== null && photo.lng !== null;
  return Boolean(photo[field] && String(photo[field]).trim());
}

/**
 * Per-photo gamification metadata for GET /api/photos/:id:
 * - is_bounty: whether this photo is in any bounty album (for accurate 2x local popups)
 * - vouchable: boolean map of populated fields NOT yet vouched and NOT authored by this caller
 * Never exposes who edited or vouched.
 */
export async function photoVouchMeta(env, device, photo) {
  const db = env.DB;
  const bountyRow = await db.prepare(
    "SELECT 1 AS b FROM album_photos ap JOIN albums a ON a.id = ap.album_id WHERE ap.photo_id = ? AND a.is_bounty = 1 LIMIT 1"
  ).bind(photo.id).first();
  const is_bounty = !!bountyRow;

  if (!device || device.viewer) return { is_bounty, vouchable: {} };

  const me = await deviceIdentity(db, device);
  const vouches = parseJson(photo.vouches_json, {});
  // Latest non-reverted edit per field on this photo, plus uploader info for EXIF-populated fields.
  const [editRows, uploaderRow] = await db.batch([
    db.prepare(
      `SELECT e.field, e.device_id, d.name, m.sync_id
       FROM edits e
       LEFT JOIN devices d ON d.id = e.device_id
       LEFT JOIN device_sync_members m ON m.device_id = e.device_id
       WHERE e.entity = 'photo' AND e.entity_id = ? AND e.status != 'reverted'
       ORDER BY e.id DESC`
    ).bind(photo.id),
    photo.uploaded_by
      ? db.prepare("SELECT d.id, d.name, m.sync_id FROM devices d LEFT JOIN device_sync_members m ON m.device_id = d.id WHERE d.id = ?").bind(photo.uploaded_by)
      : db.prepare("SELECT NULL AS id, NULL AS name, NULL AS sync_id"),
  ]);

  const lastByField = new Map();
  for (const r of editRows.results) {
    if (!lastByField.has(r.field)) lastByField.set(r.field, r);
  }
  const uploader = uploaderRow.results[0];

  const vouchable = {};
  for (const field of VOUCH_FIELDS) {
    if (vouches[field] || !isFieldPopulated(photo, field)) continue;
    const last = lastByField.get(field);
    if (last) {
      if (!samePerson(me, last.device_id, last.sync_id, last.name)) vouchable[field] = true;
    } else if (uploader?.id) {
      // Field populated via upload EXIF with no separate edit row: uploader cannot vouch for their own upload.
      if (!samePerson(me, uploader.id, uploader.sync_id, uploader.name)) vouchable[field] = true;
    } else {
      vouchable[field] = true;
    }
  }
  return { is_bounty, vouchable };
}

/**
 * POST /api/photos/:id/vouch { field } — vouch "Looks right ✓" for a populated photo field.
 * Stores the voucher privately in photos.vouches_json (cleared on edit) and logs vouch_events for 1 pt/confirm (50/day cap across person).
 * Returns { ok, vouches, awarded } (never exposes who vouched).
 */
export async function vouchField(request, env, device, photoId) {
  if (device.viewer) throw new HttpError(403, "Sign in with the family password to vouch");
  const { field } = await body(request);
  if (!VOUCH_FIELDS.has(field)) throw new HttpError(400, "Invalid field");

  const db = env.DB;
  const photo = await db.prepare("SELECT * FROM photos WHERE id = ? AND deleted_at IS NULL").bind(photoId).first();
  if (!photo) throw new HttpError(404, "No such photo");
  if (!isFieldPopulated(photo, field)) throw new HttpError(400, "Nothing to vouch for yet");

  const vouches = parseJson(photo.vouches_json, {});
  if (vouches[field]) {
    return json({ ok: true, vouches: publicVouches(photo.vouches_json), awarded: 0, already: true });
  }

  const me = await deviceIdentity(db, device);

  // Prevent vouching for your own edit (across device id, sync group, or same name) or your own EXIF upload.
  const lastEdit = await db.prepare(
    `SELECT e.device_id, d.name, m.sync_id
     FROM edits e
     LEFT JOIN devices d ON d.id = e.device_id
     LEFT JOIN device_sync_members m ON m.device_id = e.device_id
     WHERE e.entity = 'photo' AND e.entity_id = ? AND e.field = ? AND e.status != 'reverted'
     ORDER BY e.id DESC LIMIT 1`
  ).bind(photoId, field).first();
  if (lastEdit) {
    if (samePerson(me, lastEdit.device_id, lastEdit.sync_id, lastEdit.name)) {
      throw new HttpError(400, "You can't vouch for your own edit");
    }
  } else if (photo.uploaded_by) {
    const up = await db.prepare("SELECT d.id, d.name, m.sync_id FROM devices d LEFT JOIN device_sync_members m ON m.device_id = d.id WHERE d.id = ?").bind(photo.uploaded_by).first();
    if (up && samePerson(me, up.id, up.sync_id, up.name)) {
      throw new HttpError(400, "You can't vouch for your own upload");
    }
  }

  // Check if muted (device or sync group) and enforce 50/day cap across the whole person/sync group.
  const deviceIds = me.syncId
    ? (await db.prepare("SELECT device_id FROM device_sync_members WHERE sync_id = ?").bind(me.syncId).all()).results.map((r) => r.device_id)
    : [device.id];
  const ph = deviceIds.map(() => "?").join(", ");
  const [mutedRow, vouchToday, faceConfirmToday] = await db.batch([
    db.prepare(`SELECT 1 AS m FROM devices WHERE id IN (${ph}) AND COALESCE(points_muted, 0) = 1 LIMIT 1`).bind(...deviceIds),
    db.prepare(`SELECT COUNT(*) AS n FROM vouch_events WHERE device_id IN (${ph}) AND substr(created_at, 1, 10) = substr(datetime('now'), 1, 10)`).bind(...deviceIds),
    db.prepare(`SELECT COUNT(*) AS n FROM edits WHERE device_id IN (${ph}) AND entity = 'face' AND status != 'reverted'
      AND ((json_extract(new_value, '$.s') = 'named' AND json_extract(old_value, '$.s') = 'suggested' AND json_extract(old_value, '$.p') = json_extract(new_value, '$.p'))
        OR json_extract(new_value, '$.s') = 'rejected')
      AND substr(created_at, 1, 10) = substr(datetime('now'), 1, 10)`).bind(...deviceIds),
  ]);

  const isMuted = mutedRow.results.length > 0;
  const todayConfirms = (vouchToday.results[0]?.n || 0) + (faceConfirmToday.results[0]?.n || 0);
  const who = me.syncId ? `g:${me.syncId}` : (me.name ? `n:${me.name}` : `d:${device.id}`);
  vouches[field] = { by: who, at: new Date().toISOString() };

  await db.batch([
    db.prepare("UPDATE photos SET vouches_json = ?, updated_at = datetime('now') WHERE id = ?").bind(JSON.stringify(vouches), photoId),
    db.prepare("INSERT INTO vouch_events (photo_id, field, device_id) VALUES (?, ?, ?)").bind(photoId, field, device.id),
    ...forgetGamificationCache(db),
  ]);

  const awarded = !isMuted && todayConfirms < POINTS.confirmCapPerDay ? POINTS.confirm : 0;
  return json({ ok: true, vouches: publicVouches(JSON.stringify(vouches)), awarded });
}

/** Drop all cached leaderboard payloads when scores, albums, or muting change. */
export const forgetGamificationCache = (db) => [
  forgetCachedJson(db, "leaderboard"),
  forgetCachedJson(db, "leaderboard:week"),
  forgetCachedJson(db, "leaderboard:all"),
];

/** Read configurable daily upload age-bonus cap (0 = unlimited). */
async function uploadCap(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'upload_points_cap_per_day'").first();
  const n = Number(row?.value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * Compute live point totals per person for a UTC time window [fromSql, toSql).
 * Also returns breakdown counts (faces, details, uploads) for leaderboard bars and freezing.
 */
async function computeWindowPoints(env, fromSql, toSql, refYear = new Date().getUTCFullYear()) {
  const db = env.DB;
  const cap = await uploadCap(env);
  const win = (col) => `${col} >= ? AND ${col} < ?`;

  const [
    detailRows,
    manualPeopleRows,
    faceManualRows,
    faceConfirmRows,
    pointRows,
    answerRows,
    storyRows,
    albumRows,
    vouchRows,
    uploadRows,
    firstPhotoRows,
  ] = await db.batch([
    // 1. Photo detail edits (caption, date_text, place, city, state, country, geo, tags) — 6 pts (2x in bounty album).
    //    Excludes upload-time EXIF edits within 2 minutes of upload by the uploader.
    db.prepare(`WITH ${VERIFIED_NAMES}
      SELECT ${WHO} AS who, ${SHOWN} AS name,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM album_photos ap JOIN albums a ON a.id = ap.album_id WHERE ap.photo_id = e.entity_id AND a.is_bounty = 1)
          THEN ${POINTS.detail * POINTS.bountyMultiplier} ELSE ${POINTS.detail} END) AS pts,
        COUNT(*) AS n
      FROM edits e JOIN devices d ON d.id = e.device_id ${PERSON}
      WHERE e.entity = 'photo' AND e.status != 'reverted'
        AND e.field IN ('caption', 'date_text', 'place', 'city', 'state', 'country', 'geo', 'tags')
        AND ${win("e.created_at")}
        AND NOT EXISTS (SELECT 1 FROM photos p WHERE p.id = e.entity_id AND p.uploaded_by = e.device_id AND e.created_at <= datetime(p.uploaded_at, '+2 minutes'))
        AND ${NOT_MUTED}
      GROUP BY ${WHO}`).bind(fromSql, toSql),

    // 2. Manual 'people' edits (typing a person into Who without a face box or pin) — 10 pts per newly added person (2x in bounty album).
    //    Excludes people added by naming a face or placing a pin on the same photo, and upload-time edits within 2 minutes.
    db.prepare(`WITH ${VERIFIED_NAMES}
      SELECT ${WHO} AS who, ${SHOWN_ROW} AS name, e.old_value, e.new_value,
        CASE WHEN EXISTS (SELECT 1 FROM album_photos ap JOIN albums a ON a.id = ap.album_id WHERE ap.photo_id = e.entity_id AND a.is_bounty = 1)
          THEN ${POINTS.bountyMultiplier} ELSE 1 END AS mult
      FROM edits e JOIN devices d ON d.id = e.device_id ${PERSON}
      WHERE e.entity = 'photo' AND e.field = 'people' AND e.status != 'reverted'
        AND ${win("e.created_at")}
        AND NOT EXISTS (SELECT 1 FROM photos p WHERE p.id = e.entity_id AND p.uploaded_by = e.device_id AND e.created_at <= datetime(p.uploaded_at, '+2 minutes'))
        AND NOT EXISTS (SELECT 1 FROM faces f JOIN edits fe ON fe.entity = 'face' AND fe.entity_id = f.id
          WHERE f.photo_id = e.entity_id AND fe.device_id = e.device_id AND fe.status != 'reverted'
            AND (fe.created_at BETWEEN datetime(e.created_at, '-5 seconds') AND datetime(e.created_at, '+5 seconds')
              OR (fe.created_at BETWEEN datetime(e.created_at, '-1 day') AND e.created_at
                AND json_extract(fe.new_value, '$.p') IN (SELECT value FROM json_each(e.new_value))
                AND json_extract(fe.new_value, '$.p') NOT IN (SELECT value FROM json_each(COALESCE(e.old_value, '[]'))))))
        AND NOT EXISTS (SELECT 1 FROM photo_points pp JOIN edits pe ON pe.entity = 'point' AND pe.entity_id = pp.id
          WHERE pp.photo_id = e.entity_id AND pe.device_id = e.device_id AND pe.status != 'reverted'
            AND pe.created_at BETWEEN datetime(e.created_at, '-5 seconds') AND datetime(e.created_at, '+5 seconds'))
        AND ${NOT_MUTED}`).bind(fromSql, toSql),

    // 3. Manually named faces (NOT confirming a matching auto-suggestion) — 10 pts each (2x in bounty album).
    db.prepare(`WITH ${VERIFIED_NAMES}
      SELECT ${WHO} AS who, ${SHOWN} AS name,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM faces f JOIN album_photos ap ON ap.photo_id = f.photo_id JOIN albums a ON a.id = ap.album_id WHERE f.id = e.entity_id AND a.is_bounty = 1)
          THEN ${POINTS.name * POINTS.bountyMultiplier} ELSE ${POINTS.name} END) AS pts,
        COUNT(*) AS n
      FROM edits e JOIN devices d ON d.id = e.device_id ${PERSON}
      WHERE e.entity = 'face' AND e.status != 'reverted'
        AND json_extract(e.new_value, '$.s') = 'named'
        AND NOT (json_extract(e.old_value, '$.s') = 'suggested' AND json_extract(e.old_value, '$.p') = json_extract(e.new_value, '$.p'))
        AND ${win("e.created_at")}
        AND ${NOT_MUTED}
      GROUP BY ${WHO}`).bind(fromSql, toSql),

    // 4. Auto face suggestion confirmations + face rejections — 1 pt each (shares 50/day cap with vouch_events).
    db.prepare(`WITH ${VERIFIED_NAMES}
      SELECT ${WHO} AS who, ${SHOWN} AS name, substr(e.created_at, 1, 10) AS day, COUNT(*) AS n,
        SUM(CASE WHEN json_extract(e.new_value, '$.s') = 'named' THEN 1 ELSE 0 END) AS named_n
      FROM edits e JOIN devices d ON d.id = e.device_id ${PERSON}
      WHERE e.entity = 'face' AND e.status != 'reverted'
        AND ((json_extract(e.new_value, '$.s') = 'named' AND json_extract(e.old_value, '$.s') = 'suggested' AND json_extract(e.old_value, '$.p') = json_extract(e.new_value, '$.p'))
          OR json_extract(e.new_value, '$.s') = 'rejected')
        AND ${win("e.created_at")}
        AND ${NOT_MUTED}
      GROUP BY ${WHO}, substr(e.created_at, 1, 10)`).bind(fromSql, toSql),

    // 5. Manual photo pins (for dark/blurry faces missed by detection) — 10 pts each (2x in bounty album).
    db.prepare(`WITH ${VERIFIED_NAMES}
      SELECT ${WHO} AS who, ${SHOWN} AS name,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM photo_points pp JOIN album_photos ap ON ap.photo_id = pp.photo_id JOIN albums a ON a.id = ap.album_id WHERE pp.id = e.entity_id AND a.is_bounty = 1)
          THEN ${POINTS.name * POINTS.bountyMultiplier} ELSE ${POINTS.name} END) AS pts,
        COUNT(*) AS n
      FROM edits e JOIN devices d ON d.id = e.device_id ${PERSON}
      WHERE e.entity = 'point' AND e.status != 'reverted'
        AND e.new_value IS NOT NULL AND e.new_value != 'null'
        AND ${win("e.created_at")}
        AND ${NOT_MUTED}
      GROUP BY ${WHO}`).bind(fromSql, toSql),

    // 6. Answered questions asked by someone else (20 pts; 2x in bounty album).
    //    Uses a single representative device per answered_by name so multi-device users never multiply points.
    db.prepare(`WITH ${VERIFIED_NAMES}
      SELECT ${WHO} AS who, ${SHOWN} AS name,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM album_photos ap JOIN albums a ON a.id = ap.album_id WHERE ap.photo_id = q.photo_id AND a.is_bounty = 1)
          THEN ${POINTS.answer * POINTS.bountyMultiplier} ELSE ${POINTS.answer} END) AS pts,
        COUNT(*) AS n
      FROM photo_questions q
      JOIN devices d ON d.id = (
        SELECT d2.id FROM devices d2
        WHERE lower(trim(COALESCE(d2.name, ''))) = lower(trim(COALESCE(q.answered_by, '')))
        ORDER BY d2.last_seen DESC LIMIT 1
      ) ${PERSON}
      WHERE q.state = 'answered' AND q.answered_at IS NOT NULL
        AND lower(trim(COALESCE(q.answered_by, ''))) != ''
        AND lower(trim(COALESCE(q.answered_by, ''))) != lower(trim(COALESCE(q.author_name, '')))
        AND ${win("q.answered_at")}
        AND ${NOT_MUTED}
      GROUP BY ${WHO}`).bind(fromSql, toSql),

    // 7. Published live stories (20 pts each).
    db.prepare(`WITH ${VERIFIED_NAMES}
      SELECT ${WHO} AS who, ${SHOWN} AS name, COUNT(*) * ${POINTS.story} AS pts, COUNT(*) AS n
      FROM stories st JOIN devices d ON d.id = st.created_by ${PERSON}
      WHERE st.draft = 0 AND st.deleted_at IS NULL AND st.hidden = 0
        AND ${win("st.created_at")}
        AND ${NOT_MUTED}
      GROUP BY ${WHO}`).bind(fromSql, toSql),

    // 8. Albums with a caption/about story (20 pts each).
    db.prepare(`WITH ${VERIFIED_NAMES}
      SELECT ${WHO} AS who, ${SHOWN} AS name, COUNT(*) * ${POINTS.album} AS pts, COUNT(*) AS n
      FROM albums al JOIN devices d ON d.id = al.created_by ${PERSON}
      WHERE al.story_id IS NOT NULL
        AND ${win("al.created_at")}
        AND ${NOT_MUTED}
      GROUP BY ${WHO}`).bind(fromSql, toSql),

    // 9. Vouch/confirmation events (1 pt each, shares 50/day cap with faceConfirmRows).
    db.prepare(`WITH ${VERIFIED_NAMES}
      SELECT ${WHO} AS who, ${SHOWN} AS name, substr(ve.created_at, 1, 10) AS day, COUNT(*) AS n
      FROM vouch_events ve JOIN devices d ON d.id = ve.device_id ${PERSON}
      WHERE ${win("ve.created_at")}
        AND ${NOT_MUTED}
      GROUP BY ${WHO}, substr(ve.created_at, 1, 10)`).bind(fromSql, toSql),

    // 10. Uploads in window with their current date_from (for age bonus).
    db.prepare(`WITH ${VERIFIED_NAMES}
      SELECT ${WHO} AS who, ${SHOWN_ROW} AS name, substr(p.uploaded_at, 1, 10) AS day, p.date_from
      FROM photos p JOIN devices d ON d.id = p.uploaded_by ${PERSON}
      WHERE p.deleted_at IS NULL
        AND ${win("p.uploaded_at")}
        AND ${NOT_MUTED}
      ORDER BY p.uploaded_at ASC`).bind(fromSql, toSql),

    // 11. First photo linked to a previously photo-less live person (+100 pts to tagger/pinner).
    //     Only counts live, non-hidden people on live, non-deleted photos.
    db.prepare(`WITH ${VERIFIED_NAMES},
      first_tag AS (
        SELECT CAST(j.value AS INTEGER) AS person_id, MIN(e.id) AS first_edit_id
        FROM edits e
        JOIN photos ph ON ph.id = e.entity_id AND ph.deleted_at IS NULL,
        json_each(e.new_value) j
        WHERE e.entity = 'photo' AND e.field = 'people' AND e.status != 'reverted'
        GROUP BY CAST(j.value AS INTEGER)
      )
      SELECT ${WHO} AS who, ${SHOWN} AS name, COUNT(*) * ${POINTS.firstPhoto} AS pts, COUNT(*) AS n
      FROM first_tag ft
      JOIN people pe ON pe.id = ft.person_id AND pe.hidden = 0
      JOIN edits e ON e.id = ft.first_edit_id
      JOIN devices d ON d.id = e.device_id ${PERSON}
      WHERE ${win("e.created_at")}
        AND ${NOT_MUTED}
      GROUP BY ${WHO}`).bind(fromSql, toSql),
  ]);

  const people = new Map();
  const add = (who, name, pts, field, count = 0) => {
    if (!who || !name) return;
    let rec = people.get(who);
    if (!rec) {
      rec = { who, name, points: 0, faces: 0, details: 0, uploads: 0, answers: 0, stories: 0, albums: 0, confirms: 0, first_photos: 0, upload_bonus: 0 };
      people.set(who, rec);
    }
    rec.points += pts;
    if (field && count) rec[field] = (rec[field] || 0) + count;
    if (name && (!rec.name || name.length > rec.name.length)) rec.name = name;
  };

  for (const r of detailRows.results) add(r.who, r.name, Number(r.pts) || 0, "details", Number(r.n) || 0);
  // Manual people edits: score newly added person IDs (diff new_value - old_value).
  for (const r of manualPeopleRows.results) {
    const oldSet = new Set(parseJson(r.old_value, []));
    const added = parseJson(r.new_value, []).filter((id) => !oldSet.has(id)).length;
    if (added > 0) add(r.who, r.name, added * POINTS.name * (Number(r.mult) || 1), "details", added);
  }
  for (const r of faceManualRows.results) add(r.who, r.name, Number(r.pts) || 0, "faces", Number(r.n) || 0);
  for (const r of pointRows.results) add(r.who, r.name, Number(r.pts) || 0, "faces", Number(r.n) || 0);
  for (const r of answerRows.results) add(r.who, r.name, Number(r.pts) || 0, "answers", Number(r.n) || 0);
  for (const r of storyRows.results) add(r.who, r.name, Number(r.pts) || 0, "stories", Number(r.n) || 0);
  for (const r of albumRows.results) add(r.who, r.name, Number(r.pts) || 0, "albums", Number(r.n) || 0);
  for (const r of firstPhotoRows.results) add(r.who, r.name, Number(r.pts) || 0, "first_photos", Number(r.n) || 0);

  // Combine vouch_events + face suggestion confirms/rejections under the 50/day per-person cap.
  const confirmsByDayWho = new Map();
  const addConfirm = (who, name, day, n) => {
    const k = `${day}|${who}`;
    const cur = confirmsByDayWho.get(k) || { who, name, n: 0 };
    cur.n += Number(n) || 0;
    if (name && (!cur.name || name.length > cur.name.length)) cur.name = name;
    confirmsByDayWho.set(k, cur);
  };
  for (const r of vouchRows.results) addConfirm(r.who, r.name, r.day, r.n);
  for (const r of faceConfirmRows.results) {
    addConfirm(r.who, r.name, r.day, r.n);
    if (Number(r.named_n) > 0) add(r.who, r.name, 0, "faces", Number(r.named_n));
  }
  for (const cur of confirmsByDayWho.values()) {
    const capped = Math.min(POINTS.confirmCapPerDay, cur.n);
    add(cur.who, cur.name, capped * POINTS.confirm, "confirms", capped);
  }

  // Apply upload age bonus (with optional daily cap; 0 = unlimited).
  const uploadItems = [];
  const uploadCounts = new Map();
  for (const r of uploadRows.results) {
    const key = r.who;
    if (!uploadCounts.has(key)) uploadCounts.set(key, { name: r.name, n: 0 });
    uploadCounts.get(key).n += 1;
    const bonus = ageBonus(r.date_from, refYear);
    if (bonus > 0) uploadItems.push({ day: r.day, who: key, bonus });
  }
  for (const [who, info] of uploadCounts) add(who, info.name, 0, "uploads", info.n);
  const cappedBonus = applyUploadBonusCap(uploadItems, cap);
  for (const [who, bonus] of cappedBonus) {
    const info = uploadCounts.get(who);
    add(who, info?.name || "", bonus, "upload_bonus", bonus);
  }

  return people;
}

/**
 * Freeze all weeks <= currentWeek - 2 into `leaderboard_weeks` (lagging 1-week closeout).
 * Safe to call repeatedly; already-frozen weeks are untouched.
 */
export async function freezeClosedWeeks(env, now = new Date()) {
  const db = env.DB;
  const currentW = weekStart(now);
  const latestFreezable = addWeeks(currentW, -2); // W-1 stays in grace period

  const lastFrozen = await db.prepare("SELECT MAX(week_start) AS w FROM leaderboard_weeks").first();
  let startW;
  if (lastFrozen?.w) {
    startW = addWeeks(lastFrozen.w, 1);
  } else {
    const earliest = await db.prepare(`SELECT MIN(ts) AS ts FROM (
      SELECT MIN(created_at) AS ts FROM edits
      UNION ALL
      SELECT MIN(uploaded_at) AS ts FROM photos
    )`).first();
    if (!earliest?.ts) return 0;
    startW = weekStart(earliest.ts);
  }

  let frozenCount = 0;
  let w = startW;
  const refYear = now.getUTCFullYear();
  while (w <= latestFreezable) {
    const nextW = addWeeks(w, 1);
    const prevW = addWeeks(w, -1);
    const fromSql = `${w} 00:00:00`;
    const toSql = `${nextW} 00:00:00`;

    const prevRows = await db.prepare("SELECT who, streak_len FROM leaderboard_weeks WHERE week_start = ?").bind(prevW).all();
    const prevStreak = new Map(prevRows.results.map((r) => [r.who, Number(r.streak_len) || 0]));

    const weekMap = await computeWindowPoints(env, fromSql, toSql, refYear);
    const stmts = [];
    for (const rec of weekMap.values()) {
      if (rec.points <= 0 && !rec.faces && !rec.details && !rec.uploads) continue;
      const { streakLen, streakBonus } = computeWeekStreak(rec.points, prevStreak.get(rec.who) || 0);
      stmts.push(db.prepare(
        `INSERT OR IGNORE INTO leaderboard_weeks (week_start, who, name, points, streak_len, streak_bonus, faces, details, uploads)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(w, rec.who, rec.name, rec.points, streakLen, streakBonus, rec.faces || 0, rec.details || 0, rec.uploads || 0));
    }
    if (stmts.length) {
      await db.batch(stmts);
      frozenCount += stmts.length;
    }
    w = nextW;
  }
  return frozenCount;
}

/**
 * GET /api/leaderboard?range=week|all
 * Returns unified points leaderboard with streak badges, computed_at for provisional reconciliation,
 * a dedicated `me` summary (even if ranked #26+), and faces/details/uploads bars (all-time includes frozen weeks).
 */
export async function leaderboard(env, range = "all", device = null) {
  const mode = range === "week" ? "week" : "all";
  const cacheKey = `leaderboard:${mode}`;
  const value = await cachedJson(env, cacheKey, BOARD_CACHE_MS, async () => {
    const now = new Date();
    const computedAt = now.getTime();
    const currentW = weekStart(now);
    const graceW = addWeeks(currentW, -1);
    const nextW = addWeeks(currentW, 1);
    const refYear = now.getUTCFullYear();

    await freezeClosedWeeks(env, now);

    const [liveCurrent, liveGrace, frozenRows] = await Promise.all([
      computeWindowPoints(env, `${currentW} 00:00:00`, `${nextW} 00:00:00`, refYear),
      computeWindowPoints(env, `${graceW} 00:00:00`, `${currentW} 00:00:00`, refYear),
      env.DB.prepare("SELECT week_start, who, name, points, streak_len, streak_bonus, faces, details, uploads FROM leaderboard_weeks ORDER BY week_start ASC").all(),
    ]);

    const latestFrozenW = addWeeks(currentW, -2);
    const frozenTotals = new Map();
    const frozenStreakAtW2 = new Map();
    const frozenCounts = { faces: new Map(), details: new Map(), uploads: new Map() };
    const names = new Map();
    for (const r of frozenRows.results) {
      names.set(r.who, r.name);
      frozenTotals.set(r.who, (frozenTotals.get(r.who) || 0) + Number(r.points) + Number(r.streak_bonus));
      for (const f of ["faces", "details", "uploads"]) {
        const v = Number(r[f]) || 0;
        if (v > 0) frozenCounts[f].set(r.who, (frozenCounts[f].get(r.who) || 0) + v);
      }
      if (r.week_start === latestFrozenW) {
        frozenStreakAtW2.set(r.who, Number(r.streak_len) || 0);
      }
    }

    const allKeys = new Set([...frozenTotals.keys(), ...liveGrace.keys(), ...liveCurrent.keys()]);
    const allScores = [];
    for (const who of allKeys) {
      const c = liveCurrent.get(who);
      const g = liveGrace.get(who);
      const name = c?.name || g?.name || names.get(who) || "";
      if (!name) continue;

      const sW2 = frozenStreakAtW2.get(who) || 0;
      const gInfo = computeWeekStreak(g?.points || 0, sW2);
      const cInfo = computeWeekStreak(c?.points || 0, gInfo.streakLen);

      const weekPts = c?.points || 0;
      const totalPts = (frozenTotals.get(who) || 0)
        + (g?.points || 0) + gInfo.streakBonus
        + (c?.points || 0) + cInfo.streakBonus;

      const displayPts = mode === "week" ? weekPts : totalPts;
      const streakLen = cInfo.qualifies ? cInfo.streakLen : gInfo.streakLen;
      const nextBonus = streakBonusFor(streakLen + 1);

      if (displayPts <= 0) continue;

      allScores.push({
        who,
        name,
        points: displayPts,
        week_points: weekPts,
        all_points: totalPts,
        streak_len: streakLen,
        streak_bonus: cInfo.qualifies ? cInfo.streakBonus : 0,
        next_streak_bonus: nextBonus,
        qualifies_this_week: cInfo.qualifies,
      });
    }
    allScores.sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));

    const sumField = (field) => {
      const m = new Map();
      const addCount = (who, name, n) => {
        if (!n) return;
        const cur = m.get(who) || { name, n: 0 };
        cur.n += n;
        if (name) cur.name = name;
        m.set(who, cur);
      };
      if (mode === "week") {
        for (const r of liveCurrent.values()) addCount(r.who, r.name, r[field]);
      } else {
        for (const [who, n] of frozenCounts[field]) addCount(who, names.get(who) || "", n);
        for (const r of liveGrace.values()) addCount(r.who, r.name, r[field]);
        for (const r of liveCurrent.values()) addCount(r.who, r.name, r[field]);
      }
      return [...m.values()].filter((x) => x.name).sort((a, b) => b.n - a.n).slice(0, 10);
    };

    // Strip internal 'who' before caching, but keep full list up to 100 so `me` lookup works cleanly.
    const publicScores = allScores.slice(0, 25).map(({ who: _w, ...rest }) => rest);
    const byName = Object.fromEntries(allScores.map(({ who: _w, ...rest }) => [rest.name.trim().toLowerCase(), rest]));

    return JSON.stringify({
      range: mode,
      computed_at: computedAt,
      week_start: currentW,
      grace_week_start: graceW,
      streak_threshold: POINTS.streakThreshold,
      scores: publicScores,
      _byName: byName,
      faces: sumField("faces"),
      details: sumField("details"),
      uploads: sumField("uploads"),
      rules: POINTS,
    });
  });

  // Attach caller's dedicated `me` summary (even if outside top 25) and strip internal `_byName`.
  const parsed = JSON.parse(value);
  const myName = (device?.name || "").trim().toLowerCase();
  const me = myName ? (parsed._byName?.[myName] || null) : null;
  delete parsed._byName;
  parsed.me = me;
  return json(parsed);
}
