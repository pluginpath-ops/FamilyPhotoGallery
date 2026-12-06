// Builds the APP1 EXIF and APP1 XMP segments that get spliced into downloads.
// Pure functions (no Worker APIs) so they can be unit-tested in Node.

const enc = new TextEncoder();
// The XMP namespace for this app's own fields (gm:dateText etc.). It is only an identifier: keep it unchanged so
// every download, old and new, uses the same one.
export const XMP_NS = "https://gmcnamer.com/ns/photos/1.0/";
const SOURCE = "family-photo-gallery"; // default; downloads pass the serving host as `source`

// ---------- EXIF (TIFF, big-endian) ----------
const TYPE = { BYTE: 1, ASCII: 2, SHORT: 3, LONG: 4, RATIONAL: 5, UNDEFINED: 7 };
const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1 };

function asciiBytes(s, max = 4000) {
  let b = enc.encode(s);
  if (b.length > max) b = b.subarray(0, max);
  const out = new Uint8Array(b.length + 1);
  out.set(b);
  return out;
}

/** entries: [{ tag, type, count, bytes? (raw value), value? (number for SHORT/LONG) }] */
function ifdSize(entries) {
  let size = 2 + entries.length * 12 + 4;
  for (const e of entries) {
    const n = e.count * TYPE_SIZE[e.type];
    if (n > 4) size += n + (n & 1);
  }
  return size;
}

function writeIfd(view, u8, offset, entries) {
  entries.sort((a, b) => a.tag - b.tag);
  view.setUint16(offset, entries.length);
  let data = offset + 2 + entries.length * 12 + 4;
  entries.forEach((e, i) => {
    const at = offset + 2 + i * 12;
    view.setUint16(at, e.tag);
    view.setUint16(at + 2, e.type);
    view.setUint32(at + 4, e.count);
    const n = e.count * TYPE_SIZE[e.type];
    if (e.bytes) {
      if (n <= 4) u8.set(e.bytes, at + 8);
      else {
        view.setUint32(at + 8, data);
        u8.set(e.bytes, data);
        data += n + (n & 1);
      }
    } else if (e.type === TYPE.SHORT) view.setUint16(at + 8, e.value);
    else view.setUint32(at + 8, e.value);
  });
  view.setUint32(offset + 2 + entries.length * 12, 0); // no next IFD
}

function rationals(pairs) {
  const b = new Uint8Array(pairs.length * 8);
  const v = new DataView(b.buffer);
  pairs.forEach(([n, d], i) => { v.setUint32(i * 8, n); v.setUint32(i * 8 + 4, d); });
  return b;
}

function dms(deg) {
  const a = Math.abs(deg);
  const d = Math.floor(a);
  const mFloat = (a - d) * 60;
  const m = Math.floor(mFloat);
  const s = Math.round((mFloat - m) * 60 * 10000);
  return rationals([[d, 1], [m, 1], [s, 10000]]);
}

/**
 * Build the full APP1 EXIF segment (marker included).
 * opts: { description, orientation, dateTimeOriginal ("YYYY:MM:DD HH:MM:SS"), lat, lng }
 */
export function buildExifSegment({ description, orientation = 1, dateTimeOriginal, lat, lng, width, height, source = SOURCE }) {
  const ifd0 = [];
  if (description) { const b = asciiBytes(description); ifd0.push({ tag: 0x010e, type: TYPE.ASCII, count: b.length, bytes: b }); }
  ifd0.push({ tag: 0x0112, type: TYPE.SHORT, count: 1, value: orientation || 1 });
  const sw = asciiBytes(source);
  ifd0.push({ tag: 0x0131, type: TYPE.ASCII, count: sw.length, bytes: sw });
  ifd0.push({ tag: 0x0213, type: TYPE.SHORT, count: 1, value: 1 }); // YCbCrPositioning: centred (required by the EXIF spec)

  // The tags the EXIF spec requires for a JPEG, so `exiftool -validate` passes.
  const exif = [
    { tag: 0x9000, type: TYPE.UNDEFINED, count: 4, bytes: enc.encode("0232") },
    { tag: 0x9101, type: TYPE.UNDEFINED, count: 4, bytes: new Uint8Array([1, 2, 3, 0]) }, // YCbCr
    { tag: 0xa001, type: TYPE.SHORT, count: 1, value: 0xffff }, // ColorSpace: uncalibrated (the embedded ICC profile rules)
  ];
  if (width && height) {
    exif.push({ tag: 0xa002, type: TYPE.LONG, count: 1, value: width });
    exif.push({ tag: 0xa003, type: TYPE.LONG, count: 1, value: height });
  }
  if (dateTimeOriginal) {
    const b = asciiBytes(dateTimeOriginal);
    exif.push({ tag: 0x9003, type: TYPE.ASCII, count: b.length, bytes: b });
  }
  const gps = [];
  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    gps.push({ tag: 0x0000, type: TYPE.BYTE, count: 4, bytes: new Uint8Array([2, 3, 0, 0]) });
    gps.push({ tag: 0x0001, type: TYPE.ASCII, count: 2, bytes: asciiBytes(lat >= 0 ? "N" : "S") });
    gps.push({ tag: 0x0002, type: TYPE.RATIONAL, count: 3, bytes: dms(lat) });
    gps.push({ tag: 0x0003, type: TYPE.ASCII, count: 2, bytes: asciiBytes(lng >= 0 ? "E" : "W") });
    gps.push({ tag: 0x0004, type: TYPE.RATIONAL, count: 3, bytes: dms(lng) });
  }
  if (exif.length) ifd0.push({ tag: 0x8769, type: TYPE.LONG, count: 1, value: 0 });
  if (gps.length) ifd0.push({ tag: 0x8825, type: TYPE.LONG, count: 1, value: 0 });

  const ifd0At = 8;
  const exifAt = ifd0At + ifdSize(ifd0);
  const gpsAt = exifAt + (exif.length ? ifdSize(exif) : 0);
  const tiffLen = gpsAt + (gps.length ? ifdSize(gps) : 0);
  for (const e of ifd0) {
    if (e.tag === 0x8769) e.value = exifAt;
    if (e.tag === 0x8825) e.value = gpsAt;
  }

  const segLen = 2 + 6 + tiffLen; // length field counts itself
  const out = new Uint8Array(2 + segLen);
  const view = new DataView(out.buffer);
  out.set([0xff, 0xe1], 0);
  view.setUint16(2, segLen);
  out.set(enc.encode("Exif\0\0"), 4);
  const tiff = new Uint8Array(out.buffer, 10, tiffLen);
  const tv = new DataView(out.buffer, 10, tiffLen);
  tiff.set([0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8]); // "MM", 42, IFD0 at 8
  writeIfd(tv, tiff, ifd0At, ifd0);
  if (exif.length) writeIfd(tv, tiff, exifAt, exif);
  if (gps.length) writeIfd(tv, tiff, gpsAt, gps);
  if (segLen > 0xffff) throw new Error("EXIF segment too large");
  return out;
}

// ---------- XMP ----------
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const bag = (tag, items) => items.length ? `<${tag}><rdf:Bag>${items.map((i) => `<rdf:li>${esc(i)}</rdf:li>`).join("")}</rdf:Bag></${tag}>` : "";
const alt = (tag, text) => text ? `<${tag}><rdf:Alt><rdf:li xml:lang="x-default">${esc(text)}</rdf:li></rdf:Alt></${tag}>` : "";
const simple = (tag, v) => (v === null || v === undefined || v === "") ? "" : `<${tag}>${esc(v)}</${tag}>`;

/** XMP GPS coordinate: "41,24.5000N" */
export function xmpCoord(v, pos, neg) {
  const a = Math.abs(v);
  const d = Math.floor(a);
  return `${d},${((a - d) * 60).toFixed(4)}${v >= 0 ? pos : neg}`;
}

/**
 * A point (someone marked where the face finder found no face) as a face region: a small square, 2% of the picture's
 * shorter side, centred on the point and kept inside the picture. MWG allows a bare point (x, y with no w, h), but
 * most programs that read regions skip one, so a tiny square keeps the name where it is. `rw` × `rh` is the upright
 * picture's size (only its shape matters). Returns { x, y, w, h }, top-left, normalised.
 */
export function pointRegion(pt, rw, rh, size = 0.02) {
  const side = size * Math.min(rw, rh);
  const w = side / rw, h = side / rh;
  const clamp = (v, d) => Math.min(1 - d, Math.max(0, v - d / 2));
  return { x: clamp(pt.x, w), y: clamp(pt.y, h), w, h };
}

/**
 * p: export record { id, caption, date_text, date_from, date_to, date_precision, date_iso, place, city, state,
 *     country, lat, lng, people: [names], tags: [strings], width, height, faces: [{x,y,w,h,name}] }
 * Face boxes are normalised to the stored (unrotated) pixels, top-left origin.
 */
export function buildXmp(p, exportedAt = new Date().toISOString()) {
  const people = p.people || [];
  const tags = p.tags || [];
  const hasGeo = Number.isFinite(p.lat) && Number.isFinite(p.lng);
  const loc = (p.place || p.city || p.state || p.country || hasGeo)
    ? `<Iptc4xmpExt:LocationShown><rdf:Bag><rdf:li rdf:parseType="Resource">${alt("Iptc4xmpExt:LocationName", p.place)}${simple("Iptc4xmpExt:City", p.city)}${simple("Iptc4xmpExt:ProvinceState", p.state)}${simple("Iptc4xmpExt:CountryName", p.country)}${hasGeo ? simple("exif:GPSLatitude", xmpCoord(p.lat, "N", "S")) + simple("exif:GPSLongitude", xmpCoord(p.lng, "E", "W")) : ""}</rdf:li></rdf:Bag></Iptc4xmpExt:LocationShown>`
    : "";
  const faces = (p.faces || []).filter((f) => f.w > 0 && f.h > 0);
  const rw = p.region_w || p.width, rh = p.region_h || p.height;
  const regions = faces.length && rw && rh
    ? `<mwg-rs:Regions rdf:parseType="Resource"><mwg-rs:AppliedToDimensions stDim:w="${rw}" stDim:h="${rh}" stDim:unit="pixel"/><mwg-rs:RegionList><rdf:Bag>${faces.map((f) =>
        `<rdf:li rdf:parseType="Resource">${f.name ? `<mwg-rs:Name>${esc(f.name)}</mwg-rs:Name>` : ""}<mwg-rs:Type>Face</mwg-rs:Type><mwg-rs:Area stArea:x="${(f.x + f.w / 2).toFixed(5)}" stArea:y="${(f.y + f.h / 2).toFixed(5)}" stArea:w="${f.w.toFixed(5)}" stArea:h="${f.h.toFixed(5)}" stArea:unit="normalized"/></rdf:li>`).join("")}</rdf:Bag></mwg-rs:RegionList></mwg-rs:Regions>`
    : "";
  const body = [
    alt("dc:description", p.caption),
    // A "when" that isn't a date ("Thanksgiving", "Grandma's wedding") has no date tag to go in, and viewers don't show the
    // custom gm:DateText, so it's also a keyword: Photos, Preview and Lightroom then show and search it.
    bag("dc:subject", [...new Set([...tags, ...people, ...(p.date_text && !p.date_from ? [p.date_text] : [])])]),
    bag("lr:hierarchicalSubject", [...people.map((n) => `People|${n}`), ...tags.map((t) => `Tags|${t}`)]),
    simple("photoshop:DateCreated", p.date_iso),
    simple("photoshop:City", p.city),
    simple("photoshop:State", p.state),
    simple("photoshop:Country", p.country),
    simple("Iptc4xmpCore:Location", p.place),
    bag("Iptc4xmpExt:PersonInImage", people),
    loc,
    regions,
    simple("gm:DateText", p.date_text),
    simple("gm:DatePrecision", p.date_from ? p.date_precision : null),
    simple("gm:DateFrom", p.date_from),
    simple("gm:DateTo", p.date_to),
    simple("gm:ArchiveId", p.id),
    simple("gm:Source", p.source || SOURCE),
    simple("gm:ExportedAt", exportedAt),
  ].join("");
  return `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about=""
 xmlns:dc="http://purl.org/dc/elements/1.1/"
 xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/"
 xmlns:lr="http://ns.adobe.com/lightroom/1.0/"
 xmlns:exif="http://ns.adobe.com/exif/1.0/"
 xmlns:Iptc4xmpCore="http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/"
 xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/"
 xmlns:mwg-rs="http://www.metadataworkinggroup.com/schemas/regions/"
 xmlns:stDim="http://ns.adobe.com/xap/1.0/sType/Dimensions#"
 xmlns:stArea="http://ns.adobe.com/xmp/sType/Area#"
 xmlns:gm="${XMP_NS}">${body}</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;
}

export function buildXmpSegment(xml) {
  const header = enc.encode("http://ns.adobe.com/xap/1.0/\0");
  const body = enc.encode(xml);
  const segLen = 2 + header.length + body.length;
  if (segLen > 0xffff) throw new Error("XMP too large");
  const out = new Uint8Array(2 + segLen);
  out[0] = 0xff; out[1] = 0xe1;
  out[2] = segLen >> 8; out[3] = segLen & 0xff;
  out.set(header, 4);
  out.set(body, 4 + header.length);
  return out;
}

/** The bytes that replace the original SOI: SOI + EXIF + XMP. The original (minus its SOI) follows. */
export function buildHeader(p, exportedAt) {
  // Keep EXIF ImageDescription identical to XMP dc:description, as MWG recommends.
  const exif = buildExifSegment({
    description: p.caption || undefined,
    orientation: p.orientation || 1,
    dateTimeOriginal: p.date_precision === "day" && p.date_from ? `${p.date_from.replace(/-/g, ":")} 00:00:00` : undefined,
    lat: p.lat, lng: p.lng, width: p.width, height: p.height, source: p.source || SOURCE,
  });
  let xml = buildXmp(p, exportedAt);
  if (enc.encode(xml).length > 65000) xml = buildXmp({ ...p, faces: [] }, exportedAt);
  if (enc.encode(xml).length > 65000) xml = buildXmp({ ...p, faces: [], caption: String(p.caption).slice(0, 8000) }, exportedAt);
  const xmp = buildXmpSegment(xml);
  const out = new Uint8Array(2 + exif.length + xmp.length);
  out[0] = 0xff; out[1] = 0xd8;
  out.set(exif, 2);
  out.set(xmp, 2 + exif.length);
  return out;
}
