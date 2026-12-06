import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import zlib from "node:zlib";
import { sniff, stripPhoto, checkPhotoStripped, looksUploadable } from "../public/js/lib/formats.js";
import { base } from "./helpers.mjs";

const file = (name) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const heic = () => file("camera.heic");
const fixtures = { png: file("formats/camera.png"), webp: file("formats/camera.webp"), gif: file("formats/camera.gif"), avif: file("formats/camera.avif") };
const whole = (u8) => async (o, n) => u8.subarray(o, o + n);

test("each format is recognised by its first bytes", () => {
  assert.equal(sniff(base()), "jpeg");
  assert.equal(sniff(heic()), "heic");
  for (const [format, bytes] of Object.entries(fixtures)) assert.equal(sniff(bytes), format);
  assert.equal(sniff(new Uint8Array(64)), null);
  assert.equal(sniff(new TextEncoder().encode("II*\0 TIFF-ish, or a RAW")), null);
});

test("PNG: camera date and place are read, the metadata chunks are blanked, and every chunk's checksum is still right", async () => {
  const input = fixtures.png;
  const s = stripPhoto(input);
  assert.equal(s.scannedAt, "2026-11-30T14:05:09");
  assert.equal(s.camera.lat, 47.6);
  assert.deepEqual([...s.removed].sort(), ["Exif", "text"]);
  assert.equal(s.bytes.length, input.length);
  // Walk the chunks: each CRC covers its type and data.
  const dv = new DataView(s.bytes.buffer, s.bytes.byteOffset, s.bytes.length);
  let o = 8, types = [];
  while (o < s.bytes.length) {
    const len = dv.getUint32(o), type = Buffer.from(s.bytes.subarray(o + 4, o + 8)).toString("latin1");
    types.push(type);
    assert.equal(dv.getUint32(o + 8 + len), zlib.crc32(s.bytes.subarray(o + 4, o + 8 + len)), `${type} checksum`);
    if (["eXIf", "tEXt", "zTXt", "iTXt"].includes(type)) assert.ok(s.bytes.subarray(o + 8, o + 8 + len).every((b) => b === 0), `${type} blank`);
    o += 12 + len;
  }
  assert.ok(types.includes("eXIf") && types.includes("IDAT") && types.at(-1) === "IEND", "same chunks");
  assert.equal(stripPhoto(s.bytes).bytes, s.bytes, "stripping twice changes nothing");
  assert.equal(await checkPhotoStripped("png", input, whole(input)), "Metadata left in file (PNG)");
  assert.equal(await checkPhotoStripped("png", s.bytes, whole(s.bytes)), null);
});

test("WebP: Exif is read and blanked in place", async () => {
  const input = fixtures.webp;
  const s = stripPhoto(input);
  assert.equal(s.scannedAt, "2026-11-30T14:05:09");
  assert.equal(s.camera.lng, -122.3);
  assert.deepEqual(s.removed, ["Exif"]);
  assert.equal(s.bytes.length, input.length);
  assert.equal(stripPhoto(s.bytes).scannedAt, null);
  assert.equal(await checkPhotoStripped("webp", input, whole(input)), "Metadata left in file (WebP)");
  assert.equal(await checkPhotoStripped("webp", s.bytes, whole(s.bytes)), null);
});

test("GIF: comments are blanked, the picture is untouched", async () => {
  const input = fixtures.gif;
  const s = stripPhoto(input);
  assert.deepEqual(s.removed, ["Comment"]);
  assert.equal(s.bytes.length, input.length);
  assert.ok(!Buffer.from(s.bytes).includes("GPS 47.6"));
  assert.ok(Buffer.from(input).includes("GPS 47.6"));
  assert.equal(await checkPhotoStripped("gif", input, whole(input)), "Metadata left in file (GIF)");
  assert.equal(await checkPhotoStripped("gif", s.bytes, whole(s.bytes)), null);
});

test("AVIF is handled like HEIC (same container)", async () => {
  const input = fixtures.avif;
  const s = stripPhoto(input);
  assert.ok(s.removed.includes("Exif"));
  assert.equal(s.scannedAt, "2026-11-30T14:05:09");
  assert.equal(await checkPhotoStripped("avif", s.bytes, whole(s.bytes)), null);
  assert.match(await checkPhotoStripped("avif", input, whole(input)), /Metadata left/);
});

test("a stored file must be the format it says, and have nothing left", async () => {
  assert.equal(await checkPhotoStripped("png", fixtures.gif, whole(fixtures.gif)), "Not a PNG file");
  assert.equal(await checkPhotoStripped("heic", fixtures.png, whole(fixtures.png)), "Not a HEIC file");
});

test("which picked files the Upload page takes, and which it leaves out of a drop", () => {
  const f = (name, type = "") => ({ name, type });
  for (const n of ["IMG_1.JPG", "a.jpeg", "IMG_2.HEIC", "IMG_2.heif", "shot.png", "anim.GIF", "p.webp", "p.avif"]) assert.ok(looksUploadable(f(n)), n);
  assert.ok(looksUploadable(f("x", "image/png")));
  for (const n of ["IMG_3.CR2", "IMG_3.xmp", "IMG_4.MOV", "scan.tif", "pic.bmp", "icon.svg", "notes.txt"]) assert.ok(!looksUploadable(f(n)), n);
  assert.ok(!looksUploadable(f("IMG_4", "video/quicktime")));
  assert.ok(looksUploadable(f("image", "")), "no name or type to go by: the bytes decide");
  // "Only JPEG" leaves out everything else.
  assert.ok(looksUploadable(f("a.jpg"), true));
  for (const n of ["a.heic", "a.HEIF", "a.png", "a.gif", "a.webp", "a.avif"]) assert.ok(!looksUploadable(f(n), true), n);
});
