import { test } from "node:test";
import assert from "node:assert/strict";
import { uploadSection, uploadedAt } from "../public/js/lib/uploadbatches.js";

test("two uploads on the same day are two sections", () => {
  const info = { a: ["2026-12-01 09:05:00", "Sam"], b: ["2026-12-01 18:30:00", "Alex"] };
  const a = uploadSection("2026-12-01-aaa", "2026-12-01", info.a);
  const b = uploadSection("2026-12-01-bbb", "2026-12-01", info.b);
  assert.notEqual(a.key, b.key);
  assert.match(a.label, /Sam/);
  assert.match(b.label, /Alex/);
});

test("photos of one batch share a section, whatever their day", () => {
  assert.equal(uploadSection("x", "2026-12-01", null).key, uploadSection("x", "2026-12-02", ["2026-12-01 23:59:00", null]).key);
});

test("before the batch details arrive, or with no batch, the heading is the day", () => {
  assert.match(uploadSection("x", "2026-12-01", undefined).label, /^Added .*2026/);
  const old = uploadSection(null, "2020-05-06", undefined);
  assert.equal(old.key, "day:2020-05-06");
  assert.match(old.label, /^Added /);
});

test("no name means no 'by'", () => {
  assert.doesNotMatch(uploadSection("x", "2026-12-01", ["2026-12-01 10:00:00", null]).label, / by /);
});

test("database times are read as UTC", () => {
  assert.equal(uploadedAt("2026-12-01 10:00:00").toISOString(), "2026-12-01T10:00:00.000Z");
  assert.equal(uploadedAt("nonsense"), null);
  assert.equal(uploadedAt(null), null);
});
