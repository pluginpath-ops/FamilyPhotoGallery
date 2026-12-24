// Questions on a photo: "can anyone help with the date / who's here / where / the story / tags?". Anyone signed in can
// ask, with an optional note. A question closes by itself when someone fills in or changes that detail (see
// answerStatements, called from applyPhotoEdits), and the asker is told it was answered until they look at it, so they
// can ask again if the answer isn't right. Like requests, they aren't logged in `edits`; they bump `rev` so lists update.
import { HttpError, json, body, forgetCachedJson, placeholders } from "./util.js";
import { whoKey } from "./collections.js";
import { photoEvent } from "./alertevents.js";
import { applyPhotoEdits } from "./edits.js";
import { NO_ONE } from "../public/js/lib/noone.js";
import { Q_FIELDS, questionFor, isAnswer, parseAsked } from "../public/js/lib/questions.js";

const ORDER = `instr(',${Q_FIELDS.join(",")},', ',' || field || ',')`;
const ANSWERED_DAYS = 30; // how long an answered question still shows to its asker on the photo

/** Statements that rewrite a photo's `asked` (the details with open questions) and let open lists know. */
export const recountAsked = (db, id) => [
  db.prepare(`UPDATE photos SET asked = (SELECT group_concat(field, ',') FROM (SELECT DISTINCT field FROM photo_questions q
      WHERE q.photo_id = photos.id AND q.state = 'open' ORDER BY ${ORDER})),
    rev = (SELECT CAST(value AS INTEGER) + 1 FROM settings WHERE key = 'rev') WHERE id = ?`).bind(id),
  db.prepare("UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'rev'"),
  forgetCachedJson(db, "facets"),
];

/**
 * For applyPhotoEdits: the statements that close the open questions a save answers. `p` is the photo row before the
 * save, `saved` maps each saved field (date_text, city, people…) to its new value. Clearing a detail answers nothing.
 * The asker's own answer needs no telling, so it's marked seen at once.
 */
export function answerStatements(db, device, p, saved) {
  const open = new Set(parseAsked(p.asked));
  if (!open.size) return [];
  const answered = [...new Set(Object.entries(saved).filter(([f, v]) => isAnswer(v)).map(([f]) => questionFor(f)))].filter((q) => q && open.has(q));
  if (!answered.length) return [];
  // Alerts: tell each asker (not the one answering their own question) which kind of detail was answered; written BEFORE the questions close.
  const told = db.prepare(`INSERT INTO alert_events (kind, photo_id, detail, device_id)
      SELECT 'answer', q.photo_id, 'q:' || q.field, q.device_id FROM photo_questions q
      WHERE q.photo_id = ? AND q.state = 'open' AND q.who != ? AND q.device_id IS NOT NULL AND q.field IN (${placeholders(answered.length)})
        AND (SELECT value FROM settings WHERE key = 'alerts_enabled') = 'on'`).bind(p.id, whoKey(device), ...answered);
  return [
    told,
    db.prepare(`UPDATE photo_questions SET state = 'answered', answered_at = datetime('now'), answered_by = ?, answered_device = ?,
        seen_at = CASE WHEN who = ? THEN datetime('now') ELSE NULL END
      WHERE photo_id = ? AND state = 'open' AND field IN (${placeholders(answered.length)})`).bind(device.name, device.id, whoKey(device), p.id, ...answered),
    ...recountAsked(db, p.id),
  ];
}

/**
 * A photo's questions for its details panel: every open one, and your own answered in the last 30 days.
 * [{ id, field, note, author_name, created_at, state, answered_by, answered_at, mine, unseen }]
 */
export async function photoQuestions(env, device, id) {
  if (device.viewer) return [];
  return shapeQuestions(device, (await photoQuestionsStatement(env.DB, device, id).all()).results);
}
/** The statement and the shaping of its rows, so a photo's details can send all their queries in one db.batch. */
export const photoQuestionsStatement = (db, device, id) => db.prepare(`SELECT id, field, note, who, author_name, created_at, state, answered_by, answered_at, seen_at
    FROM photo_questions WHERE photo_id = ?1 AND (state = 'open' OR (who = ?2 AND answered_at > datetime('now', '-${ANSWERED_DAYS} days')))
    ORDER BY ${ORDER}, id`).bind(id, whoKey(device));
export const shapeQuestions = (device, rows) => { const me = whoKey(device); return rows.map(({ who, seen_at, ...q }) => ({ ...q, mine: who === me, unseen: q.state === "answered" && !seen_at })); };

/** How many of your questions have been answered since you last looked (for the "answered" note). */
export async function answeredCount(env, device) {
  if (device.viewer) return 0;
  return (await answeredStatement(env.DB, device).first())?.n || 0;
}
export const answeredStatement = (db, device) =>
  db.prepare("SELECT COUNT(DISTINCT photo_id) AS n FROM photo_questions WHERE who = ? AND state = 'answered' AND seen_at IS NULL").bind(whoKey(device));

/**
 * POST /api/photos/:id/questions { fields: ['date', 'people'…], note } — ask about one or more details. Asking again
 * about something you already asked changes your note; asking about something answered opens a new question.
 */
export async function ask(request, env, device, id) {
  if (device.viewer) throw new HttpError(403, "Sign in with the family password first");
  const b = await body(request);
  const fields = [...new Set((Array.isArray(b.fields) ? b.fields : [b.field]).filter((f) => Q_FIELDS.includes(f)))];
  if (!fields.length) throw new HttpError(400, "What would you like to ask about?");
  const note = String(b.note || "").trim().slice(0, 1000) || null;
  const photo = await env.DB.prepare("SELECT id, deleted_at FROM photos WHERE id = ?").bind(id).first();
  if (!photo || photo.deleted_at) throw new HttpError(404, "No such photo");
  const db = env.DB, who = whoKey(device);
  const { results: mine } = await db.prepare("SELECT id, field FROM photo_questions WHERE photo_id = ? AND who = ? AND state = 'open'").bind(id, who).all();
  const byField = new Map(mine.map((q) => [q.field, q.id]));
  // Asking who is in a photo takes "No one to name" off it (a logged edit; nothing changes if it wasn't there).
  if (fields.includes("people")) await applyPhotoEdits(env, device, [id], { people: { remove: [NO_ONE] } }, { rateLimit: false });
  await db.batch([
    // Alerts: only a NEW question is news (changing your note isn't).
    ...fields.filter((f) => !byField.has(f)).map((f) => photoEvent(db, "ask", { photoId: id, detail: `q:${f}`, deviceId: device.id })),
    ...fields.map((f) => byField.has(f)
      ? db.prepare("UPDATE photo_questions SET note = ?, author_name = ? WHERE id = ?").bind(note, device.name, byField.get(f))
      : db.prepare("INSERT INTO photo_questions (photo_id, field, note, who, device_id, author_name) VALUES (?, ?, ?, ?, ?, ?)").bind(id, f, note, who, device.id, device.name)),
    // Asking again about something answered: the old answer has been seen.
    db.prepare(`UPDATE photo_questions SET seen_at = COALESCE(seen_at, datetime('now')) WHERE photo_id = ? AND who = ? AND state = 'answered' AND field IN (${placeholders(fields.length)})`).bind(id, who, ...fields),
    ...recountAsked(db, id),
  ]);
  return json({ ok: true, questions: await photoQuestions(env, device, id) });
}

/** POST /api/questions/:qid/withdraw — take back your question (the admin and uploaders may take back anyone's). */
export async function withdraw(env, device, qid) {
  if (device.viewer) throw new HttpError(403, "Not allowed");
  const q = await env.DB.prepare("SELECT id, photo_id, who FROM photo_questions WHERE id = ?").bind(qid).first();
  if (!q) throw new HttpError(404, "No such question");
  if (q.who !== whoKey(device) && !device.is_admin && !device.can_upload) throw new HttpError(403, "That's someone else's question");
  await env.DB.batch([env.DB.prepare("DELETE FROM photo_questions WHERE id = ?").bind(qid), ...recountAsked(env.DB, q.photo_id)]);
  return json({ ok: true });
}

/** POST /api/photos/:id/questions/seen — you've seen the answers to your questions on this photo. */
export async function seen(env, device, id) {
  if (device.viewer) return json({ ok: true });
  const r = await env.DB.prepare("UPDATE photo_questions SET seen_at = datetime('now') WHERE photo_id = ? AND who = ? AND state = 'answered' AND seen_at IS NULL")
    .bind(id, whoKey(device)).run();
  // The "your questions answered" list just got shorter.
  if (r.meta?.changes) await env.DB.prepare("UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'rev'").run();
  return json({ ok: true, answered: await answeredCount(env, device) });
}

/** SQL for the list filter: asked=open (photos with questions) or asked=answered (your answers still to see). */
export function askedFilter(value, device) {
  if (value === "open") return { sql: "p.asked IS NOT NULL", binds: [] };
  if (value === "answered" && !device.viewer) {
    return { sql: "p.id IN (SELECT photo_id FROM photo_questions WHERE who = ? AND state = 'answered' AND seen_at IS NULL)", binds: [whoKey(device)] };
  }
  return null;
}
