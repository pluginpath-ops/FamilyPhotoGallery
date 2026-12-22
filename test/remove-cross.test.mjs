// The ✕ that takes something off is one grey button (docs/design.md, "Patterns"): red is for deleting, and nothing is deleted here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const js = new URL("../public/js/", import.meta.url);

test("rows use removeX(), and it isn't red", () => {
  for (const f of readdirSync(js).filter((x) => x.endsWith(".js") && x !== "ui.js")) assert.doesNotMatch(readFileSync(new URL(f, js), "utf8"), /h\("button\.(x-btn|name-x)/, f);
  const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
  for (const [rule] of css.matchAll(/^\.x-btn[^\n{]*\{[^}]*\}/gm)) assert.doesNotMatch(rule, /--danger/, rule);
});
