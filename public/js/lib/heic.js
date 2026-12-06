// Pure HEIC/HEIF helpers (ISO base media file format boxes), shared by the browser (upload) and the Worker
// (verification). No DOM or Node APIs: input and output are Uint8Arrays. Nothing here decodes pixels; that's the
// browser's own decoder or libheif (see ../heicdecode.js).
//
// What an upload needs from the file: is it a HEIC, where the camera's metadata lives (the "Exif" item and any XMP
// item), what it says (date taken, GPS, location names), and the same file with those items blanked, which is the
// HEIC counterpart of stripJpeg: the pixels and the file's structure are untouched, only the metadata's bytes are
// zeroed in place (so every offset in the file stays valid).
import { readExif, readXmpLocation, readXmpSource, exifDateToIso } from "./jpeg.js";

const BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]);
const NOT_HEIC = new Set(["avif", "avis"]); // same container, different codec: the browsers' own decoders handle AVIF
const u32 = (u8, o) => ((u8[o] << 24) | (u8[o + 1] << 16) | (u8[o + 2] << 8) | u8[o + 3]) >>> 0;
const u16 = (u8, o) => (u8[o] << 8) | u8[o + 1];
const fourcc = (u8, o) => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);
/** An unsigned integer of `n` bytes (0, 4 or 8 bytes in iloc; 8 only counts when it fits a double, which files do). */
const uint = (u8, o, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + u8[o + i]; return v; };

/** The brands in a file's ftyp box (major first), or [] if it doesn't start with one. */
export function brands(u8) {
  if (u8.length < 16 || fourcc(u8, 4) !== "ftyp") return [];
  const size = Math.min(u32(u8, 0), u8.length);
  const out = [fourcc(u8, 8)];
  for (let o = 16; o + 4 <= size; o += 4) out.push(fourcc(u8, o));
  return out;
}

/** Whether these bytes are a HEIC/HEIF still image (by its ftyp box). */
export function isHeic(u8) {
  const b = brands(u8);
  return b.length > 0 && b.some((x) => BRANDS.has(x)) && !b.some((x) => NOT_HEIC.has(x));
}

/** The boxes between `start` and `end`: [{ type, start, dataStart, end }] (a size of 0 means "to the end"). */
function boxes(u8, start, end) {
  const out = [];
  let o = start;
  while (o + 8 <= end) {
    let size = u32(u8, o), hdr = 8;
    if (size === 1) { size = uint(u8, o + 8, 8); hdr = 16; } else if (size === 0) size = end - o;
    if (size < hdr || o + size > end) break;
    out.push({ type: fourcc(u8, o + 4), start: o, dataStart: o + hdr, end: o + size });
    o += size;
  }
  return out;
}

const cstr = (u8, o, end) => { let e = o; while (e < end && u8[e] !== 0) e++; return [new TextDecoder().decode(u8.subarray(o, e)), e + 1]; };

/**
 * The structure of a HEIC that matters here: its items and where their bytes are.
 * Returns { items: [{ id, type, contentType }], locations: Map<id, [{ offset, length }]>, primary, complete }.
 * `complete` is false if the file's `meta` box isn't entirely in `u8` (only a prefix was given).
 */
export function readStructure(u8) {
  const out = { items: [], locations: new Map(), primary: null, complete: false };
  const top = boxes(u8, 0, u8.length);
  const meta = top.find((b) => b.type === "meta");
  if (!meta) return out; // none, or cut short in a prefix
  out.complete = true;
  for (const b of boxes(u8, meta.dataStart + 4, meta.end)) { // meta is a "full box": 4 bytes of version and flags first
    if (b.type === "pitm") out.primary = u8[b.dataStart] === 0 ? u16(u8, b.dataStart + 4) : u32(u8, b.dataStart + 4);
    if (b.type === "iinf") {
      const v = u8[b.dataStart];
      for (const e of boxes(u8, b.dataStart + (v === 0 ? 6 : 8), b.end)) {
        if (e.type !== "infe") continue;
        const ev = u8[e.dataStart];
        if (ev < 2) continue;
        const id = ev === 2 ? u16(u8, e.dataStart + 4) : u32(u8, e.dataStart + 4);
        let o = e.dataStart + (ev === 2 ? 8 : 10); // after the protection index
        const type = fourcc(u8, o);
        o += 4;
        const item = { id, type, contentType: null };
        if (type === "mime") { const [, next] = cstr(u8, o, e.end); item.contentType = cstr(u8, next, e.end)[0] || null; }
        out.items.push(item);
      }
    }
    if (b.type === "iloc") {
      const v = u8[b.dataStart];
      let o = b.dataStart + 4;
      const offSize = u8[o] >> 4, lenSize = u8[o] & 15, baseSize = u8[o + 1] >> 4, idxSize = v > 0 ? u8[o + 1] & 15 : 0;
      o += 2;
      let count;
      if (v < 2) { count = u16(u8, o); o += 2; } else { count = u32(u8, o); o += 4; }
      for (let i = 0; i < count && o < b.end; i++) {
        let id;
        if (v < 2) { id = u16(u8, o); o += 2; } else { id = u32(u8, o); o += 4; }
        let method = 0;
        if (v > 0) { method = u16(u8, o) & 15; o += 2; }
        o += 2; // data reference index
        const base = uint(u8, o, baseSize); o += baseSize;
        const n = u16(u8, o); o += 2;
        const extents = [];
        for (let k = 0; k < n; k++) {
          o += idxSize;
          const offset = uint(u8, o, offSize); o += offSize;
          const length = uint(u8, o, lenSize); o += lenSize;
          extents.push({ offset: base + offset, length });
        }
        if (method === 0) out.locations.set(id, extents); // (1 = inside the meta box's idat: not where cameras put metadata)
      }
    }
  }
  return out;
}

/** The items holding a camera's metadata: Exif, and XMP (a "mime" item of type application/rdf+xml). */
function metadataItems(st) {
  return st.items.filter((i) => i.type === "Exif" || (i.type === "mime" && /xml|rdf/i.test(i.contentType || "")));
}

/** The byte ranges of the file's metadata items: [{ offset, length, kind: "Exif" | "XMP" }]. */
export function metadataRanges(u8) {
  const st = readStructure(u8);
  const out = [];
  for (const item of metadataItems(st)) for (const e of st.locations.get(item.id) || []) out.push({ offset: e.offset, length: e.length, kind: item.type === "Exif" ? "Exif" : "XMP" });
  return out;
}

/**
 * What the camera recorded, in the same shape stripJpeg gives: { orientation, scannedAt, camera, source }.
 * Orientation here is the EXIF tag, which HEIC readers ignore in favour of the container's own rotation (irot), so
 * uploads don't use it: a decoded HEIC is already upright. Missing or damaged metadata gives empty results.
 */
export function readHeicMetadata(u8) {
  const out = { orientation: 1, scannedAt: null, camera: {}, source: null };
  const st = readStructure(u8);
  for (const item of metadataItems(st)) {
    const [e] = st.locations.get(item.id) || [];
    if (!e || e.offset + e.length > u8.length || e.length < 8) continue;
    try {
      if (item.type === "Exif") {
        // The item starts with the distance to the TIFF header (4 bytes), then, usually, an "Exif\0\0" prefix.
        const tiff = e.offset + 4 + u32(u8, e.offset);
        const exif = readExif(u8, tiff, e.offset + e.length);
        if (exif.orientation >= 1 && exif.orientation <= 8) out.orientation = exif.orientation;
        out.scannedAt = exifDateToIso(exif.dateTimeOriginal) || out.scannedAt;
        if (out.scannedAt) out.camera.date = out.scannedAt;
        if (exif.lat !== undefined) Object.assign(out.camera, { lat: exif.lat, lng: exif.lng });
      } else {
        const text = new TextDecoder().decode(u8.subarray(e.offset, e.offset + e.length));
        const loc = readXmpLocation(text);
        if (loc) Object.assign(out.camera, loc);
        out.source = readXmpSource(text) || out.source;
      }
    } catch { /* a damaged block is as good as none */ }
  }
  return out;
}

/**
 * The same HEIC with its Exif and XMP items zeroed in place, and what was blanked ("Exif", "XMP"). Pixels, colour
 * information, rotation and every offset stay as they were. Returns { bytes, removed } (`bytes` is `u8` itself when
 * there was nothing to blank).
 */
export function stripHeic(u8) {
  const ranges = metadataRanges(u8).filter((r) => r.length > 0 && r.offset + r.length <= u8.length && u8.subarray(r.offset, r.offset + r.length).some((b) => b));
  if (!ranges.length) return { bytes: u8, removed: [] };
  const bytes = u8.slice();
  for (const r of ranges) bytes.fill(0, r.offset, r.offset + r.length);
  return { bytes, removed: [...new Set(ranges.map((r) => r.kind))] };
}

/**
 * Check a stored HEIC original the way checkStripped checks a JPEG's: `head` is the file's first bytes and `read(offset,
 * length)` gives (a promise of) any other range. Returns null if it is a HEIC with no metadata left, or a reason.
 */
export async function checkHeicStripped(head, read) {
  if (!isHeic(head)) return "Not a HEIC file";
  const st = readStructure(head);
  if (!st.complete) return "Header too large to verify";
  for (const item of metadataItems(st)) {
    for (const e of st.locations.get(item.id) || []) {
      if (e.length > 4 * 1024 * 1024) return `Metadata left in file: ${item.type}`;
      const bytes = e.offset + e.length <= head.length ? head.subarray(e.offset, e.offset + e.length) : await read(e.offset, e.length);
      if (!bytes || bytes.length < e.length) return "Header too large to verify";
      if (bytes.some((b) => b)) return `Metadata left in file: ${item.type === "Exif" ? "Exif" : "XMP"}`;
    }
  }
  return null;
}

/**
 * Whether a picked file looks like something the Upload page takes, by its type or extension (the bytes are checked
 * later): JPEG always, HEIC unless `onlyJpeg`. A file with neither a type nor an extension (some phone pickers) is let
 * through for its own bytes to decide. Used to leave RAW, XMP and other files out of a drop instead of failing it.
 */
export function looksUploadable(file, onlyJpeg = false) {
  const ext = /\.([^.\\/]+)$/.exec(file.name || "")?.[1]?.toLowerCase() || "";
  const type = (file.type || "").toLowerCase();
  if (type === "image/jpeg" || ["jpg", "jpeg", "jpe"].includes(ext)) return true;
  if (["image/heic", "image/heif"].includes(type) || ["heic", "heif"].includes(ext)) return !onlyJpeg;
  return !type && !ext;
}
