// Every text box looks the same (docs/design.md, "Type, space and size"): one base rule in app.css covers every type in use.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const js = new URL("../public/js/", import.meta.url);
const pages = readdirSync(js).filter((f) => f.endsWith(".js") && f !== "changelog.js").map((f) => [f, readFileSync(new URL(f, js), "utf8")]);
const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
const NOT_TEXT = new Set(["checkbox", "radio", "file", "color", "range", "hidden"]);

test("every input says its type", () => {
  for (const [f, src] of pages) for (const m of src.matchAll(/h\("input[^"]*", \{([^}]*)/g)) assert.match(m[1], /\btype: /, `${f}: ${m[0].slice(0, 80)}`);
});

test("the base rule covers every type of text box in use", () => {
  const rule = /^input:is\(([^)]*)\), textarea, select \{([^}]*)\}/m.exec(css);
  assert.ok(rule, "the base rule");
  assert.match(rule[2], /border: 1px solid var\(--line-strong\)/);
  const used = new Set(pages.flatMap(([, src]) => [...src.matchAll(/h\("input[^"]*", \{[^}]*?\btype: "(\w+)"/g)].map((m) => m[1])));
  assert.ok(used.has("number") && used.has("email"));
  for (const t of used) if (!NOT_TEXT.has(t)) assert.ok(rule[1].includes(`[type="${t}"]`), `type="${t}" is used but not in the base rule`);
});
