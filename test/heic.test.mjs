import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isHeic, brands, readStructure, metadataRanges, readHeicMetadata, stripHeic, checkHeicStripped, looksUploadable } from "../public/js/lib/heic.js";
import { isJpeg } from "../public/js/lib/jpeg.js";
import { photoFilename, nameKey } from "../public/js/lib/names.js";
import { base, cameraJpeg } from "./helpers.mjs";

// camera.heic: made with heif-enc from cameraJpeg() (EXIF date 2026-11-30 14:05:09, GPS 47.6, -122.3, plus XMP).
const heic = () => new Uint8Array(readFileSync(new URL("./fixtures/camera.heic", import.meta.url)));
const slice = (u8) => (o, n) => u8.subarray(o, o + n);

test("recognises HEIC by its brand, and not JPEG, AVIF or junk", () => {
  assert.ok(isHeic(heic()));
  assert.ok(brands(heic()).includes("heic"));
  assert.ok(!isHeic(base()) && !isHeic(cameraJpeg()));
  assert.ok(!isHeic(new Uint8Array(0)) && !isHeic(new Uint8Array(40)));
  const avif = new Uint8Array(32);
  avif.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0, 0x6d, 0x69, 0x66, 0x31, 0x61, 0x76, 0x69, 0x66]);
  assert.ok(!isHeic(avif), "AVIF shares the container but is the browser's to open");
});

test("finds the items and the Exif and XMP bytes", () => {
  const st = readStructure(heic());
  assert.ok(st.complete);
  assert.deepEqual(st.items.map((i) => i.type), ["hvc1", "Exif", "mime"]);
  assert.equal(st.primary, 1);
  const kinds = metadataRanges(heic()).map((r) => r.kind);
  assert.deepEqual(kinds, ["Exif", "XMP"]);
});

test("reads the camera's date and location from the HEIC", () => {
  const m = readHeicMetadata(heic());
  assert.equal(m.scannedAt, "2026-11-30T14:05:09");
  assert.equal(m.camera.date, "2026-11-30T14:05:09");
  assert.equal(m.camera.lat, 47.6);
  assert.equal(m.camera.lng, -122.3);
});

test("stripping blanks the metadata in place and leaves everything else byte-identical", async () => {
  const input = heic();
  const s = stripHeic(input);
  assert.deepEqual(s.removed, ["Exif", "XMP"]);
  assert.equal(s.bytes.length, input.length, "same size, so every offset in the file stays valid");
  const blank = new Set();
  for (const r of metadataRanges(input)) for (let i = r.offset; i < r.offset + r.length; i++) blank.add(i);
  for (let i = 0; i < input.length; i++) {
    if (blank.has(i)) assert.equal(s.bytes[i], 0);
    else assert.equal(s.bytes[i], input[i]);
  }
  assert.equal(readStructure(s.bytes).items.length, 3, "still a well-formed file with the same items");
  assert.equal(readHeicMetadata(s.bytes).scannedAt, null);
  assert.deepEqual(readHeicMetadata(s.bytes).camera, {});
  assert.equal(stripHeic(s.bytes).bytes, s.bytes, "stripping twice changes nothing");
  assert.equal(await checkHeicStripped(s.bytes, async () => null), null);
});

test("the server's check refuses a HEIC that still has metadata, and one it can't read", async () => {
  const input = heic();
  assert.match(await checkHeicStripped(input, async (o, n) => input.subarray(o, o + n)), /Metadata left in file: Exif/);
  // Metadata beyond the prefix the server reads is fetched by range; a failed fetch means it can't verify.
  const prefix = input.subarray(0, 4096);
  assert.match(await checkHeicStripped(prefix, async () => null), /too large to verify/);
  assert.match(await checkHeicStripped(prefix, async () => input.subarray(0, 2)), /too large to verify/);
  const clean = stripHeic(input).bytes;
  assert.equal(await checkHeicStripped(clean.subarray(0, 4096), async (o, n) => clean.subarray(o, o + n)), null);
  assert.equal(await checkHeicStripped(base(), async () => null), "Not a HEIC file");
  assert.match(await checkHeicStripped(new Uint8Array(heic().subarray(0, 100)), async () => null), /too large to verify/);
});

test("a prefix cut inside the header is reported incomplete rather than guessed at", () => {
  assert.equal(readStructure(heic().subarray(0, 300)).complete, false);
  assert.equal(readStructure(new Uint8Array(0)).complete, false);
});

test("which picked files the Upload page takes, and which it leaves out of a drop", () => {
  const f = (name, type = "") => ({ name, type });
  assert.ok(looksUploadable(f("IMG_1.JPG", "image/jpeg")));
  assert.ok(looksUploadable(f("a.jpeg")));
  assert.ok(looksUploadable(f("IMG_2.HEIC", "image/heic")));
  assert.ok(looksUploadable(f("IMG_2.heif")));
  assert.ok(!looksUploadable(f("IMG_3.CR2")));
  assert.ok(!looksUploadable(f("IMG_3.xmp", "application/rdf+xml")));
  assert.ok(!looksUploadable(f("IMG_4.MOV", "video/quicktime")));
  assert.ok(!looksUploadable(f("scan.png", "image/png")));
  assert.ok(looksUploadable(f("image", "")), "no name or type to go by: the bytes decide");
  // "Only JPEG" also leaves out HEIC.
  assert.ok(looksUploadable(f("a.jpg"), true));
  assert.ok(!looksUploadable(f("a.heic", "image/heic"), true));
  assert.ok(!looksUploadable(f("a.HEIF"), true));
});

test("a HEIC photo's file name ends .heic, and counts as the same name as its JPEG", () => {
  const p = { id: 7, date_from: "2026-11-30", date_to: "2026-11-30", date_precision: "day", date_iso: "2026-11-30", place: "Lake", people: [] };
  assert.equal(photoFilename(p), "2026-11-30_lake_7.jpg");
  assert.equal(photoFilename({ ...p, ext: "heic" }), "2026-11-30_lake_7.heic");
  assert.equal(photoFilename({ ...p, ext: "jpg" }, "_2048"), "2026-11-30_lake_7_2048.jpg");
  assert.equal(nameKey("IMG_0001.HEIC"), "img_0001");
  assert.equal(nameKey("IMG_0001.heif"), nameKey("IMG_0001.JPG"));
});

test("a HEIC is not mistaken for a JPEG", () => {
  assert.ok(!isJpeg(heic()));
});
