import { readFileSync } from "node:fs";
import { buildExifSegment } from "../src/metadata.js";

export const base = () => new Uint8Array(readFileSync(new URL("./fixtures/base.jpg", import.meta.url)));

const seg = (marker, payload) => {
  const out = new Uint8Array(4 + payload.length);
  out.set([0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]);
  out.set(payload, 4);
  return out;
};

/**
 * A "camera" JPEG: base.jpg (a synthetic image made with Pillow that already has JFIF, Exif, XMP, ICC and a comment)
 * plus our own EXIF with Orientation 6, a camera DateTimeOriginal, GPS, a COM segment and an
 * MPF-style trailer after EOI.
 */
export function cameraJpeg() {
  const b = base();
  const exif = buildExifSegment({ orientation: 6, dateTimeOriginal: "2026:11:30 14:05:09", lat: 47.6, lng: -122.3, description: "Camera junk" });
  const com = seg(0xfe, new TextEncoder().encode("Shot on a camera, serial 12345"));
  const trailer = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
  const out = new Uint8Array(b.length + exif.length + com.length + trailer.length);
  let p = 0;
  out.set(b.subarray(0, 2), p); p += 2;
  out.set(exif, p); p += exif.length;
  out.set(com, p); p += com.length;
  out.set(b.subarray(2), p); p += b.length - 2;
  out.set(trailer, p);
  return out;
}
