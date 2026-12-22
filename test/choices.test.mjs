// One look for a choice and one for a switch (docs/design.md, "Settings rows"; public/js/lib/rows.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const js = new URL("../public/js/", import.meta.url);
const pages = readdirSync(js).filter((f) => f.endsWith(".js") && f !== "changelog.js").map((f) => [f, readFileSync(new URL(f, js), "utf8")]);
const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");

test("the chosen one is a white pill, never filled with the action colour or in blue text", () => {
  for (const [rule] of css.matchAll(/^[^\n{]*(?:\.seg|\.people-views)[^\n{]*(?:aria-(?:checked|pressed|current)|\.on)[^\n{]*\{[^}]*\}/gm)) {
    assert.doesNotMatch(rule, /--action/, rule.slice(0, 90));
    assert.match(rule, /background: var\(--bg\)/, rule.slice(0, 90));
  }
});

test("choices are made by segmented(), not by hand", () => {
  for (const [f, src] of pages) {
    assert.doesNotMatch(src, /role: "radiogroup"/, f);
    assert.doesNotMatch(src, /h\("button\.seg-btn"/, f);
  }
});

test("what saves at once is a switch: no tick box saves by itself", () => {
  for (const [f, src] of pages) assert.doesNotMatch(src, /type: "checkbox"[^\n]*onchange: async/, f);
  for (const f of ["alerts-page.js", "viewers-toggle.js"]) assert.doesNotMatch(Object.fromEntries(pages)[f], /type: "checkbox"/, f);
});
