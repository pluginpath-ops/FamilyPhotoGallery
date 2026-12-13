// Pure maths for the windowed photo grid: justified rows, stacking entries, and which ones are near the viewport.
// No DOM in here, so it can be unit-tested (test/windowing.test.mjs).

/** A photo's width/height ratio, clamped so a panorama or a sliver cannot make a silly row. */
export function clampAspect(w, h) {
  const a = w / (h || 1);
  return Math.min(Math.max(Number.isFinite(a) ? a : 1, 0.4), 3.5);
}

/**
 * Greedy justified layout. `aspects` is one clamped ratio per photo; rows fill the width `W` at about `target` height.
 * Returns [{ start, end, height, widths }] (end exclusive). Full rows stretch to exactly W; the last, short row keeps `target`.
 */
export function justifyRows(aspects, W, target, gap) {
  const lines = [];
  let start = 0, sum = 0;
  for (let i = 0; i < aspects.length; i++) {
    sum += aspects[i];
    const n = i - start + 1;
    if (sum * target + gap * (n - 1) >= W) {
      lines.push(finish(aspects, start, i + 1, (W - gap * (n - 1)) / sum, W, gap));
      start = i + 1; sum = 0;
    }
  }
  if (start < aspects.length) lines.push(finish(aspects, start, aspects.length, target, null, gap));
  return lines;
}

function finish(aspects, start, end, height, W, gap) {
  const widths = [];
  let used = 0;
  for (let i = start; i < end; i++) {
    let w = Math.floor(aspects[i] * height);
    if (W && i === end - 1) w = W - used - gap * (i - start); // the last tile absorbs the rounding
    used += w;
    widths.push(w);
  }
  return { start, end, height: Math.round(height), widths };
}

/** Stack entries of the given heights top to bottom: their tops and the total height. */
export function stack(heights) {
  const tops = new Array(heights.length);
  let y = 0;
  for (let i = 0; i < heights.length; i++) { tops[i] = y; y += heights[i]; }
  return { tops, total: y };
}

/** The index of the entry covering `y` (the first one when y is above them all, the last when below). */
export function entryAt(tops, heights, y) {
  if (!tops.length) return -1;
  let lo = 0, hi = tops.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tops[mid] <= y) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** The entries [a, b) that touch the band y0..y1 (b exclusive); empty (a === b) when nothing does. */
export function visibleRange(tops, heights, y0, y1) {
  const n = tops.length;
  if (!n || y1 <= 0 || y0 >= tops[n - 1] + heights[n - 1]) return [0, 0];
  let lo = 0, hi = n; // first entry whose bottom is below y0
  while (lo < hi) { const m = (lo + hi) >> 1; if (tops[m] + heights[m] > y0) hi = m; else lo = m + 1; }
  const a = lo;
  lo = a; hi = n; // first entry that starts at or after y1
  while (lo < hi) { const m = (lo + hi) >> 1; if (tops[m] >= y1) hi = m; else lo = m + 1; }
  return [a, lo];
}

/** How far around the viewport to keep tiles: a screen and a half each way, never less than 1000px. */
export function bufferFor(viewportHeight) {
  return Math.max(1000, Math.round(viewportHeight * 1.5));
}
