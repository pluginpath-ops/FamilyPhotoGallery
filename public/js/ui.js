// Tiny DOM helpers: h() element builder, toasts, dialogs, chip inputs with autocomplete, searchable comboboxes.
import { fmtDate } from "./lib/words.js";
import { createAttempt } from "./lib/attempt.js";
import { filterOptions, normalizeOption, placeOverlay, isAnchorVisible, personOption } from "./lib/combobox.js";
import { enterIn, missing, tapOutCloses } from "./lib/dialogs.js";
export { personOption };
import { createSearch } from "./lib/livesearch.js";

/** h("div.cls#id", { attrs, onclick }, ...children) */
export function h(tag, props, ...children) {
  if (props instanceof Node || typeof props === "string" || Array.isArray(props) || props == null) { children.unshift(props); props = {}; }
  const [, name = "div", rest = ""] = /^([a-z0-9-]*)(.*)$/i.exec(tag);
  const el = document.createElement(name || "div");
  for (const m of rest.matchAll(/([.#])([^.#]+)/g)) m[1] === "." ? el.classList.add(m[2]) : (el.id = m[2]);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className += " " + v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k === "value" || (k in el && k !== "list" && typeof v !== "string")) el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const clear = (el, ...children) => { el.replaceChildren(); append(el, children); return el; };

/** The site's logo: its own icon when SITE_ICON is set (see src/webapp.js), else the drawn "photos" glyph; also if the picture fails to load. */
export function siteLogo(site) {
  const fallback = () => icon("photos");
  if (!site?.icon) return fallback();
  const img = document.createElement("img");
  img.className = "site-logo"; img.alt = ""; img.decoding = "async";
  img.src = `/api/app/icon-192.png?v=${encodeURIComponent(site.icon)}`;
  img.addEventListener("error", () => img.replaceWith(fallback()), { once: true });
  return img;
}

/** The tab's favicon addresses carry the site's icon tag, so a new icon set is fetched at once and not after a week in the cache. */
export function setFavicons(site) {
  if (!site?.icon) return;
  for (const link of document.querySelectorAll('link[rel="icon"][href^="/api/app/icon-"]')) link.href = `${link.getAttribute("href").split("?")[0]}?v=${encodeURIComponent(site.icon)}`;
}

/** Items in a row (links, facts) with a dot between them: `dotted(a, b, c)` gives "a · b · c" and wraps cleanly. Nulls are skipped. */
export function dotted(...items) {
  const list = items.flat().filter(Boolean);
  return h("span.dot-list", list.flatMap((x, i) => (i ? [h("span.dot", { "aria-hidden": "true" }, "·"), x] : [x])));
}

export function icon(name) {
  const paths = {
    close: "M6 6l12 12M18 6L6 18",
    eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    info: "M12 8h.01M11 12h1v5h1",
    about: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8h.01M11 12h1v5h1",
    left: "M15 5l-7 7 7 7",
    right: "M9 5l7 7-7 7",
    download: "M12 4v11m0 0l-4-4m4 4l4-4M5 20h14",
    print: "M6 9V4h12v5M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6z",
    trash: "M5 7h14M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3",
    rotl: "M4 9a8 8 0 1 1 1.5 7M4 4v5h5",
    rotr: "M20 9a8 8 0 1 0-1.5 7M20 4v5h-5",
    search: "M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zm5-2l5 5",
    check: "M5 12l5 5 9-10",
    face: "M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M9 10v1M15 10v1M9.5 15.5a3.5 3.5 0 0 0 5 0",
    select: "M4 4h16v16H4zM8 12l3 3 5-6",
    menu: "M4 7h16M4 12h16M4 17h16",
    dots: "M5 12h.01M12 12h.01M19 12h.01", // "⋯" (app.css draws its strokes thicker, so they read as dots)
    edit: "M4 20h4L19 9l-4-4L4 16v4z",
    photos: "M4 5h16v14H4zM8 15l3-3 3 3 2-2 3 3",
    people: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm-6 9c0-3 3-5 6-5s6 2 6 5m1-9a3 3 0 1 0 0-6m2 15c0-2-1-4-3-5",
    person: "M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 9c0-3.5 3-6 7-6s7 2.5 7 6",
    help: "M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14m0 3h.01",
    upload: "M12 20V9m0 0l-4 4m4-4l4 4M5 4h14",
    shield: "M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z",
    filter: "M4 6h16M7 12h10M10 18h4",
    star: "M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z",
    down: "M3 4h4v10H3zM7 13.5l4 7c1.4 0 2.4-1.1 2-2.6L12 15h6.1a2 2 0 0 0 2-2.4l-1.3-7A2 2 0 0 0 16.8 4H7",
    album: "M4 6h16v13H4zM7 3h10M9 10h6",
    book: "M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22V5.5zM4 19.5A2.5 2.5 0 0 1 6.5 17H20",
    file: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6",
    link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
    share: "M12 15V4m0 0L8 8m4-4l4 4M7 10H5v10h14V10h-2",
    sort: "M7 4v16m0 0l-3-3m3 3l3-3M17 20V4m0 0l-3 3m3-3l3 3",
    shuffle: "M4 7h3c4 0 6 10 10 10h3m0 0l-3-3m3 3l-3 3M4 17h3c1.5 0 2.7-1.4 3.7-3.2M20 7h-3c-1.5 0-2.7 1.4-3.7 3.2M20 7l-3-3m3 3l-3 3",
    move: "M4 6h16v13H4zM12 9v7m0 0l-3-3m3 3l3-3",
    pin: "M12 21s-6-5.5-6-11a6 6 0 1 1 12 0c0 5.5-6 11-6 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
    sparkle: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z",
    calendar: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
    fit: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
    up: "M5 15l7-7 7 7",
    tree: "M10 5a2 2 0 1 0 4 0a2 2 0 1 0-4 0M4 19a2 2 0 1 0 4 0a2 2 0 1 0-4 0M16 19a2 2 0 1 0 4 0a2 2 0 1 0-4 0M12 7v5M6 17v-5h12v5",
    // Admin's sidebar (with people, photos, tree and link above)
    mail: "M3 6h18v12H3zM3 7l9 6 9-6",
    wrench: "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z",
    clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2",
    gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  };
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  if (name === "info" || name === "help") {
    const c = document.createElementNS(svg.namespaceURI, "circle");
    Object.entries({ cx: 12, cy: 12, r: 9 }).forEach(([k, v]) => c.setAttribute(k, v));
    svg.append(c);
  }
  const p = document.createElementNS(svg.namespaceURI, "path");
  p.setAttribute("d", paths[name] || "");
  svg.append(p);
  return svg;
}

export function iconButton(name, label, onclick, cls = "") {
  return h(`button.icon-btn${cls}`, { type: "button", title: label, "aria-label": label, onclick }, icon(name));
}

/** The way back up a level: the arrow icon and where it goes, never a typed "‹" or "←". `to` is an address, or what to do for one that has none. */
export const backLink = (to, label, props = {}) => typeof to === "function"
  ? h("button.link.back", { type: "button", onclick: to, ...props }, icon("left"), label)
  : h("a.back", { href: to, ...props }, icon("left"), label);

/**
 * A tick box (or radio) with its words: the one row for all of them. Tick boxes are for a form with a Save button or for ticking several
 * of a list; what saves at once is toggleSwitch() (lib/rows.js). `cls`: more classes; ".touch" makes a list of them 44 px tall.
 */
export const tickRow = (box, words, cls = "") => h(`label.tickrow${cls}`, box, h("span", words));

/** A page that has nothing to show: what, why, and the way back. A `why` that is an Error is in red; a plain line is grey. */
export function notFoundPage(title, why, back) {
  return h("div.page", h("h1", title), why ? h(why instanceof Error ? "p.error" : "p.muted", why.message ?? why) : null, backLink(back.href, back.label));
}

/** The ✕ that takes one thing out of a list of rows (a name, a parent, someone in a group). Grey, like the ✕ on a chip: red is for deleting. */
export const removeX = (label, onclick, { disabled = false } = {}) => h("button.x-btn", { type: "button", title: label, "aria-label": label, disabled, onclick }, icon("close"));

/**
 * One row of a "More" list (the photo editing pane): an icon, a label and a chevron, 40 px tall. With `onclick` it's
 * a button; without, plain text. `label` may be text or nodes. `danger`: it removes something. `extra` goes before the chevron.
 */
export function moreRow(name, label, onclick = null, { danger = false, extra = null } = {}) {
  return onclick
    ? h(`button.more-row${danger ? ".danger" : ""}`, { type: "button", onclick }, icon(name), h("span.more-label", label), extra, icon("right"))
    : h("div.more-row", icon(name), h("span.more-label", label));
}

let toastTimer;
export function toast(msg, { error = false, ms = 3500 } = {}) {
  let el = $("#toast");
  if (!el) { el = h("div#toast", { role: "status", "aria-live": "polite", popover: "manual" }); document.body.append(el); }
  el.textContent = msg;
  el.className = error ? "show error" : "show";
  // Popover top-layer puts the toast above any open modal <dialog>.
  try { el.hidePopover?.(); el.showPopover?.(); } catch {}
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.className = "";
    setTimeout(() => { if (!el.classList.contains("show")) try { el.hidePopover?.(); } catch {} }, 220);
  }, ms);
}

/** Ask the server for something from a button: says how it went, and holds the button meanwhile (lib/attempt.js). */
export const attempt = createAttempt(toast);

/** A small "More ↓" bubble over the bottom of a scrolling box while there's more below; tapping it scrolls down. */
function moreBubble(box) {
  const btn = h("button.more-bubble", { type: "button", tabindex: -1, "aria-hidden": "true", hidden: true,
    onclick: () => box.scrollBy({ top: box.clientHeight * 0.8, behavior: "smooth" }) }, "More ↓");
  let queued = false;
  // A scrolling box also gets room under its last line (class "scrolls" on its wrapper, see .dlg-scroll in app.css), and the
  // bubble goes as soon as the last line is fully in view, so it never sits over the last field's text.
  const check = () => {
    queued = false;
    const room = parseFloat(getComputedStyle(box).paddingBottom) || 0;
    const remaining = box.scrollHeight - box.scrollTop - box.clientHeight;
    btn.hidden = remaining <= Math.max(16, room + 4);
    btn.parentElement?.classList.toggle("scrolls", box.scrollHeight - room > box.clientHeight + 2);
  };
  const soon = () => { if (!queued) { queued = true; requestAnimationFrame(check); } };
  box.addEventListener("scroll", soon, { passive: true });
  window.addEventListener("resize", soon, { passive: true });
  new ResizeObserver(soon).observe(box);
  new MutationObserver(soon).observe(box, { childList: true, subtree: true });
  soon();
  return btn;
}

let fieldErrors = 0;
/**
 * Say what a box needs, under it and in red, until something is typed or chosen: where the person is looking, and not over the
 * buttons as a toast is on a phone. A row of ticks has it above the first one. `scroll: false`: they are typing somewhere else, so the
 * page stays where it is. Returns a function that takes it away.
 */
export function fieldError(box, text, { scroll = true } = {}) {
  const tick = box.type === "checkbox" || box.type === "radio";
  const at = tick ? box.closest("label").parentElement : box.closest(".chip-input, .combobox") || (box.closest(".field") ? box : box.closest("label") || box);
  const root = at.parentElement;
  root.querySelector(":scope > .field-error")?.remove();
  const err = h("span.field-error", { role: "alert", id: `field-error-${++fieldErrors}` }, icon("info"), h("span", text));
  const note = at.querySelector(".chip-note"); // it says the same, in grey
  if (note) note.hidden = true;
  if (tick) at.before(err); else at.after(err);
  box.setAttribute("aria-invalid", "true");
  box.setAttribute("aria-describedby", err.id);
  const done = () => {
    err.remove();
    box.removeAttribute("aria-invalid"); box.removeAttribute("aria-describedby");
    for (const ev of ["input", "change", "click"]) root.removeEventListener(ev, changed);
  };
  // Typing or ticking clears it; so does taking the half-typed text out of a chip box, or choosing someone.
  const changed = (e) => { if (e.type !== "click" || e.target.closest?.(".chips button, .suggest")) done(); };
  for (const ev of ["input", "change", "click"]) root.addEventListener(ev, changed);
  if (scroll) err.scrollIntoView?.({ block: "nearest" });
  return done;
}

/**
 * A modal dialog; resolves with the value of the button that closed it, or what `dlg.close(value)` was given (null for Escape). content: Node or array;
 * buttons: [{ label, value, primary, danger }].
 *  - Enter in a one-line box presses the main (primary) button, never Cancel or Delete; with no main button it does nothing. `enter: false`:
 *    it does nothing here either (editing many photos at once).
 *  - `check(value)`: something is missing? Give [message, box]: the message is shown under the box in red, the box gets the focus and the dialog stays
 *    open with everything typed in it. Never close a dialog to complain about what is in it.
 *  - A tap outside closes it (as Cancel), unless there is something to fill in. `backdropClose: false`: never (a download going on).
 *  - The button that only closes it is "Close", grey; "Cancel" when there is something to cancel. "Done" is the photo pane's.
 *  - `focus`: the box (or a selector for it) that has the keyboard when it opens. Not a setTimeout in `onOpen`.
 *  - `beforeClose(value)` runs for every way of closing it (a button, Escape) and keeps it open by resolving false.
 */
/** The buttons at the foot of a dialog: one line, or (when some have `row: n`) one line per row; a row holding a `start` button puts it at the left and the rest at the right, a row with a `center` button is centered; `icon` adds an icon name before the label. */
function actions(buttons) {
  const make = (b) => h(`button${b.primary ? ".primary" : ""}${b.danger ? ".danger" : ""}`, { value: String(b.value), type: b.submit === false ? "button" : "submit", formnovalidate: !b.primary }, b.icon ? icon(b.icon) : null, b.icon ? h("span", b.label) : b.label);
  if (!buttons.some((b) => b.row !== undefined)) return h("div.dlg-actions", buttons.map(make));
  const rows = [...new Set(buttons.map((b) => b.row ?? 0))].sort((a, b) => a - b);
  return h("div.dlg-actions.dlg-rows", rows.map((n) => {
    const mine = buttons.filter((b) => (b.row ?? 0) === n);
    return h(`div.dlg-row${mine.some((b) => b.start) ? ".split" : mine.some((b) => b.center) ? ".center" : ""}`, mine.filter((b) => b.start).map(make), h("div.dlg-row-end", mine.filter((b) => !b.start).map(make)));
  }));
}

export function dialog(title, content, buttons = [{ label: "Close", value: true }], { onOpen, check, beforeClose, backdropClose = true, enter = true, label = null, focus = null } = {}) {
  return new Promise((resolve) => {
    const dlg = h("dialog.dlg", { "aria-label": title ? null : label }); // no title on the screen: `label` is read out instead
    const body = h("div.dlg-body", content);
    const form = h("form", { method: "dialog" },
      title ? h("h2", title) : null,
      h("div.dlg-scroll", body, moreBubble(body)),
      actions(buttons),
    );
    dlg.append(form);
    document.body.append(dlg);
    dlg.addEventListener("close", () => {
      const v = dlg.returnValue;
      dlg.remove();
      window.dispatchEvent(new Event("dialog-closed"));
      const btn = buttons.find((b) => String(b.value) === v);
      resolve(btn ? btn.value : v || null); // something in the dialog may close it with an answer of its own: dlg.close("full")
    });
    dlg.addEventListener("cancel", (e) => {
      dlg.returnValue = "";
      if (beforeClose) { e.preventDefault(); attempt(""); }
    });
    if (backdropClose) {
      const opened = performance.now();
      let downOnBackdrop = false;
      dlg.addEventListener("pointerdown", (e) => { downOnBackdrop = e.target === dlg; });
      dlg.addEventListener("click", (e) => {
        if (!downOnBackdrop || e.target !== dlg) return;
        downOnBackdrop = false;
        if (!tapOutCloses({ hasBox: !!form.querySelector(".dlg-body :is(input, textarea, select)"), openFor: performance.now() - opened })) return;
        if (beforeClose) attempt("");
        else dlg.close("");
      });
    }
    let busy = false;
    const attempt = async (v) => {
      if (busy) return;
      busy = true;
      form.querySelectorAll(".dlg-actions button").forEach((x) => { x.disabled = true; });
      let ok = false;
      try { ok = await beforeClose(buttons.find((x) => String(x.value) === v)?.value ?? null); } catch {}
      busy = false;
      form.querySelectorAll(".dlg-actions button").forEach((x) => { x.disabled = false; });
      if (ok !== false) dlg.close(v);
    };
    form.addEventListener("submit", (e) => {
      const v = e.submitter?.value ?? "";
      const half = e.submitter?.classList.contains("primary") ? form.querySelector(".chip-input[data-left]") : null; // a name typed and not chosen
      const lack = half ? [`“${half.dataset.left}” isn't added yet. Tap it to choose, or clear it.`, half.querySelector("input")] : missing(check, buttons.find((x) => String(x.value) === v)?.value);
      if (lack) { e.preventDefault(); fieldError(lack[1], lack[0]); if (!half && !lack[1].closest(".combobox")) lack[1].focus(); return; } // (going back to a half-typed name or a drop-down opens its list, over the message)
      if (beforeClose) { e.preventDefault(); attempt(v); }
    });
    form.addEventListener("keydown", (e) => {
      const does = enterIn(e.target.matches("input") ? e.target.type : null, { key: e.key, handled: e.defaultPrevented, composing: e.isComposing, main: enter });
      if (!does) return;
      e.preventDefault();
      if (does === "main") form.querySelector(".dlg-actions button.primary")?.click();
    });
    dlg.showModal();
    window.dispatchEvent(new Event("dialog-opened"));
    (typeof focus === "string" ? dlg.querySelector(focus) : focus)?.focus();
    onOpen?.(dlg);
  });
}

export const confirmDialog = (title, text, label = "OK", danger = false) =>
  dialog(title, h("p", text), [{ label: "Cancel", value: false }, { label, value: true, primary: !danger, danger }]);

/**
 * A list of things to do, in a dialog: `rows` are [icon, label, run, { danger }] (null for one that isn't offered here). Picking one
 * closes the list first and then runs it, so what it opens is never behind it.
 */
export async function menuDialog(title, rows) {
  let dlg = null, picked = null;
  await dialog(title, h("div.more-menu-sec", rows.filter(Boolean).map(([ic, label, run, opts]) => moreRow(ic, label, () => { picked = run; dlg?.close(); }, opts))),
    [{ label: "Cancel", value: false }], { onOpen: (d) => { dlg = d; } });
  return picked?.();
}

/**
 * Floating top-layer overlay controller for suggestion lists (`chipInput` and `combobox`).
 * Uses native `popover="manual"` when available so the list floats above modal `<dialog>`s without being
 * clipped by `.dlg-body { overflow: auto }` or shifting lower fields, with a fixed-position fallback.
 */
function floatingList(anchor, list, { onClose } = {}) {
  list.classList.add("suggest-float");
  list.setAttribute("popover", "manual");
  let open = false, raf = 0;

  const viewportBox = () => {
    const vv = window.visualViewport;
    return {
      top: vv ? vv.offsetTop : 0,
      left: vv ? vv.offsetLeft : 0,
      width: vv ? vv.width : window.innerWidth,
      height: vv ? vv.height : window.innerHeight,
    };
  };

  const position = () => {
    if (!open) return;
    if (!anchor.isConnected) { hide(); return; }
    const rect = anchor.getBoundingClientRect();
    const clip = anchor.closest(".dlg-body, .lb-info");
    if (clip && !isAnchorVisible(rect, clip.getBoundingClientRect())) { hide(); return; }
    const pos = placeOverlay(rect, viewportBox(), { contentHeight: list.scrollHeight || 200 });
    Object.assign(list.style, {
      left: `${pos.left}px`,
      top: `${pos.top}px`,
      width: `${pos.width}px`,
      maxHeight: `${pos.maxHeight}px`,
    });
  };

  const schedulePosition = () => {
    if (!open || raf) return;
    raf = requestAnimationFrame(() => { raf = 0; position(); });
  };

  const onScroll = (e) => {
    if (e.target === list || list.contains(e.target)) return;
    schedulePosition();
  };

  const onDialogClosed = () => {
    if (!anchor.isConnected || anchor.closest("dialog")) hide();
  };

  const bind = () => {
    window.addEventListener("resize", schedulePosition, { passive: true });
    window.visualViewport?.addEventListener("resize", schedulePosition, { passive: true });
    window.visualViewport?.addEventListener("scroll", schedulePosition, { passive: true });
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("dialog-closed", onDialogClosed);
  };

  const unbind = () => {
    window.removeEventListener("resize", schedulePosition);
    window.visualViewport?.removeEventListener("resize", schedulePosition);
    window.visualViewport?.removeEventListener("scroll", schedulePosition);
    document.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("dialog-closed", onDialogClosed);
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
  };

  const show = () => {
    list.hidden = false;
    if (!open) {
      open = true;
      try { list.showPopover?.(); } catch {}
      bind();
    }
    position();
    schedulePosition();
  };

  const hide = () => {
    if (!open && list.hidden) return;
    open = false;
    list.hidden = true;
    try { list.hidePopover?.(); } catch {}
    unbind();
    onClose?.();
  };

  return { show, hide, position, isOpen: () => open };
}

import { exactItem } from "./lib/combobox.js";
/**
 * Chip input with autocomplete.
 * opts: { values: [{ id, label }], suggest: (query) => [{ id, label, hint, create }], onAdd(item), onRemove(item), placeholder }
 */
/**
 * `extra(value)`, if given, adds something (a button) to a chip, before its ×.
 * Leaving the box takes what was typed only when it is exactly a name or a tag. Anything else stays in the box with a line saying it
 * isn't added yet: a half-typed name is nobody's, and must not become a new person. `draft` ({ get, set }) keeps that text for a box
 * that is made again meanwhile (the photo pane); dialog() holds its main button until it is chosen or cleared.
 */
export function chipInput({ values, suggest, onAdd, onRemove, placeholder, provisional, id, extra = () => null, onEnterEmpty, draft = null }) {
  const list = h("ul.suggest", { role: "listbox", hidden: true });
  const input = h("input", { type: "text", id, placeholder, autocomplete: "off", autocapitalize: "words", enterkeyhint: "next" });
  const chips = h("div.chips" + (provisional ? ".provisional" : ""));
  const note = h("small.hint.chip-note", { role: "status", hidden: true });
  const el = h("div.chip-input", chips, note, list);
  const overlay = floatingList(chips, list);
  /** What is typed and not chosen: kept, and said once the box is left. */
  const typed = (left = false) => {
    const q = input.value.trim();
    draft?.set(q);
    if (q) el.dataset.left = q; else delete el.dataset.left;
    note.hidden = !(left && q);
    if (left && q) note.textContent = suggest(q).length ? `“${q}” isn't added yet. Tap it to choose.` : `No match for “${q}”.`;
  };
  let items = [], active = 0, interacting = false, blurTimer = 0;
  list.addEventListener("pointerdown", () => {
    interacting = true;
    clearTimeout(blurTimer);
    const done = () => { interacting = false; };
    window.addEventListener("pointerup", done, { once: true });
    window.addEventListener("pointercancel", done, { once: true });
  });
  list.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); });
  const render = () => clear(chips, values.map((v) =>
    h("span.chip", v.label, extra(v), h("button", { type: "button", tabindex: -1, "aria-label": `Remove ${v.label}`, onclick: (e) => { e.preventDefault(); e.stopPropagation(); onRemove(v); } }, icon("close")))), input);
  const close = () => { clearTimeout(blurTimer); overlay.hide(); items = []; };
  const pick = (it) => { if (!it) return; input.value = ""; typed(); close(); onAdd(it); el.dispatchEvent(new Event("change", { bubbles: true })); }; // (a message under the box goes when someone is chosen)
  const highlight = () => {
    [...list.children].forEach((li, i) => {
      const on = i === active;
      li.classList.toggle("active", on);
      if (on) li.scrollIntoView?.({ block: "nearest" });
    });
  };
  const show = (keep = null) => { // `keep`: the row to leave marked, if it is still offered
    clearTimeout(blurTimer); // back in the box before it closed
    const q = input.value.trim();
    items = q ? suggest(q) : [];
    active = Math.max(0, keep?.id === undefined ? 0 : items.findIndex((it) => it.id === keep.id));
    clear(list, items.map((it, i) => h(`li${i === active ? ".active" : ""}`, {
      role: "option",
      onmousedown: (e) => e.preventDefault(),
      onclick: (e) => { e.preventDefault(); e.stopPropagation(); pick(it); },
    }, it.label, it.hint ? h("small", it.hint) : null)));
    if (items.length) overlay.show();
    else overlay.hide();
  };
  input.addEventListener("input", () => { typed(); show(); });
  const lookAgain = () => { if (document.activeElement === input) show(items[active]); else window.removeEventListener("people-names", lookAgain); };
  input.addEventListener("focus", () => {
    note.hidden = true;
    window.addEventListener("people-names", lookAgain); // people's other names came after the typing (needNames in api.js)
    if (input.value.trim()) show(); // back to something half typed: the choices again
    else suggest(""); // nothing to show yet, but what it needs can be on its way
  });
  input.addEventListener("blur", () => {
    window.removeEventListener("people-names", lookAgain);
    if (interacting) return;
    const exact = exactItem(suggest(input.value.trim()), input.value);
    if (exact) { pick(exact); return; }
    typed(true);
    blurTimer = setTimeout(close, 150);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!items.length) return;
      e.preventDefault();
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      highlight();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (input.value.trim()) pick(items[active] || suggest(input.value.trim())[0]);
      else onEnterEmpty?.(input);
    } else if (e.key === "Backspace" && !input.value && values.length) onRemove(values[values.length - 1]);
    else if (e.key === "Escape" && overlay.isOpen()) { close(); e.preventDefault(); e.stopPropagation(); }
  });
  input.value = draft?.get() || "";
  render();
  typed(true);
  // For a page that changes `values` (the same array, in place) while someone is typing here: draw the chips again without
  // losing the typed text, the caret or the focus (clear() takes the input out of the page, which would blur it).
  el.refresh = () => {
    const had = document.activeElement === input, a = input.selectionStart, b = input.selectionEnd;
    render();
    if (had) { input.focus(); try { input.setSelectionRange(a, b); } catch { /* not a text input */ } }
  };
  return el;
}

/**
 * A chip input that looks after its own list: `items` ([{ id, label }], or whatever `toItem` makes of a suggestion) is changed in
 * place, then `onChange()` is called. The box is made once, so typing, the caret and its label are never lost. `more` is the
 * placeholder once there is something in it.
 */
export function chipList(items, { placeholder, more = placeholder, toItem = (it) => it, onChange = () => {}, ...opts }) {
  const changed = () => { input.placeholder = items.length ? more : placeholder; el.refresh(); onChange(); };
  const el = chipInput({ ...opts, values: items, placeholder: items.length ? more : placeholder,
    onAdd: (it) => { items.push(toItem(it)); changed(); }, onRemove: (it) => { items.splice(items.indexOf(it), 1); changed(); } });
  const input = el.querySelector("input");
  return el;
}

let pickerFields = 0;
/**
 * A chip input with its label. Never put one inside a <label>: tapping a label presses the first button in it, which is the ✕ of the
 * first chip. Here the label belongs to the text box, so tapping it puts you there.
 */
export function pickerField(label, picker, ...rest) {
  const input = picker.querySelector("input");
  input.id ||= `picker-${++pickerFields}`;
  return h("div.field", h("label.lbl", { for: input.id }, label), picker, ...rest);
}

let suggestLists = 0;
/**
 * Suggestions under a free-text input, in the site's own list instead of the browser's (<datalist>). `suggest(query)` gives
 * [{ label, n }]. What's typed is kept as typed: nothing is chosen until it is tapped, or picked with the arrows and Enter.
 * Attach it before the input's other key handlers, so Enter and Escape in an open list are only about the list. The list is
 * in the page only while it is open, and not beside the input, so a panel may be rebuilt around the input meanwhile (lightbox.js).
 */
export function suggestText(input, suggest) {
  const list = h("ul.suggest", { role: "listbox", id: `suggest-${++suggestLists}`, "aria-label": "Suggestions", hidden: true });
  let items = [], active = -1, interacting = false, picking = false, blurTimer = 0;
  const overlay = floatingList(input, list, { onClose: () => {
    items = []; active = -1;
    list.remove();
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  } });
  for (const [k, v] of Object.entries({ role: "combobox", autocomplete: "off", "aria-autocomplete": "list", "aria-expanded": "false", "aria-controls": list.id })) input.setAttribute(k, v);
  const pick = (it) => {
    input.value = it.label;
    overlay.hide();
    picking = true;
    try { input.dispatchEvent(new Event("input", { bubbles: true })); } finally { picking = false; } // whoever saves the field hears about it
  };
  const show = () => {
    clearTimeout(blurTimer);
    const found = suggest(input.value);
    if (!found.length) { overlay.hide(); return; }
    items = found; active = -1;
    clear(list, items.map((it, i) => h("li", {
      role: "option", id: `${list.id}-${i}`, "aria-selected": "false",
      onmousedown: (e) => e.preventDefault(),
      onclick: (e) => { e.preventDefault(); e.stopPropagation(); pick(it); },
    }, h("span.opt-label", it.label), it.n ? h("small", String(it.n)) : null)));
    if (!list.isConnected) (input.closest("dialog") || document.body).append(list); // in the open dialog: outside it nothing can be tapped
    input.setAttribute("aria-expanded", "true");
    input.removeAttribute("aria-activedescendant");
    overlay.show();
  };
  list.addEventListener("pointerdown", () => {
    interacting = true;
    clearTimeout(blurTimer);
    const done = () => { interacting = false; };
    window.addEventListener("pointerup", done, { once: true });
    window.addEventListener("pointercancel", done, { once: true });
  });
  input.addEventListener("input", () => { if (!picking) show(); });
  input.addEventListener("blur", () => { if (!interacting) blurTimer = setTimeout(overlay.hide, 150); });
  input.addEventListener("keydown", (e) => {
    const mine = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!overlay.isOpen()) { if (e.key === "ArrowDown") show(); if (!overlay.isOpen()) return; }
      mine();
      active = stepRow(active, items.length, e.key);
      markRow(input, list, active);
    } else if (e.key === "Enter" && overlay.isOpen()) {
      if (active >= 0) { mine(); pick(items[active]); } else overlay.hide();
    } else if (e.key === "Escape" && overlay.isOpen()) { mine(); overlay.hide(); }
  });
  return input;
}

/**
 * Mark row `i` of the list under a box (-1: none), for the eye and for a screen reader. The rows need an id each. With stepRow(), the
 * arrow keys of every list of suggestions: one stop is the typed text itself, so going past either end comes back to it.
 */
export function markRow(input, list, i) {
  [...list.children].forEach((li, n) => {
    li.classList.toggle("active", n === i);
    li.setAttribute("aria-selected", String(n === i));
    if (n === i) li.scrollIntoView?.({ block: "nearest" });
  });
  if (i >= 0) input.setAttribute("aria-activedescendant", list.children[i].id);
  else input.removeAttribute("aria-activedescendant");
}
import { stepRow } from "./lib/combobox.js";
export { stepRow };

/**
 * Single-select searchable combobox with a floating top-layer suggestion list.
 * Drop-in replacement for long `<select>` dropdowns: exposes `.value`, `.disabled`, and dispatches `"change"`.
 */
export function combobox({
  options = [],
  value = "",
  emptyLabel = "Any…",
  allowEmpty = true,
  ariaLabel,
  id,
  disabled = false,
  onchange,
  clearOnSelect = false,
} = {}) {
  const all = options.map(normalizeOption).filter((o) => o.value !== "");
  let current = value == null ? "" : String(value);
  if (current && !all.some((o) => o.value === current)) current = "";

  const input = h("input.combobox-input", {
    type: "text",
    id,
    role: "combobox",
    "aria-label": ariaLabel || emptyLabel,
    "aria-autocomplete": "list",
    "aria-expanded": "false",
    placeholder: emptyLabel,
    autocomplete: "off",
    enterkeyhint: "done",
    disabled,
  });
  const clearBtn = h("button.combobox-clear", {
    type: "button",
    tabindex: -1,
    "aria-label": `Clear (${emptyLabel})`,
    title: emptyLabel,
    hidden: true,
    onmousedown: (e) => e.preventDefault(),
    onclick: (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (input.disabled) return;
      selectValue("", true);
      close();
    },
  }, icon("close"));
  const arrow = h("span.combobox-arrow", { "aria-hidden": "true" });
  const list = h("ul.suggest", { role: "listbox", hidden: true });
  const el = h("div.combobox" + (disabled ? ".is-disabled" : ""), input, clearBtn, arrow, list);
  const overlay = floatingList(el, list, { onClose: () => input.setAttribute("aria-expanded", "false") });

  let shown = [], active = -1, typing = false, interacting = false, blurTimer = 0;

  list.addEventListener("pointerdown", () => {
    interacting = true;
    clearTimeout(blurTimer);
    const done = () => { interacting = false; };
    window.addEventListener("pointerup", done, { once: true });
    window.addEventListener("pointercancel", done, { once: true });
  });

  list.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); });
  const labelFor = (val) => (val ? all.find((o) => o.value === val)?.label || "" : "");

  const syncDisplay = () => {
    input.value = labelFor(current);
    clearBtn.hidden = !allowEmpty || !current || input.disabled;
    el.classList.toggle("has-value", !!current);
  };

  const close = () => {
    clearTimeout(blurTimer);
    typing = false;
    overlay.hide();
    syncDisplay();
  };

  const highlight = (scroll = true) => {
    [...list.children].forEach((li, i) => {
      const on = i === active;
      li.classList.toggle("active", on);
      if (on && scroll) li.scrollIntoView?.({ block: "nearest" });
    });
  };

  const selectValue = (val, fire = true) => {
    const next = val == null ? "" : String(val);
    const changed = next !== current;
    current = next;
    typing = false;
    syncDisplay();
    if (fire && (changed || (clearOnSelect && next !== ""))) {
      const ev = new Event("change", { bubbles: true });
      el.dispatchEvent(ev);
      onchange?.(ev);
      if (clearOnSelect && current !== "") {
        current = "";
        syncDisplay();
      }
    }
  };

  const renderList = () => {
    const q = typing ? input.value : "";
    const filtered = filterOptions(all, q);
    shown = [];
    if (allowEmpty && !q.trim()) shown.push({ value: "", label: emptyLabel, hint: "", isEmpty: true });
    shown.push(...filtered);

    if (!shown.length) {
      active = -1;
      clear(list, h("li.suggest-empty", { role: "presentation" }, "No matches"));
    } else {
      const selectedIdx = shown.findIndex((o) => o.value === current);
      active = typing ? 0 : (selectedIdx >= 0 ? selectedIdx : 0);
      clear(list, shown.map((o, i) => {
        const isSel = o.value === current;
        return h(`li${i === active ? ".active" : ""}${isSel ? ".selected" : ""}${o.isEmpty ? ".empty-opt" : ""}`, {
          role: "option",
          "aria-selected": String(isSel),
          onmousedown: (e) => e.preventDefault(),
          onclick: (e) => { e.preventDefault(); e.stopPropagation(); selectValue(o.value, true); close(); },
        }, h("span.opt-label", o.label), o.hint ? h("small", o.hint) : null);
      }));
    }
    input.setAttribute("aria-expanded", "true");
    overlay.show();
    if (active >= 0) list.children[active]?.scrollIntoView?.({ block: "nearest" });
  };

  input.addEventListener("focus", () => {
    if (input.disabled) return;
    typing = false;
    renderList();
    if (input.value) {
      try { input.select(); } catch {}
    }
  });
  input.addEventListener("click", () => {
    if (input.disabled) return;
    if (!overlay.isOpen()) { typing = false; renderList(); }
  });
  input.addEventListener("input", () => {
    if (input.disabled) return;
    typing = true;
    renderList();
  });
  input.addEventListener("blur", () => {
    if (interacting) return;
    blurTimer = setTimeout(() => {
      if (typing && allowEmpty && !input.value.trim() && current !== "") selectValue("", true);
      close();
    }, 150);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!overlay.isOpen()) { typing = false; renderList(); return; }
      if (!shown.length) return;
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length;
      highlight();
    } else if (e.key === "Enter") {
      if (!overlay.isOpen()) return;
      e.preventDefault();
      if (active >= 0 && shown[active]) {
        selectValue(shown[active].value, true);
      }
      close();
    } else if (e.key === "Escape") {
      if (!overlay.isOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });

  Object.defineProperty(el, "value", {
    get: () => current,
    set: (v) => { selectValue(v, false); },
  });
  Object.defineProperty(el, "disabled", {
    get: () => input.disabled,
    set: (v) => {
      input.disabled = !!v;
      el.classList.toggle("is-disabled", !!v);
      if (v) close();
      else syncDisplay();
    },
  });
  el.focus = () => input.focus();

  syncDisplay();
  return el;
}

/**
 * A list that follows a search box: `ask(text)` asks the server (the text is trimmed), `show(answer, text)` draws the answer. If it
 * fails, `list` says why, in red, so it never looks like "nothing found". Returns load() to ask again now, with load.cancel().
 */
export function liveSearch(input, { ask, show, list }) {
  const words = () => input.value.trim();
  const s = createSearch({ ask, show, fail: (e) => clear(list, h(list.tagName === "UL" ? "li.error" : "p.error", e.message)) });
  input.addEventListener("input", () => s.typed(words()));
  return Object.assign(() => s.now(words()), { cancel: s.cancel });
}

export function timeAgo(iso) {
  if (!iso) return "";
  const t = Date.parse(iso.includes("T") ? iso : iso.replace(" ", "T") + "Z");
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return fmtDate(iso);
}

export const fmtBytes = (n) => n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`;

/**
 * Instant tooltips: any element with data-tip shows it as soon as the pointer is over it (the browser's own title
 * tooltip waits a second or more). Kept inside the scrolling panel or window it's in, so it's never cut off.
 * With data-tip-clipped too, it is the full text of words that are cut short: shown only while they are, and a tap shows it as well.
 */
(() => {
  if (typeof document === "undefined" || !document.addEventListener) return; // (tests stand in for the page)
  let tip = null, on = null, timer = 0;
  const hide = () => { clearTimeout(timer); tip?.remove(); tip = null; on = null; };
  const clipped = (el) => el.hasAttribute("data-tip-clipped");
  const show = (el) => {
    hide();
    if (!el || (clipped(el) && el.scrollWidth <= el.clientWidth)) return;
    on = el;
    tip = h(clipped(el) ? "div.tip.wrap" : "div.tip", el.dataset.tip); // a name can be longer than the screen is wide
    (el.closest("dialog[open]") || document.body).append(tip);
    const r = el.getBoundingClientRect(), t = tip.getBoundingClientRect();
    const box = el.closest(".lb-info, .info, dialog")?.getBoundingClientRect() || { left: 0, right: innerWidth };
    const left = Math.max(box.left + 4, Math.min(r.left + r.width / 2 - t.width / 2, box.right - t.width - 4));
    const top = r.top - t.height - 6 >= 4 ? r.top - t.height - 6 : r.bottom + 6;
    Object.assign(tip.style, { left: `${left}px`, top: `${top}px` });
  };
  if (matchMedia("(hover: hover)").matches) document.addEventListener("mouseover", (e) => {
    const el = e.target.closest?.("[data-tip]");
    if (el !== on) show(el);
  });
  document.addEventListener("click", (e) => {
    const el = e.target.closest?.("[data-tip-clipped]");
    if (!el) return;
    show(el);
    timer = setTimeout(hide, 2500);
  });
  for (const ev of ["scroll", "pointerdown", "keydown"]) addEventListener(ev, hide, true);
})();
