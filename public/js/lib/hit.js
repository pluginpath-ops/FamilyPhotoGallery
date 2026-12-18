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
 * What a touch on the details sheet meant, from how it moved: "open" (a clear upward swipe on the collapsed sheet), "close" (a
 * clear downward one on the open sheet), "tap" (it barely moved: isTap), or null (sideways, or the wrong way for the state).
 * dx, dy in px, dt in ms. A swipe is clear when it went at least 36 px, or 14 px at a flick (0.5 px/ms or faster).
 */
export function sheetSwipe({ dx, dy, dt, open, type = "touch" }) {
  if (isTap(dx, dy, type)) return "tap";
  if (Math.abs(dy) < Math.abs(dx) * 1.2) return null;
  const clear = Math.abs(dy) >= 36 || (Math.abs(dy) >= 14 && Math.abs(dy) / Math.max(dt, 1) >= 0.5);
  if (!clear) return null;
  return dy < 0 ? (open ? null : "open") : (open ? "close" : null);
}
