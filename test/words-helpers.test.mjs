import { test } from "node:test";
import assert from "node:assert/strict";
import { word, plural, cap, fmtDate } from "../public/js/lib/words.js";

test("one of a thing and several", () => {
  assert.equal(plural(1, "photo"), "1 photo");
  assert.equal(plural(0, "photo"), "0 photos");
  assert.equal(plural(2, "person", "people"), "2 people");
  assert.equal(word(1, "it", "them"), "it");
});

test("a capital first letter", () => {
  assert.equal(cap("blank fields"), "Blank fields");
  assert.equal(cap(""), "");
});

test("a date is the same day however it is written, and nothing for nothing", () => {
  const want = new Date("2026-01-03T12:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  for (const s of ["2026-01-03", "2026-01-03 12:00:00", "2026-01-03T12:00:00Z"]) assert.equal(fmtDate(s), want, s);
  for (const s of ["", null, undefined, "soon"]) assert.equal(fmtDate(s), "");
});
