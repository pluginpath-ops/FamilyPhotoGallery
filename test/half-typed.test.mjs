// Leaving a people or tag box with something half typed (public/js/lib/combobox.js, exactItem): only an exact name or tag is taken.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { exactItem } from "../public/js/lib/combobox.js";

const ann = { id: 1, label: "Ann Example" }, anna = { id: 2, label: "Anna Sample" }, jose = { id: 3, label: "José" };
const make = (q) => ({ create: q, label: `Add “${q}” as a new person` });

test("a full name is taken, whatever the case, accents or spaces around it", () => {
  assert.equal(exactItem([ann, anna], "ann example"), ann);
  assert.equal(exactItem([jose, make("Jose")], " Jose "), jose);
});

test("part of a name takes nobody, not even when only one person matches", () => {
  assert.equal(exactItem([ann, anna, make("Ann")], "Ann"), null);
  assert.equal(exactItem([ann], "Ann"), null);
});

test("a new person is never made by leaving the box", () => assert.equal(exactItem([make("Zed")], "Zed"), null));
test("two people with the same name: it can't tell, so it takes neither", () => assert.equal(exactItem([ann, { id: 9, label: "Ann Example" }], "Ann Example"), null));
test("a number typed is not somebody's id", () => assert.equal(exactItem([ann], "1"), null));

test("a tag is taken as it was typed, not as the first suggestion", () => {
  const beach = { id: "beach", label: "beach" }, bea = { id: "bea", label: "Add tag “bea”" };
  assert.equal(exactItem([beach, bea], "bea"), bea);
  assert.equal(exactItem([beach], "Beach"), beach);
});

test("nothing typed, nothing taken", () => assert.equal(exactItem([ann], "  "), null));

test("the text survives the photo pane being made again, and is said when the pane is left", () => {
  const read = (f) => readFileSync(new URL(`../public/js/${f}`, import.meta.url), "utf8");
  assert.equal((read("editor.js").match(/draft: draftOf\(/g) || []).length, 2, "Who and Tags");
  assert.match(read("lightbox.js"), /notAdded\(this\.id\)/);
  assert.match(read("ui.js"), /\.chip-input\[data-left\]/, "a dialog's main button waits for it");
});
