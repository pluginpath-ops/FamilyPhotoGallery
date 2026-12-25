// Combobox filtering, ranking, floating overlay geometry, and CSS invariants.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { foldText, normalizeOption, filterOptions, textSuggestions, placeOverlay, isAnchorVisible, personOption } from "../public/js/lib/combobox.js";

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
    personOption({ id: 1, name: "José García", aliases: "Pepe", birth_name: "José Luis", others: [{ n: "Joe", k: "nickname" }] }),
    personOption({ id: 2, name: "Mary Smith", aliases: "Mimi", birth_name: "Mary Jones" }),
  ];
  assert.deepEqual(filterOptions(opts, "jose gar").map((o) => o.value), ["1"]);
  assert.deepEqual(filterOptions(opts, "pepe").map((o) => o.value), ["1"]);
  assert.deepEqual(filterOptions(opts, "joe").map((o) => o.value), ["1"]);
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

test("textSuggestions offers known places for what is typed, best first, and never the text itself", () => {
  const known = [{ v: "Home", n: 9 }, { v: "Metazoa", n: 4 }, { v: "Old Mérida", n: 2 }, { v: "Lake 9", n: 1 }];
  const labels = (q) => textSuggestions(known, q).map((o) => o.label);
  assert.deepEqual(labels("me"), ["Metazoa", "Old Mérida", "Home"]);
  assert.deepEqual(labels(""), []);
  assert.deepEqual(labels("  "), []);
  assert.deepEqual(labels("Metazoa"), []);
  assert.deepEqual(labels("metazoa"), ["Metazoa"], "offers the usual spelling");
  assert.deepEqual(labels("9"), ["Lake 9"], "the photo count isn't searched");
  assert.equal(textSuggestions(known, "o", 1).length, 1);
});

test("no field uses the browser's own suggestion list", () => {
  const dir = new URL("../public/js/", import.meta.url);
  for (const f of readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(".js"))) assert.doesNotMatch(readFileSync(new URL(f, dir), "utf8"), /h\("datalist"/, f);
});
