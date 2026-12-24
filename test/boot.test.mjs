import { test } from "node:test";
import assert from "node:assert/strict";
import { cacheTag, tagMatches, cachedResponse } from "../src/util.js";
import { bootBody, staleLists } from "../src/boot.js";
import { LIST_FORMAT } from "../src/photos.js";

test("a cache tag changes with the time the answer was computed", () => {
  assert.equal(cacheTag("people", 5), '"people-5"');
  assert.notEqual(cacheTag("people", 5), cacheTag("people", 6));
  assert.notEqual(cacheTag("people", 5), cacheTag("facets", 5));
});

test("If-None-Match: one tag, a list of them, weak tags, * and nothing", () => {
  const t = '"people-5"';
  assert.ok(tagMatches(t, t));
  assert.ok(tagMatches('"a", "people-5" ,"b"', t));
  assert.ok(tagMatches('W/"people-5"', t));
  assert.ok(tagMatches("*", t));
  assert.ok(!tagMatches('"people-4"', t));
  assert.ok(!tagMatches("", t));
  assert.ok(!tagMatches(null, t));
});

test("a cached answer is a 304 when the browser has this version, and isn't computed", async () => {
  const at = Date.now() - 1000;
  const env = { DB: { prepare: () => ({ bind: () => ({ first: async () => ({ at, value: '{"x":1}' }) }) }) } };
  const compute = () => assert.fail("computed");
  const req = (h) => new Request("https://x/api/people", { headers: h });
  const same = await cachedResponse(req({ "if-none-match": cacheTag("people", at) }), env, "people", 60_000, compute);
  assert.equal(same.status, 304);
  assert.equal(same.headers.get("etag"), cacheTag("people", at));
  assert.equal(await same.text(), "");
  const other = await cachedResponse(req({ "if-none-match": cacheTag("people", at - 1) }), env, "people", 60_000, compute);
  assert.equal(other.status, 200);
  assert.equal(other.headers.get("etag"), cacheTag("people", at));
  assert.deepEqual(await other.json(), { x: 1 });
  assert.equal((await cachedResponse(req({}), env, "people", 60_000, compute)).status, 200);
});

test("the boot answer is valid JSON with null for the lists the browser already has", () => {
  const lists = [{ name: "people", tag: '"people-1"', value: '[{"id":1}]' }, { name: "facets", tag: '"facets-2"', value: null }, { name: "collections", tag: '"collections-3"', value: '{"albums":[],"groups":[]}' }];
  const out = JSON.parse(bootBody({ title: "T" }, { id: "d", name: "A" }, lists));
  assert.deepEqual(out, {
    site: { title: "T" }, me: { id: "d", name: "A" }, rev: 0, list_format: LIST_FORMAT,
    tags: { people: '"people-1"', facets: '"facets-2"', collections: '"collections-3"' },
    people: [{ id: 1 }], facets: null, collections: { albums: [], groups: [] },
  });
});

test("only lists whose tag differs from the browser's are sent in full", () => {
  const current = { people: '"people-1"', facets: '"facets-2"', collections: '"collections-3"' };
  assert.deepEqual(staleLists({ people: '"people-1"', facets: '"facets-1"', collections: null }, current), ["facets", "collections"]);
  assert.deepEqual(staleLists({}, current), ["people", "facets", "collections"]);
  assert.deepEqual(staleLists(current, current), []);
});
