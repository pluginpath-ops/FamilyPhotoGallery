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

import { isTap, tapSlop } from "../public/js/lib/hit.js";
test("tap or drag is decided by distance moved (4 px mouse, 8 px touch), not by what is under the pointer", () => {
  assert.equal(isTap(0, 0, "mouse"), true, "a plain tap");
  assert.equal(isTap(2, 2, "mouse"), true, "mouse jitter");
  assert.equal(isTap(3, 3, "mouse"), false, "just past the mouse slop");
  assert.equal(isTap(5, 5, "touch"), true, "a wobbling finger is still a tap");
  assert.equal(isTap(6, 6, "touch"), false, "a finger past 8 px has started a drag");
  assert.deepEqual([tapSlop("mouse"), tapSlop("touch"), tapSlop("pen")], [4, 8, 8]);
});
