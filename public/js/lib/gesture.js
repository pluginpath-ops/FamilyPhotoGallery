// Pan and pinch for the Family page's drawing, as a small state machine with no DOM: feed it pointer events (positions
// relative to the drawing) and it moves a view { k, tx, ty } (scale, and where the drawing's origin sits on screen).
//
// The rule that keeps it from jumping: every time the number of fingers changes (down, up, cancel) the gesture is
// re-based on what is on screen now: the view as it is and the fingers where they are. A move is then only ever
// measured from that baseline, so a finger lifting (or a third one landing) can't leave a stale start point behind.
// A finger's own lift or cancel never moves the view. When the last finger goes, the view is clamped so some of the
// drawing is still on screen.

export const MIN_K = 0.08, MAX_K = 3;
import { isTap } from "./hit.js"; // how far a single pointer must travel before it is a drag and not a tap (4 px mouse, 8 px touch)

/**
 * Keep at least `margin` px of the drawing's box on screen (or all of it, if it is smaller than that), whatever the
 * scale: the nearest part of the drawing is pulled back. box is { x, y, w, h } in drawing units; vw, vh the size of the
 * drawing area. Returns a new view.
 */
export function clampView(view, box, vw, vh, margin = 80) {
  if (!box || !vw || !vh) return view;
  const k = Math.min(MAX_K, Math.max(MIN_K, view.k));
  const mx = Math.min(margin, box.w * k, vw / 2), my = Math.min(margin, box.h * k, vh / 2);
  const tx = Math.min(vw - mx - box.x * k, Math.max(mx - (box.x + box.w) * k, view.tx));
  const ty = Math.min(vh - my - box.y * k, Math.max(my - (box.y + box.h) * k, view.ty));
  return { k, tx, ty };
}

export class Gesture {
  /** @param get () => view, set (view) => void: read and write the view (set is called with new objects). */
  constructor({ get, set, size = () => null, box = () => null }) {
    this.get = get; this.set = set; this.size = size; this.box = box;
    this.pointers = new Map(); // id -> [x, y], in the order the fingers came down
    this.types = new Map(); // id -> "mouse" | "touch" | "pen"
    this.base = null;
    this.moved = false; // since the first finger went down: a drag or a pinch happened (so the click that follows isn't a click)
  }

  /** Re-base on the view and fingers as they are now. */
  rebase() {
    const pts = [...this.pointers.values()], v = this.get();
    if (!pts.length) this.base = null;
    else if (pts.length === 1) this.base = { mode: "pan", x: pts[0][0], y: pts[0][1], tx: v.tx, ty: v.ty, k: v.k, dragging: this.moved, type: this.types.get([...this.pointers.keys()][0]) };
    else {
      const [a, b] = pts;
      this.base = { mode: "pinch", d: Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])), cx: (a[0] + b[0]) / 2, cy: (a[1] + b[1]) / 2, tx: v.tx, ty: v.ty, k: v.k };
    }
  }

  down(id, x, y, type = "touch") {
    if (!this.pointers.size) this.moved = false;
    this.pointers.set(id, [x, y]);
    this.types.set(id, type);
    this.rebase();
  }

  move(id, x, y) {
    if (!this.pointers.has(id)) return;
    this.pointers.set(id, [x, y]);
    const b = this.base;
    if (!b) return;
    if (b.mode === "pan") {
      const dx = x - b.x, dy = y - b.y;
      if (!b.dragging && isTap(dx, dy, b.type)) return;
      if (!b.dragging) { b.dragging = true; this.moved = true; }
      this.set({ k: b.k, tx: b.tx + dx, ty: b.ty + dy });
      return;
    }
    // Pinch: the point of the drawing that was under the starting midpoint stays under the midpoint, at the new scale.
    const [p, q] = [...this.pointers.values()];
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]), cx = (p[0] + q[0]) / 2, cy = (p[1] + q[1]) / 2;
    const k = Math.min(MAX_K, Math.max(MIN_K, (b.k * d) / b.d));
    this.moved = true;
    this.set({ k, tx: cx - ((b.cx - b.tx) * k) / b.k, ty: cy - ((b.cy - b.ty) * k) / b.k });
  }

  /** A finger went up or the browser cancelled it: its last position is ignored, the rest carry on from here. */
  up(id) {
    this.types.delete(id);
    if (!this.pointers.delete(id)) return;
    this.rebase();
    if (!this.pointers.size) this.settle();
  }

  /** Everything is let go (window blur, the page being rebuilt). */
  reset() { this.pointers.clear(); this.types.clear(); this.base = null; }

  /** After a gesture: never leave an empty screen. */
  settle() {
    const s = this.size();
    if (!s) return;
    const v = this.get(), c = clampView(v, this.box(), s.w, s.h);
    if (c.k !== v.k || c.tx !== v.tx || c.ty !== v.ty) this.set(c);
  }
}
