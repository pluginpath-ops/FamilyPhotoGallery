// Dialogs (public/js/ui.js, lib/dialogs.js): Enter presses the main button and never Cancel or Delete; something missing keeps the
// dialog open; what removes something is confirmed in red. docs/design.md, "Patterns".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { enterIn, missing, tapOutCloses } from "../public/js/lib/dialogs.js";

const js = new URL("../public/js/", import.meta.url);
const read = (f) => readFileSync(new URL(f, js), "utf8");
const pages = readdirSync(js).filter((f) => f.endsWith(".js") && f !== "changelog.js").map((f) => [f, read(f)]);

test("Enter in a one-line box is the main button", () => {
  for (const type of ["text", "number", "email", "password", "checkbox", "radio"]) assert.equal(enterIn(type, { key: "Enter" }), "main", type);
});

test("Enter does nothing in a dialog that says so: editing many photos at once needs the button", () => {
  assert.equal(enterIn("text", { key: "Enter", main: false }), "nothing");
  assert.equal(enterIn("checkbox", { key: "Enter", main: false }), "nothing");
  assert.equal(enterIn(null, { key: "Enter", main: false }), null, "a button keeps its own Enter");
});
test("Enter in a search box does nothing: it has already searched", () => assert.equal(enterIn("search", { key: "Enter" }), "nothing"));

test("Enter is left alone where it already means something", () => {
  assert.equal(enterIn(null, { key: "Enter" }), null, "a textarea or a button");
  assert.equal(enterIn("file", { key: "Enter" }), null, "opens the file chooser");
  assert.equal(enterIn("text", { key: "Enter", handled: true }), null, "a suggestion was picked");
  assert.equal(enterIn("text", { key: "Enter", composing: true }), null, "an input method is choosing a character");
  assert.equal(enterIn("text", { key: "a" }), null);
});

test("something missing holds up the main button, never Cancel or Escape", () => {
  const check = () => ["Type a name", null];
  assert.deepEqual(missing(check, true), ["Type a name", null]);
  assert.deepEqual(missing(check, "save"), ["Type a name", null]);
  for (const v of [false, null, undefined]) assert.equal(missing(check, v), null, String(v));
  assert.equal(missing(() => null, true), null);
  assert.equal(missing(undefined, true), null);
});

test("a tap outside closes what you only read or pick from, never something to fill in", () => {
  assert.equal(tapOutCloses(), true);
  assert.equal(tapOutCloses({ hasBox: true }), false);
  assert.equal(tapOutCloses({ allowed: false }), false);
  assert.equal(tapOutCloses({ openFor: 120 }), false, "the second tap of a double tap on the button that opened it");
  assert.match(read("ui.js"), /hasBox: !!form\.querySelector\("\.dlg-body :is\(input, textarea, select\)"\)/, "looked up when it is tapped: a dialog's content can change");
  assert.match(read("download.js"), /backdropClose: false/, "a tap must not hide a download that goes on");
});

test("an answer given by something inside the dialog is not thrown away", () => {
  assert.match(read("ui.js"), /resolve\(btn \? btn\.value : v \|\| null\)/, "About's link to the guide, and tapping a face to bring it back");
});

test("the button that only closes is a grey Close", () => {
  for (const [f, src] of pages) {
    if (f === "people-page.js") continue; // the leaderboard's is in the menus PR
    assert.doesNotMatch(src, /label: "Close", value: (true|false), primary/, f);
    assert.doesNotMatch(src, /label: "(Done|OK)", value/, f);
  }
});

test("dialog() uses those rules, and only the main button is held up by the browser's own checks", () => {
  const ui = read("ui.js");
  assert.match(ui, /enterIn\(/);
  assert.match(ui, /missing\(check,/);
  assert.match(ui, /formnovalidate: !b\.primary/, "Cancel works whatever is in the boxes");
});

test("no page closes a dialog and opens it again to say something is missing", () => {
  const src = read("collections.js");
  assert.doesNotMatch(src, /return pickAlbumDialog\(title/);
  assert.doesNotMatch(src, /return groupDialog\(group/);
});

test("what is missing is said under the box, not in a toast", () => {
  const ui = read("ui.js"), submit = ui.slice(ui.indexOf('form.addEventListener("submit"'), ui.indexOf('form.addEventListener("keydown"'));
  assert.match(submit, /fieldError\(lack\[1\], lack\[0\]\)/);
  assert.doesNotMatch(submit, /toast\(/);
  assert.match(ui, /onAdd\(it\); el\.dispatchEvent\(new Event\("change"/, "choosing someone, with a tap or with Enter, clears it");
  const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
  assert.match(css, /^input\[aria-invalid="true"\], textarea\[aria-invalid="true"\], \.chips:has\(\[aria-invalid="true"\]\) \{ border-color: var\(--danger-line\)/m, "as specific as the base rule and after it, or the grey border wins");
  for (const [f, src] of pages) for (const [, box] of src.matchAll(/check: [^\n]*?\["[^"]+", ([^\]]+)\]/g)) assert.match(box, /^[a-z]/i, `${f}: a check names the box it is about`);
});

test("a question that removes something has a red button", () => {
  for (const [f, src] of pages) for (const [, label, style] of src.matchAll(/label: "((?:Remove|Delete|Sign out|Turn off|Discard|Leave)[^"]*)", value: [^,}]+(?:, (primary|danger): true)?/g)) assert.notEqual(style, "primary", `${f}: ${label}`);
  assert.match(read("app.js"), /"Sign out", true\)/);
});
