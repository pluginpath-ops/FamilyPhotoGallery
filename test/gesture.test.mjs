// Pan and pinch on the Family page's drawing: synthetic finger sequences, asserting the view never jumps by more than
// the fingers really travelled, and that something of the drawing stays on screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Gesture, clampView, MIN_K, MAX_K } from "../public/js/lib/gesture.js";

const BOX = { x: 0, y: 0, w: 1000, h: 600 }, W = 400, H = 500;
function rig(view = { k: 1, tx: 20, ty: 40 }) {
  const v = { ...view };
  const g = new Gesture({ get: () => ({ ...v }), set: (n) => Object.assign(v, n), size: () => ({ w: W, h: H }), box: () => BOX });
  return { g, v };
}
const jump = (a, b) => Math.hypot(a.tx - b.tx, a.ty - b.ty);
/** Where a point of the drawing is on screen. */
const screen = (v, x, y) => [v.tx + x * v.k, v.ty + y * v.k];

test("2 -> 1: the first lift re-bases the pan on the remaining finger and the view as it is, whichever lifts, moving or still", () => {
  for (const [lift, stay] of [[1, 2], [2, 1]]) {
    for (const nudge of [[0, 0], [3, 2], [40, -25]]) {
      const { g, v } = rig();
      g.down(1, 150, 200); g.down(2, 250, 200);
      g.move(1, 100, 200); g.move(2, 300, 200); // spread: scale 2, view changed
      const pos = { 1: [100, 200], 2: [300, 200] };
      // the lifting finger's own last event (same frame as a move) lands somewhere else: it must not matter
      g.move(lift, pos[lift][0] + 15, pos[lift][1] - 9);
      const mid = { ...v };
      g.up(lift);
      assert.deepEqual(v, mid); // the lift itself moves nothing
      const [sx, sy] = pos[stay];
      g.move(stay, sx + nudge[0], sy + nudge[1]);
      assert.ok(Math.abs(v.tx - mid.tx - nudge[0]) < 1e-9 && Math.abs(v.ty - mid.ty - nudge[1]) < 1e-9, "pans by exactly the finger's travel");
      assert.equal(v.k, mid.k);
      const last = { ...v };
      g.up(stay); // the last lift: nothing jumps either (already on screen)
      assert.deepEqual(v, last);
    }
  }
});

test("a lift in the same frame as a move of the other finger: the move still counts once, no jump", () => {
  const { g, v } = rig();
  g.down(1, 150, 200); g.down(2, 250, 200); g.move(2, 300, 200);
  g.move(2, 310, 205); g.up(1); // other finger moved, then 1 lifted
  const before = { ...v };
  g.move(2, 312, 206);
  assert.ok(jump(v, before) < 3);
});

test("one finger pans by exactly how far it moved, and a tap does not move anything", () => {
  const { g, v } = rig();
  g.down(1, 100, 100); g.move(1, 103, 102); // within the slop: still a tap
  assert.deepEqual(v, { k: 1, tx: 20, ty: 40 }); assert.equal(g.moved, false);
  g.move(1, 160, 140);
  assert.deepEqual(v, { k: 1, tx: 80, ty: 80 }); assert.equal(g.moved, true); // measured from where the finger went down
  g.up(1);
  assert.deepEqual(v, { k: 1, tx: 80, ty: 80 });
});

test("pinch keeps the drawing under the fingers: the point at the midpoint stays there", () => {
  const { g, v } = rig();
  const before = { ...v };
  const world = [(200 - before.tx) / before.k, (250 - before.ty) / before.k]; // under the midpoint (200, 250)
  g.down(1, 150, 250); g.down(2, 250, 250);
  g.move(2, 350, 250); g.move(1, 50, 250); // fingers apart: 100 -> 300, midpoint unchanged
  assert.ok(Math.abs(v.k - 3) < 1e-9);
  const [sx, sy] = screen(v, ...world);
  assert.ok(Math.abs(sx - 200) < 1e-6 && Math.abs(sy - 250) < 1e-6);
});

test("the bug: one finger lifts mid-pinch, the other keeps moving: no jump, it pans from where it is", () => {
  const { g, v } = rig();
  g.down(1, 100, 100);                    // the first finger: once the baseline of a one-finger pan
  g.down(2, 200, 100);
  g.move(2, 320, 100); g.move(1, 20, 100); // pinch, fingers far from where the first one went down
  const afterPinch = { ...v };
  g.up(1);                                 // first finger lifts: the view stays as it is
  assert.deepEqual(v, afterPinch);
  g.move(2, 322, 103);                     // the remaining finger moves a little: 2 px, 3 px of travel
  assert.ok(jump(v, afterPinch) <= 4, `jumped ${jump(v, afterPinch)}`);
  g.move(2, 330, 110);
  assert.ok(jump(v, afterPinch) <= 15);
  g.up(2);                                 // the last lift never moves it either
  const settled = { ...v };
  assert.ok(settled.k === afterPinch.k);
});

test("either finger may lift first, and the last lift (with any final position) changes nothing by itself", () => {
  for (const first of [1, 2]) {
    const { g, v } = rig();
    g.down(1, 120, 200); g.down(2, 280, 200);
    g.move(1, 100, 200); g.move(2, 300, 200);
    const mid = { ...v };
    g.up(first);
    assert.deepEqual(v, mid);
    const other = first === 1 ? 2 : 1;
    g.move(other, other === 1 ? 100 : 300, 200); // no movement
    assert.deepEqual(v, mid);
    g.up(other);
    assert.deepEqual(v, clampView(mid, BOX, W, H)); // only the safety clamp may touch it, and this view was fine
  }
});

test("a cancel mid-gesture is a lift: the rest carry on without a jump", () => {
  const { g, v } = rig();
  g.down(1, 100, 100); g.down(2, 200, 100); g.move(2, 260, 100);
  const a = { ...v };
  g.up(1); // pointercancel is routed to up()
  g.move(2, 262, 100);
  assert.ok(jump(v, a) <= 2 + 1e-9);
  g.up(2); g.up(2); // a second lift for the same finger (lostpointercapture after pointerup) is harmless
  assert.equal(g.pointers.size, 0);
});

test("three fingers: the first two pinch, a third landing or leaving does not jump the view", () => {
  const { g, v } = rig();
  g.down(1, 100, 100); g.down(2, 200, 100); g.move(2, 240, 100);
  const a = { ...v };
  g.down(3, 300, 300); assert.deepEqual(v, a);
  g.move(3, 380, 380); assert.deepEqual(v, a); // the third finger doesn't drive anything
  g.up(3); assert.deepEqual(v, a);
  g.move(2, 250, 100);
  assert.ok(jump(v, a) < 120); // the pinch carries on from the baseline: scale changes, no teleport
  g.up(1); g.up(2);
});

test("a fast two-finger lift in either order, then a new touch, starts clean", () => {
  const { g, v } = rig();
  g.down(1, 100, 100); g.down(2, 200, 100); g.move(2, 300, 100); g.up(2); g.up(1);
  const a = { ...v };
  g.down(1, 50, 50); g.move(1, 53, 52); // a new tap: nothing moves (still within the slop), moved was reset
  assert.deepEqual(v, a);
  assert.equal(g.moved, false);
  g.move(1, 90, 80);
  assert.ok(Math.abs(v.tx - (a.tx + 40)) < 1e-9 && Math.abs(v.ty - (a.ty + 30)) < 1e-9);
});

test("scale stays within its limits however far the fingers go", () => {
  const { g, v } = rig();
  g.down(1, 190, 250); g.down(2, 210, 250); g.move(2, 2000, 250); g.move(1, -1500, 250);
  assert.equal(v.k, MAX_K);
  g.up(1); g.up(2);
  g.down(1, 10, 250); g.down(2, 390, 250); g.move(1, 199, 250); g.move(2, 201, 250);
  assert.equal(v.k, MIN_K);
});

test("the clamp keeps part of the drawing on screen: dragged far away, pinched to nothing, scaled down", () => {
  const { g, v } = rig();
  g.down(1, 200, 200); g.move(1, 5200, 4200); g.up(1); // flung far off
  let [sx, sy] = screen(v, BOX.x, BOX.y);
  assert.ok(sx <= W - 80 + 1e-9 && sy <= H - 80 + 1e-9, "the nearest corner is back within reach");
  const c = clampView({ k: 1, tx: -9000, ty: -9000 }, BOX, W, H);
  assert.ok(c.tx + (BOX.x + BOX.w) * c.k >= 80 - 1e-9 && c.ty + (BOX.y + BOX.h) * c.k >= 80 - 1e-9);
  // A drawing smaller than the margin is kept whole; a good view is left alone.
  const tiny = clampView({ k: 0.08, tx: -100000, ty: 0 }, { x: 0, y: 0, w: 100, h: 100 }, W, H);
  assert.ok(tiny.tx + 100 * tiny.k > 0);
  const fine = { k: 0.5, tx: 30, ty: 60 };
  assert.deepEqual(clampView(fine, BOX, W, H), fine);
  assert.deepEqual(clampView({ k: 1, tx: 5, ty: 5 }, null, W, H), { k: 1, tx: 5, ty: 5 }); // no drawing yet: nothing to do
});

test("an unknown finger and a reset do nothing odd", () => {
  const { g, v } = rig();
  g.move(9, 500, 500); g.up(9);
  assert.deepEqual(v, { k: 1, tx: 20, ty: 40 });
  g.down(1, 10, 10); g.reset(); g.move(1, 300, 300);
  assert.deepEqual(v, { k: 1, tx: 20, ty: 40 });
});

test("a drag that starts on a person pans from the first pixel past the slop; one that crosses people keeps panning", () => {
  for (const [type, slop] of [["mouse", 4], ["touch", 8]]) {
    let v = { k: 1, tx: 0, ty: 0 };
    const g = new Gesture({ get: () => v, set: (n) => { v = n; } });
    g.down(1, 100, 100, type); // on a face: the gesture can't know, and needn't
    g.move(1, 100 + slop - 1, 100); assert.equal(g.moved, false, `${type}: within the slop is a tap`);
    g.move(1, 100 + slop + 2, 100); assert.equal(g.moved, true);
    for (const x of [140, 190, 260, 320]) { g.move(1, x, 100); assert.equal(v.tx, x - 100, `${type}: still following at ${x}`); } // across several people
    g.up(1);
  }
});
test("a mouse press after a release nobody saw is a pan, not a pinch (the page resets before a mouse goes down)", () => {
  let v = { k: 1, tx: 0, ty: 0 };
  const g = new Gesture({ get: () => v, set: (n) => { v = n; } });
  g.down(7, 10, 10, "mouse"); g.reset(); g.down(8, 50, 50, "mouse"); g.move(8, 80, 50);
  assert.equal(v.tx, 30); assert.equal(v.k, 1);
});
