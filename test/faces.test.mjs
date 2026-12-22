import { test } from "node:test";
import assert from "node:assert/strict";
import { toUpright, fromUpright, nearestCluster, addToCentroid, removeFromCentroid, f32ToHex, hexToF32, b64ToF32, nms, suggestPerson, regroup, whoIsIn } from "../public/js/lib/faces.js";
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

// Descriptors for the learning tests: each "person" is a point; faces are small offsets from it.
const at = (x, y = 0) => Float32Array.from({ length: 128 }, (_, i) => (i === 0 ? x : i === 1 ? y : 0));

test("suggestPerson uses the nearest named face, needs a clear margin, and skips ruled-out people", () => {
  const named = [{ id: 1, photo: 1, person: 7, emb: at(0) }, { id: 2, photo: 2, person: 8, emb: at(1) }];
  assert.deepEqual(suggestPerson({ photo: 9, emb: at(0.1) }, named)?.person, 7);
  assert.equal(suggestPerson({ photo: 9, emb: at(0.48) }, named), null); // too far from both
  assert.equal(suggestPerson({ photo: 9, emb: at(0.1) }, named, new Set([7])), null); // said not to be 7; 8 is too far
  assert.equal(suggestPerson({ photo: 1, emb: at(0.1) }, named), null); // the named face is on the same photo
  const close = [{ id: 1, photo: 1, person: 7, emb: at(0) }, { id: 2, photo: 2, person: 8, emb: at(0, 0.3) }];
  assert.equal(suggestPerson({ photo: 9, emb: at(0.1, 0.15) }, close), null); // nearly as close to both: no margin
});

test("regroup puts look-alikes with the named person, groups the rest, and keeps group ids", () => {
  const faces = [
    { id: 1, photo: 1, status: "named", person: 7, cluster: 10, emb: at(0) },
    { id: 2, photo: 2, status: "detected", person: null, cluster: 10, emb: at(0.1) },     // looks like 7
    { id: 3, photo: 3, status: "detected", person: null, cluster: 10, emb: at(3) },       // was wrongly in 7's group
    { id: 4, photo: 4, status: "detected", person: null, cluster: 11, emb: at(3.1) },     // looks like 3
    { id: 5, photo: 4, status: "detected", person: null, cluster: 11, emb: at(3.05) },    // same photo as 4: not grouped with it
    { id: 6, photo: 5, status: "rejected", person: null, cluster: 12, emb: at(0) },
  ];
  const old = new Map([[10, { person: 7 }], [11, { person: null }], [12, { person: null }]]);
  const r = regroup(faces, new Map(), old);
  const groupOf = (id) => r.groups.find((g) => g.faces.includes(id));
  assert.equal(groupOf(2).person, 7);
  assert.equal(groupOf(2).id, 10);
  assert.equal(groupOf(3).person, null);
  assert.ok(groupOf(3) === groupOf(4) || groupOf(3) === groupOf(5)); // grouped with a look-alike
  assert.notEqual(groupOf(4), groupOf(5));
  assert.equal(groupOf(6), undefined); // rejected faces stay put
  assert.ok(r.suggestions.has(2) && !r.suggestions.has(3));
  // "Not 7" moves face 2 out of 7's group.
  const r2 = regroup(faces, new Map([[2, new Set([7])]]), old);
  assert.equal(r2.groups.find((g) => g.faces.includes(2)).person, null);
  // Applying the result and regrouping again changes nothing.
  const assigned = faces.map((f) => ({ ...f, cluster: r.groups.find((g) => g.faces.includes(f.id))?.id ?? f.cluster }));
  let next = 100;
  for (const g of r.groups) if (g.id === null) { g.id = next++; for (const f of assigned) if (g.faces.includes(f.id)) f.cluster = g.id; }
  const again = regroup(assigned, new Map(), new Map(r.groups.map((g) => [g.id, { person: g.person }])));
  assert.equal(again.groups.filter((g) => g.dirty).length, 0);
});

test("base64 descriptors decode to the same floats as hex", () => {
  const v = Float32Array.from({ length: 128 }, (_, i) => Math.sin(i) * 0.7);
  const b64 = btoa(String.fromCharCode(...new Uint8Array(v.buffer)));
  assert.deepEqual([...b64ToF32(b64)], [...v]);
  assert.deepEqual([...b64ToF32(b64)], [...hexToF32(f32ToHex(v))]);
});

test("Who lists everyone: the people on the photo, and anyone only a named face says is there", () => {
  const ann = { id: 1, name: "Ann" }, face = (person_id, name, status = "named") => ({ person_id, name, status });
  const names = (photo, leaving) => whoIsIn(photo, leaving).map((p) => p.name).join();
  assert.equal(names({ people: [ann], faces: [face(1, "Ann"), face(2, "Bob"), face(2, "Bob"), face(null, null, "detected")] }), "Ann,Bob", "each once");
  assert.equal(names({ people: [ann], faces: [face(2, "Bob")] }, [2]), "Ann", "not someone being taken off");
  assert.equal(names({ people: [ann] }), "Ann", "no faces");
  assert.equal(names({ people: [], faces: [{ person_id: 3, name: "Cy" }] }), "Cy", "a view-only visitor's faces have no status: they are all named");
});
