import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripJpeg, readXmpLocation } from "../public/js/lib/jpeg.js";
import { cameraChanges, batchChanges } from "../src/photos.js";
import { base, cameraJpeg } from "./helpers.mjs";

const hasExiftool = (() => { try { execFileSync("exiftool", ["-ver"]); return true; } catch { return false; } })();

test("reads the camera's date and GPS position while stripping", () => {
  const s = stripJpeg(cameraJpeg());
  assert.equal(s.camera.date, "2026-11-30T14:05:09");
  assert.equal(s.camera.lat, 47.6);
  assert.equal(s.camera.lng, -122.3);
});

test("reads GPS and Lightroom's address fields as exiftool writes them", { skip: !hasExiftool && "exiftool not installed" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "photos-cam-"));
  const f = join(dir, "lr.jpg");
  writeFileSync(f, base());
  execFileSync("exiftool", ["-q", "-overwrite_original", "-all=",
    "-DateTimeOriginal=2019:06:15 10:30:00", "-GPSLatitude=33.8688", "-GPSLatitudeRef=S", "-GPSLongitude=151.2093", "-GPSLongitudeRef=E",
    "-XMP-iptcCore:Location=Circular Quay", "-XMP-photoshop:City=Sydney", "-XMP-photoshop:State=NSW", "-XMP-photoshop:Country=Australia & Co", f]);
  const s = stripJpeg(new Uint8Array(readFileSync(f)));
  assert.deepEqual(s.camera, { date: "2019-06-15T10:30:00", lat: -33.8688, lng: 151.2093, location: "Circular Quay", city: "Sydney", state: "NSW", country: "Australia & Co" });
  assert.equal(s.removed.filter((n) => n.startsWith("APP1")).length, 2, "both EXIF and XMP are still removed");
});

test("XMP location in element form", () => {
  assert.deepEqual(readXmpLocation("<rdf:Description><photoshop:City>Lake Tahoe</photoshop:City></rdf:Description>"), { location: null, city: "Lake Tahoe", state: null, country: null });
  assert.equal(readXmpLocation("<x:xmpmeta/>"), null);
});

test("camera data becomes edits; junk is dropped", () => {
  assert.deepEqual(cameraChanges({ date: "2019-06-15T10:30:00", lat: -33.8688, lng: 151.2093, location: "Circular Quay", city: "Sydney", state: "NSW", country: "Australia" }), {
    date_text: { value: "15 Jun 2019" }, geo: { value: { lat: -33.8688, lng: 151.2093 } },
    city: { value: "Sydney" }, state: { value: "NSW" }, country: { value: "Australia" }, place: { value: "Circular Quay" },
  });
  assert.deepEqual(cameraChanges({ city: "Sydney" }), { city: { value: "Sydney" }, place: { value: "Sydney" } });
  assert.deepEqual(cameraChanges({ date: "0000-00-00T00:00:00", lat: 0, lng: 0 }), {});
  assert.deepEqual(cameraChanges({ date: "2019-13-01", lat: 95, lng: 10, city: "  " }), {});
});

test("batch details: only the bulk-edit fields, cleaned", () => {
  assert.deepEqual(batchChanges({ place: { value: " Alaska trip " }, caption: { value: "" }, tags: { add: ["roll 12", 5, " "] }, people: { add: [3, "x", -1] }, rotation: { value: 6 }, deleted: { value: true } }),
    { place: { value: "Alaska trip" }, tags: { add: ["roll 12"] }, people: { add: [3] } });
  assert.deepEqual(batchChanges(null), {});
  assert.deepEqual(batchChanges("nope"), {});
});
