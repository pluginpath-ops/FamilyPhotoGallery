// Words that must stay the same everywhere (docs/design.md, "Words").
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../public/js/", import.meta.url);
const files = readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(".js"));
const text = (f) => readFileSync(new URL(f, dir), "utf8");

test("only About this site names who runs the site; everywhere else it is “an admin”", () => {
  const naming = files.filter((f) => /site\??\.admin\b/.test(text(f)));
  assert.deepEqual(naming, ["about.js"]);
  const used = text("about.js").split("\n").filter((l) => /\badmin\b/.test(l) && /strong", admin|\$\{admin\}/.test(l));
  assert.equal(used.length, 3, "who runs it (twice) and whose Cloudflare account it is in, and nothing an admin does");
});
