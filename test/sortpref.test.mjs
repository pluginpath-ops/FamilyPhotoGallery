import { test } from "node:test";
import assert from "node:assert/strict";
import { savedSort, saveSort, SORT_STORE } from "../public/js/lib/sortpref.js";

const fake = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), m }; };
const VALID = ["random", "date", "date_desc", "upload", "added"];

test("a saved order comes back; nothing saved or a retired one falls back", () => {
  const s = fake();
  assert.equal(savedSort(s, VALID), null);
  for (const v of VALID) { saveSort(s, v); assert.equal(savedSort(s, VALID), v); }
  s.setItem(SORT_STORE, "gone");
  assert.equal(savedSort(s, VALID), null);
});

test("storage that is missing or throws is ignored", () => {
  const bad = { getItem() { throw new Error("no"); }, setItem() { throw new Error("no"); } };
  assert.equal(savedSort(bad, VALID), null);
  assert.doesNotThrow(() => saveSort(bad, "date"));
  assert.equal(savedSort(null, VALID), null);
  assert.doesNotThrow(() => saveSort(null, "date"));
});
