// Combobox filtering, ranking, floating overlay geometry, and CSS invariants.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { foldText, normalizeOption, filterOptions, placeOverlay, isAnchorVisible, personOption } from "../public/js/lib/combobox.js";

test("foldText strips accents and lowercases", () => {
  assert.equal(foldText("José García"), "jose garcia");
  assert.equal(foldText("Zürich"), "zurich");
  assert.equal(foldText(""), "");
});

test("normalizeOption accepts [value, label] tuples and option objects", () => {
  assert.deepEqual(normalizeOption(["42", "Paris"]), { value: "42", label: "Paris", hint: "", keywords: "" });
  assert.deepEqual(normalizeOption({ value: 7, label: "Bob", hint: "Bobby", keywords: "Robert" }), {
    value: "7", label: "Bob", hint: "Bobby", keywords: "Robert",
  });
});

test("filterOptions returns all options on empty query and ranks prefix > word-start > substring > keywords", () => {
  const opts = [
    { value: "1", label: "Grandma Ann", hint: "", keywords: "maiden" },
    { value: "2", label: "Ann Palmer", hint: "", keywords: "" },
    { value: "3", label: "Joanna Smith", hint: "", keywords: "" },
    { value: "4", label: "Robert", hint: "Annie's dad", keywords: "" },
  ];
  assert.deepEqual(filterOptions(opts, "").map((o) => o.value), ["1", "2", "3", "4"]);
  assert.deepEqual(filterOptions(opts, "   ").map((o) => o.value), ["1", "2", "3", "4"]);
  // "ann": Ann Palmer (prefix=0), Grandma Ann (word-start=1), Joanna Smith (substring=2), Robert (hint=3)
  assert.deepEqual(filterOptions(opts, "ann").map((o) => o.value), ["2", "1", "3", "4"]);
});

test("filterOptions supports multi-word queries, accents, and keywords", () => {
  const opts = [
    personOption({ id: 1, name: "José García", aliases: "Pepe", birth_name: "José Luis", others: [{ v: "Joe" }] }),
    personOption({ id: 2, name: "Mary Smith", aliases: "Mimi", birth_name: "Mary Jones" }),
  ];
  assert.deepEqual(filterOptions(opts, "jose gar").map((o) => o.value), ["1"]);
  assert.deepEqual(filterOptions(opts, "pepe").map((o) => o.value), ["1"]);
  assert.deepEqual(filterOptions(opts, "jones").map((o) => o.value), ["2"]);
  assert.deepEqual(filterOptions(opts, "nonexistent"), []);
});

test("placeOverlay places below anchor when room is available", () => {
  const pos = placeOverlay(
    { top: 120, bottom: 160, left: 40, width: 260 },
    { top: 0, left: 0, width: 1024, height: 768 },
    { contentHeight: 200 },
  );
  assert.equal(pos.placement, "below");
  assert.equal(pos.left, 40);
  assert.equal(pos.top, 164);
  assert.equal(pos.width, 260);
  assert.ok(pos.maxHeight >= 200);
});

test("placeOverlay flips above anchor when near bottom or above mobile keyboard", () => {
  // Mobile visual viewport shrunk by on-screen keyboard (height 360, offsetTop 20)
  const pos = placeOverlay(
    { top: 310, bottom: 350, left: 16, width: 340 },
    { top: 20, left: 0, width: 390, height: 360 },
    { contentHeight: 200 },
  );
  assert.equal(pos.placement, "above");
  assert.ok(pos.top >= 28);
  assert.ok(pos.top + Math.min(200, pos.maxHeight) <= 310);
});

test("placeOverlay clamps width and horizontal position within narrow viewport", () => {
  const pos = placeOverlay(
    { top: 80, bottom: 120, left: 300, width: 420 },
    { top: 0, left: 0, width: 360, height: 640 },
    { contentHeight: 180 },
  );
  assert.equal(pos.width, 344); // 360 - 2*8
  assert.equal(pos.left, 8);
});

test("isAnchorVisible detects when an anchor scrolls outside its clipping container", () => {
  const clip = { top: 100, bottom: 400 };
  assert.equal(isAnchorVisible({ top: 150, bottom: 190 }, clip), true);
  assert.equal(isAnchorVisible({ top: 50, bottom: 95 }, clip), false);
  assert.equal(isAnchorVisible({ top: 405, bottom: 445 }, clip), false);
});

test("CSS: floating top-layer overlay replaces static dialog suggestions", () => {
  const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /\.dlg-body\s+\.suggest\s*\{[^}]*position:\s*static/);
  assert.match(css, /\.suggest-float\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*auto;[^}]*margin:\s*0;/);
});
