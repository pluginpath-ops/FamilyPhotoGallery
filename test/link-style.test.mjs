// Design rule (docs/design.md): a text-only action looks like a link, whether it is an <a> or a button.link. "About" (a link) and "Edit"
// (a button.link) side by side on a person card must match, so button.link is underlined like a link is.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");

test("button.link is underlined, as <a> is, so text-only actions match", () => {
  const rule = /^button\.link \{([^}]*)\}/m.exec(css);
  assert.ok(rule, "a base button.link rule");
  assert.match(rule[1], /text-decoration:\s*underline/);
  assert.doesNotMatch(css, /^a \{[^}]*text-decoration:\s*none/m, "links keep their underline everywhere by default");
});

test("About and Edit on a person card are the same size: both take the row's font and size", () => {
  const rule = /^\.person-links > \* \{([^}]*)\}/m.exec(css);
  assert.ok(rule);
  assert.match(rule[1], /font:\s*inherit/);
  assert.match(rule[1], /font-size:\s*var\(--text-sm\)/);
  assert.doesNotMatch(css, /^\.person-links a\.link \{/m, "no size on just one of the two");
});
