// Which dot a tap means, on a map where small circles sit closer together than a finger is wide. Every circle gets a
// tap area of `reach` screen pixels around its centre (at least its own radius), and a tap goes to the nearest centre
// among the circles whose area holds it, so neighbouring areas never steal each other's taps.
//
// targets: [{ id, x, y, r }] in screen pixels (x, y = centre). Returns the id, or null when the tap is on none of them.
export function nearestHit(targets, x, y, reach = 22) {
  let best = null, bestD = Infinity;
  for (const t of targets) {
    const d = Math.hypot(t.x - x, t.y - y);
    if (d <= Math.max(t.r, reach) && d < bestD) { best = t.id; bestD = d; }
  }
  return best;
}

// Tap or drag? Decided by how far the pointer has moved from where it went down, never by what is under it: a press on a
// person that moves more than the slop is a pan like any other, and a press that stays within it is a tap on whoever is nearest.
export const tapSlop = (pointerType) => (pointerType === "mouse" ? 4 : 8); // px: a finger wobbles more than a mouse
export const isTap = (dx, dy, pointerType = "touch") => Math.hypot(dx, dy) <= tapSlop(pointerType);

/**
 * Where a released bottom sheet goes: "open" or "closed". y is its offset now (0 open, `closedY` collapsed), v its speed in
 * px/ms (down is positive). A flick (0.4 px/ms or more) goes the way it was thrown; otherwise the nearer end wins.
 */
export function sheetSnap({ y, closedY, v = 0 }) {
  if (Math.abs(v) >= 0.4) return v < 0 ? "open" : "closed";
  return y > closedY / 2 ? "closed" : "open";
}
/** A sheet dragged past either end gives way with resistance: the first few px follow the finger, then less and less (never more than `dim` past). */
export function sheetResist(y, lo, hi, dim = 96) {
  const soft = (d) => dim * (1 - 1 / (1 + (0.55 * d) / dim));
  return y < lo ? lo - soft(lo - y) : y > hi ? hi + soft(y - hi) : y;
}
/** How long the snap takes, 200 to 280 ms: longer for a longer way and a gentler release, shorter at a flick. */
export function sheetMs(distance, v = 0) {
  const base = 200 + Math.min(80, Math.abs(distance) * 0.35);
  return Math.round(Math.max(200, Math.min(280, Math.abs(v) >= 0.4 ? base - 40 : base)));
}
