// The raw archive's matching (scripts/raw-archive-match.mjs): a RAW on disk goes to the photo(s) made from it only when that is
// unambiguous; Lightroom's raw_filename wins over the name, several exports share one RAW, and nothing already archived is redone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { matchArchive, archiveKey } from "../scripts/raw-archive-match.mjs";

const raw = (path, sha = path.length.toString(16).padStart(64, "a"), bytes = 10) => ({ path, name: path.split("/").pop(), sha256: sha, bytes });
const ph = (id, original_filename, extra = {}) => ({ id, original_filename, raw_filename: null, raw_archive: null, ...extra });
const ids = (list) => list.map((x) => [x.raw.name, x.photos.map((p) => p.id)]);

test("by name: IMG_1.CR2 goes to IMG_1.jpg, case and folder don't matter, non-RAWs are ignored", () => {
  const m = matchArchive([raw("/a/IMG_1.CR2"), raw("/b/img_2.nef"), raw("/a/IMG_1.jpg")], [ph(1, "IMG_1.JPG"), ph(2, "IMG_2.jpg"), ph(3, "IMG_3.jpg")]);
  assert.deepEqual(ids(m.matched), [["IMG_1.CR2", [1]], ["img_2.nef", [2]]]);
  assert.equal(m.matched[0].key, `raw/${raw("/a/IMG_1.CR2").sha256}.cr2`);
  assert.deepEqual(m.unmatched, []);
});

test("Lightroom's raw_filename wins, and several exports of one RAW all get it", () => {
  const m = matchArchive([raw("/a/IMG_5.CR2")], [
    ph(1, "Grandma at the lake.jpg", { raw_filename: "IMG_5.CR2" }),
    ph(2, "Grandma crop.jpg", { raw_filename: "img_5.cr2" }),
    ph(3, "IMG_5.jpg"), // a photo of that name: the hint is the better evidence, so it isn't used
  ]);
  assert.deepEqual(ids(m.matched), [["IMG_5.CR2", [1, 2]]]);
});

test("a photo whose raw_filename names another file is never taken by name", () => {
  const m = matchArchive([raw("/a/IMG_7.CR2")], [ph(1, "IMG_7.jpg", { raw_filename: "DSC_0001.NEF" })]);
  assert.deepEqual(m.matched, []);
  assert.equal(m.unmatched[0].name, "IMG_7.CR2");
});

test("ambiguous: two photos with the name, the same name with different content, two RAWs of one stem", () => {
  const m = matchArchive([raw("/a/IMG_1.CR2"), raw("/x/IMG_2.CR2", "1".repeat(64)), raw("/y/IMG_2.CR2", "2".repeat(64)), raw("/a/IMG_3.CR2"), raw("/a/IMG_3.DNG")],
    [ph(1, "IMG_1.jpg"), ph(2, "IMG_1.png"), ph(3, "IMG_2.jpg"), ph(4, "IMG_3.jpg")]);
  assert.deepEqual(m.matched, []);
  const why = Object.fromEntries(m.ambiguous.map((a) => [a.raw.path, a.reason]));
  assert.match(why["/a/IMG_1.CR2"], /2 photos/);
  assert.match(why["/x/IMG_2.CR2"], /same name in 2 places/);
  assert.match(why["/y/IMG_2.CR2"], /same name in 2 places/);
  assert.match(why["/a/IMG_3.CR2"], /2 RAW files/);
  assert.match(why["/a/IMG_3.DNG"], /2 RAW files/);
  assert.deepEqual(m.ambiguous.find((a) => a.raw.path === "/a/IMG_1.CR2").candidates.map((p) => p.id), [1, 2]);
});

test("the same file in two folders counts once", () => {
  const sha = "3".repeat(64);
  const m = matchArchive([raw("/a/IMG_1.CR2", sha), raw("/backup/IMG_1.CR2", sha)], [ph(1, "IMG_1.jpg")]);
  assert.deepEqual(ids(m.matched), [["IMG_1.CR2", [1]]]);
  assert.equal(m.copies.length, 1);
  assert.equal(m.copies[0].raw.path, "/backup/IMG_1.CR2");
});

test("already archived: skipped; another RAW already archived on the photo: never overwritten; part-done: only the rest", () => {
  const r = raw("/a/IMG_1.CR2");
  const key = archiveKey(r);
  assert.equal(matchArchive([r], [ph(1, "IMG_1.jpg", { raw_archive: { key } })]).already.length, 1);
  const other = matchArchive([r], [ph(1, "IMG_1.jpg", { raw_archive: { key: `raw/${"9".repeat(64)}.cr2` } })]);
  assert.match(other.ambiguous[0].reason, /another archived RAW/);
  const part = matchArchive([r], [ph(1, "a.jpg", { raw_filename: "IMG_1.CR2", raw_archive: { key } }), ph(2, "b.jpg", { raw_filename: "IMG_1.CR2" })]);
  assert.deepEqual(ids(part.matched), [["IMG_1.CR2", [2]]]);
});
