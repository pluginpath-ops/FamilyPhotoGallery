// The small pieces of wording that were written out all over the app: "1 photo / 2 photos", a capital first letter, "3 Jan 2026".
// No page in here, so it is tested (test/words-helpers.test.mjs).

/** The word that goes with `n`: word(1, "photo") → "photo", word(2, "person", "people") → "people". `many` defaults to `one` + "s". */
export const word = (n, one, many = `${one}s`) => (n === 1 ? one : many);

/** The number and its word: plural(2, "photo") → "2 photos". */
export const plural = (n, one, many) => `${n} ${word(n, one, many)}`;

export const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * "3 Jan 2026", in the reader's own language. Takes a date ("2026-01-03"), which means that day wherever you are, or a time
 * as the server writes it ("2026-01-03 14:05:00", UTC) or with its own zone. "" for nothing, or for what isn't a date.
 */
export function fmtDate(value) {
  const s = String(value ?? "");
  if (!s) return "";
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T12:00:00` : `${s.replace(" ", "T")}${/[zZ]$|[+-]\d\d:?\d\d$/.test(s) ? "" : "Z"}`);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
