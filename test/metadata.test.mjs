// Writes the download header onto a stripped fixture and checks it with exiftool (skipped if not installed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildHeader } from "../src/metadata.js";
import { stripJpeg, walkHeader } from "../public/js/lib/jpeg.js";
import { photoFilename } from "../public/js/lib/names.js";
import { cameraJpeg } from "./helpers.mjs";

let exiftool = true;
try { execFileSync("exiftool", ["-ver"]); } catch { exiftool = false; }

const record = {
  id: 42, caption: "Bob & Jane at the lake — “first trip”", date_text: "summer 1978", date_from: "1978-06-01", date_to: "1978-08-31",
  date_precision: "season", date_iso: "1978", place: "Lake Tahoe", city: "South Lake Tahoe", state: "California", country: "USA",
  lat: 38.9399, lng: -119.9772, people: ["Bob Smith", "Jane Ödegaard"], tags: ["vacation", "boat"], width: 1200, height: 800, orientation: 6,
  faces: [{ x: 0.1, y: 0.2, w: 0.1, h: 0.15, name: "Bob Smith" }, { x: 0.5, y: 0.2, w: 0.1, h: 0.15, name: null }],
};

function withHeader(rec) {
  const stripped = stripJpeg(cameraJpeg()).bytes;
  const header = buildHeader(rec, "2026-12-01T00:00:00Z");
  const out = new Uint8Array(header.length + stripped.length - 2);
  out.set(header);
  out.set(stripped.subarray(2), header.length);
  return out;
}

const read = (file, ...args) => JSON.parse(execFileSync("exiftool", ["-j", "-a", "-G1", "-n", "-struct", ...args, file], { encoding: "utf8" }))[0];

test("header is a valid JPEG prefix", () => {
  const names = walkHeader(withHeader(record)).segments.map((s) => s.name);
  assert.deepEqual(names.slice(0, 3), ["APP1:Exif", "APP1:http://ns.adobe.com/xap/1.0/", "APP2:ICC_PROFILE"]);
});

test("file name", () => {
  assert.equal(photoFilename({ ...record, place: "Lake Tahoe" }), "1978_lake-tahoe_bob-jane_42.jpg");
  assert.equal(photoFilename({ id: 7, people: [] }), "undated_7.jpg");
  assert.equal(photoFilename({ id: 8, date_from: "1970-01-01", date_to: "1979-12-31", date_precision: "decade", people: [] }), "1970s_8.jpg");
});

test("exiftool reads everything back", { skip: !exiftool && "exiftool not installed" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "photos-test-"));
  const file = join(dir, "out.jpg");
  writeFileSync(file, withHeader(record));
  const m = read(file);
  assert.equal(m["ExifTool:Warning"], undefined, `no warnings: ${m["ExifTool:Warning"]}`);
  assert.equal(m["IFD0:ImageDescription"], record.caption);
  assert.equal(m["IFD0:Orientation"], 6);
  assert.equal(m["ExifIFD:DateTimeOriginal"], undefined, "no DateTimeOriginal for an approximate date");
  assert.ok(Math.abs(m["GPS:GPSLatitude"] - 38.9399) < 1e-4);
  assert.ok(Math.abs(m["GPS:GPSLongitude"] - 119.9772) < 1e-4); // unsigned; the sign is in the Ref
  assert.ok(Math.abs(m["Composite:GPSLongitude"] - -119.9772) < 1e-4);
  assert.equal(m["GPS:GPSLongitudeRef"], "W");
  assert.equal(m["XMP-dc:Description"], record.caption);
  assert.deepEqual(m["XMP-dc:Subject"], ["vacation", "boat", "Bob Smith", "Jane Ödegaard"]);
  assert.equal(String(m["XMP-photoshop:DateCreated"]), "1978");
  assert.deepEqual(m["XMP-iptcExt:PersonInImage"], record.people);
  assert.equal(m["XMP-iptcExt:LocationShown"][0].City, "South Lake Tahoe");
  assert.equal(m["XMP-iptcExt:LocationShown"][0].LocationName, "Lake Tahoe");
  assert.equal(m["XMP-photoshop:City"], "South Lake Tahoe");
  assert.equal(m["XMP-mwg-rs:RegionInfo"].RegionList[0].Name, "Bob Smith");
  assert.equal(m["XMP-mwg-rs:RegionInfo"].RegionList.length, 2);
  assert.equal(m["ICC-header:ProfileDescription"] !== undefined || m["ICC_Profile:ProfileDescription"] !== undefined, true, "ICC kept");
  // Our custom namespace.
  const raw = execFileSync("exiftool", ["-xmp", "-b", file], { encoding: "utf8" });
  assert.match(raw, /<gm:DateText>summer 1978<\/gm:DateText>/);
  // Nothing from the camera survives.
  assert.equal(m["IFD0:Make"], undefined);
  assert.equal(m["File:Comment"], undefined);
  assert.ok(!JSON.stringify(m).includes("Camera junk"));
  assert.ok(!JSON.stringify(m).includes("2026:11:30"));
});

test("exact dates get DateTimeOriginal", { skip: !exiftool && "exiftool not installed" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "photos-test-"));
  const file = join(dir, "exact.jpg");
  writeFileSync(file, withHeader({ ...record, date_text: "4 Jul 1976", date_from: "1976-07-04", date_to: "1976-07-04", date_precision: "day", date_iso: "1976-07-04", lat: null, lng: null, faces: [] }));
  const m = read(file);
  assert.equal(m["ExifIFD:DateTimeOriginal"], "1976:07:04 00:00:00");
  assert.equal(String(m["XMP-photoshop:DateCreated"]), "1976:07:04");
  assert.equal(m["GPS:GPSLatitude"], undefined);
  const mwg = JSON.parse(execFileSync("exiftool", ["-j", "-MWG:all", "-n", file], { encoding: "utf8" }))[0];
  assert.equal(mwg.Description, record.caption);
  assert.equal(mwg.DateTimeOriginal, "1976:07:04 00:00:00");
  assert.deepEqual(mwg.Keywords, ["vacation", "boat", "Bob Smith", "Jane Ödegaard"]);
});

test("a 'when' that isn't a date is also a keyword; a real date isn't", () => {
  const text = (rec) => Buffer.from(withHeader(rec)).toString("utf8");
  const undated = { ...record, date_text: "Thanksgiving", date_from: null, date_to: null, date_precision: null, date_iso: null };
  assert.match(text(undated), /<rdf:li>Thanksgiving<\/rdf:li>/);
  assert.match(text(undated), /<gm:DateText>Thanksgiving<\/gm:DateText>/);
  assert.doesNotMatch(text(record), /<rdf:li>summer 1978<\/rdf:li>/);
});
