// Keeps --vv-h / --vv-top / --vv-photo and the classes kb-up / kb-nophoto on <html> in step with the on-screen
// keyboard (see lib/viewport.js); the full-screen layers (.lb, dialogs) use them in app.css. With no keyboard up
// nothing is set, so those layers keep their normal layout exactly.
import { measureViewport } from "./lib/viewport.js";

const OVERLAY = ".lb:not([hidden]), dialog[open]";

/**
 * With the keyboard up a dialog is one scroller sized to what is visible (app.css, html.kb-up dialog.dlg). This keeps
 * the field being typed in, and its suggestion list, inside the part of it not covered by the dialog's own buttons:
 * the least scrolling that shows them both, else the field at the top. Nothing moves if they are already in view.
 */
export function keepFieldInView(doc = document) {
  const el = doc.activeElement;
  if (!el?.matches?.("input, textarea")) return;
  const dlg = el.closest("dialog[open]");
  if (!dlg || dlg.scrollHeight <= dlg.clientHeight) return;
  const field = el.closest(".field, label, .chip-input") || el;
  const list = field.querySelector(".suggest:not([hidden])");
  const d = dlg.getBoundingClientRect(), f = field.getBoundingClientRect();
  const bottom = Math.max(f.bottom, list ? list.getBoundingClientRect().bottom : 0);
  const pad = 8, top = d.top + pad, end = d.top + dlg.clientHeight - (dlg.querySelector(".dlg-actions")?.offsetHeight || 0) - pad;
  let by = 0;
  if (bottom - f.top > end - top || f.top < top) by = f.top - top;
  else if (bottom > end) by = bottom - end;
  if (Math.abs(by) > 1) dlg.scrollTop += by;
}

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
    if (m.keyboard) keepFieldInView(doc);
  };
  // Typing opens and changes a suggestion list under the field: keep it in view too (after it is drawn).
  let frame = 0;
  const typed = () => { if (!root.classList.contains("kb-up")) return; win.cancelAnimationFrame?.(frame); frame = win.requestAnimationFrame?.(() => keepFieldInView(doc)) ?? 0; };
  // Some browsers report the new size a moment after the field gets the focus, so look again shortly after.
  const soon = () => { apply(); win.clearTimeout(timer); timer = win.setTimeout(apply, 250); };
  vv?.addEventListener("resize", apply);
  vv?.addEventListener("scroll", apply);
  win.addEventListener("resize", apply);
  win.addEventListener("orientationchange", soon);
  doc.addEventListener("focusin", soon);
  doc.addEventListener("focusout", soon);
  doc.addEventListener("input", typed);
  apply();
  return () => {
    vv?.removeEventListener("resize", apply); vv?.removeEventListener("scroll", apply);
    win.removeEventListener("resize", apply); win.removeEventListener("orientationchange", soon);
    doc.removeEventListener("focusin", soon); doc.removeEventListener("focusout", soon); doc.removeEventListener("input", typed);
    win.clearTimeout(timer);
  };
}
