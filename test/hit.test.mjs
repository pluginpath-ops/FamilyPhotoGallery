import { test } from "node:test";
import assert from "node:assert/strict";
import { nearestHit } from "../public/js/lib/hit.js";

test("a tap goes to the nearest centre, not the circle drawn last", () => {
  const row = [{ id: 1, x: 0, y: 0, r: 2 }, { id: 2, x: 12, y: 0, r: 2 }, { id: 3, x: 24, y: 0, r: 2 }];
  assert.equal(nearestHit(row, 0, 0), 1);
  assert.equal(nearestHit(row, 12, 0), 2);
  assert.equal(nearestHit(row, 5, 0), 1);
  assert.equal(nearestHit(row, 7, 0), 2);
  assert.equal(nearestHit(row.slice().reverse(), 0, 0), 1); // drawing order doesn't matter
});
test("a tap beyond the tap area hits nothing, and a big circle keeps its whole face", () => {
  assert.equal(nearestHit([{ id: 1, x: 0, y: 0, r: 2 }], 30, 0), null);
  assert.equal(nearestHit([{ id: 1, x: 0, y: 0, r: 2 }], 22, 0), 1);
  assert.equal(nearestHit([{ id: 1, x: 0, y: 0, r: 40 }], 35, 0), 1);
  assert.equal(nearestHit([], 0, 0), null);
});
test("a mouse can use a smaller reach", () => {
  assert.equal(nearestHit([{ id: 1, x: 0, y: 0, r: 2 }], 20, 0, 13), null);
});
