// Photos in date order: date_from, date_to, when it was scanned (or else uploaded), then id. Only dated photos that
// aren't in the trash take part (they're what migration 0017's partial index holds).
export const DATE_ORDER = "ORDER BY p.date_from, p.date_to, COALESCE(p.scanned_at, p.uploaded_at), p.id";
const KEY = "(p.date_from, p.date_to, COALESCE(p.scanned_at, p.uploaded_at), p.id)";
const KEY_DESC = "ORDER BY p.date_from DESC, p.date_to DESC, COALESCE(p.scanned_at, p.uploaded_at) DESC, p.id DESC";
const LIVE = "p.deleted_at IS NULL AND p.date_from IS NOT NULL";
const KEY_OF = "(SELECT date_from, date_to, COALESCE(scanned_at, uploaded_at), id FROM photos WHERE id = ? AND deleted_at IS NULL AND date_from IS NOT NULL)";

/**
 * SQL that gives the ids of the `before` dated photos just before a photo in date order, the photo itself, and the
 * `after` just after it: two short walks along the index from the photo's own place, instead of numbering every dated
 * photo. Needs the photo's id bound twice (two `?`). Gives nothing if the photo is undated or in the trash.
 */
export function datedAroundSql(before, after) {
  return `SELECT id FROM (SELECT p.id FROM photos p WHERE ${LIVE} AND ${KEY} < ${KEY_OF} ${KEY_DESC} LIMIT ${before | 0})
    UNION ALL SELECT id FROM (SELECT p.id FROM photos p WHERE ${LIVE} AND ${KEY} >= ${KEY_OF} ${DATE_ORDER} LIMIT ${(after | 0) + 1})`;
}
