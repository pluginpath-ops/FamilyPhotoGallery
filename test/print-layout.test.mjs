// Pure print layout tests (#100): orientation classification and gentle "Best fit" row pairing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { photoOrientation, bestFitRows, bestFitLargeRows } from "../public/js/lib/print-layout.js";

const P = (id) => ({ id, w: 900, h: 1200 });
const L = (id) => ({ id, w: 1600, h: 1200 });
const W = (id) => ({ id, w: 2400, h: 900 });

test("photoOrientation classifies wide, landscape, portrait, and unknown sizes", () => {
  assert.equal(photoOrientation(W(1)), "wide");
  assert.equal(photoOrientation(L(2)), "landscape");
  assert.equal(photoOrientation(P(3)), "portrait");
  assert.equal(photoOrientation({ id: 4, w: 1000, h: 1000 }), "portrait");
  assert.equal(photoOrientation({ id: 5, w: 0, h: 0 }), "landscape");
  assert.equal(photoOrientation(null), "landscape");
});

test("bestFitRows pairs alternating portraits and landscapes while keeping rough order", () => {
  const rows = bestFitRows([P(1), L(2), P(3), L(4)]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].kind, "pair");
  assert.equal(rows[0].orientation, "portrait");
  assert.deepEqual(rows[0].photos.map((x) => x.id), [1, 3]);
  assert.equal(rows[1].kind, "pair");
  assert.equal(rows[1].orientation, "landscape");
  assert.deepEqual(rows[1].photos.map((x) => x.id), [2, 4]);
});

test("bestFitRows gives panoramas full-width rows and preserves every photo once", () => {
  const input = [L(1), W(2), P(3), L(4), P(5), L(6)];
  const rows = bestFitRows(input);
  assert.deepEqual(rows.map((r) => [r.kind, r.orientation, r.photos.map((x) => x.id)]), [
    ["pair", "landscape", [1, 4]],
    ["wide", "wide", [2]],
    ["pair", "portrait", [3, 5]],
    ["single", "landscape", [6]],
  ]);
  const flat = rows.flatMap((r) => r.photos.map((x) => x.id)).sort((a, b) => a - b);
  assert.deepEqual(flat, [1, 2, 3, 4, 5, 6]);
});

test("bestFitRows falls back to a mixed pair when no same-orientation photo is within the window", () => {
  const input = [P(1), L(2), L(3), L(4), L(5), P(6)];
  const rows = bestFitRows(input, { windowSize: 2 });
  assert.equal(rows[0].kind, "pair");
  assert.equal(rows[0].orientation, "mixed");
  assert.deepEqual(rows[0].photos.map((x) => x.id), [1, 2]);
});

test("bestFitLargeRows keeps landscapes solo so they never steal a portrait's partner", () => {
  const rows = bestFitLargeRows([L(1), P(2), L(3), P(4), P(5), P(6)]);
  assert.deepEqual(rows.map((r) => [r.kind, r.orientation, r.photos.map((x) => x.id)]), [
    ["single", "landscape", [1]],
    ["pair", "portrait", [2, 4]],
    ["single", "landscape", [3]],
    ["pair", "portrait", [5, 6]],
  ]);
});
