// The arrow keys of a list of suggestions (public/js/lib/combobox.js, ui.js): the same in the Place field and the search box at the top.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stepRow } from "../public/js/lib/combobox.js";

const walk = (n, key, from = -1) => { const seen = [from]; for (let i = 0; i <= n; i++) seen.push(stepRow(seen.at(-1), n, key)); return seen; };

test("down goes through the rows and back to the typed text", () => assert.deepEqual(walk(3, "ArrowDown"), [-1, 0, 1, 2, -1]));
test("up goes the other way", () => assert.deepEqual(walk(3, "ArrowUp"), [-1, 2, 1, 0, -1]));
test("one row, and none", () => { assert.deepEqual(walk(1, "ArrowDown"), [-1, 0, -1]); assert.equal(stepRow(-1, 0, "ArrowDown"), -1); });

test("the search box at the top uses them, and says so to a screen reader", () => {
  const app = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const box = app.slice(app.indexOf("function renderShell()"), app.indexOf("const mobileUpload"));
  assert.match(box, /role: "combobox"/);
  assert.match(box, /markRow\(searchInput, suggest, marked\)/);
  assert.doesNotMatch(box, /suggest\.hidden = (true|!)(?!on)/, "shown and hidden in one place, which keeps aria-expanded right");
});
