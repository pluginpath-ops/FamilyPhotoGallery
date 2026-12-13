// The pure maths behind the windowed gallery grid (public/js/lib/windowing.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { clampAspect, justifyRows, stack, entryAt, visibleRange, bufferFor } from "../public/js/lib/windowing.js";

test("clampAspect: ratios are kept within 0.4..3.5 and bad sizes fall back to square", () => {
  assert.equal(clampAspect(4, 3), 4 / 3);
  assert.equal(clampAspect(100, 1), 3.5);
  assert.equal(clampAspect(1, 100), 0.4);
  assert.equal(clampAspect(0, 0), 0.4); // 0/1 clamps up
  assert.equal(clampAspect(NaN, 5), 1);
});

test("justifyRows: full rows fill the width exactly, the last short row keeps the target height", () => {
  const aspects = Array.from({ length: 23 }, (_, i) => [1.5, 0.75, 1, 1.78][i % 4]);
  const W = 375, gap = 3, target = 195;
  const lines = justifyRows(aspects, W, target, gap);
  assert.equal(lines[0].start, 0);
  for (let i = 1; i < lines.length; i++) assert.equal(lines[i].start, lines[i - 1].end);
  assert.equal(lines.at(-1).end, aspects.length);
  for (const l of lines.slice(0, -1)) {
    assert.equal(l.widths.reduce((a, b) => a + b, 0) + gap * (l.widths.length - 1), W);
    assert.equal(l.widths.length, l.end - l.start);
  }
  const last = lines.at(-1);
  assert.ok(last.widths.reduce((a, b) => a + b, 0) + gap * (last.widths.length - 1) <= W || lines.length === 1);
  assert.equal(last.height, target);
});

test("justifyRows: nothing in, nothing out; one photo is one short row", () => {
  assert.deepEqual(justifyRows([], 400, 200, 3), []);
  const [l] = justifyRows([1], 400, 200, 3);
  assert.deepEqual([l.start, l.end, l.height, l.widths], [0, 1, 200, [200]]);
});

test("stack: tops are running sums", () => {
  assert.deepEqual(stack([10, 20, 5]), { tops: [0, 10, 30], total: 35 });
  assert.deepEqual(stack([]), { tops: [], total: 0 });
});

test("entryAt: finds the entry covering y, clamped at both ends", () => {
  const { tops } = stack([10, 20, 5]);
  const hs = [10, 20, 5];
  assert.equal(entryAt(tops, hs, -50), 0);
  assert.equal(entryAt(tops, hs, 0), 0);
  assert.equal(entryAt(tops, hs, 9.9), 0);
  assert.equal(entryAt(tops, hs, 10), 1);
  assert.equal(entryAt(tops, hs, 34), 2);
  assert.equal(entryAt(tops, hs, 9999), 2);
  assert.equal(entryAt([], [], 5), -1);
});

test("visibleRange: the entries touching a band, end exclusive", () => {
  const hs = [10, 20, 5, 40];
  const { tops } = stack(hs); // 0,10,30,35 .. 75
  assert.deepEqual(visibleRange(tops, hs, 0, 5), [0, 1]);
  assert.deepEqual(visibleRange(tops, hs, 9, 11), [0, 2]);
  assert.deepEqual(visibleRange(tops, hs, 10, 30), [1, 2]); // touching edges do not count
  assert.deepEqual(visibleRange(tops, hs, 31, 36), [2, 4]);
  assert.deepEqual(visibleRange(tops, hs, -100, 1000), [0, 4]);
  assert.deepEqual(visibleRange(tops, hs, 200, 300), [0, 0]);
  assert.deepEqual(visibleRange(tops, hs, -50, -1), [0, 0]);
  assert.deepEqual(visibleRange([], [], 0, 100), [0, 0]);
});

test("visibleRange on 25k rows only covers a few screens", () => {
  const hs = Array.from({ length: 25000 }, () => 200);
  const { tops, total } = stack(hs);
  const [a, b] = visibleRange(tops, hs, 2_000_000, 2_000_000 + 812 + 2 * bufferFor(812));
  assert.ok(b - a < 25 && b - a > 5, `${b - a}`);
  assert.equal(a, Math.floor(2_000_000 / 200));
  assert.equal(total, 5_000_000);
});

test("bufferFor: a screen and a half, at least 1000px", () => {
  assert.equal(bufferFor(400), 1000);
  assert.equal(bufferFor(812), 1218);
});
