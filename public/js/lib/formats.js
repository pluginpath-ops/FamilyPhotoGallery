// The photo file formats the Upload page takes, in one place, shared by the browser (upload) and the Worker (checks).
// No DOM or Node APIs: input and output are Uint8Arrays.
//
//   jpeg                 the original of every photo, as before.
//   heic                 stored as a "source" file; a full-size JPEG is made from it by the Worker (Cloudflare Images)
//                        and is the photo's main file. Browsers other than Safari can't open HEIC.
//   png gif webp avif    every browser opens these, so the file itself is the photo's original: the 2048 px, phone-size
//                        and thumbnail JPEGs are made from it on the uploading device, and nothing is converted.
//
// Each stored file has its camera metadata blanked first (zeroed in place: sizes and offsets don't change), and the
// Worker checks that before it accepts the file.
import { readExif, readXmpLocation, readXmpSource, exifDateToIso, isJpeg } from "./jpeg.js";
import { isHeic, isAvif, readHeicMetadata, stripHeic, checkHeicStripped } from "./heic.js";

export const NATIVE = ["png", "gif", "webp", "avif"];
export const MIME = { jpeg: "image/jpeg", heic: "image/heic", png: "image/png", gif: "image/gif", webp: "image/webp", avif: "image/avif" };
/** File extensions of originals as stored ("jpg" for JPEG). */
export const EXT = { jpeg: "jpg", heic: "heic", png: "png", gif: "gif", webp: "webp", avif: "avif" };
export const LABEL = { jpeg: "JPEG", heic: "HEIC", png: "PNG", gif: "GIF", webp: "WebP", avif: "AVIF" };

const ascii = (u8, o, n) => String.fromCharCode(...u8.subarray(o, o + n));
const u32 = (u8, o) => ((u8[o] << 24) | (u8[o + 1] << 16) | (u8[o + 2] << 8) | u8[o + 3]) >>> 0;
const le32 = (u8, o) => (u8[o] | (u8[o + 1] << 8) | (u8[o + 2] << 16) | (u8[o + 3] << 24)) >>> 0;
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** What kind of photo these bytes are, by their first bytes: "jpeg" | "heic" | "png" | "gif" | "webp" | "avif" | null. */
export function sniff(u8) {
  if (isJpeg(u8)) return "jpeg";
  if (u8.length > 8 && PNG_SIG.every((b, i) => u8[i] === b)) return "png";
  if (u8.length > 6 && /^GIF8[79]a$/.test(ascii(u8, 0, 6))) return "gif";
  if (u8.length > 12 && ascii(u8, 0, 4) === "RIFF" && ascii(u8, 8, 4) === "WEBP") return "webp";
  if (isHeic(u8)) return "heic";
  if (isAvif(u8)) return "avif";
  return null;
}

/**
 * Whether a picked file looks like something the Upload page takes, by its type or extension (the bytes are checked
 * later): JPEG always, the other formats unless `onlyJpeg`. A file with neither a type nor an extension (some phone
 * pickers) is let through for its own bytes to decide. Used to leave RAW, XMP, video and the like out of a drop
 * instead of failing the whole batch.
 */
export function looksUploadable(file, onlyJpeg = false) {
  const ext = /\.([^.\\/]+)$/.exec(file.name || "")?.[1]?.toLowerCase() || "";
  const type = (file.type || "").toLowerCase();
  if (type === "image/jpeg" || ["jpg", "jpeg", "jpe"].includes(ext)) return true;
  const other = ["image/heic", "image/heif", "image/png", "image/gif", "image/webp", "image/avif"].includes(type) || ["heic", "heif", "png", "gif", "webp", "avif"].includes(ext);
  if (other) return !onlyJpeg;
  return !type && !ext;
}

// ---------- PNG ----------
let crcTable = null;
function crc32(u8, from, to) {
  if (!crcTable) { crcTable = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; } }
  let c = 0xffffffff;
  for (let i = from; i < to; i++) c = crcTable[(c ^ u8[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const PNG_META = new Set(["eXIf", "tEXt", "zTXt", "iTXt"]);
/** PNG chunks: [{ type, dataStart, dataEnd }] (to the end of the buffer, or IEND). */
function* pngChunks(u8) {
  let o = 8;
  while (o + 12 <= u8.length) {
    const len = u32(u8, o), type = ascii(u8, o + 4, 4);
    if (o + 12 + len > u8.length) return;
    yield { type, start: o, dataStart: o + 8, dataEnd: o + 8 + len };
    if (type === "IEND") return;
    o += 12 + len;
  }
}
function readPng(u8) {
  const out = { camera: {}, scannedAt: null };
  for (const c of pngChunks(u8)) {
    if (c.type === "eXIf") {
      const exif = readExif(u8, c.dataStart, c.dataEnd);
      out.scannedAt = exifDateToIso(exif.dateTimeOriginal) || out.scannedAt;
      if (exif.lat !== undefined) Object.assign(out.camera, { lat: exif.lat, lng: exif.lng });
    } else if (c.type === "iTXt" && ascii(u8, c.dataStart, 17) === "XML:com.adobe.xmp") {
      const loc = readXmpLocation(new TextDecoder().decode(u8.subarray(c.dataStart, c.dataEnd)));
      if (loc) Object.assign(out.camera, loc);
    }
  }
  if (out.scannedAt) out.camera.date = out.scannedAt;
  return out;
}

// ---------- WebP ----------
function* webpChunks(u8) {
  let o = 12;
  while (o + 8 <= u8.length) {
    const type = ascii(u8, o, 4), len = le32(u8, o + 4);
    const end = Math.min(o + 8 + len, u8.length);
    yield { type, dataStart: o + 8, dataEnd: end };
    o += 8 + len + (len & 1);
  }
}
const WEBP_META = new Set(["EXIF", "XMP "]);
function readWebp(u8) {
  const out = { camera: {}, scannedAt: null };
  for (const c of webpChunks(u8)) {
    if (c.type === "EXIF") {
      const at = c.dataStart + (ascii(u8, c.dataStart, 6) === "Exif\0\0" ? 6 : 0); // some writers keep the JPEG-style prefix
      const exif = readExif(u8, at, c.dataEnd);
      out.scannedAt = exifDateToIso(exif.dateTimeOriginal) || out.scannedAt;
      if (exif.lat !== undefined) Object.assign(out.camera, { lat: exif.lat, lng: exif.lng });
    } else if (c.type === "XMP ") {
      const loc = readXmpLocation(new TextDecoder().decode(u8.subarray(c.dataStart, c.dataEnd)));
      if (loc) Object.assign(out.camera, loc);
    }
  }
  if (out.scannedAt) out.camera.date = out.scannedAt;
  return out;
}

// ---------- GIF ----------
/** The data bytes of GIF comment and XMP blocks: [{ from, to, kind }] (the length bytes between are left alone). */
function gifMetadataRanges(u8) {
  const out = [];
  if (u8.length < 13) return out;
  let o = 13 + (u8[10] & 0x80 ? 3 * (1 << ((u8[10] & 7) + 1)) : 0);
  const subBlocks = (kind) => {
    while (o < u8.length && u8[o] !== 0) {
      if (kind) out.push({ from: o + 1, to: Math.min(o + 1 + u8[o], u8.length), kind });
      o += 1 + u8[o];
    }
    o++; // the terminating zero
  };
  while (o < u8.length && u8[o] !== 0x3b) {
    if (u8[o] === 0x21) { // extension
      const label = u8[o + 1];
      o += 2;
      if (label === 0xfe) subBlocks("Comment");
      else if (label === 0xff) {
        const isXmp = ascii(u8, o + 1, 11) === "XMP DataXMP";
        o += 1 + u8[o]; // the application id block
        subBlocks(isXmp ? "XMP" : null);
      } else subBlocks(null);
    } else if (u8[o] === 0x2c) { // image: descriptor, optional local colour table, LZW size, data
      const packed = u8[o + 9];
      o += 10 + (packed & 0x80 ? 3 * (1 << ((packed & 7) + 1)) : 0) + 1;
      subBlocks(null);
    } else break; // not a GIF we understand
  }
  return out;
}

// ---------- the common entry points ----------
const zeroed = (u8, ranges) => {
  const live = ranges.filter((r) => u8.subarray(r.from, r.to).some((b) => b));
  if (!live.length) return { bytes: u8, removed: [] };
  const bytes = u8.slice();
  for (const r of live) bytes.fill(0, r.from, r.to);
  return { bytes, removed: [...new Set(live.map((r) => r.kind))] };
};

/**
 * Take a file apart for upload: the same bytes with the camera's metadata blanked in place, what was blanked, and what the
 * camera recorded: { bytes, removed, camera, scannedAt, source }. (`camera` is { date, lat, lng, location, city… } as
 * stripJpeg gives it, for sites that use the camera's data.) Only for the non-JPEG formats; JPEG has stripJpeg.
 */
export function stripPhoto(u8, format = sniff(u8)) {
  if (format === "heic" || format === "avif") {
    const m = readHeicMetadata(u8);
    return { ...stripHeic(u8), camera: m.camera, scannedAt: m.scannedAt, source: m.source };
  }
  if (format === "png") {
    const m = readPng(u8);
    const ranges = [...pngChunks(u8)].filter((c) => PNG_META.has(c.type)).map((c) => ({ from: c.dataStart, to: c.dataEnd, kind: c.type === "eXIf" ? "Exif" : "text", crcAt: c.dataEnd, typeAt: c.dataStart - 4 }));
    const z = zeroed(u8, ranges);
    if (z.bytes !== u8) for (const r of ranges) { // a PNG chunk ends in a CRC of its type and data: recompute it for the blanked ones
      const at = r.crcAt, c = crc32(z.bytes, r.typeAt, r.to);
      z.bytes.set([c >>> 24, (c >>> 16) & 255, (c >>> 8) & 255, c & 255], at);
    }
    return { ...z, camera: m.camera, scannedAt: m.scannedAt, source: null };
  }
  if (format === "webp") {
    const m = readWebp(u8);
    return { ...zeroed(u8, [...webpChunks(u8)].filter((c) => WEBP_META.has(c.type)).map((c) => ({ from: c.dataStart, to: c.dataEnd, kind: c.type === "EXIF" ? "Exif" : "XMP" }))), camera: m.camera, scannedAt: m.scannedAt, source: null };
  }
  if (format === "gif") return { ...zeroed(u8, gifMetadataRanges(u8)), camera: {}, scannedAt: null, source: null };
  throw new Error(`Not a photo format with a stripper: ${format}`);
}

/**
 * Check a stored file's prefix (and, where the container says so, other ranges, via `read(offset, length)`) holds no
 * metadata, as checkStripped does for a JPEG's header. Returns null if clean, or a reason. Like that check it looks at
 * the start of the file (the first 256 KB, where cameras and editors put metadata), not at the whole of a large PNG.
 */
export async function checkPhotoStripped(format, head, read) {
  if (sniff(head) !== format) return `Not a ${LABEL[format] || format} file`;
  if (format === "heic" || format === "avif") return checkHeicStripped(head, read);
  const dirty = (ranges) => ranges.find((r) => head.subarray(r.from, r.to).some((b) => b));
  let bad = null;
  if (format === "png") bad = dirty([...pngChunks(head)].filter((c) => PNG_META.has(c.type)).map((c) => ({ from: c.dataStart, to: c.dataEnd })));
  if (format === "webp") bad = dirty([...webpChunks(head)].filter((c) => WEBP_META.has(c.type)).map((c) => ({ from: c.dataStart, to: c.dataEnd })));
  if (format === "gif") bad = dirty(gifMetadataRanges(head));
  return bad ? `Metadata left in file (${LABEL[format]})` : null;
}
