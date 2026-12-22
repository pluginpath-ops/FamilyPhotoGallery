// What a person has already seen (table seen_marks), so a dot cleared on one of their devices is cleared on all of them: the new
// photos, the questions in Needs info, What's new, and the week's points. "Who" is whoKey, as for stars: the sync group, or the browser when it has none.
// View-only visitors have no record here; theirs stays in the browser (public/js/news.js).
import { HttpError, json, body } from "./util.js";
import { requireMember } from "./auth.js";
import { whoKey } from "./collections.js";
import { answeredStatement } from "./questions.js";
import { LATEST_CHANGE } from "../public/js/lib/changelog-meta.js";
import { weekStart } from "../public/js/lib/scoring.js";

export const FRESH_MAX = 1000; // counting stops here; the page says "999+"

/** SQL for "one of my browsers" over a device id column: this browser and the others in its sync group. Binds the device id twice. */
export const MINE = "(SELECT ? UNION SELECT device_id FROM device_sync_members WHERE sync_id = (SELECT sync_id FROM device_sync_members WHERE device_id = ?))";
/** Photos somebody else added (one with no known uploader counts as somebody else's). Binds the device id twice. */
export const BY_OTHERS = `(p.uploaded_by IS NULL OR p.uploaded_by NOT IN ${MINE})`;

const MARKS = "photo_id, photo_at, change_id, points_week, question_id";
/**
 * One row { photo_id, photo_at, change_id, points_week, question_id, fresh, new_questions }, or none if nothing was ever marked.
 * new_questions: how many photos have an open question somebody else asked after the mark. Reads only what came after the marks.
 */
export const seenStatement = (db, device) => db.prepare(`SELECT ${MARKS},
    (SELECT COUNT(*) FROM (SELECT 1 FROM photos p WHERE p.id > s.photo_id AND p.deleted_at IS NULL AND ${BY_OTHERS} LIMIT ${FRESH_MAX})) AS fresh,
    (SELECT COUNT(DISTINCT q.photo_id) FROM photo_questions q JOIN photos p ON p.id = q.photo_id AND p.deleted_at IS NULL
      WHERE q.id > s.question_id AND q.state = 'open' AND q.who != s.who) AS new_questions
  FROM seen_marks s WHERE s.who = ?`).bind(device.id, device.id, whoKey(device));
/** The row as `me` carries it: { seen: { photo_id, photo_at, change_id, points_week, question_id } | null, fresh, new_questions }. */
export function seenFields(row) {
  if (!row) return { seen: null, fresh: 0, new_questions: 0 };
  const { fresh, new_questions, ...seen } = row;
  return { seen, fresh: fresh || 0, new_questions: new_questions || 0 };
}
/** Everything a person's own dots need, in one round trip: the marks, what is new since, and their answered questions still to see. */
async function answer(env, device) {
  const [seen, answered] = await env.DB.batch([seenStatement(env.DB, device), answeredStatement(env.DB, device)]);
  return json({ ...seenFields(seen.results[0]), answered: answered.results[0]?.n || 0 }, { headers: { "cache-control": "private, no-store" } });
}

/** GET /api/seen: the marks and what is new, asked for again when a page refreshes its lists or is returned to. */
export function getSeen(env, device) {
  requireMember(device);
  return answer(env, device);
}

/**
 * POST /api/seen { photo_id?, question_id?, change_id?, points_week?, kept? }: something was looked at. A mark only moves forward, so an old
 * tab can't bring a dot back. `kept`: these are marks a browser held before it had a row here, not a look just now: they
 * fill what is missing and never replace what the person's other devices already said. The first mark of any kind also starts the
 * questions from today, so nobody begins with a dot for every old one.
 */
export async function putSeen(request, env, device) {
  requireMember(device);
  const b = await body(request);
  const { photo_id = null, question_id = null, change_id = null, points_week = null, kept = false } = b;
  if (photo_id === null && question_id === null && change_id === null && points_week === null) throw new HttpError(400, "Nothing to mark.");
  if (photo_id !== null) {
    if (!Number.isInteger(photo_id) || photo_id < 0) throw new HttpError(400, "That isn't a photo.");
    const newest = (await env.DB.prepare("SELECT MAX(id) AS id FROM photos").first())?.id || 0;
    if (photo_id > newest) throw new HttpError(400, "There is no photo that new.");
  }
  if (question_id !== null && (!Number.isInteger(question_id) || question_id < 0)) throw new HttpError(400, "That isn't a question.");
  if (change_id !== null && (!Number.isInteger(change_id) || change_id < 0)) throw new HttpError(400, "That isn't an entry.");
  if (points_week !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(points_week) || points_week > weekStart())) throw new HttpError(400, "That isn't a week.");
  const change = change_id === null ? null : Math.min(change_id, LATEST_CHANGE);
  const latest = (await env.DB.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM photo_questions").first()).id;
  const question = question_id === null ? null : Math.min(question_id, latest); // (one just taken back can have been the newest)
  const bind = [whoKey(device), photo_id, change, points_week, question, latest];
  if (kept) {
    await env.DB.prepare(`INSERT INTO seen_marks (who, photo_id, change_id, points_week, question_id) VALUES (?1, ?2, ?3, ?4, COALESCE(?5, ?6))
      ON CONFLICT(who) DO UPDATE SET photo_id = COALESCE(photo_id, excluded.photo_id), change_id = COALESCE(change_id, excluded.change_id),
        points_week = COALESCE(points_week, excluded.points_week), question_id = COALESCE(question_id, excluded.question_id)`).bind(...bind).run();
  } else {
    await env.DB.prepare(`INSERT INTO seen_marks (${MARKS}, who) VALUES (?2, CASE WHEN ?2 IS NULL THEN NULL ELSE datetime('now') END, ?3, ?4, COALESCE(?5, ?6), ?1)
      ON CONFLICT(who) DO UPDATE SET
        photo_at = CASE WHEN excluded.photo_id >= COALESCE(photo_id, 0) THEN excluded.photo_at ELSE photo_at END,
        photo_id = CASE WHEN excluded.photo_id >= COALESCE(photo_id, 0) THEN excluded.photo_id ELSE photo_id END,
        change_id = CASE WHEN excluded.change_id >= COALESCE(change_id, 0) THEN excluded.change_id ELSE change_id END,
        points_week = CASE WHEN excluded.points_week >= COALESCE(points_week, '') THEN excluded.points_week ELSE points_week END,
        question_id = CASE WHEN ?5 IS NULL THEN COALESCE(question_id, ?6) ELSE MAX(COALESCE(question_id, 0), ?5) END`).bind(...bind).run();
  }
  return answer(env, device);
}

// ---------- joining and leaving a sync group (src/sync.js) ----------
/**
 * A browser (or a whole group) joins `to`: what the group has seen wins, and its own marks go. Only a group with no marks yet
 * takes the newcomer's. `older`: the group is brand new, so nobody's marks lead; the older of each is kept (better to show a
 * photo twice than to hide it).
 */
export function joinSeenStmts(db, from, to, { older = false } = {}) {
  if (!from || !to || from === to) return [];
  const clash = older ? `ON CONFLICT(who) DO UPDATE SET
      photo_at = CASE WHEN COALESCE(excluded.photo_id, 0) < COALESCE(photo_id, 0) THEN excluded.photo_at ELSE photo_at END,
      photo_id = MIN(photo_id, excluded.photo_id), change_id = MIN(change_id, excluded.change_id), points_week = MIN(points_week, excluded.points_week), question_id = MIN(question_id, excluded.question_id)`
    : "ON CONFLICT(who) DO NOTHING";
  return [
    db.prepare(`INSERT INTO seen_marks (who, ${MARKS}) SELECT ?, ${MARKS} FROM seen_marks WHERE who = ? ${clash}`).bind(to, from),
    db.prepare("DELETE FROM seen_marks WHERE who = ?").bind(from),
  ];
}
/** A browser leaves `from`: it takes a copy of the group's marks, and the group keeps them. */
export const copySeenStmts = (db, from, to) => [
  db.prepare(`INSERT OR REPLACE INTO seen_marks (who, ${MARKS}) SELECT ?, ${MARKS} FROM seen_marks WHERE who = ?`).bind(to, from),
];
/** Daily: marks of browsers and groups that are gone. */
export const cleanSeenStmt = (db) => db.prepare(`DELETE FROM seen_marks WHERE (who LIKE 'd:%' AND substr(who, 3) NOT IN (SELECT id FROM devices))
    OR (who LIKE 'g:%' AND substr(who, 3) NOT IN (SELECT id FROM device_syncs))`);
