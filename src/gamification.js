// Gamification: points per person, weekly streaks, bounty albums (2x) and "Looks right" (vouching).
//
// WHO a point belongs to: a person is a "Treat as one person" sync group ('g:<sync_id>'), or a browser in no group on
// its own ('d:<device_id>'). Typed names never decide who is who; a name is only what the board shows (the group's
// chosen name, else its most recently seen member's name, else the browser's own). Browsers without a name are left
// off the board until they have one.
//
// WHAT scores is an outcome, once per person (see POINTS in public/js/lib/scoring.js):
//   - a detail (date, place, city, state, country, coordinates, caption, tags) filled in: 6 where it was empty, 1 where it
//     was changed; once per photo, detail and person; clearing a detail or removing a tag scores nothing;
//   - a face named by hand (10) or a suggestion confirmed / a face dismissed (1, shared daily cap); once per face and person;
//   - a pin for someone the face finder missed (10), once per photo, person pinned and person pinning (moving it doesn't score);
//   - an answer to someone else's question (20), a published story or album note (20), a "Looks right" (1, capped);
//   - an old photo uploaded (+10 a decade, once dated) and the first photo of someone who had none (+100).
// Provisional (untrusted) edits score at once; an edit the admin rejects (reverted) loses its points, also in a past
// week (the weekly freeze re-checks the last RECHECK_WEEKS weeks).
//
// WHEN: weeks start Monday 08:00 UTC (lib/scoring.js). The hourly cron freezes weeks two or more back into
// leaderboard_weeks (freezeWeeks: a one-row read when nothing is due, so in practice it works once a week, Monday
// 08:17 UTC). Reading the board only computes last week and this week live, in one D1 batch with the frozen totals.
//
// COST: the board is one cached answer (BOARD_KEY) for BOARD_CACHE_MS. Saves don't clear it (the browser shows its
// own new points at once, provisional.js); only mute, bounty, the upload cap, sync groups and the freeze do.
import { HttpError, json, body, cachedJson, forgetCachedJson, parseJson } from "./util.js";
import { isTrusted, requireAdmin } from "./auth.js";
import {
  POINTS,
  weekStart,
  addWeeks,
  weekStartSql,
  weekOfSql,
  ageBonus,
  computeWeekStreak,
  streakBonusFor,
  applyUploadBonusCap,
} from "../public/js/lib/scoring.js";

export const BOARD_KEY = "leaderboard"; // the same key src/sync.js forgets when groups change
const BOARD_CACHE_MS = 5 * 60_000;
const boardCacheMs = (env) => {
  const s = Number(env?.BOARD_CACHE_SECONDS);
  return env?.BOARD_CACHE_SECONDS !== undefined && env?.BOARD_CACHE_SECONDS !== "" && Number.isFinite(s) && s >= 0 && s <= 3600 ? s * 1000 : BOARD_CACHE_MS;
};
const FROZEN_KEY = "leaderboard_frozen_through"; // settings: the Monday of the newest frozen week
const RECHECK_WEEKS = 8; // frozen weeks recomputed at each freeze, so a late rejection still takes points back
const CATCH_UP_WEEKS = 26; // new weeks frozen per cron run (a site's history is caught up over a few hours)

/** Statement that drops the cached board (put it in the batch of a change that moves scores for everyone). */
export const forgetLeaderboard = (db) => forgetCachedJson(db, BOARD_KEY);

// ---------- SQL pieces ----------

/** Who an edit (alias `e`, with `m` = its device_sync_members row) belongs to. */
const whoOf = (dev, m) => `COALESCE('g:' || ${m}.sync_id, 'd:' || ${dev})`;
const WHO_E = whoOf("e.device_id", "m");
const MEMBER = (dev, m = "m") => `LEFT JOIN device_sync_members ${m} ON ${m}.device_id = ${dev}`;
/** Bounty multiplier (default 2) when the photo is in a bounty album, else 1. */
const mult = (photoId, bMult = POINTS.bountyMultiplier) => `(CASE WHEN EXISTS (SELECT 1 FROM album_photos ap JOIN albums a ON a.id = ap.album_id AND a.deleted_at IS NULL
  WHERE ap.photo_id = ${photoId} AND a.is_bounty = 1) THEN ${bMult} ELSE 1 END)`;
/** Per-person reset_at filter: ignore activity before reset_at for a person whose score was reset. */
const PC_JOIN = (whoExpr) => `LEFT JOIN points_controls pc ON pc.who = ${whoExpr}`;
const AFTER_RESET = (tsCol) => `(pc.reset_at IS NULL OR ${tsCol} >= pc.reset_at)`;
/** A stored JSON value that holds something: a non-blank string, a non-empty list, a number or an object (an old row
 * that isn't JSON counts when it isn't blank, so one odd row can never break the board). */
const filled = (v) => `(CASE WHEN ${v} IS NULL THEN 0 WHEN NOT json_valid(${v}) THEN trim(${v}) != '' ELSE (CASE json_type(${v})
  WHEN 'null' THEN 0 WHEN 'array' THEN json_array_length(${v}) > 0 WHEN 'text' THEN trim(json_extract(${v}, '$')) != '' ELSE 1 END) END)`;
/** A stored list, or [] for anything else. */
const list = (v) => `(CASE WHEN json_valid(${v}) AND json_type(${v}) = 'array' THEN ${v} ELSE '[]' END)`;
const within = (col) => `${col} >= ? AND ${col} < ?`;

const DETAIL_FIELDS = ["caption", "date_text", "place", "city", "state", "country", "geo", "tags"];
/** A detail edit that adds something: a filled value, and for tags at least one more tag than before. */
const detailAdds = (a) => `${filled(`${a}.new_value`)}
  AND (${a}.field != 'tags' OR json_array_length(${list(`${a}.new_value`)}) > json_array_length(${list(`${a}.old_value`)}))`;
/** A face edit that names or dismisses it. */
const faceSettles = (a) => `json_extract(${a}.new_value, '$.s') IN ('named', 'rejected')`;
/** Confirming the face's suggestion (or dismissing it), as against naming it by hand. */
const OLD = "(CASE WHEN json_valid(e.old_value) THEN e.old_value END)"; // a face's first edit may have no old value
const CONFIRMS = `(json_extract(e.new_value, '$.s') = 'rejected'
  OR (json_extract(${OLD}, '$.s') = 'suggested' AND json_extract(${OLD}, '$.p') = json_extract(e.new_value, '$.p')))`;
/** No earlier, not-rejected edit of the same thing by the same person that already did the same (`does`): once per outcome. */
const first = (does) => `NOT EXISTS (SELECT 1 FROM edits e2 ${MEMBER("e2.device_id", "m2")}
  WHERE e2.entity = e.entity AND e2.entity_id = e.entity_id AND e2.field = e.field AND e2.id < e.id
    AND e2.status != 'reverted' AND ${does("e2")} AND ${whoOf("e2.device_id", "m2")} = ${WHO_E})`;

/**
 * The statements that score a time window [from, to), every row tagged with its week (`wk`). One D1 batch; see
 * scoreRows for how the rows add up. `from`/`to` are SQL times ("2026-12-14 08:00:00").
 */
function scoreStatements(db, from, to, bMult = POINTS.bountyMultiplier) {
  const wk = (col) => weekOfSql(col);
  return [
    // details
    db.prepare(`SELECT ${WHO_E} AS who, ${wk("e.created_at")} AS wk, COUNT(*) AS n,
        SUM(CAST(ROUND((CASE WHEN ${filled("e.old_value")} THEN ${POINTS.correct} ELSE ${POINTS.detail} END) * ${mult("e.entity_id", bMult)}) AS INTEGER)) AS pts
      FROM edits e ${MEMBER("e.device_id")} ${PC_JOIN(WHO_E)}
      WHERE e.entity = 'photo' AND e.field IN (${DETAIL_FIELDS.map((f) => `'${f}'`).join(", ")}) AND e.status != 'reverted'
        AND ${within("e.created_at")} AND ${AFTER_RESET("e.created_at")} AND ${detailAdds("e")}
        AND NOT EXISTS (SELECT 1 FROM photos p WHERE p.id = e.entity_id AND p.uploaded_by = e.device_id AND e.created_at <= datetime(p.uploaded_at, '+2 minutes'))
        AND ${first(detailAdds)}
      GROUP BY 1, 2`).bind(from, to),
    // faces: named by hand (pts, n) and confirmed or dismissed (by day, for the cap)
    db.prepare(`SELECT ${WHO_E} AS who, ${wk("e.created_at")} AS wk, substr(e.created_at, 1, 10) AS day,
        SUM(CASE WHEN ${CONFIRMS} THEN 0 ELSE CAST(ROUND(${POINTS.name} * ${mult("(SELECT f.photo_id FROM faces f WHERE f.id = e.entity_id)", bMult)}) AS INTEGER) END) AS pts,
        SUM(CASE WHEN ${CONFIRMS} THEN 0 ELSE 1 END) AS named,
        SUM(CASE WHEN ${CONFIRMS} THEN 1 ELSE 0 END) AS confirms,
        SUM(CASE WHEN ${CONFIRMS} AND json_extract(e.new_value, '$.s') = 'named' THEN 1 ELSE 0 END) AS confirmed_names
      FROM edits e ${MEMBER("e.device_id")} ${PC_JOIN(WHO_E)}
      WHERE e.entity = 'face' AND e.status != 'reverted' AND ${within("e.created_at")} AND ${AFTER_RESET("e.created_at")} AND ${faceSettles("e")} AND ${first(faceSettles)}
      GROUP BY 1, 2, 3`).bind(from, to),
    // pins (photo_points rows are one per photo and person pinned)
    db.prepare(`SELECT ${WHO_E} AS who, ${wk("e.created_at")} AS wk, COUNT(*) AS n,
        SUM(CAST(ROUND(${POINTS.name} * ${mult("(SELECT pp.photo_id FROM photo_points pp WHERE pp.id = e.entity_id)", bMult)}) AS INTEGER)) AS pts
      FROM edits e ${MEMBER("e.device_id")} ${PC_JOIN(WHO_E)}
      WHERE e.entity = 'point' AND e.status != 'reverted' AND ${within("e.created_at")} AND ${AFTER_RESET("e.created_at")} AND ${filled("e.new_value")}
        AND ${first((a) => filled(`${a}.new_value`))}
      GROUP BY 1, 2`).bind(from, to),
    // answers to someone else's question (answers before answered_device existed: the latest browser with that name)
    db.prepare(`SELECT ans.who AS who, ans.wk AS wk, COUNT(*) AS n, SUM(ans.pts) AS pts FROM (
        SELECT ${whoOf("x.dev", "m")} AS who, ${wk("x.answered_at")} AS wk, CAST(ROUND(${POINTS.answer} * ${mult("x.photo_id", bMult)}) AS INTEGER) AS pts,
          x.answered_at,
          CASE WHEN x.device_id IS NULL THEN NULL ELSE ${whoOf("x.device_id", "ma")} END AS asker
        FROM (SELECT q.photo_id, q.device_id, q.answered_at, COALESCE(q.answered_device, (SELECT d2.id FROM devices d2
            WHERE trim(COALESCE(d2.name, '')) != '' AND lower(trim(d2.name)) = lower(trim(q.answered_by)) ORDER BY d2.last_seen DESC LIMIT 1)) AS dev
          FROM photo_questions q WHERE q.state = 'answered' AND ${within("q.answered_at")}) x
        ${MEMBER("x.dev")} ${MEMBER("x.device_id", "ma")}
        WHERE x.dev IS NOT NULL) ans ${PC_JOIN("ans.who")}
      WHERE (ans.asker IS NULL OR ans.asker != ans.who) AND ${AFTER_RESET("ans.answered_at")}
      GROUP BY 1, 2`).bind(from, to),
    // published stories and album notes, to their author, in the week first published
    db.prepare(`SELECT ${whoOf("st.created_by", "m")} AS who, ${wk("st.published_at")} AS wk, COUNT(*) AS n
      FROM stories st ${MEMBER("st.created_by")} ${PC_JOIN(whoOf("st.created_by", "m"))}
      WHERE st.draft = 0 AND st.deleted_at IS NULL AND st.hidden = 0 AND ${within("st.published_at")} AND ${AFTER_RESET("st.published_at")}
      GROUP BY 1, 2`).bind(from, to),
    // "Looks right" (by day, for the cap)
    db.prepare(`SELECT ${whoOf("ve.device_id", "m")} AS who, ${wk("ve.created_at")} AS wk, substr(ve.created_at, 1, 10) AS day, COUNT(*) AS n
      FROM vouch_events ve ${MEMBER("ve.device_id")} ${PC_JOIN(whoOf("ve.device_id", "m"))}
      WHERE ${within("ve.created_at")} AND ${AFTER_RESET("ve.created_at")}
      GROUP BY 1, 2, 3`).bind(from, to),
    // uploads, with their date for the age bonus (one row each: the daily cap needs the order)
    db.prepare(`SELECT ${whoOf("p.uploaded_by", "m")} AS who, ${wk("p.uploaded_at")} AS wk, substr(p.uploaded_at, 1, 10) AS day, p.date_from
      FROM photos p ${MEMBER("p.uploaded_by")} ${PC_JOIN(whoOf("p.uploaded_by", "m"))}
      WHERE p.deleted_at IS NULL AND p.uploaded_by IS NOT NULL AND ${within("p.uploaded_at")} AND ${AFTER_RESET("p.uploaded_at")}
      ORDER BY p.uploaded_at`).bind(from, to),
    // the first photo of a (visible) person who had none: the earliest edit adding them, if it is in the window and
    // they aren't in first_tags (the frozen weeks' firsts)
    db.prepare(`WITH added AS (
        SELECT e.id, e.device_id, e.created_at, CAST(j.value AS INTEGER) AS pid
        FROM edits e JOIN photos ph ON ph.id = e.entity_id AND ph.deleted_at IS NULL, json_each(${list("e.new_value")}) j
        WHERE e.entity = 'photo' AND e.field = 'people' AND e.status != 'reverted' AND ${within("e.created_at")}
          AND NOT EXISTS (SELECT 1 FROM json_each(${list("e.old_value")}) o WHERE o.value = j.value))
      SELECT ${whoOf("a.device_id", "m")} AS who, ${wk("a.created_at")} AS wk, a.pid, a.id AS edit_id
      FROM added a ${MEMBER("a.device_id")} ${PC_JOIN(whoOf("a.device_id", "m"))} JOIN people pe ON pe.id = a.pid AND pe.hidden = 0
      WHERE a.id = (SELECT MIN(b.id) FROM added b WHERE b.pid = a.pid)
        AND ${AFTER_RESET("a.created_at")}
        AND NOT EXISTS (SELECT 1 FROM first_tags ft WHERE ft.person_id = a.pid)`).bind(from, to),
  ];
}
const SCORE_STATEMENTS = 8; // how many statements scoreStatements returns (a batch may have more after them)

const blank = () => ({ points: 0, faces: 0, details: 0, uploads: 0, stories: 0 });

/**
 * Add up the rows of scoreStatements: Map<week, Map<who, { points, faces, details, uploads, stories }>>, plus the
 * first-photo rows (for first_tags). `cap`: the daily upload age-bonus cap (0 = none).
 */
function scoreRows(results, knobs, refYear, controls = new Map()) {
  const cap = typeof knobs === "number" ? knobs : (knobs?.cap ?? 0);
  const agePerDecade = typeof knobs === "number" ? POINTS.agePerDecade : (knobs?.agePerDecade ?? POINTS.agePerDecade);
  const [details, faces, pins, answers, stories, vouches, uploads, firsts] = results.map((r) => r.results);
  const weeks = new Map();
  const rec = (wk, who) => {
    if (!weeks.has(wk)) weeks.set(wk, new Map());
    const w = weeks.get(wk);
    if (!w.has(who)) w.set(who, blank());
    return w.get(who);
  };
  const n = (v) => Number(v) || 0;
  for (const r of details) { const x = rec(r.wk, r.who); x.points += n(r.pts); x.details += n(r.n); }
  for (const r of pins) { const x = rec(r.wk, r.who); x.points += n(r.pts); x.faces += n(r.n); }
  for (const r of answers) rec(r.wk, r.who).points += n(r.pts);
  for (const r of stories) { const x = rec(r.wk, r.who); x.points += n(r.n) * POINTS.story; x.stories += n(r.n); }
  for (const r of firsts) rec(r.wk, r.who).points += POINTS.firstPhoto;
  // Confirmations: face suggestions confirmed or dismissed plus "Looks right", at most confirmCapPerDay a day each person.
  const perDay = new Map();
  const confirm = (r, count) => {
    const k = `${r.day}|${r.who}`;
    const c = perDay.get(k) || { wk: r.wk, who: r.who, n: 0 };
    c.n += n(count);
    perDay.set(k, c);
  };
  for (const r of faces) {
    const x = rec(r.wk, r.who);
    x.points += n(r.pts);
    x.faces += n(r.named) + n(r.confirmed_names);
    if (n(r.confirms)) confirm(r, r.confirms);
  }
  for (const r of vouches) confirm(r, r.n);
  for (const c of perDay.values()) rec(c.wk, c.who).points += Math.min(POINTS.confirmCapPerDay, c.n) * POINTS.confirm;
  // Uploads, and the age bonus under the optional daily cap (skipped when admin excluded uploads for this person).
  const items = [];
  for (const r of uploads) {
    rec(r.wk, r.who).uploads += 1;
    if (controls.get(r.who)?.exclude_uploads) continue;
    const bonus = ageBonus(r.date_from, refYear, agePerDecade);
    if (bonus > 0) items.push({ day: r.day, who: `${r.wk}|${r.who}`, bonus });
  }
  for (const [key, bonus] of applyUploadBonusCap(items, cap)) {
    const [wk, who] = key.split("|");
    rec(wk, who).points += bonus;
  }
  return { weeks, firsts };
}

const KNOB_KEYS = ["upload_points_cap_per_day", "points_age_per_decade", "points_streak_threshold", "points_bounty_mult"];
const knobsStatement = (db) => db.prepare(`SELECT key, value FROM settings WHERE key IN (${KNOB_KEYS.map(() => "?").join(", ")})`).bind(...KNOB_KEYS);
const controlsStatement = (db) => db.prepare("SELECT who, reset_at, base_points, exclude_uploads FROM points_controls");
export function knobsOf(rows = []) {
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const int = (k, def, min, max) => {
    const v = Number(m[k]);
    return m[k] !== undefined && m[k] !== "" && Number.isFinite(v) && v >= min && v <= max ? Math.floor(v) : def;
  };
  const bMult = ["1.5", "2", "3"].includes(String(m.points_bounty_mult)) ? Number(m.points_bounty_mult) : POINTS.bountyMultiplier;
  return {
    cap: int("upload_points_cap_per_day", 0, 0, 1000000),
    agePerDecade: int("points_age_per_decade", POINTS.agePerDecade, 0, 100),
    streakThreshold: int("points_streak_threshold", POINTS.streakThreshold, 10, 10000),
    bountyMult: bMult,
  };
}
const controlsMap = (rows = []) => new Map(rows.map((r) => [r.who, { reset_at: r.reset_at || null, base_points: Number(r.base_points) || 0, exclude_uploads: !!r.exclude_uploads }]));

// ---------- the weekly freeze (cron) ----------

/**
 * Freeze closed weeks (two or more back) into leaderboard_weeks, re-checking the last RECHECK_WEEKS frozen ones.
 * Runs from the hourly cron; when nothing is due it is one settings read. Never called while answering a browser.
 * Returns the number of weeks written.
 */
export async function freezeWeeks(env, now = new Date()) {
  const db = env.DB;
  const latest = addWeeks(weekStart(now), -2);
  const through = (await db.prepare("SELECT value FROM settings WHERE key = ?").bind(FROZEN_KEY).first())?.value || null;
  if (through && through >= latest) return 0;

  let from, upTo;
  if (through) {
    from = addWeeks(through, -(RECHECK_WEEKS - 1));
    upTo = addWeeks(through, CATCH_UP_WEEKS);
  } else {
    const row = await db.prepare("SELECT MIN(ts) AS ts FROM (SELECT MIN(created_at) AS ts FROM edits UNION ALL SELECT MIN(uploaded_at) FROM photos)").first();
    if (!row?.ts) return 0;
    from = weekStart(row.ts);
    upTo = addWeeks(from, CATCH_UP_WEEKS - 1);
  }
  const to = upTo < latest ? upTo : latest;
  if (from > to) return 0;

  const fromSql = weekStartSql(from), toSql = weekStartSql(addWeeks(to, 1));
  const knobs = knobsOf((await knobsStatement(db).all()).results);
  // Firsts found in these weeks are found again below: take them out of first_tags before scoring.
  await db.prepare("DELETE FROM first_tags WHERE edit_id IN (SELECT id FROM edits WHERE created_at >= ? AND created_at < ?)").bind(fromSql, toSql).run();
  const res = await db.batch([
    ...scoreStatements(db, fromSql, toSql, knobs.bountyMult),
    controlsStatement(db),
    db.prepare("SELECT who, streak_len FROM leaderboard_weeks WHERE week_start = ?").bind(addWeeks(from, -1)),
  ]);
  const controls = controlsMap(res[SCORE_STATEMENTS].results);
  const { weeks, firsts } = scoreRows(res.slice(0, SCORE_STATEMENTS), knobs, now.getUTCFullYear(), controls);
  let streaks = new Map(res[SCORE_STATEMENTS + 1].results.map((r) => [r.who, Number(r.streak_len) || 0]));

  const rows = [];
  let count = 0;
  for (let w = from; w <= to; w = addWeeks(w, 1), count++) {
    const next = new Map();
    for (const [who, x] of weeks.get(w) || []) {
      const { streakLen, streakBonus } = computeWeekStreak(x.points, streaks.get(who) || 0, knobs.streakThreshold);
      if (streakLen) next.set(who, streakLen);
      if (x.points > 0 || x.faces || x.details || x.uploads || x.stories) rows.push({ w, who, ...x, streakLen, streakBonus });
    }
    streaks = next;
  }
  await db.batch([
    db.prepare("DELETE FROM leaderboard_weeks WHERE week_start >= ? AND week_start <= ?").bind(from, to),
    // One statement for all the rows (D1 allows 100 bound values a statement): they go in as one JSON list.
    db.prepare(`INSERT INTO leaderboard_weeks (week_start, who, name, points, streak_len, streak_bonus, faces, details, uploads, stories)
      SELECT json_extract(value, '$.w'), json_extract(value, '$.who'), '', json_extract(value, '$.points'), json_extract(value, '$.streakLen'),
        json_extract(value, '$.streakBonus'), json_extract(value, '$.faces'), json_extract(value, '$.details'), json_extract(value, '$.uploads'),
        json_extract(value, '$.stories')
      FROM json_each(?)`).bind(JSON.stringify(rows)),
    db.prepare("INSERT OR IGNORE INTO first_tags (person_id, edit_id) SELECT json_extract(value, '$.pid'), json_extract(value, '$.edit_id') FROM json_each(?)")
      .bind(JSON.stringify(firsts.map((f) => ({ pid: f.pid, edit_id: f.edit_id })))),
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(FROZEN_KEY, to),
    forgetLeaderboard(db),
  ]);
  return count;
}

// ---------- the board ----------

/** Names to show: a group's chosen name, else its most recently seen named member; a lone browser's own name. */
const namesStatement = (db) => db.prepare(`
  SELECT 'd:' || d.id AS who, d.name AS name FROM devices d
  WHERE trim(COALESCE(d.name, '')) != '' AND NOT EXISTS (SELECT 1 FROM device_sync_members m WHERE m.device_id = d.id)
  UNION ALL
  SELECT 'g:' || s.id, COALESCE(NULLIF(trim(s.name), ''), (SELECT x.name FROM devices x JOIN device_sync_members xm ON xm.device_id = x.id
    WHERE xm.sync_id = s.id AND trim(COALESCE(x.name, '')) != '' ORDER BY x.last_seen DESC LIMIT 1))
  FROM device_syncs s`);
/** People whose points are muted by the admin (a muted browser mutes its whole group). */
const mutedStatement = (db) => db.prepare(`SELECT DISTINCT ${whoOf("d.id", "m")} AS who FROM devices d ${MEMBER("d.id")} WHERE d.points_muted = 1`);
const COUNTS = ["faces", "details", "uploads", "stories"];

/** Compute the board for everyone, both ranges (what is cached). */
async function computeBoard(env, now = new Date()) {
  const db = env.DB;
  const thisW = weekStart(now), lastW = addWeeks(thisW, -1), frozenW = addWeeks(thisW, -2);
  const knobs = knobsOf((await knobsStatement(db).all()).results);
  const res = await db.batch([
    ...scoreStatements(db, weekStartSql(lastW), weekStartSql(addWeeks(thisW, 1)), knobs.bountyMult),
    controlsStatement(db),
    db.prepare("SELECT who, week_start, points, streak_bonus, streak_len, faces, details, uploads, stories FROM leaderboard_weeks"),
    namesStatement(db),
    mutedStatement(db),
  ]);
  const at = SCORE_STATEMENTS;
  const controls = controlsMap(res[at].results);
  const { weeks } = scoreRows(res.slice(0, at), knobs, now.getUTCFullYear(), controls);
  // Aggregate frozen weeks in JS, skipping weeks before a person's reset_at (zero rewrites on reset or clear).
  const frozen = new Map();
  for (const r of res[at + 1].results) {
    const pc = controls.get(r.who);
    if (pc?.reset_at && r.week_start < weekStart(pc.reset_at)) continue;
    const f = frozen.get(r.who) || { total: 0, faces: 0, details: 0, uploads: 0, stories: 0, streak: 0 };
    f.total += (Number(r.points) || 0) + (Number(r.streak_bonus) || 0);
    f.faces += Number(r.faces) || 0;
    f.details += Number(r.details) || 0;
    f.uploads += Number(r.uploads) || 0;
    f.stories += Number(r.stories) || 0;
    if (r.week_start === frozenW) f.streak = Math.max(f.streak, Number(r.streak_len) || 0);
    frozen.set(r.who, f);
  }
  const names = new Map(res[at + 2].results.filter((r) => r.name).map((r) => [r.who, r.name]));
  const muted = new Set(res[at + 3].results.map((r) => r.who));
  const cur = weeks.get(thisW) || new Map(), last = weeks.get(lastW) || new Map();

  const allWho = new Set([...frozen.keys(), ...cur.keys(), ...last.keys(), ...[...controls.entries()].filter(([, pc]) => pc.reset_at && pc.base_points > 0).map(([w]) => w)]);
  const rows = [];
  for (const who of allWho) {
    const name = names.get(who);
    if (!name || muted.has(who)) continue;
    const pc = controls.get(who);
    const f = frozen.get(who), c = cur.get(who) || blank(), l = last.get(who) || blank();
    const resetW = pc?.reset_at ? weekStart(pc.reset_at) : null;
    const base = pc?.reset_at ? pc.base_points : 0;
    const weekBase = resetW === thisW ? base : 0;
    const lPts = resetW && resetW > lastW ? 0 : l.points;
    const lInfo = computeWeekStreak(lPts, resetW && resetW > frozenW ? 0 : (Number(f?.streak) || 0), knobs.streakThreshold);
    const weekPts = c.points + weekBase;
    const cInfo = computeWeekStreak(weekPts, lInfo.streakLen, knobs.streakThreshold);
    const all = base + (Number(f?.total) || 0) + lPts + lInfo.streakBonus + c.points + cInfo.streakBonus;
    const streakLen = cInfo.qualifies ? cInfo.streakLen : lInfo.streakLen;
    rows.push({
      who, name, week: weekPts, all,
      streak_len: streakLen, streak_bonus: cInfo.streakBonus, next_streak_bonus: streakBonusFor(streakLen + 1), qualifies_this_week: cInfo.qualifies,
      counts: {
        week: Object.fromEntries(COUNTS.map((k) => [k, c[k]])),
        all: Object.fromEntries(COUNTS.map((k) => [k, (Number(f?.[k]) || 0) + (resetW && resetW > lastW ? 0 : l[k]) + c[k]])),
      },
    });
  }
  return { computed_at: now.getTime(), week_start: thisW, grace_week_start: lastW, knobs, rows, muted: [...muted] };
}

/** One caller's view of the cached board: top 25 for the range, the breakdowns, `you` marked, and `me` (even if not in the top 25). */
export function shapeBoard(board, range, myWho) {
  const mode = range === "week" ? "week" : "all";
  const pointsOf = (r) => (mode === "week" ? r.week : r.all);
  const ranked = board.rows.filter((r) => pointsOf(r) > 0).sort((a, b) => pointsOf(b) - pointsOf(a) || a.name.localeCompare(b.name));
  const score = (r) => ({
    name: r.name, points: pointsOf(r), week_points: r.week, all_points: r.all, streak_len: r.streak_len, streak_bonus: r.streak_bonus,
    next_streak_bonus: r.next_streak_bonus, qualifies_this_week: r.qualifies_this_week, ...(r.who === myWho ? { you: true } : {}),
  });
  const top = (k) => board.rows.map((r) => ({ r, n: r.counts[mode][k] })).filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || a.r.name.localeCompare(b.r.name)).slice(0, 10)
    .map(({ r, n }) => ({ name: r.name, n, ...(r.who === myWho ? { you: true } : {}) }));
  const mine = board.rows.find((r) => r.who === myWho);
  const k = board.knobs || {};
  const rules = {
    ...POINTS,
    agePerDecade: k.agePerDecade ?? POINTS.agePerDecade,
    bountyMultiplier: k.bountyMult ?? POINTS.bountyMultiplier,
    streakThreshold: k.streakThreshold ?? POINTS.streakThreshold,
    uploadCapPerDay: k.cap ?? 0,
  };
  return {
    range: mode, computed_at: board.computed_at, week_start: board.week_start, grace_week_start: board.grace_week_start,
    streak_threshold: rules.streakThreshold, rules,
    scores: ranked.slice(0, 25).map(score),
    ...Object.fromEntries(COUNTS.map((c) => [c, top(c)])),
    me: board.muted.includes(myWho) ? { muted: true } : mine ? score(mine) : null,
  };
}

/**
 * POST /api/admin/devices/:id/points { points_muted?, exclude_uploads?, reset?: { base_points }, clear_reset?: true }
 * Admin per-person points knobs (applies to the whole sync group if paired).
 */
export async function updateDevicePoints(request, env, device, id) {
  requireAdmin(device);
  const db = env.DB;
  const target = await db.prepare("SELECT id FROM devices WHERE id = ?").bind(id).first();
  if (!target) throw new HttpError(404, "No such device");
  const b = await body(request);
  const mem = await db.prepare("SELECT sync_id FROM device_sync_members WHERE device_id = ?").bind(id).first();
  const who = mem?.sync_id ? `g:${mem.sync_id}` : `d:${id}`;
  const stmts = [];

  if (b.points_muted !== undefined) {
    const val = b.points_muted ? 1 : 0;
    if (mem?.sync_id) {
      stmts.push(db.prepare("UPDATE devices SET points_muted = ? WHERE id IN (SELECT device_id FROM device_sync_members WHERE sync_id = ?)").bind(val, mem.sync_id));
    } else {
      stmts.push(db.prepare("UPDATE devices SET points_muted = ? WHERE id = ?").bind(val, id));
    }
  }

  const existing = await db.prepare("SELECT reset_at, base_points, exclude_uploads FROM points_controls WHERE who = ?").bind(who).first();
  let reset_at = existing?.reset_at ?? null;
  let base_points = Number(existing?.base_points) || 0;
  let exclude_uploads = existing?.exclude_uploads ? 1 : 0;
  let touched = false;

  if (b.exclude_uploads !== undefined) {
    exclude_uploads = b.exclude_uploads ? 1 : 0;
    touched = true;
  }
  if (b.clear_reset) {
    reset_at = null;
    base_points = 0;
    touched = true;
  } else if (b.reset !== undefined && b.reset !== null) {
    const bp = b.reset.base_points === "" || b.reset.base_points === undefined || b.reset.base_points === null ? 0 : Number(b.reset.base_points);
    if (!Number.isInteger(bp) || bp < 0 || bp > 1000000) throw new HttpError(400, "Starting points must be a whole number from 0 to 1,000,000");
    reset_at = new Date().toISOString().replace("T", " ").slice(0, 19);
    base_points = bp;
    touched = true;
  }

  if (touched) {
    if (!reset_at && !exclude_uploads) {
      stmts.push(db.prepare("DELETE FROM points_controls WHERE who = ?").bind(who));
    } else {
      stmts.push(db.prepare(
        `INSERT INTO points_controls (who, reset_at, base_points, exclude_uploads, updated_at)
         VALUES (?, ?, ?, ?, datetime('now'))
         ON CONFLICT(who) DO UPDATE SET reset_at = excluded.reset_at, base_points = excluded.base_points, exclude_uploads = excluded.exclude_uploads, updated_at = datetime('now')`
      ).bind(who, reset_at, base_points, exclude_uploads));
    }
  }

  if (stmts.length) {
    stmts.push(forgetLeaderboard(db));
    await db.batch(stmts);
  }
  return json({ ok: true, who, reset_at, base_points, exclude_uploads: !!exclude_uploads });
}

/** The caller's person key: their sync group, else their browser. */
async function callerWho(db, device) {
  if (!device?.id) return null;
  const row = await db.prepare("SELECT sync_id FROM device_sync_members WHERE device_id = ?").bind(device.id).first();
  return row?.sync_id ? `g:${row.sync_id}` : `d:${device.id}`;
}

/** Current configured upload age-bonus pts/decade (used by registerPhoto for the upload popup). */
export async function agePerDecadeSetting(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'points_age_per_decade'").first();
  return knobsOf(row ? [{ key: "points_age_per_decade", value: row.value }] : []).agePerDecade;
}

/** GET /api/leaderboard?range=week|all */
export async function leaderboard(env, range = "all", device = null) {
  const value = await cachedJson(env, BOARD_KEY, boardCacheMs(env), async () => JSON.stringify(await computeBoard(env)));
  return json(shapeBoard(JSON.parse(value), range, await callerWho(env.DB, device)));
}

// ---------- "Looks right" ----------

const VOUCH_FIELDS = new Set(["date_text", "place", "city", "state", "country", "geo", "caption", "people", "tags"]);

/** Public view of photos.vouches_json: { field: true } (who vouched never leaves the server). */
export function publicVouches(vouchesJson) {
  return Object.fromEntries(Object.entries(parseJson(vouchesJson, {}) || {}).filter(([, v]) => v).map(([k]) => [k, true]));
}

function isFieldPopulated(photo, field) {
  if (field === "people") return parseJson(photo.people_json, []).length > 0;
  if (field === "tags") return parseJson(photo.tags_json, []).length > 0;
  if (field === "geo") return photo.lat !== null && photo.lng !== null;
  return Boolean(photo[field] && String(photo[field]).trim());
}

/**
 * What vouchFacts needs, as statements for the caller's batch (getPhoto folds them into its own): the caller's group,
 * the photo's edits (newest first) and the uploader's group. Null for browsers that can't vouch.
 */
export function vouchStatements(db, device, photo) {
  if (!isTrusted(device)) return null;
  return {
    me: db.prepare("SELECT sync_id FROM device_sync_members WHERE device_id = ?").bind(device.id),
    edits: db.prepare(`SELECT e.field, e.device_id, m.sync_id FROM edits e ${MEMBER("e.device_id")}
      WHERE e.entity = 'photo' AND e.entity_id = ? AND e.status != 'reverted' ORDER BY e.id DESC`).bind(photo.id),
    uploader: db.prepare(`SELECT d.id, m.sync_id FROM devices d ${MEMBER("d.id")} WHERE d.id = ?`).bind(photo.uploaded_by ?? ""),
  };
}

/**
 * The fields this browser may vouch for: trusted browsers only, a field that is filled in, settled (no provisional
 * value waiting for review), not vouched for yet, and last set by someone else (another browser outside its group;
 * the uploader's camera details count as the uploader's).
 */
export function computeVouchable(device, photo, { mySyncId = null, editRows = [], uploader = null } = {}) {
  if (!isTrusted(device)) return {};
  const vouches = parseJson(photo.vouches_json, {});
  const waiting = parseJson(photo.provisional_json, {});
  const mine = (deviceId, syncId) => deviceId === device.id || (!!mySyncId && syncId === mySyncId);
  const lastBy = new Map();
  for (const r of editRows) if (!lastBy.has(r.field)) lastBy.set(r.field, r);
  const out = {};
  for (const field of VOUCH_FIELDS) {
    if (vouches[field] || waiting[field] || !isFieldPopulated(photo, field)) continue;
    const last = lastBy.get(field) || (uploader?.id ? { device_id: uploader.id, sync_id: uploader.sync_id } : null);
    if (!last || !mine(last.device_id, last.sync_id)) out[field] = true;
  }
  return out;
}

/** computeVouchable from the results of vouchStatements' three statements. */
export const vouchableFrom = (device, photo, [me, edits, uploader]) =>
  computeVouchable(device, photo, { mySyncId: me?.[0]?.sync_id ?? null, editRows: edits || [], uploader: uploader?.[0] ?? null });

/**
 * POST /api/photos/:id/vouch { field } — "Looks right" for a detail someone else filled in (trusted browsers only).
 * Who vouched is kept in photos.vouches_json (never sent out) and is cleared when the field is edited. Returns
 * { ok, vouches, awarded } where `awarded` is the point the browser may show (0 when muted or over the daily cap).
 */
export async function vouchField(request, env, device, photoId) {
  if (!isTrusted(device)) throw new HttpError(403, "Trusted browsers only: ask the admin to trust this browser");
  const { field } = await body(request);
  if (!VOUCH_FIELDS.has(field)) throw new HttpError(400, "Invalid field");
  const db = env.DB;
  const photo = await db.prepare("SELECT * FROM photos WHERE id = ? AND deleted_at IS NULL").bind(photoId).first();
  if (!photo) throw new HttpError(404, "No such photo");
  const st = vouchStatements(db, device, photo);
  const [me, edits, up] = await db.batch([st.me, st.edits, st.uploader]);
  if (!vouchableFrom(device, photo, [me.results, edits.results, up.results])[field]) {
    throw new HttpError(400, "Only a detail someone else filled in, and nobody has confirmed yet, can be confirmed");
  }
  const syncId = me.results[0]?.sync_id;
  const path = `$.${field}`;
  // Conditional, so two taps (or two browsers) at once log one vouch.
  const r = await db.prepare("UPDATE photos SET vouches_json = json_set(vouches_json, ?, json(?)), updated_at = datetime('now') WHERE id = ? AND json_extract(vouches_json, ?) IS NULL")
    .bind(path, JSON.stringify({ by: syncId ? `g:${syncId}` : `d:${device.id}`, at: new Date().toISOString() }), photoId, path).run();
  if (!r.meta?.changes) return json({ ok: true, vouches: { ...publicVouches(photo.vouches_json), [field]: true }, awarded: 0 });
  const ids = syncId ? `SELECT device_id FROM device_sync_members WHERE sync_id = ?` : "SELECT ?";
  const [, today] = await db.batch([
    db.prepare("INSERT INTO vouch_events (photo_id, field, device_id) VALUES (?, ?, ?)").bind(photoId, field, device.id),
    db.prepare(`SELECT (SELECT COUNT(*) FROM vouch_events WHERE device_id IN (${ids}) AND created_at >= date('now'))
      + (SELECT COUNT(*) FROM edits e WHERE e.device_id IN (${ids}) AND e.entity = 'face' AND e.status != 'reverted' AND e.created_at >= date('now')
          AND ${faceSettles("e")} AND ${CONFIRMS}) AS n`).bind(syncId || device.id, syncId || device.id),
  ]);
  const used = Number(today.results[0]?.n) || 0; // includes this one
  const awarded = !device.points_muted && used <= POINTS.confirmCapPerDay ? POINTS.confirm : 0;
  return json({ ok: true, vouches: { ...publicVouches(photo.vouches_json), [field]: true }, awarded });
}
