// Gamification: unified points leaderboard (week + all-time), escalating weekly streaks,
// lagging 1-week closeout freeze, bounty album 2x multiplier, age bonus, and photo-less person bounty.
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
const NOT_MUTED = `COALESCE(d.points_muted, 0) = 0 AND (${EFF} IS NOT NULL OR trim(COALESCE(d.name, '')) != '')`;

const BOARD_CACHE_MS = 30_000; // 30s so tagging sprees show up promptly without hammering D1

/** Public view of photos.vouches_json: boolean map only (never exposes who vouched). */
export function publicVouches(vouchesJson) {
  const raw = parseJson(vouchesJson, {});
  const out = {};
  for (const [k, v] of Object.entries(raw || {})) {
    if (v) out[k] = true;
  }
  return out;
}

const VOUCH_FIELDS = new Set(["date_text", "place", "city", "state", "country", "geo", "caption", "people", "tags"]);

/**
 * POST /api/photos/:id/vouch { field } — vouch "Looks right ✓" for a populated photo field.
 * Stores the voucher privately in photos.vouches_json (cleared on edit) and logs vouch_events for 1 pt/confirm (50/day cap).
 * Returns { ok, vouches, awarded } (never exposes who vouched).
 */
export async function vouchField(request, env, device, photoId) {
  if (device.viewer) throw new HttpError(403, "Sign in with the family password to vouch");
  const { field } = await body(request);
  if (!VOUCH_FIELDS.has(field)) throw new HttpError(400, "Invalid field");

  const db = env.DB;
  const photo = await db.prepare("SELECT * FROM photos WHERE id = ? AND deleted_at IS NULL").bind(photoId).first();
  if (!photo) throw new HttpError(404, "No such photo");

  // Ensure the field is actually populated.
  const populated = field === "people" ? parseJson(photo.people_json, []).length > 0
    : field === "tags" ? parseJson(photo.tags_json, []).length > 0
    : field === "geo" ? photo.lat !== null && photo.lng !== null
    : Boolean(photo[field] && String(photo[field]).trim());
  if (!populated) throw new HttpError(400, "Nothing to vouch for yet");

  const vouches = parseJson(photo.vouches_json, {});
  if (vouches[field]) {
    return json({ ok: true, vouches: publicVouches(photo.vouches_json), awarded: 0, already: true });
  }

  // Prevent vouching for your own edit (by device id or same name).
  const lastEdit = await db.prepare(
    `SELECT e.device_id, d.name FROM edits e LEFT JOIN devices d ON d.id = e.device_id
     WHERE e.entity = 'photo' AND e.entity_id = ? AND e.field = ? AND e.status != 'reverted'
     ORDER BY e.id DESC LIMIT 1`
  ).bind(photoId, field).first();
  if (lastEdit) {
    const sameDevice = lastEdit.device_id === device.id;
    const myName = (device.name || "").trim().toLowerCase();
    const authorName = (lastEdit.name || "").trim().toLowerCase();
    if (sameDevice || (myName && myName === authorName)) {
      throw new HttpError(400, "You can't vouch for your own edit");
    }
  }

  // Enforce 50/day cap for vouch points.
  const todayCount = (await db.prepare(
    "SELECT COUNT(*) AS n FROM vouch_events WHERE device_id = ? AND substr(created_at, 1, 10) = substr(datetime('now'), 1, 10)"
  ).bind(device.id).first())?.n || 0;
  const who = device.name?.trim() ? `n:${device.name.trim().toLowerCase()}` : `d:${device.id}`;
  vouches[field] = { by: who, at: new Date().toISOString() };

  await db.batch([
    db.prepare("UPDATE photos SET vouches_json = ?, updated_at = datetime('now') WHERE id = ?").bind(JSON.stringify(vouches), photoId),
    db.prepare("INSERT INTO vouch_events (photo_id, field, device_id) VALUES (?, ?, ?)").bind(photoId, field, device.id),
    ...forgetGamificationCache(db),
  ]);

  const awarded = !device.points_muted && todayCount < POINTS.confirmCapPerDay ? POINTS.confirm : 0;
  return json({ ok: true, vouches: publicVouches(JSON.stringify(vouches)), awarded });
}

/** Drop both cached leaderboard payloads when scores, albums, or muting change. */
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
 * Also returns breakdown counts so the existing Faces / Details / Uploads view still works.
 */
async function computeWindowPoints(env, fromSql, toSql, refYear = new Date().getUTCFullYear()) {
  const db = env.DB;
  const cap = await uploadCap(env);

  // Use a single CTE header for identity + muted filtering.
  const win = (col) => `${col} >= ? AND ${col} < ?`;

  const [
    detailRows,
    faceRows,
    pointRows,
    answerRows,
    storyRows,
    albumRows,
    vouchRows,
    uploadRows,
    firstPhotoRows,
  ] = await db.batch([
    // 1. Photo detail edits (caption, date_text, place, city, state, country, geo, tags)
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

    // 2. Named faces (10 pts each; 2x in bounty album).
    db.prepare(`WITH ${VERIFIED_NAMES}
      SELECT ${WHO} AS who, ${SHOWN} AS name,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM faces f JOIN album_photos ap ON ap.photo_id = f.photo_id JOIN albums a ON a.id = ap.album_id WHERE f.id = e.entity_id AND a.is_bounty = 1)
          THEN ${POINTS.name * POINTS.bountyMultiplier} ELSE ${POINTS.name} END) AS pts,
        COUNT(*) AS n
      FROM edits e JOIN devices d ON d.id = e.device_id ${PERSON}
      WHERE e.entity = 'face' AND e.status != 'reverted'
        AND json_extract(e.new_value, '$.s') = 'named'
        AND ${win("e.created_at")}
        AND ${NOT_MUTED}
      GROUP BY ${WHO}`).bind(fromSql, toSql),

    // 3. Manual photo pins (for dark/blurry faces missed by detection) — 10 pts each; 2x in bounty album.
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

    // 4. Answered questions asked by someone else (20 pts; 2x in bounty album).
    db.prepare(`WITH ${VERIFIED_NAMES}
      SELECT ${WHO} AS who, ${SHOWN} AS name,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM album_photos ap JOIN albums a ON a.id = ap.album_id WHERE ap.photo_id = q.photo_id AND a.is_bounty = 1)
          THEN ${POINTS.answer * POINTS.bountyMultiplier} ELSE ${POINTS.answer} END) AS pts,
        COUNT(*) AS n
      FROM photo_questions q
      JOIN devices d ON lower(trim(COALESCE(d.name, ''))) = lower(trim(COALESCE(q.answered_by, ''))) ${PERSON}
      WHERE q.state = 'answered' AND q.answered_at IS NOT NULL
        AND lower(trim(COALESCE(q.answered_by, ''))) != ''
        AND lower(trim(COALESCE(q.answered_by, ''))) != lower(trim(COALESCE(q.author_name, '')))
        AND ${win("q.answered_at")}
        AND ${NOT_MUTED}
      GROUP BY ${WHO}`).bind(fromSql, toSql),

    // 5. Published live stories (20 pts each).
    db.prepare(`WITH ${VERIFIED_NAMES}
      SELECT ${WHO} AS who, ${SHOWN} AS name, COUNT(*) * ${POINTS.story} AS pts, COUNT(*) AS n
      FROM stories st JOIN devices d ON d.id = st.created_by ${PERSON}
      WHERE st.draft = 0 AND st.deleted_at IS NULL AND st.hidden = 0
        AND ${win("st.created_at")}
        AND ${NOT_MUTED}
      GROUP BY ${WHO}`).bind(fromSql, toSql),

    // 6. Albums with a caption/about story (20 pts each).
    db.prepare(`WITH ${VERIFIED_NAMES}
      SELECT ${WHO} AS who, ${SHOWN} AS name, COUNT(*) * ${POINTS.album} AS pts, COUNT(*) AS n
      FROM albums al JOIN devices d ON d.id = al.created_by ${PERSON}
      WHERE al.story_id IS NOT NULL
        AND ${win("al.created_at")}
        AND ${NOT_MUTED}
      GROUP BY ${WHO}`).bind(fromSql, toSql),

    // 7. Vouch/confirmation events (1 pt each, capped per person per day).
    db.prepare(`WITH ${VERIFIED_NAMES}
      SELECT ${WHO} AS who, ${SHOWN} AS name, substr(ve.created_at, 1, 10) AS day, COUNT(*) AS n
      FROM vouch_events ve JOIN devices d ON d.id = ve.device_id ${PERSON}
      WHERE ${win("ve.created_at")}
        AND ${NOT_MUTED}
      GROUP BY ${WHO}, substr(ve.created_at, 1, 10)`).bind(fromSql, toSql),

    // 8. Uploads in window with their current date_from (for age bonus).
    db.prepare(`WITH ${VERIFIED_NAMES}
      SELECT ${WHO} AS who, ${SHOWN_ROW} AS name, substr(p.uploaded_at, 1, 10) AS day, p.date_from
      FROM photos p JOIN devices d ON d.id = p.uploaded_by ${PERSON}
      WHERE p.deleted_at IS NULL
        AND ${win("p.uploaded_at")}
        AND ${NOT_MUTED}
      ORDER BY p.uploaded_at ASC`).bind(fromSql, toSql),

    // 9. First photo linked to a previously photo-less person (+100 pts to tagger/pinner).
    //    Finds each live person's earliest non-reverted 'people' or 'point' edit that added them.
    db.prepare(`WITH ${VERIFIED_NAMES},
      first_tag AS (
        SELECT CAST(j.value AS INTEGER) AS person_id, MIN(e.id) AS first_edit_id
        FROM edits e, json_each(CASE WHEN e.entity = 'photo' AND e.field = 'people' THEN e.new_value ELSE '[]' END) j
        WHERE e.status != 'reverted'
        GROUP BY CAST(j.value AS INTEGER)
      )
      SELECT ${WHO} AS who, ${SHOWN} AS name, COUNT(*) * ${POINTS.firstPhoto} AS pts, COUNT(*) AS n
      FROM first_tag ft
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
  for (const r of faceRows.results) add(r.who, r.name, Number(r.pts) || 0, "faces", Number(r.n) || 0);
  for (const r of pointRows.results) add(r.who, r.name, Number(r.pts) || 0, "faces", Number(r.n) || 0);
  for (const r of answerRows.results) add(r.who, r.name, Number(r.pts) || 0, "answers", Number(r.n) || 0);
  for (const r of storyRows.results) add(r.who, r.name, Number(r.pts) || 0, "stories", Number(r.n) || 0);
  for (const r of albumRows.results) add(r.who, r.name, Number(r.pts) || 0, "albums", Number(r.n) || 0);
  for (const r of firstPhotoRows.results) add(r.who, r.name, Number(r.pts) || 0, "first_photos", Number(r.n) || 0);

  // Apply daily cap on vouch/confirmations (50/day).
  for (const r of vouchRows.results) {
    const capped = Math.min(POINTS.confirmCapPerDay, Number(r.n) || 0);
    add(r.who, r.name, capped * POINTS.confirm, "confirms", capped);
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

  // Find earliest activity across edits/photos if nothing is frozen yet.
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

    // Previous week's streak lengths for continuity.
    const prevRows = await db.prepare("SELECT who, streak_len FROM leaderboard_weeks WHERE week_start = ?").bind(prevW).all();
    const prevStreak = new Map(prevRows.results.map((r) => [r.who, Number(r.streak_len) || 0]));

    const weekMap = await computeWindowPoints(env, fromSql, toSql, refYear);
    const stmts = [];
    for (const rec of weekMap.values()) {
      if (rec.points <= 0) continue;
      const { streakLen, streakBonus } = computeWeekStreak(rec.points, prevStreak.get(rec.who) || 0);
      stmts.push(db.prepare(
        `INSERT OR IGNORE INTO leaderboard_weeks (week_start, who, name, points, streak_len, streak_bonus)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(w, rec.who, rec.name, rec.points, streakLen, streakBonus));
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
 * Returns unified points leaderboard with streak badges, plus legacy faces/details/uploads bars.
 */
export async function leaderboard(env, range = "all") {
  const mode = range === "week" ? "week" : "all";
  const cacheKey = `leaderboard:${mode}`;
  const value = await cachedJson(env, cacheKey, BOARD_CACHE_MS, async () => {
    const now = new Date();
    const currentW = weekStart(now);
    const graceW = addWeeks(currentW, -1);
    const nextW = addWeeks(currentW, 1);
    const refYear = now.getUTCFullYear();

    // Ensure weeks <= W-2 are frozen (fast no-op when already caught up).
    await freezeClosedWeeks(env, now);

    const [liveCurrent, liveGrace, frozenRows] = await Promise.all([
      computeWindowPoints(env, `${currentW} 00:00:00`, `${nextW} 00:00:00`, refYear),
      computeWindowPoints(env, `${graceW} 00:00:00`, `${currentW} 00:00:00`, refYear),
      env.DB.prepare("SELECT week_start, who, name, points, streak_len, streak_bonus FROM leaderboard_weeks ORDER BY week_start ASC").all(),
    ]);

    // Compute latest frozen streak length (from W-2) per person.
    const latestFrozenW = addWeeks(currentW, -2);
    const frozenTotals = new Map();
    const frozenStreakAtW2 = new Map();
    const names = new Map();
    for (const r of frozenRows.results) {
      names.set(r.who, r.name);
      frozenTotals.set(r.who, (frozenTotals.get(r.who) || 0) + Number(r.points) + Number(r.streak_bonus));
      if (r.week_start === latestFrozenW) {
        frozenStreakAtW2.set(r.who, Number(r.streak_len) || 0);
      }
    }

    // All distinct people across frozen + grace + current.
    const allKeys = new Set([...frozenTotals.keys(), ...liveGrace.keys(), ...liveCurrent.keys()]);
    const scores = [];
    for (const who of allKeys) {
      const c = liveCurrent.get(who);
      const g = liveGrace.get(who);
      const name = c?.name || g?.name || names.get(who) || "";
      if (!name) continue;

      const sW2 = frozenStreakAtW2.get(who) || 0;
      const gInfo = computeWeekStreak(g?.points || 0, sW2);
      const cInfo = computeWeekStreak(c?.points || 0, gInfo.streakLen);

      const weekPts = (c?.points || 0);
      const totalPts = (frozenTotals.get(who) || 0)
        + (g?.points || 0) + gInfo.streakBonus
        + (c?.points || 0) + cInfo.streakBonus;

      const displayPts = mode === "week" ? weekPts : totalPts;
      // Active streak: if current week qualifies, show cInfo; otherwise keep grace week's streak alive until week ends.
      const streakLen = cInfo.qualifies ? cInfo.streakLen : gInfo.streakLen;
      const nextBonus = streakBonusFor(streakLen + 1);

      if (displayPts <= 0 && mode === "week") continue;
      if (displayPts <= 0 && mode === "all") continue;

      scores.push({
        name,
        points: displayPts,
        week_points: weekPts,
        streak_len: streakLen,
        streak_bonus: cInfo.qualifies ? cInfo.streakBonus : 0,
        next_streak_bonus: nextBonus,
        qualifies_this_week: cInfo.qualifies,
      });
    }
    scores.sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));

    // Legacy breakdown lists (all-time or this week) for Faces / Details / Uploads tabs.
    const sumField = (field) => {
      const m = new Map();
      const addRec = (r) => {
        if (!r || !r[field]) return;
        const cur = m.get(r.who) || { name: r.name, n: 0 };
        cur.n += r[field];
        m.set(r.who, cur);
      };
      if (mode === "week") {
        for (const r of liveCurrent.values()) addRec(r);
      } else {
        for (const r of liveGrace.values()) addRec(r);
        for (const r of liveCurrent.values()) addRec(r);
      }
      return [...m.values()].sort((a, b) => b.n - a.n).slice(0, 10);
    };

    return JSON.stringify({
      range: mode,
      week_start: currentW,
      grace_week_start: graceW,
      streak_threshold: POINTS.streakThreshold,
      scores: scores.slice(0, 25),
      faces: sumField("faces"),
      details: sumField("details"),
      uploads: sumField("uploads"),
      rules: POINTS,
    });
  });
  return rawJson(value);
}
