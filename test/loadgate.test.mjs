import { test } from "node:test";
import assert from "node:assert/strict";
import { loadGate } from "../public/js/lib/loadgate.js";

test("a newer load makes the older one stale", () => {
  const g = loadGate();
  const a = g.start(), b = g.start();
  assert.equal(a(), false);
  assert.equal(b(), true);
});

test("cancelling (leaving the view) makes every load in flight stale", () => {
  const g = loadGate();
  const a = g.start(), b = g.start();
  g.cancel();
  assert.equal(a(), false);
  assert.equal(b(), false);
  assert.equal(g.start()(), true);
});
