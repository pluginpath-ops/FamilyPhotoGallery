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
