// Descriptive file names and CSV helpers, shared by the browser, the Worker and the archive script.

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
  const people = (p.people || []).slice(0, 3).map((n) => slugify(String(n).split(/\s+/)[0], 12)).filter(Boolean);
  if (people.length) parts.push(people.join("-"));
  let base = parts.join("_").slice(0, 90).replace(/[-_]+$/, "");
  return `${base}_${p.id}${suffix}.jpg`;
}

export function csvCell(v) {
  if (v === null || v === undefined) return "";
  const s = Array.isArray(v) ? v.join("; ") : String(v);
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
 * The key for spotting the same file uploaded twice by name: no folder, no .jpg/.jpeg, A–Z lowercased
 * (ASCII only, to match SQLite's lower() used when the column was filled in). "IMG_1234.JPG" → "img_1234".
 */
export function nameKey(name) {
  const base = String(name || "").split(/[\\/]/).pop().trim();
  return base.replace(/\.jpe?g$/i, "").replace(/[A-Z]/g, (c) => c.toLowerCase()) || null;
}
