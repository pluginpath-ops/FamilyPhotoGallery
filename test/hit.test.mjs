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

import { sheetSnap, sheetResist, sheetMs } from "../public/js/lib/hit.js";
test("bottom sheet: where a release goes, the resistance at the ends, how long the snap takes", () => {
  const c = 300; // collapsed offset
  assert.equal(sheetSnap({ y: 100, closedY: c, v: 0 }), "open", "nearer the open end");
  assert.equal(sheetSnap({ y: 200, closedY: c, v: 0 }), "closed", "nearer the closed end");
  assert.equal(sheetSnap({ y: 250, closedY: c, v: -0.6 }), "open", "thrown up from near the bottom");
  assert.equal(sheetSnap({ y: 40, closedY: c, v: 0.6 }), "closed", "thrown down from near the top");
  assert.equal(sheetSnap({ y: 200, closedY: c, v: -0.2 }), "closed", "too slow to be a flick");
  assert.equal(sheetResist(120, 0, 300), 120, "inside the ends it is 1:1");
  assert.equal(sheetResist(-40, 0, 300) < 0 && sheetResist(-40, 0, 300) > -40, true, "past the top it follows less");
  assert.ok(sheetResist(2000, 0, 300) < 300 + 96, "and never more than a bounded way past");
  assert.ok(sheetResist(-80, 0, 300) > sheetResist(-40, 0, 300) - 80 && sheetResist(-80, 0, 300) < sheetResist(-40, 0, 300), "monotonic");
  for (const [d, v] of [[0, 0], [100, 0], [600, 0], [300, 1]]) assert.ok(sheetMs(d, v) >= 200 && sheetMs(d, v) <= 280, `${d}/${v}`);
  assert.ok(sheetMs(300, 1) < sheetMs(300, 0), "a flick is quicker");
});
