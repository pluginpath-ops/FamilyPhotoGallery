// Points: where someone is when no face was found for them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanPoint, pointToUpright, pointFromUpright, toUpright, shownRect, viewerToPoint } from "../public/js/lib/faces.js";
import { pointRegion, buildXmp } from "../src/metadata.js";

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} vs ${b}`);

test("cleanPoint keeps points on the picture, rounded, and refuses the rest", () => {
  assert.deepEqual(cleanPoint(0.123456, 0.9), { x: 0.1235, y: 0.9 });
  assert.deepEqual(cleanPoint("0.5", "0.25"), { x: 0.5, y: 0.25 });
  assert.deepEqual(cleanPoint(0, 1), { x: 0, y: 1 });
  for (const [x, y] of [[-0.01, 0.5], [0.5, 1.01], [NaN, 0.5], [null, 0.5], [0.5, undefined], ["", 0.5], [true, 0.5], [Infinity, 0], ["a", 0.5]])
    assert.equal(cleanPoint(x, y), null, `${x}, ${y}`);
});

test("points turn with the photo like face boxes, and come back the same", () => {
  const pt = { x: 0.2, y: 0.7 };
  for (let o = 1; o <= 8; o++) {
    const up = pointToUpright(pt, o);
    const box = toUpright({ ...pt, w: 0, h: 0 }, o);
    near(up.x, box.x, `o${o} x`); near(up.y, box.y, `o${o} y`);
    const back = pointFromUpright(up, o);
    near(back.x, pt.x, `round trip o${o} x`); near(back.y, pt.y, `round trip o${o} y`);
  }
  // Turned right (6): the stored top-left corner is upright top-right.
  assert.deepEqual(pointToUpright({ x: 0, y: 0 }, 6), { x: 1, y: 0 });
});

test("a tap in the viewer lands on the right spot, letterboxed and zoomed", () => {
  // A 2:1 picture in a 1000×1000 viewer: 1000×500, 250 px bars above and below.
  const view = { W: 1000, H: 1000, aspect: 2 };
  assert.deepEqual(shownRect(view), { left: 0, top: 250, width: 1000, height: 500 });
  assert.deepEqual(viewerToPoint(500, 500, view), { x: 0.5, y: 0.5 });
  assert.deepEqual(viewerToPoint(250, 375, view), { x: 0.25, y: 0.25 });
  assert.equal(viewerToPoint(500, 100, view), null); // on the bar above
  // A tall picture: bars at the sides.
  assert.deepEqual(viewerToPoint(400, 0, { W: 800, H: 400, aspect: 0.5 }), { x: 0.5, y: 0 });
  assert.equal(viewerToPoint(50, 200, { W: 800, H: 400, aspect: 0.5 }), null);
  // Zoomed 2× about the centre, then moved 100 px right: the centre of the viewer shows x = 0.5 - 100/2000.
  const z = { ...view, s: 2, tx: 100, ty: 0 };
  const c = viewerToPoint(500, 500, z);
  near(c.x, 0.45, "zoomed x"); near(c.y, 0.5, "zoomed y");
  // Each point maps back to the viewer pixel it came from.
  const r = shownRect(z);
  const p = viewerToPoint(r.left + 0.3 * r.width, r.top + 0.8 * r.height, z);
  near(p.x, 0.3, "x"); near(p.y, 0.8, "y");
});

test("a point becomes a small square face region inside the picture", () => {
  const r = pointRegion({ x: 0.5, y: 0.5 }, 4000, 2000);
  // 2% of the shorter side (40 px): 0.01 of the width, 0.02 of the height, centred on the point.
  near(r.w, 0.01, "w"); near(r.h, 0.02, "h"); near(r.x + r.w / 2, 0.5, "cx"); near(r.y + r.h / 2, 0.5, "cy");
  const edge = pointRegion({ x: 1, y: 0 }, 1000, 1000);
  assert.ok(edge.x >= 0 && edge.x + edge.w <= 1 + 1e-12 && edge.y >= 0, JSON.stringify(edge));
  const xmp = buildXmp({ id: 1, people: ["A"], tags: [], width: 1000, height: 1000, faces: [{ ...pointRegion({ x: 0.3, y: 0.4 }, 1000, 1000), name: "A" }] });
  assert.match(xmp, /<mwg-rs:Name>A<\/mwg-rs:Name><mwg-rs:Type>Face<\/mwg-rs:Type><mwg-rs:Area stArea:x="0.30000" stArea:y="0.40000" stArea:w="0.02000" stArea:h="0.02000"/);
});
