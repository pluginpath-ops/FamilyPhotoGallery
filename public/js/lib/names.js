// Descriptive file names and CSV helpers, shared by the browser, the Worker and the archive script.
import { isNoOneName } from "./noone.js";

export function slugify(s, max = 40) {
  return String(s || "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’‘`]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/, "");
}

/** The date part of a file name: "1978-07-04", "1978-07", "1978", "1970s", "1975-1978" or "undated". */
export function datePart(p) {
  if (!p.date_from) return "undated";
  if (p.date_iso) return p.date_iso;
  const y1 = p.date_from.slice(0, 4), y2 = p.date_to.slice(0, 4);
  if (p.date_precision === "decade" && y1.slice(0, 3) === y2.slice(0, 3)) return `${y1.slice(0, 3)}0s`;
  return y1 === y2 ? y1 : `${y1}-${y2}`;
}

/**
 * e.g. 1978-07_lake-tahoe_bob-jane_123.jpg
 * `p` needs id, date_from, date_to, date_precision, date_iso, place, people (array of names).
 */
export function photoFilename(p, suffix = "") {
  const parts = [datePart(p)];
  const place = slugify(p.place || p.city, 30);
  if (place) parts.push(place);
  const people = (p.people || []).filter((n) => !isNoOneName(n)).slice(0, 3).map((n) => slugify(String(n).split(/\s+/)[0], 12)).filter(Boolean);
  if (people.length) parts.push(people.join("-"));
  let base = parts.join("_").slice(0, 90).replace(/[-_]+$/, "");
  return `${base}_${p.id}${suffix}.${p.ext || "jpg"}`;
}

export function csvCell(v) {
  if (v === null || v === undefined) return "";
  let s = Array.isArray(v) ? v.join("; ") : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows, columns) {
  const lines = [columns.join(",")];
  for (const r of rows) lines.push(columns.map((c) => csvCell(r[c])).join(","));
  return lines.join("\r\n") + "\r\n";
}

/** Extra columns in the admin's full export and the archive: where each photo came from. */
export const SOURCE_COLUMNS = ["original_filename", "raw_filename", "scanned_at"];
export const EXPORT_COLUMNS = [
  "id", "filename", "date_text", "date_from", "date_to", "date_precision", "caption",
  "people", "tags", "place", "city", "state", "country", "lat", "lng",
  "width", "height", "orientation", "sha256", "updated_at",
];

/**
 * The key for spotting the same file uploaded twice by name: no folder, no .jpg/.jpeg/.heic/.heif/.png/.gif/.webp/.avif, A–Z lowercased
 * (ASCII only, to match SQLite's lower() used when the column was filled in). "IMG_1234.JPG" → "img_1234".
 */
export function nameKey(name) {
  const base = String(name || "").split(/[\\/]/).pop().trim();
  return base.replace(/\.(jpe?g|hei[cf]|png|gif|webp|avif)$/i, "").replace(/[A-Z]/g, (c) => c.toLowerCase()) || null;
}

// ---------- people who might be the same person ----------
/** Lowercase, no accents or punctuation, single spaces: "  Zoë  O'Brien" → "zoe o brien". */
export function foldName(s) {
  return String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Edit distance counting a swap of two neighbouring letters as one edit; stops counting past `max`. */
export function editDistance(a, b, max = 3) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null, prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, prev2[j - 2] + 1);
      cur.push(d);
      best = Math.min(best, d);
    }
    if (best > max) return max + 1;
    prev2 = prev; prev = cur;
  }
  return prev[b.length];
}

/** Probably a misspelling: one or two letters off, allowing more for longer words. "steven"/"stephen", "jon"/"john". */
export function closeSpelling(a, b) {
  if (a === b) return true;
  const n = Math.min(a.length, b.length);
  const allowed = n >= 9 ? 2 : n >= 4 ? 1 : n === 3 && a.length !== b.length ? 1 : 0;
  return allowed > 0 && editDistance(a, b, allowed) <= allowed;
}

/**
 * Why two people ({ name, aliases }) might be one person, or null:
 * "same name" (a name or alias in common), "first name" (Bob / Bob Smith, Dan / Daniel), "spelling" (Steven / Stephen).
 * Different surnames ("Bob Smith" / "Bob Brown") are never flagged.
 */
export function nameLikeness(a, b) {
  const all = (p) => [p.name, p.birth_name, ...(p.others || []).map((o) => o.n), ...String(p.aliases || "").split(",")].map(foldName).filter(Boolean);
  const A = all(a), B = all(b);
  if (!A.length || !B.length) return null;
  if (A.some((x) => B.includes(x))) return "same name";
  const [fa, ...ra] = A[0].split(" "), [fb, ...rb] = B[0].split(" ");
  const sa = ra.join(" "), sb = rb.join(" ");
  const surnamesFit = !sa || !sb || closeSpelling(sa, sb);
  if (!surnamesFit) return null;
  if (closeSpelling(A[0], B[0])) return "spelling"; // whole names a letter or two apart ("steven smith" / "stephen smith")
  if (fa === fb) return "first name"; // the full names differ, so one has a surname the other lacks (or it's spelt differently)
  if (closeSpelling(fa, fb)) return "spelling";
  if (Math.min(fa.length, fb.length) >= 3 && (fa.startsWith(fb) || fb.startsWith(fa))) return "first name";
  return null;
}

/** Every pair of people who might be the same person, most photos first. people: [{ id, name, aliases, n }] */
export function possibleDuplicates(people) {
  const out = [];
  for (let i = 0; i < people.length; i++) for (let j = i + 1; j < people.length; j++) {
    const why = nameLikeness(people[i], people[j]);
    if (why) out.push({ a: people[i], b: people[j], why });
  }
  return out.sort((x, y) => (y.a.n + y.b.n) - (x.a.n + x.b.n));
}
