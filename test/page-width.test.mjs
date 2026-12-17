// Screens that share a tab share one page width, so switching between them never moves the column (docs/design.md, "Page edges").
// The Library tab's Albums and Stories were `.page.wide` and `.page`: on a wide display the content jumped left and right between them.
// Reads the page class each screen draws its root with; add a group here when a new screen joins a tab.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = (f) => readFileSync(new URL(`../public/js/${f}`, import.meta.url), "utf8");
/** The classes of the page div a screen's function draws first: `h("div.page.wide", …)` → "page wide". */
function pageClasses(file, fn) {
  const s = src(file);
  const at = s.indexOf(`function ${fn}(`);
  assert.ok(at >= 0, `${fn} is in ${file}`);
  const m = /h\("div\.(page(?:\.[\w-]+)*)"/.exec(s.slice(at));
  assert.ok(m, `${fn} draws a page div`);
  return m[1].split(".").sort().join(" ");
}

/** Screens that are tabs of one another (or the same list in two views): [tab, [[file, function], …]]. */
const GROUPS = [
  ["Library: Albums and Stories", [["collections.js", "renderAlbumsPage"], ["stories-page.js", "renderStoriesPage"]]],
];

for (const [name, screens] of GROUPS) {
  test(`${name} use one page width`, () => {
    const widths = screens.map(([f, fn]) => `${fn}: ${pageClasses(f, fn)}`);
    assert.equal(new Set(screens.map(([f, fn]) => pageClasses(f, fn))).size, 1, `the screens of one tab differ in width, so the page jumps when you switch:\n  ${widths.join("\n  ")}`);
  });
}

test("the Library tabs are drawn on both screens", () => {
  assert.match(src("collections.js"), /libraryTabs\("albums"\)/);
  assert.match(src("stories-page.js"), /libraryTabs\("stories"\)/);
});
