import { test } from "node:test";
import assert from "node:assert/strict";
import { stripJpeg, walkHeader, findEoi, checkStripped, rotateOrientation, orientationParts, isJpeg } from "../public/js/lib/jpeg.js";
import { base, cameraJpeg } from "./helpers.mjs";

test("strips every metadata segment except ICC, losslessly", () => {
  const input = cameraJpeg();
  const s = stripJpeg(input);
  const names = walkHeader(s.bytes).segments.map((x) => x.name);
  assert.ok(names.includes("APP2:ICC_PROFILE"), "keeps the colour profile");
  for (const bad of ["APP0:JFIF", "APP1:Exif", "APP1:http://ns.adobe.com/xap/1.0/", "COM"]) {
    assert.ok(!names.includes(bad), `removes ${bad}`);
    assert.ok(s.removed.some((r) => r.startsWith(bad)), `reports ${bad}`);
  }
  assert.equal(checkStripped(s.bytes), null);

  // Entropy-coded image data is byte-identical.
  const sosIn = walkHeader(input).sos, sosOut = walkHeader(s.bytes).sos;
  const eoiIn = findEoi(input, sosIn);
  assert.deepEqual(Buffer.from(s.bytes.subarray(sosOut)), Buffer.from(input.subarray(sosIn, eoiIn)));
  assert.ok(s.removed.some((r) => r.startsWith("trailer:")), "drops data after EOI");
  assert.equal(s.bytes.at(-2), 0xff);
  assert.equal(s.bytes.at(-1), 0xd9);
});

test("reads orientation, size and camera time before stripping", () => {
  const s = stripJpeg(cameraJpeg());
  assert.equal(s.orientation, 6);
  assert.equal(s.scannedAt, "2026-11-30T14:05:09");
  assert.equal(s.width, 1200);
  assert.ok(s.height > 0);
});

test("stripping is idempotent", () => {
  const once = stripJpeg(cameraJpeg()).bytes;
  const twice = stripJpeg(once).bytes;
  assert.deepEqual(Buffer.from(twice), Buffer.from(once));
});

test("checkStripped flags leftovers and truncated headers", () => {
  assert.match(checkStripped(base()), /Metadata left/);
  assert.match(checkStripped(base().subarray(0, 100)), /too large|Corrupt/);
  assert.ok(!isJpeg(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d])));
});

test("orientation arithmetic", () => {
  assert.equal(rotateOrientation(1, 1), 6);
  assert.equal(rotateOrientation(6, 1), 3);
  assert.equal(rotateOrientation(3, 1), 8);
  assert.equal(rotateOrientation(8, 1), 1);
  assert.equal(rotateOrientation(1, -1), 8);
  assert.deepEqual(orientationParts(2), [0, true]);
  assert.equal(rotateOrientation(2, 1), 7);
  assert.equal(rotateOrientation(7, 2), 5);
});

import { nameKey } from "../public/js/lib/names.js";
test("nameKey ignores case, folder and .jpg/.jpeg", () => {
  assert.equal(nameKey("IMG_1234.JPG"), "img_1234");
  assert.equal(nameKey("img_1234.jpeg"), "img_1234");
  assert.equal(nameKey("Trip/Roll 12-03.jpg"), "roll 12-03");
  assert.equal(nameKey("Éclair.jpg"), "Éclair"); // ASCII-only lowercasing, like SQLite lower()
  assert.equal(nameKey(""), null);
});

test("keeps the raw-file link from Lightroom's XMP (main or extended packet), then strips it", () => {
  const b = base();
  const enc = new TextEncoder();
  const app1 = (id, body) => {
    const payload = new Uint8Array([...enc.encode(id), 0, ...body]);
    return new Uint8Array([0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload]);
  };
  const main = app1("http://ns.adobe.com/xap/1.0/", enc.encode(
    '<x:xmpmeta><rdf:Description xmpMM:DocumentID="xmp.did:1f2e" xmpMM:OriginalDocumentID="A1B2C3D4"/></x:xmpmeta>'));
  // Extended XMP: 32-byte GUID, total length, offset, then the chunk (where big packets put Camera Raw settings).
  const ext = app1("http://ns.adobe.com/xmp/extension/", new Uint8Array([...new Uint8Array(40), ...enc.encode('<rdf:Description crs:RawFileName="IMG_1234.CR2"/>')]));
  const u8 = new Uint8Array([...b.subarray(0, 2), ...main, ...ext, ...b.subarray(2)]);
  const s = stripJpeg(u8);
  assert.deepEqual(s.source, { raw: "IMG_1234.CR2", document_id: "xmp.did:1f2e", original_document_id: "A1B2C3D4" });
  assert.equal(checkStripped(s.bytes), null);
  assert.ok(!new TextDecoder().decode(s.bytes).includes("IMG_1234"));
});
