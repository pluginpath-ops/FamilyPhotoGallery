// What is really visible on a phone while the on-screen keyboard is up. Android Chrome and iOS Safari leave the
// layout viewport (what `position: fixed; inset: 0` fills) at full height and pan the visual viewport over it, so
// a full-screen layer ends up partly under the keyboard and partly above the top of the screen. The visual viewport
// (height and offsetTop) is what you can actually see. Pure maths; the listeners are in ../viewport.js.

export const KEYBOARD_MIN = 120; // px: a smaller difference is the address bar, not a keyboard
export const MIN_HEIGHT = 120;   // px: never size a layer smaller than this, whatever a browser reports
export const PHOTO_STRIP_REM = 5; // room kept for the photo above the panel while the keyboard is up
export const PHOTO_MIN_VIEW_REM = 28; // below this much visible height the photo gives way to the panel

/**
 * @param {{innerHeight: number, height?: number, offsetTop?: number, scale?: number, rem?: number}} v
 * @returns {{keyboard: boolean, height: number, top: number, photo: number}} keyboard: is one up; height/top: the
 *   visible area in px, relative to the layout viewport; photo: px to keep for the photo above a panel (0 = none).
 */
export function measureViewport({ innerHeight, height, offsetTop = 0, scale = 1, rem = 16 }) {
  const layout = { keyboard: false, height: innerHeight, top: 0, photo: 0 };
  if (!(height > 0) || !(innerHeight > 0)) return layout;
  // Pinch-zoomed in, the visual viewport is smaller too; that's not a keyboard, and the layout stays as it is.
  if (scale > 1.01) return layout;
  if (innerHeight - height <= KEYBOARD_MIN) return layout;
  const h = Math.max(MIN_HEIGHT, Math.round(height));
  const top = Math.min(Math.max(0, Math.round(offsetTop)), Math.max(0, innerHeight - h));
  return { keyboard: true, height: h, top, photo: h >= PHOTO_MIN_VIEW_REM * rem ? Math.round(PHOTO_STRIP_REM * rem) : 0 };
}
