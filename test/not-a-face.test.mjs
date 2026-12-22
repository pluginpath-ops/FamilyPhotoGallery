// One name for a detection that isn't a face: “Not a face” (docs/design.md, "Words"). Not "Dismiss", "Remove face" or "Set aside".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const js = new URL("../public/js/", import.meta.url);

test("nothing on screen calls it anything else", () => {
  for (const f of readdirSync(js).filter((x) => x.endsWith(".js") && x !== "changelog.js")) {
    const code = readFileSync(new URL(f, js), "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
    for (const [words] of code.matchAll(/["`][^"`\n]*(?:dismissed|Dismiss|Remove Face|[Ss]et[- ]aside)[^"`\n]*["`]/g)) {
      if (/set-aside`$|\/set-aside/.test(words) || words === '"Dismiss"' && f === "upload.js") continue; // an address; closing a note
      assert.doesNotMatch(words, /face/i, `${f}: ${words}`);
    }
  }
});

test("several at once are “Not faces”", () => {
  assert.match(readFileSync(new URL("faces.js", js), "utf8"), /n === 1 \? "Not a face" : "Not faces"/);
});
