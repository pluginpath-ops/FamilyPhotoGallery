// Keeps --vv-h / --vv-top / --vv-photo and the classes kb-up / kb-nophoto on <html> in step with the on-screen
// keyboard (see lib/viewport.js); the full-screen layers (.lb, dialogs) use them in app.css. With no keyboard up
// nothing is set, so those layers keep their normal layout exactly.
import { measureViewport } from "./lib/viewport.js";

const OVERLAY = ".lb:not([hidden]), dialog[open]";

export function watchViewport(win = window, doc = document) {
  const root = doc.documentElement, vv = win.visualViewport;
  let timer = 0;
  const apply = () => {
    const rem = parseFloat(win.getComputedStyle?.(root).fontSize) || 16;
    const m = measureViewport({ innerHeight: win.innerHeight, height: vv?.height, offsetTop: vv?.offsetTop, scale: vv?.scale, rem });
    const set = (k, v) => (v === null ? root.style.removeProperty(k) : root.style.setProperty(k, `${v}px`));
    set("--vv-h", m.keyboard ? m.height : null);
    set("--vv-top", m.keyboard ? m.top : null);
    set("--vv-photo", m.keyboard ? m.photo : null);
    root.classList.toggle("kb-up", m.keyboard);
    root.classList.toggle("kb-nophoto", m.keyboard && m.photo === 0);
    // The browser pans the page to bring the field into view; with a full-screen layer open there is nothing of the page to see.
    if (m.keyboard && win.scrollY && doc.querySelector(OVERLAY)) win.scrollTo(0, 0);
  };
  // Some browsers report the new size a moment after the field gets the focus, so look again shortly after.
  const soon = () => { apply(); win.clearTimeout(timer); timer = win.setTimeout(apply, 250); };
  vv?.addEventListener("resize", apply);
  vv?.addEventListener("scroll", apply);
  win.addEventListener("resize", apply);
  win.addEventListener("orientationchange", soon);
  doc.addEventListener("focusin", soon);
  doc.addEventListener("focusout", soon);
  apply();
  return () => {
    vv?.removeEventListener("resize", apply); vv?.removeEventListener("scroll", apply);
    win.removeEventListener("resize", apply); win.removeEventListener("orientationchange", soon);
    doc.removeEventListener("focusin", soon); doc.removeEventListener("focusout", soon);
    win.clearTimeout(timer);
  };
}
