// The main button keeps its colour under the pointer, whether it is a <button> or an <a class="button"> (public/app.css). The hover rule
// for ordinary buttons is more specific than `button.primary`, so without its own rule it turned white text onto light grey.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");

test("a main button is the action colour, also under the pointer", () => {
  const rule = /^([^\n{]*button\.primary:hover:not\(:disabled\)[^{]*)\{([^}]*)\}/m.exec(css);
  assert.ok(rule, "a hover rule as specific as the one for ordinary buttons");
  assert.match(rule[2], /background: var\(--action-fill\)/);
  assert.match(rule[2], /color: var\(--action-on\)/);
  assert.ok(css.indexOf(rule[0]) > css.indexOf("button:hover:not(:disabled), .button:hover"), "after the ordinary hover, so it wins");
});
