// One way to draw a menu row, a menu dialog and a two-way choice (public/js/ui.js, lib/rows.js; docs/design.md, "Patterns").
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const js = new URL("../public/js/", import.meta.url);
const read = (f) => readFileSync(new URL(f, js), "utf8");
const pages = readdirSync(js).filter((f) => f.endsWith(".js") && !["changelog.js", "ui.js"].includes(f)).map((f) => [f, read(f)]);

test("menu rows are made in one place", () => {
  for (const [f, src] of pages) assert.doesNotMatch(src, /h\([`"]button\.more-row/, `${f}: use moreRow or menuDialog`);
});

test("the selection's More list offers what the wide screen's buttons do", () => {
  const src = read("app.js");
  const sheet = src.slice(src.indexOf("const doMoreSheet"), src.indexOf("const allSelected"));
  const bar = src.slice(src.indexOf("clear(selBar,"), src.indexOf("// A real visit is told"));
  const inSheet = [...sheet.matchAll(/, (do\w+)[,\]]/g)].map((m) => m[1]).sort();
  const extras = [...bar.matchAll(/sel-extra[^\n]*onclick: (do\w+)/g)].map((m) => m[1]).sort();
  assert.ok(inSheet.length >= 8);
  assert.deepEqual(inSheet, extras);
});

test("no choice is made by hand with only a class to say what is chosen", () => {
  assert.doesNotMatch(read("people-page.js"), /leader-toggle/);
  assert.match(read("people-page.js"), /segmented\(\{ options: \[\["week"/);
});
