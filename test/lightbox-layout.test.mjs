// The phone layout of the viewer: a tall photo must not push the edit panel off the bottom of the screen.
// (Found in a real browser at 375x812 with a 600x2400 photo: .lb-main grew to the photo's height.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
const phone = css.slice(css.indexOf("@media (max-width: 860px) {\n  .lb { flex-direction"));
const block = (sel) => [...phone.slice(0, phone.indexOf("\n}\n")).matchAll(new RegExp(`^\\s*${sel} \\{([^}]*)\\}`, "gm"))].map((m) => m[1]).join(" ");

test("phone viewer: the photo column can shrink below the photo's height", () => {
  assert.match(block("\\.lb-main"), /min-height: 0/);
  assert.match(block("\\.lb"), /overflow: hidden/);
});

test("phone viewer: the edit panel is capped to the dynamic viewport and scrolls", () => {
  const info = block("\\.lb-info");
  assert.match(info, /max-height: 62dvh/);
  assert.match(info, /max-height: 62vh/); // fallback for browsers without dvh
  assert.match(info, /min-height: 0/);
  assert.match(info, /safe-area-inset-bottom/);
  assert.match(css, /\.lb-info \{[^}]*overflow-y: auto/);
});
