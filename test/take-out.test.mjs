// Taking a photo out of an album or a story can be undone in one tap, like adding it (docs/design.md, "Undo").
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../public/js/editor.js", import.meta.url), "utf8");

test("adding and taking out both offer Undo, for albums and stories", () => {
  assert.equal((src.match(/takeOut\(id, /g) || []).length, 2, "the ✕ on an album and on a story");
  for (const label of ["Added to ${a.name}", "Added to ${r.title}", "Taken out of ${name}"]) assert.ok(src.includes(`offerUndo(`) && src.includes(`label: \`${label}\``), label);
});

test("undoing puts it back where it was taken from", () => {
  const fn = src.slice(src.indexOf("async function takeOut"), src.indexOf("const placeOpen"));
  assert.match(fn, /\{ edits \} = await send\(\)[\s\S]*offerUndo\([\s\S]*undoEdits\(edits\)/);
  assert.match(fn, /catch \(e\) \{ toast\(e\.message, \{ error: true \}\); return; \}/, "nothing to undo when it didn't work");
});
