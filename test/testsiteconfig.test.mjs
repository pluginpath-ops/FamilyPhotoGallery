import { test } from "node:test";
import assert from "node:assert/strict";
import { buildConfig } from "../scripts/make-test-site-config.mjs";
import { readJsonc } from "../scripts/jsonc.mjs";

const example = readJsonc("wrangler.example.jsonc");
const good = {
  SMOKE_ALLOWED_URL: "https://t.example.com", SMOKE_ALLOWED_WORKER: "w-test", WORKER_NAME: "w-test", SITE_URL: "https://t.example.com",
  D1_NAME: "t-db", D1_ID: "12345678-1234-4234-8234-123456789abc", BUCKET_NAME: "t-bucket",
  SITE_TITLE: "Test Site", SITE_SHORT_NAME: "Test", SITE_SHORTCUT_NAME: "Send to Test", SITE_ICON: "1",
};

test("builds a single-site config from the example", () => {
  const c = buildConfig(example, good);
  assert.equal(c.name, "w-test");
  assert.deepEqual(c.routes, [{ pattern: "t.example.com", custom_domain: true }]);
  assert.equal(c.d1_databases[0].database_name, "t-db");
  assert.equal(c.d1_databases[0].binding, "DB");
  assert.equal(c.r2_buckets[0].bucket_name, "t-bucket");
  assert.equal(c.vars.SITE_ICON, "1");
  assert.equal(c.vars.UPLOAD_EXIF, "use");
  assert.equal(c.env, undefined);
  assert.ok(c.assets && c.triggers && c.images);
});
test("refuses another Worker or another domain", () => {
  assert.throws(() => buildConfig(example, { ...good, WORKER_NAME: "other" }), /allow-listed Worker/);
  assert.throws(() => buildConfig(example, { ...good, SITE_URL: "https://other.example.com" }), /not the allow-listed/);
  assert.throws(() => buildConfig(example, { ...good, SMOKE_ALLOWED_WORKER: "" }), /Missing/);
  assert.throws(() => buildConfig(example, { ...good, SMOKE_ALLOWED_URL: "" }), /Missing/);
});
test("refuses missing or malformed values", () => {
  for (const k of ["D1_NAME", "D1_ID", "BUCKET_NAME", "SITE_TITLE", "SITE_SHORT_NAME", "SITE_SHORTCUT_NAME"]) assert.throws(() => buildConfig(example, { ...good, [k]: "" }), /Missing/, k);
  assert.throws(() => buildConfig(example, { ...good, D1_ID: "REPLACE_ME" }), /UUID/);
  assert.throws(() => buildConfig(example, { ...good, BUCKET_NAME: "a b" }), /plain names/);
});
test("extra sites in the example are dropped", () => {
  assert.equal(buildConfig({ ...example, env: { x: {} } }, good).env, undefined);
});
