// Pure JPEG helpers, shared by the browser (upload) and the Worker (verification).
// No DOM or Node APIs: input and output are Uint8Arrays.

const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const ascii = (u8, start, len) => String.fromCharCode(...u8.subarray(start, start + len));

export function isJpeg(u8) {
  return u8.length > 4 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff;
}

/** Name a header segment, e.g. "APP1:Exif", "APP2:ICC_PROFILE", "COM". */
export function segmentName(u8, marker, dataStart, dataEnd) {
  if (marker === 0xfe) return "COM";
  if (marker >= 0xe0 && marker <= 0xef) {
    let id = "";
    for (let i = dataStart; i < Math.min(dataEnd, dataStart + 32) && u8[i] !== 0; i++) id += String.fromCharCode(u8[i]);
    return `APP${marker - 0xe0}:${id}`;
  }
  return `0x${marker.toString(16).toUpperCase()}`;
}

/** Segments we keep in stored originals: the colour profile and Adobe's colour-transform flag. */
export function isAllowedSegment(name) {
  return name.startsWith("APP2:ICC_PROFILE") || name.startsWith("APP14:Adobe");
}

/**
 * Walk header segments up to SOS. Returns { segments, sos } where each segment is
 * { marker, start, end, dataStart, name }. `sos` is the offset of the SOS marker,
 * or -1 if the buffer ends first (truncated prefix).
 */
export function walkHeader(u8) {
  if (!isJpeg(u8)) throw new Error("Not a JPEG file");
  const segments = [];
  let pos = 2;
  while (pos + 4 <= u8.length) {
    if (u8[pos] !== 0xff) throw new Error(`Corrupt JPEG: expected marker at ${pos}`);
    let marker = u8[pos + 1];
    if (marker === 0xff) { pos++; continue; } // fill byte
    if (marker === 0xda) return { segments, sos: pos };
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { pos += 2; continue; }
    if (marker === 0xd9) throw new Error("Corrupt JPEG: EOI before image data");
    const len = (u8[pos + 2] << 8) | u8[pos + 3];
    const end = pos + 2 + len;
    const dataStart = pos + 4;
    segments.push({ marker, start: pos, end, dataStart, name: segmentName(u8, marker, dataStart, Math.min(end, u8.length)) });
    pos = end;
  }
  return { segments, sos: -1 };
}

/** Find the end of the image (offset just past EOI), starting at the SOS marker. */
export function findEoi(u8, sos) {
  let i = sos;
  // Skip the SOS header itself.
  i += 2 + ((u8[i + 2] << 8) | u8[i + 3]);
  for (;;) {
    i = u8.indexOf(0xff, i);
    if (i < 0 || i + 1 >= u8.length) return u8.length; // no EOI: keep everything
    const m = u8[i + 1];
    if (m === 0x00 || m === 0xff || (m >= 0xd0 && m <= 0xd7)) { i += m === 0xff ? 1 : 2; continue; }
    if (m === 0xd9) return i + 2;
    // A marker segment between progressive scans (DHT, SOS, DQT, DRI...): skip its payload.
    if (i + 3 < u8.length) i += 2 + ((u8[i + 2] << 8) | u8[i + 3]);
    else return u8.length;
  }
}

/** Minimal TIFF/EXIF reader: Orientation, DateTimeOriginal and GPS position. */
export function readExif(u8, tiffStart, tiffEnd) {
  const out = {};
  if (tiffEnd - tiffStart < 8) return out;
  const le = u8[tiffStart] === 0x49;
  const u16 = (o) => (o + 2 > tiffEnd ? 0 : le ? u8[o] | (u8[o + 1] << 8) : (u8[o] << 8) | u8[o + 1]);
  const u32 = (o) =>
    o + 4 > tiffEnd ? 0 : le
      ? (u8[o] | (u8[o + 1] << 8) | (u8[o + 2] << 16) | (u8[o + 3] << 24)) >>> 0
      : ((u8[o] << 24) | (u8[o + 1] << 16) | (u8[o + 2] << 8) | u8[o + 3]) >>> 0;
  const readIfd = (off, visit) => {
    const at = tiffStart + off;
    if (off < 8 || at + 2 > tiffEnd) return;
    const n = u16(at);
    for (let k = 0; k < n && k < 512; k++) {
      const e = at + 2 + k * 12;
      if (e + 12 > tiffEnd) return;
      visit(u16(e), u16(e + 2), u32(e + 4), e + 8);
    }
  };
  let exifIfd = 0, gpsIfd = 0;
  readIfd(u32(tiffStart + 4), (tag, type, count, valueAt) => {
    if (tag === 0x0112) out.orientation = u16(valueAt);
    if (tag === 0x8769) exifIfd = u32(valueAt);
    if (tag === 0x8825) gpsIfd = u32(valueAt);
  });
  if (gpsIfd) {
    const g = {};
    readIfd(gpsIfd, (tag, type, count, valueAt) => {
      if ((tag === 1 || tag === 3) && type === 2) g[tag] = String.fromCharCode(u8[valueAt]);
      if ((tag === 2 || tag === 4) && type === 5 && count === 3) {
        const at = tiffStart + u32(valueAt);
        const r = (k) => { const d = u32(at + k * 8 + 4); return d ? u32(at + k * 8) / d : NaN; };
        g[tag] = r(0) + r(1) / 60 + r(2) / 3600;
      }
    });
    if (Number.isFinite(g[2]) && Number.isFinite(g[4]) && (g[2] || g[4])) {
      out.lat = Math.round((g[1] === "S" ? -g[2] : g[2]) * 1e6) / 1e6;
      out.lng = Math.round((g[3] === "W" ? -g[4] : g[4]) * 1e6) / 1e6;
    }
  }
  if (exifIfd) {
    readIfd(exifIfd, (tag, type, count, valueAt) => {
      if (tag === 0x9003 && type === 2 && count >= 19) {
        const s = tiffStart + u32(valueAt);
        if (s + 19 <= tiffEnd) out.dateTimeOriginal = ascii(u8, s, 19);
      }
    });
  }
  return out;
}

const XMP_ID = "http://ns.adobe.com/xap/1.0/";
const unxml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, "&");
/**
 * Location names Lightroom writes into XMP when it has looked up an address (IPTC Location, City, State, Country).
 * Handles both attribute (photoshop:City="…") and element (<photoshop:City>…</photoshop:City>) forms.
 */
export function readXmpLocation(xmp) {
  const get = (name) => {
    const m = new RegExp(`${name}="([^"]*)"`).exec(xmp) || new RegExp(`<${name}>([^<]*)</${name}>`).exec(xmp);
    return m && m[1].trim() ? unxml(m[1].trim()) : null;
  };
  const out = { location: get("Iptc4xmpCore:Location"), city: get("photoshop:City"), state: get("photoshop:State"), country: get("photoshop:Country") };
  return Object.values(out).some(Boolean) ? out : null;
}

/**
 * Where an export came from, for going back to the raw file later: { raw, document_id, original_document_id }, or null.
 * Lightroom writes the raw file's name as crs:RawFileName (with "All Metadata", which includes Camera Raw info) and
 * often xmpMM:PreservedFileName or a DerivedFrom file path; the document ids tie it to the raw in a catalog even
 * after renaming.
 */
export function readXmpSource(xmp) {
  const get = (name) => {
    const m = new RegExp(`${name}="([^"]*)"`).exec(xmp) || new RegExp(`<${name}>([^<]*)</${name}>`).exec(xmp);
    return m && m[1].trim() ? unxml(m[1].trim()) : null;
  };
  const path = get("stRef:filePath");
  const raw = get("crs:RawFileName") || get("xmpMM:PreservedFileName") || (path ? path.split(/[\\/]/).pop() : null);
  const out = { raw, document_id: get("xmpMM:DocumentID"), original_document_id: get("xmpMM:OriginalDocumentID") || get("stRef:originalDocumentID") };
  return Object.values(out).some(Boolean) ? out : null;
}

/** "2026:11:30 14:05:09" -> ISO string, or null. */
export function exifDateToIso(s) {
  const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s || "");
  if (!m || m[1] === "0000") return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
}

/**
 * Losslessly strip a JPEG: drop every APPn and COM segment except ICC and Adobe,
 * and anything after EOI (MPF secondary images, trailers). Entropy-coded data is untouched.
 * Returns { bytes, width, height, orientation, scannedAt, removed, camera, source }.
 */
export function stripJpeg(u8) {
  const { segments, sos } = walkHeader(u8);
  if (sos < 0) throw new Error("Corrupt JPEG: no image data");
  const eoi = findEoi(u8, sos);
  const keep = [];
  const removed = [];
  let width = 0, height = 0, orientation = 1, scannedAt = null, sawExif = false, sawXmp = false;
  const camera = {}; // what the camera and Lightroom recorded, for sites that use it (the stored file keeps none of it)
  let xmpText = ""; // main XMP packet plus any extended XMP (big Lightroom packets spill Camera Raw settings into it)
  for (const s of segments) {
    const isMeta = (s.marker >= 0xe0 && s.marker <= 0xef) || s.marker === 0xfe;
    if (s.name.startsWith("APP1:Exif") && !sawExif) {
      sawExif = true; // only the first EXIF block counts, as in every reader
      const exif = readExif(u8, s.dataStart + 6, s.end);
      if (exif.orientation >= 1 && exif.orientation <= 8) orientation = exif.orientation;
      scannedAt = exifDateToIso(exif.dateTimeOriginal) || scannedAt;
      if (scannedAt) camera.date = scannedAt;
      if (exif.lat !== undefined) Object.assign(camera, { lat: exif.lat, lng: exif.lng });
    }
    if (s.name === `APP1:${XMP_ID}` && !sawXmp) {
      sawXmp = true;
      const text = new TextDecoder().decode(u8.subarray(s.dataStart + XMP_ID.length + 1, s.end));
      const loc = readXmpLocation(text);
      if (loc) Object.assign(camera, loc);
      xmpText += text;
    }
    // Extended XMP: id (35 bytes with its NUL), then a 32-byte GUID, total length and offset (4 bytes each), then a chunk.
    if (s.name.startsWith("APP1:http://ns.adobe.com/xmp/ext")) xmpText += new TextDecoder().decode(u8.subarray(s.dataStart + 35 + 40, s.end));
    if (SOF.has(s.marker)) {
      height = (u8[s.dataStart + 1] << 8) | u8[s.dataStart + 2];
      width = (u8[s.dataStart + 3] << 8) | u8[s.dataStart + 4];
    }
    if (isMeta && !isAllowedSegment(s.name)) removed.push(s.name);
    else keep.push(s);
  }
  if (eoi < u8.length) removed.push(`trailer:${u8.length - eoi}B`);
  let size = 2 + (eoi - sos);
  for (const s of keep) size += s.end - s.start;
  const out = new Uint8Array(size);
  out[0] = 0xff; out[1] = 0xd8;
  let p = 2;
  for (const s of keep) { out.set(u8.subarray(s.start, s.end), p); p += s.end - s.start; }
  out.set(u8.subarray(sos, eoi), p);
  return { bytes: out, width, height, orientation, scannedAt, removed, camera, source: xmpText ? readXmpSource(xmpText) : null };
}

/**
 * Check a stored original's prefix contains no metadata segments.
 * Returns null if clean, or a reason string.
 */
export function checkStripped(prefix) {
  let walk;
  try { walk = walkHeader(prefix); } catch (e) { return e.message; }
  if (walk.sos < 0) return "Header too large to verify";
  const bad = walk.segments.filter((s) => ((s.marker >= 0xe0 && s.marker <= 0xef) || s.marker === 0xfe) && !isAllowedSegment(s.name));
  return bad.length ? `Metadata left in file: ${bad.map((s) => s.name).join(", ")}` : null;
}

// EXIF orientation as [quarter turns clockwise, mirrored], meaning:
// to display, first mirror horizontally (if mirrored), then rotate clockwise by `turns`.
const ORIENT = { 1: [0, false], 2: [0, true], 3: [2, false], 4: [2, true], 5: [3, true], 6: [1, false], 7: [1, true], 8: [3, false] };
export function orientationParts(o) { return ORIENT[o] || ORIENT[1]; }
export function orientationFromParts(turns, mirror) {
  turns = ((turns % 4) + 4) % 4;
  for (const [k, [t, m]] of Object.entries(ORIENT)) if (t === turns && m === mirror) return Number(k);
  return 1;
}
/** Rotate an EXIF orientation by `delta` quarter turns clockwise. */
export function rotateOrientation(o, delta) {
  const [t, m] = orientationParts(o);
  return orientationFromParts(t + delta, m);
}
/** True if the orientation swaps width and height. */
export function swapsAxes(o) { return o >= 5 && o <= 8; }
