// People pickers: one source of suggestions (api.js, personSuggestions), and a label that never presses a chip's ✕ (ui.js, pickerField).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { state, personSuggestions } from "../public/js/api.js";

const js = new URL("../public/js/", import.meta.url);
const pages = readdirSync(js).filter((f) => f.endsWith(".js") && f !== "changelog.js").map((f) => [f, readFileSync(new URL(f, js), "utf8")]);
state.people = [{ id: 1, name: "Ann Example", aliases: "Annie", n: 3 }, { id: 2, name: "José Example", aliases: "", n: 1 }, { id: 3, name: "Bob Example", aliases: "", n: 0 }];
const labels = (q, o) => personSuggestions(q, o).map((x) => x.label);

test("suggestions are the people who match, with the other name they matched by", () => {
  assert.deepEqual(personSuggestions("annie"), [{ id: 1, label: "Ann Example", hint: "Annie" }]);
  assert.deepEqual(labels("example"), ["Ann Example", "José Example", "Bob Example"]);
});

test("people already chosen are left out, given as a list or a Set", () => {
  assert.deepEqual(labels("example", { without: [1, 3] }), ["José Example"]);
  assert.deepEqual(labels("example", { without: new Set([2]) }), ["Ann Example", "Bob Example"]);
});

test("a new person is offered only when asked for, last, and tidied", () => {
  assert.deepEqual(labels("zoe"), []);
  assert.deepEqual(personSuggestions("  Zoe   Test ", { create: true }), [{ create: "Zoe Test", label: "Add “Zoe Test” as a new person" }]);
  assert.equal(personSuggestions("Ann", { create: true }).at(-1).create, "Ann");
  assert.deepEqual(personSuggestions("   ", { create: true }), []);
});

test("someone who is already here is not offered as new, whatever the case or the accents", () => {
  for (const q of ["José Example", "jose example", "JOSE  EXAMPLE"]) assert.ok(!personSuggestions(q, { create: true }).some((x) => x.create), q);
});

test("a picker can say something else after the name", () => {
  assert.equal(personSuggestions("bob", { hint: (p) => `${p.n} photos` })[0].hint, "0 photos");
});

test("no page works out its own people suggestions", () => {
  for (const [f, src] of pages) if (f !== "api.js") assert.doesNotMatch(src, /matchPeople\([^)]*\)[^;\n]*label: \w+\.name/, `${f}: use personSuggestions`);
});

test("no chip input sits in a <label>: tapping the label would take the first person out", () => {
  for (const [f, src] of pages) {
    const boxes = [...src.matchAll(/const (\w+) = chip(?:Input|List)\(/g)].map((m) => m[1]);
    for (const line of src.split("\n")) for (const b of boxes) assert.ok(!new RegExp(`h\\("label[^"]*",.*h\\("span\\.lbl",[^)]*\\), ${b}\\)`).test(line), `${f}: ${b} is in a <label>; use pickerField`);
  }
});

test("the family editor, groups and the import use the shared pickers, not a search box with buttons under it", () => {
  const src = Object.fromEntries(pages);
  assert.match(src["family-edit.js"], /export function personPicker[\s\S]*chipInput\(\{ values: \[\]/);
  assert.match(src["family-import.js"], /const who = combobox\(/);
  for (const f of ["family-edit.js", "circle-edit.js", "family-import.js"]) assert.doesNotMatch(src[f], /fe-results|find-list/, f);
});
