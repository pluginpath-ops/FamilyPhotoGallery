// public/_headers: what Cloudflare serves without running the Worker carries the same baseline headers as the Worker's own answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/index.js";
import { testDb } from "./d1.mjs";

/** { path: { header: value } }, the way Cloudflare reads the file. */
function parse(text) {
  const rules = {};
  let at = null;
  for (const line of text.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) { at = rules[line.trim()] = {}; continue; }
    const i = line.indexOf(":");
    at[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return rules;
}

test("static files carry the Worker's baseline security headers", async () => {
  const all = parse(readFileSync(new URL("../public/_headers", import.meta.url), "utf8"))["/*"];
  const env = { DB: testDb(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), SITE_TITLE: "T" };
  const res = await worker.fetch(new Request("https://x/api/photos"), env, { waitUntil() {} });
  for (const name of ["x-frame-options", "x-content-type-options", "referrer-policy", "permissions-policy", "strict-transport-security"]) {
    assert.ok(res.headers.get(name), `the Worker sets ${name}`);
    assert.equal(all[name], res.headers.get(name), name);
  }
  assert.match(all["content-security-policy"], /frame-ancestors 'none'/);
});
