import { test } from "node:test";
import assert from "node:assert/strict";
import { toUpright, fromUpright, nearestCluster, addToCentroid, removeFromCentroid, f32ToHex, hexToF32, nms } from "../public/js/lib/faces.js";
import { orientationParts } from "../public/js/lib/jpeg.js";

// Where does stored pixel (px, py) of a W×H image land after drawing it upright the way imaging.js does
// (mirror horizontally first, then rotate clockwise in quarter turns)? Returns normalised coords.
function renderPoint(px, py, W, H, o) {
  const [turns, mirror] = orientationParts(o);
  let x = mirror ? W - px : px, y = py, w = W, h = H;
  for (let t = 0; t < turns; t++) { [x, y] = [h - y, x]; [w, h] = [h, w]; }
  return [x / w, y / h];
}

test("box mapping matches how the upright copies are rendered, for all 8 orientations", () => {
  const W = 400, H = 300;
  const box = { x: 0.1, y: 0.2, w: 0.3, h: 0.25 };
  for (let o = 1; o <= 8; o++) {
    const up = toUpright(box, o);
    const corners = [[box.x, box.y], [box.x + box.w, box.y + box.h]].map(([x, y]) => renderPoint(x * W, y * H, W, H, o));
    const ex = { x: Math.min(corners[0][0], corners[1][0]), y: Math.min(corners[0][1], corners[1][1]) };
    assert.ok(Math.abs(up.x - ex.x) < 1e-9 && Math.abs(up.y - ex.y) < 1e-9, `orientation ${o}: ${JSON.stringify(up)} vs ${JSON.stringify(ex)}`);
    const back = fromUpright(up, o);
    for (const k of ["x", "y", "w", "h"]) assert.ok(Math.abs(back[k] - box[k]) < 1e-9, `round trip ${o}.${k}`);
  }
});

test("descriptor hex round trip and running centroids", () => {
  const a = Float32Array.from({ length: 128 }, (_, i) => Math.sin(i) / 4);
  assert.deepEqual(hexToF32(f32ToHex(a)), a);
  const b = Float32Array.from(a, (v) => v + 0.01);
  const c = addToCentroid(a, 1, b);
  assert.ok(Math.abs(c[5] - (a[5] + b[5]) / 2) < 1e-6);
  const back = removeFromCentroid(c, 2, b);
  assert.ok(Math.abs(back[5] - a[5]) < 1e-6);
});

test("nearest cluster respects the threshold", () => {
  const z = new Float32Array(128);
  const near = Float32Array.from(z, (_, i) => (i === 0 ? 0.3 : 0));
  const far = Float32Array.from(z, (_, i) => (i === 0 ? 0.9 : 0));
  const clusters = [{ id: 1, centroid: z }];
  assert.equal(nearestCluster(near, clusters).cluster.id, 1);
  assert.equal(nearestCluster(far, clusters), null);
  assert.equal(nearestCluster(near, []), null);
});

test("nms keeps the best of overlapping boxes, including a half-cut duplicate", () => {
  const kept = nms([
    { x: 10, y: 10, w: 50, h: 50, score: 0.9 },
    { x: 12, y: 11, w: 48, h: 50, score: 0.8 }, // same face
    { x: 10, y: 10, w: 25, h: 50, score: 0.7 }, // same face cut at a tile edge
    { x: 200, y: 10, w: 50, h: 50, score: 0.6 }, // someone else
  ]);
  assert.deepEqual(kept.map((k) => k.score), [0.9, 0.6]);
});
