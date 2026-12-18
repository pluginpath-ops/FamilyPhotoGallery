// "Facts, not recipients": the one-row events the sweep and the quick alerts read (table alert_events), and the coarse device
// words an event may carry. An event holds no address, no IP, no user agent and no typed name: `detail` is one of DEVICE_WORDS.
import { nowIso } from "./util.js";

/** The only device descriptions that ever reach a row or a message. */
export const DEVICE_WORDS = ["iPhone", "iPad", "Android phone", "Android tablet", "Windows computer", "Mac", "Linux computer", "device"];

/** A user-agent string -> one of DEVICE_WORDS (the string itself is never kept). */
export function coarseDevice(ua) {
  const s = String(ua || "");
  if (/iPhone/.test(s)) return "iPhone";
  if (/iPad/.test(s)) return "iPad";
  if (/Android/.test(s)) return /Mobile/.test(s) ? "Android phone" : "Android tablet";
  if (/Windows/.test(s)) return "Windows computer";
  if (/Macintosh|Mac OS X/.test(s)) return "Mac";
  if (/Linux|X11|CrOS/.test(s)) return "Linux computer";
  return "device";
}

/** Events the quick class reads, by class. Everything else (kind 'admin') is ordinary news for the digest. */
export const QUICK_KINDS = { security: ["newdev", "elevate", "badlogin", "birthdate", "visibility", "claimme"], access: ["access"] };
export const ALL_QUICK_KINDS = [...QUICK_KINDS.security, ...QUICK_KINDS.access];

const toSql = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
export const sqlTime = toSql;

// (`+kind` and the created_at test make this look only at the last minute's rows through alert_events_created, not every event of that kind.)
/** One cheap row. At most one per kind, detail and device per minute (a flood of the same thing is one fact). Returns the id, or null. */
export async function recordEvent(env, kind, { detail = null, deviceId = null } = {}) {
  const row = await env.DB.prepare(`INSERT INTO alert_events (kind, detail, device_id)
      SELECT ?1, ?2, ?3 WHERE NOT EXISTS (SELECT 1 FROM alert_events WHERE created_at > ?4 AND +kind = ?1 AND COALESCE(detail, '') = COALESCE(?2, '') AND COALESCE(device_id, '') = COALESCE(?3, ''))
      RETURNING id`).bind(kind, detail, deviceId, toSql(Date.now() - 60_000)).first();
  return row?.id ?? null;
}

/**
 * A fact about a photo, for the digest's tag and question classes: one statement to put INSIDE the batch of the action that caused
 * it (a tag, a question, a request, an answer). It writes nothing while Alerts are off (the setting is read in the same statement),
 * holds only ids and one fixed word in `detail` ('q:<field>' for a question, 'r:better' / 'r:keep' for a request), and can't
 * fail the action: the table always exists once the migrations ran.
 *   tag:    person_id = who was tagged, device_id = the browser that tagged them
 *   ask:    device_id = the asker           answer: device_id = the asker (the one who is told)
 */
export const photoEvent = (db, kind, { photoId, personId = null, detail = null, deviceId = null }) =>
  db.prepare(`INSERT INTO alert_events (kind, photo_id, person_id, detail, device_id)
      SELECT ?1, ?2, ?3, ?4, ?5 WHERE (SELECT value FROM settings WHERE key = 'alerts_enabled') = 'on'`).bind(kind, photoId, personId, detail, deviceId);

export { nowIso };
