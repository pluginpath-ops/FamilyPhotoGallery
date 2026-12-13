// Which avatars on the People map are worth fetching right now. An SVG <image> can't be lazy-loaded by the browser, so the
// page gives each one its address only when this says yes.
export const MIN_PIC = 12; // a face crop (about 2 KB) is shown at 12 screen px or more
export const MIN_THUMB = 24; // a whole thumbnail (about 35 KB, used when nobody's face is named yet) only at 24 px or more
const MARGIN = 40; // just outside the screen counts, so a pan doesn't show blanks

/** `src` is the image address, `box` its on-screen rectangle, `view` the drawing's on-screen rectangle (both { left, top, right, bottom, width }). */
export function wantsPicture(src, box, view) {
  const need = String(src).startsWith("/img/t/") ? MIN_THUMB : MIN_PIC;
  return box.width >= need && box.right > view.left - MARGIN && box.left < view.right + MARGIN && box.bottom > view.top - MARGIN && box.top < view.bottom + MARGIN;
}
