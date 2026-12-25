// People → Map (#/people/map): the overview map of every tree, friends' families and everyone not placed yet; and
// People → Family view (#/people/family?focus=<id>): one person's family around them. Layouts come from lib/tree.js; this file draws them as SVG, pans and
// zooms, and shows the selected person beside the drawing.
import { nameHaystack, foldName, nameLine } from "./lib/pnames.js";
import { wantsPicture } from "./lib/avatars.js";
import { canSeeTree, TREE_LOCKED } from "./lib/manage-tabs.js";
import { state, loadPeople, loadFamily, loadCollections, api, imgUrl, personName } from "./api.js";
import { h, clear, toast, icon, combobox, tickRow } from "./ui.js";
import { indexLinks, parentsOf, childrenOf, partnersOf, siblingsOf, lifeDate, lifeYear } from "./lib/family.js";
import { focusLayout, overview, treeDots, treeSegments, siteTreeName, siblingBands, nameLines, splitMapBubbles, placeMapColumn, mapTieRoutes, TREE_SIZE, partnersInOrder, CW, CH } from "./lib/tree.js";
import { editFamilyDialog } from "./family-edit.js";
import { circleSheet, editCircleDialog } from "./circle-edit.js";
import { indexCircles, circlesFor, circleTitle } from "./lib/circles.js";
import { editPerson } from "./people-page.js";
import { groupDialog } from "./collections.js";
import { Gesture, MIN_K, MAX_K } from "./lib/gesture.js";
import { nearestHit, sheetSnap, sheetResist, sheetMs } from "./lib/hit.js";
import { resolveRule, ruleQuery, isEmptyRule, branchLabel, BRANCHES } from "./lib/group.js";
import { suggestions as findSuggestions, reasons } from "./lib/suggest.js";
import { segmented } from "./lib/rows.js";
import { plural, word } from "./lib/words.js";

const NS = "http://www.w3.org/2000/svg";
/** An SVG element: s("g", { transform: … }, ...children). */
function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

/**
 * The People page's views: Pictures (everyone's face), Map, Family view. Links, so they work from anywhere;
 * Family view goes to whoever is picked (pick()), else the last person shown. set(name) marks the current one.
 */
export function peopleViews(active, pick = () => state.familyLast) {
  if (!canSeeTree(state.me)) return null; // Map and Family view are for trusted browsers (a lone "Pictures" button would do nothing)
  // Each has an icon, shown only where the bar is too narrow for the words (the Family view's phone toolbar).
  const a = (name, ic, label, href, title) => h("a.seg-btn", { href, title, "aria-label": label, "data-view": name, onclick: name === "family" ? (e) => { const id = pick(); e.currentTarget.href = id ? `#/people/family?focus=${id}` : "#/people/family"; } : null }, icon(ic), h("span.seg-t", label));
  const el = h("nav.seg.people-views", { "aria-label": "People views" },
    a("pictures", "people", "Pictures", "#/people", "Everyone, by face"),
    a("map", "pin", "Map", "#/people/map", "Everyone, as one family map"),
    a("family", "tree", "Family view", "#/people/family", "One person's family around them"));
  el.set = (name) => el.querySelectorAll("a").forEach((x) => { if (x.dataset.view === name) x.setAttribute("aria-current", "page"); else x.removeAttribute("aria-current"); });
  el.set(active);
  return el;
}

const params = () => new URLSearchParams(location.hash.split("?")[1] || "");
let unmount = null;

// The selection (Select mode) lives out here, not in the page, so it is still there when you come back from the gallery
// (and, kept in sessionStorage, after a reload). A rule: the people picked by hand, whole branches, and partners.
const KEEP = "fpg-family-pick";
const pick = (() => {
  const fresh = { on: false, anchor: null, people: [], branches: [], partners: false, any: true };
  try { return { ...fresh, ...JSON.parse(sessionStorage.getItem(KEEP) || "{}") }; } catch { return fresh; }
})();
const keepPick = () => { try { sessionStorage.setItem(KEEP, JSON.stringify(pick)); } catch {} };
const pickRule = () => ({ people: pick.people, branches: pick.branches, partners: pick.partners, any: pick.any });
const BRANCH_WORDS = { descendants: "Descendants", ancestors: "Ancestors", siblings: "Brothers and sisters", tree: "Whole family" };
const counted = (n, one, many) => `${n.toLocaleString()} ${word(n, one, many)}`; // "1,234 photos"

/** The short, friendly page a deep link to the Map or Family view lands on for a caller who may not see them. */
export function renderTreeLocked(view) {
  clear(view, h("div.page", h("h1", "Family map and tree"), h("p.muted", TREE_LOCKED), h("p", h("a.button", { href: "#/people" }, "Back to People"))));
}

export async function renderFamilyPage(view) {
  unmount?.();
  if (!canSeeTree(state.me)) return renderTreeLocked(view); // also guarded by the router; the server refuses these callers too
  clear(view, h("div.page", h("p.muted", "Loading the family…")));
  try { await Promise.all([loadPeople(), loadFamily()]); } catch (e) { clear(view, h("div.page", h("p.error", e.message))); return; }

  const svg = s("svg", { class: "family-svg", role: "img", "aria-label": "Family tree" });
  const world = s("g");
  svg.append(world);
  // The panel about the selected person. On phones (COMPACT) it is a sheet over the drawing that starts collapsed to
  // their face and name ("peek") and opens on a tap; on a desktop it sits beside the drawing, always open.
  const sideBody = h("div.side-body");
  // On a phone held upright the panel is a bottom sheet: always as tall as its content (up to 65%), moved with `transform` only,
  // so that the collapsed "peek" is the part of it showing above the stage's bottom edge. 0 is open; closedY() is collapsed.
  // One path moves it (goTo): a tap on the bar or handle, Enter or Space on the handle, and the end of a drag all call it.
  const sheetMode = matchMedia("(max-width: 860px) and (min-height: 501px)");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const isOpen = () => side.classList.contains("open");
  const peekBottom = () => { // from the sheet's top to the bottom of its head (the person, or what is selected)
    const top = side.getBoundingClientRect().top;
    const hs = [...side.querySelectorAll(".person-head, .select-head, .pk-actions")];
    return hs.length ? Math.max(...hs.map((x) => x.getBoundingClientRect().bottom)) - top + 12 : 72;
  };
  const closedY = () => Math.max(0, side.offsetHeight - peekBottom());
  const restY = () => (isOpen() ? 0 : closedY());
  const nowY = () => { try { return new DOMMatrix(getComputedStyle(side).transform).m42; } catch { return restY(); } };
  let anim = null;
  const park = () => { // at rest, where the open/closed state says (also after the content or the screen changes size)
    if (anim) return;
    side.style.transform = sheetMode.matches ? `translateY(${restY()}px)` : "";
    // Fit stands on top of the collapsed panel, however tall that is (a long name, a selection): app.css, .family-zoom.
    if (!isOpen()) side.parentElement?.style.setProperty("--peek", `${Math.ceil(sheetMode.matches ? peekBottom() : side.offsetHeight)}px`);
    for (const el of sideBody.children) el.inert = false;
    if (sheetMode.matches && !isOpen()) [...sideBody.children].slice(1).forEach((el) => { el.inert = true; }); // nothing to tab to in the part that is off screen
  };
  const goTo = (on, v = 0) => {
    const from = nowY();
    side.classList.toggle("open", on);
    for (const b of [sheetBtn, grab]) { b.setAttribute("aria-expanded", String(on)); b.setAttribute("aria-label", on ? "Hide details" : "Show details"); }
    sheetBtn.title = on ? "Hide details" : "Show details";
    if (!on) sideBody.scrollTop = 0;
    anim?.cancel(); anim = null;
    if (!sheetMode.matches) { side.style.transform = ""; return; }
    const to = on ? 0 : closedY();
    side.style.transform = `translateY(${to}px)`; // the end state is set at once; the animation only draws the way there
    if (!still.matches && Math.abs(to - from) > 1 && side.animate) {
      const a = anim = side.animate([{ transform: `translateY(${from}px)` }, { transform: `translateY(${to}px)` }], { duration: sheetMs(to - from, v), easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
      a.onfinish = a.oncancel = () => { if (anim === a) { anim = null; park(); } };
    }
    park();
  };
  const toggleSheet = () => goTo(!isOpen());
  const sheetBtn = h("button.icon-btn.sheet-toggle", { type: "button", "aria-expanded": "false", "aria-label": "Show details", title: "Show details", onclick: toggleSheet }, icon("up"));
  // The little line at the top is a real control too: Enter and Space (a button's own), a tap, or a drag on it or on the bar.
  const grab = h("button.sheet-grab", { type: "button", "aria-expanded": "false", "aria-label": "Show details", onclick: toggleSheet });
  const side = h("aside.family-side", grab, sheetBtn, sideBody);
  const openSheet = (on) => goTo(on);
  new ResizeObserver(() => park()).observe(side);
  new MutationObserver(() => park()).observe(sideBody, { childList: true }); // a new person or panel: re-measure, keep the off-screen part out of the tab order
  sheetMode.addEventListener("change", () => { anim?.cancel(); anim = null; park(); });
  // Tapping the peek (not a link or button in it) opens the sheet.
  side.addEventListener("click", (e) => {
    if (!sheetMode.matches || isOpen() || e.target.closest("a, button, input, select, label")) return;
    goTo(true);
  });
  // Dragging: the sheet follows the finger 1:1 with no transition (resisting past either end), and on release goes to the end
  // that sheetSnap picks from where it is and how fast it was going, starting from where the finger left it. A new touch during
  // the snap takes hold of it where it is. Up from the bar opens, down from the handle or head closes; inside the open list a
  // swipe scrolls it. A drag that starts on a button or link and moves isn't a tap on it (its click is swallowed).
  let sw = null, swallow = 0;
  side.addEventListener("pointerdown", (e) => {
    if (!sheetMode.matches || e.pointerType === "mouse" || (e.button ?? 0) !== 0) return;
    const grabbing = !!anim;
    if (!grabbing && isOpen() && !e.target.closest(".sheet-grab, .person-head, .sheet-toggle")) return; // the open list is for scrolling
    const y0 = nowY();
    if (anim) { anim.cancel(); anim = null; side.style.transform = `translateY(${y0}px)`; }
    sw = { id: e.pointerId, x: e.clientX, y: e.clientY, y0, on: false, grabbing, pts: [[e.timeStamp, e.clientY]], type: e.pointerType };
  });
  side.addEventListener("pointermove", (e) => {
    if (!sw || e.pointerId !== sw.id) return;
    const dx = e.clientX - sw.x, dy = e.clientY - sw.y;
    if (!sw.on) {
      if (!sw.grabbing && Math.hypot(dx, dy) <= 8) return;
      if (!sw.grabbing && Math.abs(dy) < Math.abs(dx) * 1.2) { sw = null; return; }
      sw.on = true;
      side.setPointerCapture?.(e.pointerId);
    }
    sw.pts.push([e.timeStamp, e.clientY]);
    if (sw.pts.length > 6) sw.pts.shift();
    side.style.transform = `translateY(${sheetResist(sw.y0 + dy, 0, closedY())}px)`;
  });
  const endSwipe = (e, cancelled) => {
    if (!sw || e.pointerId !== sw.id) return;
    const s = sw; sw = null;
    if (!s.on) { if (s.grabbing) { goTo(isOpen()); } return; } // a touch that only caught the moving sheet: let it finish where it was going
    swallow = e.timeStamp + 400;
    const [t0, y0] = s.pts.find(([t]) => e.timeStamp - t <= 100) || s.pts[0];
    const v = e.timeStamp > t0 ? (e.clientY - y0) / (e.timeStamp - t0) : 0;
    const y = nowY();
    goTo(cancelled ? isOpen() : sheetSnap({ y, closedY: closedY(), v }) === "open", cancelled ? 0 : v);
  };
  side.addEventListener("pointerup", (e) => endSwipe(e, false));
  side.addEventListener("pointercancel", (e) => endSwipe(e, true));
  side.addEventListener("click", (e) => { if (e.timeStamp < swallow) { e.stopPropagation(); e.preventDefault(); } }, true);
  const find = h("input", { type: "search", placeholder: "Find someone", "aria-label": "Find someone in the family", autocomplete: "off" });
  const findList = h("div.fe-results.family-find-results");
  const views = peopleViews(null, () => sel ?? state.familyLast);
  const title = h("h1", "People");
  // Select and Fit carry an icon for the phone toolbar, where the words give way (app.css, the COMPACT rules).
  const selectText = h("span.btn-t", "Select");
  const selectBtn = h("button.select-toggle", { type: "button", "aria-pressed": "false", title: "Tap people to pick them, then see their photos", onclick: () => setSelecting(!pick.on) }, icon("select"), selectText);
  const setSelectLabel = (on) => { selectText.textContent = on ? "Done selecting" : "Select"; selectBtn.setAttribute("aria-pressed", String(on)); };
  // Find: a field on a desktop; on phones a search button that opens the field over the toolbar.
  const findBtn = h("button.icon-btn.find-toggle", { type: "button", title: "Find someone", "aria-label": "Find someone", "aria-expanded": "false", onclick: () => finding(!bar.classList.contains("finding")) }, icon("search"));
  // Suggestions: people in no tree yet who are probably family, each offered as a question (never linked on its own).
  // Only for those who can edit the family; the amber count says how many are waiting.
  const suggCount = h("span.sugg-count");
  const suggBtn = h("button.sugg-toggle", { type: "button", "aria-pressed": "false", hidden: true, title: "People not in a tree yet who may be family", onclick: () => setSuggesting(!suggesting) }, icon("help"), h("span.btn-t", "Suggestions"), suggCount);
  const zoomBar = h("div.family-zoom",
    h("button.fit-btn", { type: "button", title: "Fit the whole drawing on screen", "aria-label": "Fit", onclick: () => fit(box, { readable: false }) }, icon("fit"), h("span.btn-t", "Fit")),
    h("button", { type: "button", title: "Zoom out", "aria-label": "Zoom out", onclick: () => zoomBy(1 / 1.3) }, "−"),
    h("button", { type: "button", title: "Zoom in", "aria-label": "Zoom in", onclick: () => zoomBy(1.3) }, "+"));
  const bar = h("div.family-bar", title, views, h("div.family-tools", findBtn, h("div.family-find", find, findList), suggBtn, selectBtn));
  function finding(on) {
    bar.classList.toggle("finding", on);
    findBtn.setAttribute("aria-expanded", String(on));
    clear(findBtn, icon(on ? "close" : "search"));
    findBtn.setAttribute("aria-label", on ? "Close Find" : "Find someone");
    findBtn.title = on ? "Close Find" : "Find someone";
    if (on) find.focus();
    else { find.value = ""; clear(findList); }
  }
  const page = h("div.page.family-page", bar, h("div.family-stage", svg, zoomBar, side));
  // Phones, and short screens (a phone on its side): the compact layout. Keep in step with the COMPACT media query in app.css.
  const compact = window.matchMedia("(max-width: 860px), (pointer: coarse) and (max-height: 500px)");
  clear(view, page);

  // ---- data ----
  let ix, cx, info, sel = null, focus = null, box = null, open = new Set();
  const byId = () => new Map(state.people.map((p) => [p.id, p]));
  let people = byId();
  let together = [], sugg = [], suggesting = false, undone = null, suggMax = 12; // undone: the last "Not related", for its Undo
  const canEdit = !state.me.viewer;
  function load() {
    people = byId();
    ix = indexLinks(state.family.links.filter((l) => people.has(l[2]) && people.has(l[3])));
    cx = indexCircles({ ...state.family, members: (state.family.members || []).filter((m) => people.has(m[2])) });
    info = new Map(state.family.people.map(([id, born, died, sex, inTree]) => [id, { born, died, sex, inTree: inTree !== 0 }]));
    sugg = canEdit ? findSuggestions({ people: state.people, info, ix, together, dismissed: state.family.dismissed || [], circles: cx.of }) : [];
    suggBtn.hidden = !canEdit || (!sugg.length && !suggesting);
    suggCount.textContent = sugg.length ? String(sugg.length) : "";
    suggBtn.setAttribute("aria-label", `Suggestions${sugg.length ? `, ${sugg.length} waiting` : ""}`);
  }
  load();
  let chosen = new Set(); // everyone the selection stands for (the same rule the gallery will use)
  const refreshChosen = () => { chosen = pick.on ? resolveRule(ix, pickRule(), (id) => people.has(id)) : new Set(); };
  const year = (id) => lifeYear(lifeDate(info.get(id)?.born));
  const photos = (id) => people.get(id)?.n || 0;
  const span = (id) => {
    const i = info.get(id);
    if (!i?.born && !i?.died) return "";
    const b = lifeYear(lifeDate(i.born)), d = lifeYear(lifeDate(i.died));
    return i.died ? `${b ?? "?"}–${d ?? "?"}` : `b. ${b ?? i.born}`;
  };
  const subline = (id) => [span(id), photos(id) ? plural(photos(id), "photo") : "no photo yet"].filter(Boolean).join(" · ");

  // ---- pan and zoom ----
  let k = 1, tx = 0, ty = 0;
  const apply = () => { world.setAttribute("transform", `translate(${tx},${ty}) scale(${k})`); wantPictures(); };
  // ---- pictures: only the ones on screen, and only when big enough to see ----
  // An SVG <image> can't be lazy-loaded by the browser, so each starts with no source (data-src) and is given one
  // when it is in view and large enough (lib/avatars.js); below that the initials do the job.
  let picTimer = 0;
  function wantPictures() { clearTimeout(picTimer); picTimer = setTimeout(loadPictures, 120); }
  function loadPictures() {
    const r = svg.getBoundingClientRect();
    const todo = [];
    for (const im of svg.querySelectorAll("image[data-src]")) {
      const b = im.getBoundingClientRect(); // all reads first, then the writes
      if (wantsPicture(im.dataset.src, b, r)) todo.push(im);
    }
    for (const im of todo) { im.setAttribute("href", im.dataset.src); delete im.dataset.src; }
  }
  const peekHeight = () => (sheetMode.matches && !isOpen() ? side.offsetHeight - closedY() : 0); // the part of the sheet showing over the drawing
  function fit(b = box, { readable = true } = {}) {
    if (!b) return;
    const r = svg.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const h = r.height - peekHeight(); // on a phone the collapsed pane covers the bottom of the drawing: fit above it
    const rawK = Math.min((r.width - 40) / Math.max(b.w, 1), (h - 40) / Math.max(b.h, 1));
    k = Math.min(1.4, Math.max(readable ? 0.55 : 0.15, rawK));
    tx = r.width / 2 - (b.x + b.w / 2) * k;
    ty = h / 2 - (b.y + b.h / 2) * k;
    apply();
  }
  function zoomBy(f, cx, cy) {
    const r = svg.getBoundingClientRect();
    cx ??= r.width / 2; cy ??= r.height / 2;
    const nk = Math.min(MAX_K, Math.max(MIN_K, k * f));
    tx = cx - ((cx - tx) * nk) / k; ty = cy - ((cy - ty) * nk) / k; k = nk;
    apply();
  }
  // Fingers and mouse: lib/gesture.js keeps the pan and pinch (re-based whenever a finger comes or goes, so nothing jumps)
  // and brings the drawing back on screen when the last one lets go.
  const gesture = new Gesture({
    get: () => ({ k, tx, ty }),
    set: (v) => { k = v.k; tx = v.tx; ty = v.ty; apply(); },
    size: () => { const r = svg.getBoundingClientRect(); return r.width && r.height ? { w: r.width, h: r.height - peekHeight() } : null; },
    box: () => box,
  });
  const at = (e) => { const r = svg.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  svg.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (e.pointerType === "mouse") gesture.reset(); // a mouse is one pointer: a release that was never seen must not make the next drag a pinch
    gesture.down(e.pointerId, ...at(e), e.pointerType);
  });
  svg.addEventListener("pointermove", (e) => {
    const was = gesture.moved;
    gesture.move(e.pointerId, ...at(e));
    if (!was && gesture.moved && gesture.pointers.size === 1) svg.setPointerCapture?.(e.pointerId); // a drag keeps following the finger off the drawing
  });
  // A touch is captured by whatever it lands on (a face, a card) from the start; taking the drag over for the drawing releases
  // that capture, and that "lostpointercapture" (which bubbles up from the face) must not end the drag it was taken over for.
  // Only the drawing's own capture ending, or the finger lifting, does.
  const up = (e) => { if (e.type === "lostpointercapture" && e.target !== svg) return; gesture.up(e.pointerId); };
  for (const t of ["pointerup", "pointercancel", "lostpointercapture"]) svg.addEventListener(t, up);
  window.addEventListener("blur", () => gesture.reset());
  svg.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
    gesture.settle();
  }, { passive: false });
  // A click that was really a drag isn't a click.
  // Taps on dots: the nearest centre within a 44 px area on a touch screen (26 px with a mouse) wins, however the circles overlap.
  // (A click with no position, from the keyboard or a screen reader, goes to the dot itself.)
  const coarse = matchMedia("(pointer: coarse)");
  const dotAt = (e) => {
    const t = [...svg.querySelectorAll("g.dot")].map((g) => { const b = g.querySelector("circle").getBoundingClientRect(); return { id: g, x: b.x + b.width / 2, y: b.y + b.height / 2, r: b.width / 2 }; });
    return nearestHit(t, e.clientX, e.clientY, coarse.matches ? 22 : 13);
  };
  svg.addEventListener("click", (e) => {
    if (!e.detail || gesture.moved) return;
    const g = dotAt(e);
    if (g) { e.stopPropagation(); g.dispatchEvent(new CustomEvent("dot-tap")); }
  }, true);
  svg.addEventListener("dblclick", (e) => { const g = dotAt(e); if (g) { e.stopPropagation(); g.dispatchEvent(new CustomEvent("dot-open")); } }, true);
  const clickable = (fn) => (e) => { if (gesture.moved) { gesture.moved = false; return; } e.stopPropagation(); fn(e); };

  // ---- drawing ----
  function avatar(id, x, y, size, round) {
    const p = people.get(id);
    const clip = `clip-${id}-${Math.round(x)}-${Math.round(y)}`;
    const shape = round ? s("circle", { cx: x + size / 2, cy: y + size / 2, r: size / 2 }) : s("rect", { x, y, width: size, height: size, rx: 8 });
    const initials = String(p?.name || "?").replace(/\(.*?\)/g, "").split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
    const plain = [round ? s("circle", { cx: x + size / 2, cy: y + size / 2, r: size / 2, class: photos(id) ? "av" : "av blank" }) : s("rect", { x, y, width: size, height: size, rx: 8, class: photos(id) ? "av" : "av blank" }),
      s("text", { x: x + size / 2, y: y + size / 2 + 5, class: "av-t", "text-anchor": "middle" }, photos(id) ? initials : "?")];
    if (!p?.cover) return plain;
    // The picture over the initials; if it can't load, it goes and the initials show.
    return [plain, s("clipPath", { id: clip }, shape), s("image", { "data-src": imgUrl(p.cover), x, y, width: size, height: size, preserveAspectRatio: "xMidYMid slice", "clip-path": `url(#${clip})`, onerror: (e) => e.target.remove() })];
  }
  /** In Select mode, a mark on everyone picked: a tick, or "0" when they have no photos (so "Show photos" can't find them). */
  const badge = (id, x, y, r) => pick.on && chosen.has(id)
    ? s("g", { class: `pk-badge${photos(id) ? "" : " none"}`, transform: `translate(${x},${y})` }, s("circle", { r }),
      photos(id) ? s("path", { d: `M${-r * 0.45},${r * 0.05}L${-r * 0.1},${r * 0.4}L${r * 0.5},${-r * 0.35}` }) : s("text", { y: r * 0.36, "text-anchor": "middle" }, "0"))
    : null;
  const pickState = (id) => (pick.on ? { "aria-pressed": String(chosen.has(id)) } : {});
  const pickNote = (id) => (pick.on && chosen.has(id) ? `, selected${photos(id) ? "" : ", no photos yet"}` : "");
  function card(c) {
    const name = personName(c.id);
    const act = () => (pick.on ? togglePick(c.id) : onCard(c));
    return s("g", { class: `card ${c.role}${c.dim ? " dim" : ""}${c.id === sel ? " sel" : ""}${photos(c.id) ? "" : " blank"}${pick.on && chosen.has(c.id) ? " picked" : ""}`, transform: `translate(${c.x},${c.y})`, tabindex: 0, role: "button", "data-pid": c.id, "aria-label": `${name}, ${c.role}${pickNote(c.id)}`, ...pickState(c.id),
      onclick: clickable(act), onkeydown: (e) => { if (e.key === "Enter" || (pick.on && e.key === " ")) { e.preventDefault(); act(); } } },
      s("title", `${name}${c.sub ? ` (${c.sub})` : ""}\n${subline(c.id)}`),
      s("rect", { class: "bg", width: CW, height: CH, rx: 10 }),
      // Phones: just the face and a bigger name, so they read when the drawing is zoomed out; the dates and photo
      // count are in the panel.
      compact.matches
        ? [avatar(c.id, 6, 6, 44, false), s("text", { x: 58, y: 34, class: "nm big" }, name.length > 13 ? `${name.slice(0, 12)}…` : name)]
        : [avatar(c.id, 9, 9, 38, false),
          s("text", { x: 56, y: 24, class: "nm" }, name.length > 18 ? `${name.slice(0, 17)}…` : name),
          s("text", { x: 56, y: 42, class: "sub" }, c.sub || subline(c.id))],
      badge(c.id, CW - 4, 4, 10));
  }

  /** The groups of friends and neighbours someone belongs with, as the focus view's boxes. */
  const groupsFor = (id) => circlesFor(ix, cx, id).map((c) => {
    const g = cx.circles.get(c.circle), role = g.members.find((m) => m.id === id)?.role;
    const sub = c.why === "member" ? `${counted(g.members.length, "person", "people")}${role ? ` · ${role}` : ""}` : c.why === "tied" ? "tied to them" : `${personName(c.via).split(" ")[0]}'s household`;
    return { id: g.id, title: circleTitle(g), sub, faces: g.members.map((m) => m.id).filter((m) => m !== id) };
  });
  async function openCircle(cid) {
    if (await circleSheet(cid, { canEdit })) { await loadFamily(); load(); draw(false); drawSide(); }
  }
  function groupBox(b) {
    const title = b.title.length > 30 ? `${b.title.slice(0, 29)}…` : b.title;
    return s("g", { class: "circle-box", transform: `translate(${b.x},${b.y})`, tabindex: 0, role: "button", "aria-label": `Connection: ${b.title}, ${b.sub}`,
      onclick: clickable(() => openCircle(b.id)), onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openCircle(b.id); } } },
      s("title", `${b.title}\n${b.sub}`),
      s("rect", { class: "bg", width: b.w, height: b.h, rx: 12 }),
      s("text", { x: 12, y: 22, class: "nm" }, title),
      // Phones: faces and the name only (the rest is in the sheet).
      compact.matches ? null : s("text", { x: 12, y: 40, class: "sub" }, b.sub.length > 34 ? `${b.sub.slice(0, 33)}…` : b.sub),
      b.faces.map((m, i) => avatar(m, 12 + i * 36, compact.matches ? 36 : 50, 32, true)));
  }
  function drawFocus(id) {
    const f = focusLayout(ix, id, { year, groups: groupsFor(id) });
    box = f.box;
    title.textContent = `${personName(id)}'s family`;
    clear(world,
      f.lines.map((l) => s("path", { d: l.d, class: `ln ${l.kind}` })),
      f.labels.map((l) => s("text", { x: l.x, y: l.y, class: `lb ${l.kind}`, "text-anchor": l.anchor }, l.text)),
      f.cards.map(card),
      f.groups.map(groupBox),
      f.actions.map((a) => a.link
        ? s("text", { x: a.x + a.w / 2, y: a.y + 14, class: "act-link", "text-anchor": "middle", onclick: clickable(() => onAction(a.act)) }, a.text)
        : s("g", { class: "act", transform: `translate(${a.x},${a.y})`, onclick: clickable(() => onAction(a.act)) },
          s("rect", { width: a.w, height: a.h, rx: 10 }), s("text", { x: a.w / 2, y: a.h / 2 + 5, "text-anchor": "middle" }, a.text))));
  }

  function drawMap() {
    title.textContent = "People";
    const pp = state.people.map((p) => ({ id: p.id, photos: p.n, inTree: info.get(p.id)?.inTree !== false }));
    const o = overview(ix, pp, { year, name: personName, circles: cx });
    const out = [];
    const extent = { x1: 0, y1: 0, x2: 0, y2: 0 };
    const grow = (x1, y1, x2, y2) => { extent.x1 = Math.min(extent.x1, x1); extent.y1 = Math.min(extent.y1, y1); extent.x2 = Math.max(extent.x2, x2); extent.y2 = Math.max(extent.y2, y2); };
    const R = TREE_SIZE.R; // everyone in a tree the same size (a placeholder for someone unknown too), room for a face
    // Experiment, off: a soft band behind each group of siblings, tinted from the colour tokens. "off" | "band" | "pill" | "line".
    const SIBLING_SHADING = "off";
    const where = new Map(); // id -> [x, y] of everyone drawn as a dot
    let stepNow = TREE_SIZE.dx;
    const dotsOf = (t, ox, oy) => {
      const labelAll = t.ids.length <= 45;
      const d = treeDots(ix, t.ids, { year, photos, dx: labelAll ? TREE_SIZE.dx : TREE_SIZE.dxLarge, dy: TREE_SIZE.dy });
      const xs = [...d.dots.values()].map((p) => p.x), minX = Math.min(...xs);
      const cut = [...t.ids].map(photos).sort((a, b) => b - a)[Math.min(t.ids.length - 1, 24)] || 1;
      const g = [];
      const step = stepNow = labelAll ? TREE_SIZE.dx : TREE_SIZE.dxLarge;
      const X = (p) => ox + p.x - minX;
      // The lines are segments computed in lib/tree.js (a test checks that no two families share a stretch of line);
      // each couple's link and each family's drop and bar is one path.
      if (SIBLING_SHADING !== "off") for (const b of siblingBands(d, { R })) {
        const x = X({ x: b.x1 }), w = b.x2 - b.x1, y = oy + b.y;
        g.push(s("rect", SIBLING_SHADING === "line" ? { class: `sib t${b.tint}`, x, y: y + R + 30, width: w, height: 3, rx: 1.5 }
          : { class: `sib t${b.tint}`, x, y: y - R - 5, width: w, height: 2 * R + 40, rx: SIBLING_SHADING === "pill" ? R + 5 : 6 }));
      }
      const paths = new Map();
      for (const sg of treeSegments(ix, d, { step, R }).segments) {
        const k = `${sg.kind}|${sg.fam}`;
        paths.set(k, `${paths.get(k) || ""}M${X({ x: sg.x1 })},${oy + sg.y1}L${X({ x: sg.x2 })},${oy + sg.y2}`);
      }
      for (const [k, dd] of paths) g.push(s("path", { class: `ln ${k.split("|")[0]}`, d: dd }));
      for (const [id, p] of d.dots) {
        const x = ox + p.x - minX, y = oy + p.y, r = R;
        where.set(id, [x, y]);
        g.push(dot(id, x, y, r, labelAll || photos(id) >= cut));
        grow(x - 50, y - r - 10, x + 50, y + r + 22);
      }
      return { g, w: Math.max(...xs) - minX, h: Math.max(...[...d.dots.values()].map((p) => p.y)) };
    };
    const dot = (id, x, y, r, named) => s("g", { class: `dot${photos(id) ? "" : " blank"}${id === sel ? " sel" : ""}${pick.on && chosen.has(id) ? " picked" : ""}`, tabindex: 0, role: "button", "data-pid": id, "aria-label": `${personName(id)}${pickNote(id)}`, ...pickState(id),
      onclick: clickable(() => (pick.on ? togglePick(id) : select(id))), ondblclick: () => !pick.on && go(id),
      "ondot-tap": () => (pick.on ? togglePick(id) : select(id)), "ondot-open": () => !pick.on && go(id),
      onkeydown: (e) => { if (e.key === "Enter" || (pick.on && e.key === " ")) { e.preventDefault(); pick.on ? togglePick(id) : go(id); } } },
      s("title", `${personName(id)}\n${subline(id)}`),
      s("circle", { cx: x, cy: y, r }),
      photos(id) ? null : s("text", { x, y: y + 5, class: "q", "text-anchor": "middle" }, "?"),
      ...face(id, x, y, r),
      named ? nameText(id, x, y + r + 14, stepNow) : null,
      badge(id, x + r * 0.75, y - r * 0.75, Math.max(8, r * 0.5)),
      // Someone a suggestion is about: a small amber "?" (tap them to answer it in their panel).
      !pick.on && suggested(id) ? s("g", { class: "sg-badge", transform: `translate(${x + r * 0.8},${y - r * 0.8})` }, s("circle", { r: 5.5 }), s("text", { y: 3.5, "text-anchor": "middle" }, "?")) : null);
    // Their picture in the dot, under a ring (the outline stays on top); if it can't load, the plain dot shows.
    const face = (id, x, y, r) => {
      const cover = people.get(id)?.cover;
      if (!cover) return [];
      const clip = `dc-${id}-${Math.round(x)}-${Math.round(y)}`;
      return [s("clipPath", { id: clip }, s("circle", { cx: x, cy: y, r: r - 0.6 })),
        s("image", { "data-src": imgUrl(cover), x: x - r, y: y - r, width: 2 * r, height: 2 * r, preserveAspectRatio: "xMidYMid slice", "clip-path": `url(#${clip})`, onerror: (e) => e.target.remove() }),
        s("circle", { class: "ring", cx: x, cy: y, r })];
    };
    // A name has to fit the column (about 6 px a letter): wrapped onto two lines when the whole of it doesn't.
    const nameText = (id, x, y, step) => {
      const ls = nameLines(personName(id), Math.floor((step - 4) / 6.2));
      return s("text", { x, y, class: "dn", "text-anchor": "middle" }, ls.map((l, i) => s("tspan", { x, dy: i ? 12 : 0 }, l)));
    };

    let bottom = 0, treeW = 0, treeH = 0;
    const mainWhere = new Map();
    if (o.trees.length) {
      // The biggest tree as dots; every other tree and group a bubble on its nearer/clearer side, ordered by anchor height.
      const main = o.trees[0];
      out.push(s("text", { x: 0, y: -40, class: "lb head" }, `${siteTreeName(state.site?.title) || main.name} · ${main.ids.length} people`));
      const m = dotsOf(main, 0, 0);
      out.push(m.g);
      for (const [id, pt] of where) mainWhere.set(id, pt);
      bottom = treeH = m.h; treeW = m.w;
    }
    const innerDim = (ids) => {
      const labelAll = ids.length <= 45;
      const pts = [...treeDots(ix, ids, { year, photos, dx: labelAll ? TREE_SIZE.dx : TREE_SIZE.dxLarge, dy: TREE_SIZE.dy }).dots.values()];
      return { w: Math.max(...pts.map((p) => p.x)) - Math.min(...pts.map((p) => p.x)), h: Math.max(...pts.map((p) => p.y)) };
    };
    const trim = (str, max = 38) => (str.length > max ? `${str.slice(0, max - 1)}…` : str);
    const { left, right } = splitMapBubbles([
      ...o.trees.slice(1).map((t) => ({ kind: "tree", t, tie: t.tie })),
      ...o.circles.map((c) => ({ kind: "circle", c, tie: c.tie })),
    ], mainWhere, { R });

    const drawBubbleColumn = (items, side) => {
      if (!items.length) return;
      const dir = side === "left" ? -1 : 1;
      const mainTies = items.filter((x) => x.tie && mainWhere.has(x.tie.from)).length;
      const laneStep = mainTies > 12 ? 8 : 10;
      const gutter = Math.max(160, 80 + Math.max(0, mainTies - 1) * laneStep);
      const treeEdge = side === "left" ? -44 : treeW + 44;
      const attachX = side === "left" ? -gutter : Math.max(treeW, 200) + gutter;

      const measured = items.map((item) => {
        const tie = item.tie;
        const tieText = tie ? `${tie.label} of ${personName(tie.from)}${tie.household ? "'s household" : ""}` : "";
        const hasTie = Boolean(tieText), yOff = hasTie ? 16 : 0;
        let w2 = Math.max(260, hasTie ? Math.min(340, Math.round(tieText.length * 6.4 + 28)) : 260);
        let h2 = hasTie ? 72 : 58;
        if (item.kind === "tree" && open.has(item.t.root)) {
          const dm = innerDim(item.t.ids);
          w2 = Math.max(w2, dm.w + 80);
          h2 = dm.h + 140 + yOff;
        } else if (item.kind === "circle" && open.has(`c${item.c.id}`)) {
          let relY = 74 + yOff;
          if (item.c.own.length) {
            const dm = innerDim(item.c.own);
            relY += dm.h + 70;
            w2 = Math.max(w2, dm.w + 80);
          }
          if (item.c.elsewhere.length) relY += 22;
          h2 = relY + 24;
        }
        return { item, tie, tieText, hasTie, yOff, w2, h2 };
      });

      const ys = placeMapColumn(
        measured.map((m) => m.h2),
        measured.map((m) => (m.tie && mainWhere.has(m.tie.from) ? mainWhere.get(m.tie.from)[1] : null)),
        treeH,
      );
      const tiesToRoute = [];

      measured.forEach(({ item, tie, tieText, hasTie, yOff, w2, h2 }, idx) => {
        const by = ys[idx];
        const bx = side === "left" ? attachX - w2 : attachX;
        let bub;
        if (item.kind === "tree") {
          const t = item.t, isOpen = open.has(t.root), ids = t.ids;
          const n = ids.reduce((a, x) => a + photos(x), 0);
          const head = ids.length === 1 ? personName(ids[0]) : t.name;
          bub = s("g", { class: "bubble", transform: `translate(${bx},${by})`, tabindex: 0, role: "button",
            onclick: clickable(() => { if (ids.length === 1) return pick.on ? togglePick(ids[0]) : select(ids[0]); isOpen ? open.delete(t.root) : open.add(t.root); draw(); }),
            ondblclick: () => ids.length === 1 && go(ids[0]) },
            s("rect", { width: w2, height: h2, rx: 14 }),
            hasTie ? s("text", { x: 14, y: 20, class: "lb friend tie" }, trim(tieText, 46)) : null,
            s("text", { x: 14, y: 24 + yOff, class: "nm" }, trim(head, 32)),
            s("text", { x: 14, y: 44 + yOff, class: "sub" }, ids.length === 1 ? subline(ids[0]) : `${ids.length} people · ${counted(n, "photo")} · ${isOpen ? "close" : "open"}`),
            ids.length === 1 ? badge(ids[0], w2 - 16, hasTie ? 36 : 16, 9) : null);
          if (isOpen) out.push(dotsOf(t, bx + 40, by + 90 + yOff).g);
        } else {
          const c = item.c, g = cx.circles.get(c.id), key = `c${c.id}`, isOpen = open.has(key);
          const n = c.members.reduce((a, x) => a + photos(x), 0);
          const toggle = () => { isOpen ? open.delete(key) : open.add(key); draw(); };
          bub = s("g", { class: "bubble group", transform: `translate(${bx},${by})`, tabindex: 0, role: "button", "aria-expanded": String(isOpen), "aria-label": `Connection: ${circleTitle(g)}, ${counted(c.members.length, "person", "people")}`,
            onclick: clickable(toggle), onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } } },
            s("rect", { width: w2, height: h2, rx: 14 }),
            hasTie ? s("text", { x: 14, y: 20, class: "lb friend tie" }, trim(tieText, 46)) : null,
            s("text", { x: 14, y: 24 + yOff, class: "nm" }, trim(circleTitle(g), 30)),
            s("text", { x: 14, y: 44 + yOff, class: "sub" }, `connection · ${counted(c.members.length, "person", "people")} · ${counted(n, "photo")} · ${isOpen ? "close" : "open"}`));
          if (isOpen) {
            let y = by + 74 + yOff;
            if (c.own.length) {
              const inner = dotsOf({ ids: c.own }, bx + 40, y + 16);
              out.push(inner.g);
              y += inner.h + 70;
            }
            if (c.elsewhere.length) {
              const names = c.elsewhere.map(personName).join(", ");
              out.push(s("text", { x: bx + 14, y: y + 4, class: "sub" }, `Also: ${names.length > 60 ? `${names.slice(0, 59)}…` : names}`));
              y += 22;
            }
            out.push(s("text", { x: bx + 14, y: y + 8, class: "act-link", onclick: clickable(() => openCircle(c.id)) }, canEdit ? "Who's in it · Edit connection…" : "Who's in it"));
          }
        }
        out.unshift(bub);
        if (tie && mainWhere.has(tie.from)) {
          tiesToRoute.push({ key: `${side}-${idx}`, from: tie.from, targetY: by + 18 });
        } else if (tie && where.has(tie.from)) {
          const [ax, ay] = where.get(tie.from);
          out.unshift(s("path", { class: "ln friend", d: `M${ax},${ay}C${ax - dir * 40},${ay} ${attachX - dir * 40},${by + 18} ${attachX},${by + 18}` }));
        }
        grow(bx - 20, by, bx + w2 + 20, by + h2);
      });

      bottom = Math.max(bottom, ys[ys.length - 1] + measured[measured.length - 1].h2);
      for (const r of mapTieRoutes(mainWhere, tiesToRoute, { side, bx: attachX, treeEdge, R, laneStep })) {
        out.unshift(s("path", { class: "ln friend", d: r.d }));
        const xs = r.points.map((p) => p[0]), ys2 = r.points.map((p) => p[1]);
        grow(Math.min(...xs) - 4, Math.min(...ys2) - 4, Math.max(...xs) + 4, Math.max(...ys2) + 4);
      }
    };

    drawBubbleColumn(left, "left");
    drawBubbleColumn(right, "right");
    if (!o.trees.length) {
      out.push(s("text", { x: 0, y: -10, class: "lb head" }, "No family links yet."),
        s("text", { x: 0, y: 14, class: "lb" }, "Import a tree (Admin → Family tree), or pick anyone below and add their parents, partners and children."));
      grow(0, -30, 600, 20);
    }
    // Everyone tagged but in no tree yet, most photos first.
    if (o.pool.length) {
      // Everyone at the same size as in the tree (and "?" for someone with no photos), in rows as wide as the tree above (at
      // least 600 wide), most photos first. About 160 people is 11 rows; the list stops at 600.
      const gap = 2 * R + 8, py = bottom + 130, cols = Math.max(1, Math.min(o.pool.length, Math.floor((Math.max(treeW, 600) + gap) / gap)));
      const poolX = -R;
      out.push(s("text", { x: poolX, y: py - R - 18, class: "lb head" }, `Not in a tree yet · ${counted(o.pool.length, "person", "people")}, most photos first`));
      o.pool.slice(0, 600).forEach((id, i) => {
        const x = (i % cols) * gap, y = py + Math.floor(i / cols) * gap;
        out.push(dot(id, x, y, R, false));
        grow(x - R, y - R, x + R, y + R);
      });
      const rowsN = Math.ceil(Math.min(600, o.pool.length) / cols);
      const top = o.pool.slice(0, 6).map((id) => `${personName(id)} ${photos(id)}`).join(", ");
      out.push(s("text", { x: poolX, y: py + (rowsN - 1) * gap + R + 22, class: "lb" }, `Most photos: ${top}. Click one to place them.`));
      grow(poolX, py - R - 40, poolX + cols * gap, py + (rowsN - 1) * gap + R + 30);
    }
    box = { x: extent.x1, y: extent.y1 - 50, w: extent.x2 - extent.x1, h: extent.y2 - extent.y1 + 60 };
    clear(world, out);
  }

  const suggested = (id) => sugg.some((x) => x.id === id);

  // ---- suggestions ----
  function setSuggesting(on) {
    suggesting = on;
    if (on && pick.on) setSelecting(false);
    suggBtn.setAttribute("aria-pressed", String(on));
    if (on) openSheet(true);
    load();
    drawSide();
  }
  /** One suggestion: "Clara Example · related to Ann Palmer?", why, then How? (the choices) and Not related. */
  function suggestionRow(sg) {
    const c = sg.id, o = sg.other, first = personName(o).split(" ")[0];
    const open = (propose) => async () => {
      if (!(await editFamilyDialog(c, { propose }))) return;
      try { await loadFamily(); } catch {}
      load(); draw(false); drawSide();
    };
    const sibs = parentsOf(ix, o);
    const all = {
      child: [`${first}'s child`, [{ kind: "parent", a: o, b: c, subtype: "birth" }]],
      parent: [`${first}'s parent`, [{ kind: "parent", a: c, b: o, subtype: "birth" }]],
      partner: ["Partner or spouse", [{ kind: "partner", a: c, b: o, subtype: "married" }]],
      sibling: sibs.length ? ["Brother or sister", sibs.map((p) => ({ kind: "parent", a: p, b: c, subtype: "birth" }))] : null,
      friend: ["Friend", [{ kind: "friend", a: c, b: o }]],
    };
    const order = sg.guess === "child" ? ["child", "parent"] : sg.guess === "parent" ? ["parent", "child"] : sg.guess === "partner" ? ["partner", "sibling", "child", "parent"] : ["child", "parent", "partner"];
    const keys = [...new Set([...order, "partner", "sibling", "friend"])].filter((k) => all[k]);
    const choices = h("div.row-buttons.sg-choices", { hidden: true, role: "group", "aria-label": `How is ${personName(c)} related to ${personName(o)}?` },
      keys.map((k) => h("button", { type: "button", onclick: open(all[k][1]) }, all[k][0])),
      h("button", { type: "button", title: `Open ${personName(c)}'s family`, onclick: open([]) }, "Something else…"));
    const how = h("button", { type: "button", "aria-expanded": "false", onclick: () => { choices.hidden = !choices.hidden; how.setAttribute("aria-expanded", String(!choices.hidden)); } }, "How?");
    const face = (id) => h("span.avatar.sg-face" + (photos(id) ? "" : ".blank"), people.get(id)?.cover ? h("img", { src: imgUrl(people.get(id).cover), alt: "", onerror: (e) => e.target.replaceWith(h("span", "?")) }) : h("span", "?"));
    const who = (id) => h("a", { href: `#/people/family?focus=${id}`, onclick: (e) => { e.preventDefault(); select(id); } }, personName(id));
    return h("li.sg-row",
      h("div.sg-who", face(c), h("div", h("p.sg-q", who(c), " · related to ", who(o), "?"), h("p.muted.small", reasons(sg).join(" · ")))),
      h("div.row-buttons.sg-actions", how, h("button", { type: "button", title: `${personName(c)} and ${personName(o)} aren't family: don't ask again`, onclick: () => dismiss(c, o) }, "Not related")),
      choices);
  }
  async function dismiss(a, b, undo = false) {
    try {
      await api("/api/family/dismiss", { method: "POST", body: { a, b, undo } });
      await loadFamily();
    } catch (e) { toast(e.message, { error: true }); return; }
    clearTimeout(undone?.timer);
    undone = undo ? null : { a, b, timer: setTimeout(() => { undone = null; if (suggesting) drawSide(); }, 10_000) };
    status.textContent = undo ? "Suggestion brought back" : `${personName(a)} and ${personName(b)}: not related`;
    load(); draw(false); drawSide();
  }
  function drawSuggestions() {
    const undoLine = undone ? h("p.sg-undone", `${personName(undone.a)} and ${personName(undone.b)}: not related. `,
      h("button", { type: "button", onclick: () => dismiss(undone.a, undone.b, true) }, "Undo")) : null;
    const max = suggMax;
    clear(sideBody, h("div.sugg-panel",
      h("div.select-head", h("b", sugg.length ? `${counted(sugg.length, "suggestion")}` : "No suggestions"), h("button.sg-close", { type: "button", onclick: () => setSuggesting(false) }, "Close")),
      undoLine,
      h("p.muted.small", sugg.length
        ? "People not in a tree yet who may be family: seen together in photos or the same surname. Nothing changes until you say how."
        : "Everyone tagged together often is either in a tree or answered. New ones show here as photos are tagged."),
      sugg.length ? h("ul.sg-list", sugg.slice(0, max).map(suggestionRow)) : null,
      sugg.length > max ? h("button", { type: "button", onclick: () => { suggMax += 12; drawSide(); } }, `Show more (${sugg.length - max})`) : null));
  }

  // ---- interaction ----
  function onCard(c) {
    // Partners are selected where they are, so the view stays anchored; everyone else becomes the focus.
    if (c.role === "partner" || c.role === "focus") select(c.id);
    else go(c.id);
  }
  async function onAction(a) {
    if (a.type === "focus") go(a.id);
    else if (a.type === "add") edit(a.id);
  }
  function select(id) {
    if (suggesting) { suggesting = false; suggBtn.setAttribute("aria-pressed", "false"); load(); }
    sel = id;
    draw(false);
    drawSide();
  }

  // ---- Select mode ----
  const counts = new Map(); // gallery query -> Promise of { n, people }: how many photos a group has, asked once per page
  const countOf = (q) => { if (!counts.has(q)) counts.set(q, api(`/api/photos/count?${q}`).catch(() => null)); return counts.get(q); };
  function setSelecting(on) {
    if (on && suggesting) { suggesting = false; suggBtn.setAttribute("aria-pressed", "false"); }
    pick.on = on; keepPick();
    if (on && sel && !pick.anchor) pick.anchor = sel;
    page.classList.toggle("selecting", on);
    setSelectLabel(on);
    draw(false); drawSide();
  }
  function changed(note) {
    keepPick();
    // The drawing is rebuilt, so a keyboard user would lose their place: put focus back on the same person.
    const back = svg.contains(document.activeElement) ? document.activeElement.getAttribute("data-pid") : null;
    draw(false); drawSide();
    if (back) svg.querySelector(`[data-pid="${back}"]`)?.focus();
    if (note) status.textContent = note;
  }
  function togglePick(id) {
    pick.anchor = id;
    const i = pick.people.indexOf(id);
    if (i >= 0) { pick.people.splice(i, 1); changed(`${personName(id)} removed`); return; }
    if (chosen.has(id)) { changed(`${personName(id)} is already included through a branch. Remove the branch to take them out.`); return; }
    pick.people.push(id);
    changed(`${personName(id)} selected`);
  }
  function addBranch(k, of) {
    if (!pick.branches.some((b) => b.k === k && b.of === of)) pick.branches.push({ k, of });
    pick.people = pick.people.filter((id) => !resolveRule(ix, { branches: [{ k, of }] }).has(id)); // already covered
    changed(`${BRANCH_WORDS[k]} of ${personName(of)} added`);
  }
  const status = h("p.sr-only", { role: "status", "aria-live": "polite" });
  page.append(status);
  /** The saved groups: start the selection from one (its people and its rule). */
  function loadGroup(g) {
    pick.people = (g.members || []).filter((id) => people.has(id));
    pick.branches = (g.rule?.branches || []).filter((b) => people.has(b.of));
    pick.partners = !!g.rule?.partners;
    pick.any = true; // a saved group is "anyone in it"
    pick.anchor = pick.branches[0]?.of ?? pick.people[0] ?? pick.anchor;
    changed(`“${g.name}” loaded`);
  }
  async function saveGroup() {
    if (!(await groupDialog(null, [...pick.people], pickRule()))) return;
    toast("Group saved. Find it on the People page and in the gallery's Filters.");
    drawSide();
  }
  /** Select mode: the people picked become a connection (the editor opens; nothing is saved until Save). */
  async function makeCircle() {
    const ids = [...chosen].filter((id) => people.has(id));
    if (!ids.length) return;
    if (await editCircleDialog(null, { members: ids.slice(0, 50) })) { await loadFamily(); load(); draw(false); drawSide(); }
  }
  function drawSelect() {
    const rule = pickRule(), empty = isEmptyRule(rule);
    const n = chosen.size, none = [...chosen].filter((id) => !photos(id)).length;
    const countEl = h("span.muted", empty ? "" : "counting photos…");
    const q = ruleQuery(rule);
    if (!empty) countOf(q).then((r) => { if (countEl.isConnected && r) countEl.textContent = counted(r.n, "photo"); else if (countEl.isConnected) countEl.textContent = ""; });
    const anchor = pick.anchor && people.has(pick.anchor) ? pick.anchor : null;
    const has = (k) => ({ descendants: childrenOf(ix, anchor).length, ancestors: parentsOf(ix, anchor).length, siblings: siblingsOf(ix, anchor).full.length + siblingsOf(ix, anchor).half.length, tree: 1 })[k];
    const chip = (label, onx) => h("span.fchip", label, h("button", { type: "button", "aria-label": `Remove ${label}`, onclick: onx }, icon("close")));
    const groups = state.collections?.groups || [];
    clear(sideBody, h("div.select-panel",
      h("div.pk-top",
      h("div.select-head", h("b", empty ? "Nobody selected" : `${counted(n, "person", "people")} selected`), countEl),
      none && !empty ? h("p.muted.small.none-note", none === 1 ? "1 has no photos yet." : `${none} have no photos yet.`) : null,
      h("div.row-buttons.pk-actions", empty ? h("button.primary", { type: "button", disabled: true }, "Show photos") : h("a.button.primary", { href: `#/?${q}` }, "Show photos"),
        state.me.viewer ? null : h("button", { type: "button", disabled: empty, onclick: saveGroup }, "Save group"),
        state.me.viewer ? null : h("button", { type: "button", disabled: empty, title: "Make a connection (friends or neighbours) of the people picked, not a saved group", onclick: makeCircle }, "Connection…"),
        h("button", { type: "button", disabled: empty, onclick: () => { pick.people = []; pick.branches = []; pick.anchor = null; changed("Selection cleared"); } }, "Clear"))),
      empty ? h("p.muted", "Tap people to pick them. Then add their descendants, ancestors, brothers and sisters, or whole family in one go.") : null,
      h("div.row-buttons.pk-opts",
        anchor ? [h("span.muted.small", `Add for ${personName(anchor).split(" ")[0]}:`), BRANCHES.map((k) => has(k) ? h("button.small", { type: "button", title: `${BRANCH_WORDS[k]} of ${personName(anchor)}`, disabled: pick.branches.some((b) => b.k === k && b.of === anchor), onclick: () => addBranch(k, anchor) }, BRANCH_WORDS[k]) : null)] : null,
        tickRow(h("input", { type: "checkbox", checked: pick.partners, onchange: (e) => { pick.partners = e.target.checked; changed(pick.partners ? "Partners included" : "Partners left out"); } }), "Include partners", ".partners-opt")),
      pick.branches.length + pick.people.length > 1 ? segmented({ label: "Photos with", options: [["any", "Any of them"], ["all", "All together"]], value: pick.any ? "any" : "all",
        onChange: (v) => { pick.any = v === "any"; changed(pick.any ? "Any of them" : "All together"); sideBody.querySelector('.select-panel .seg [aria-checked="true"]')?.focus(); } }) : null,
      pick.branches.length || pick.people.length ? h("div.pk-chips", pick.branches.map((b, i) => chip(branchLabel(b, personName), () => { pick.branches.splice(i, 1); changed("Branch removed"); })),
        pick.people.map((id) => chip(personName(id), () => togglePick(id)))) : null,
      groups.length ? h("label.field.small", h("span.lbl", "Start from a saved group"), combobox({
        options: groups.map((g) => ({ value: String(g.id), label: g.name })),
        emptyLabel: "Choose…",
        ariaLabel: "Start from a saved group",
        clearOnSelect: true,
        onchange: (e) => { const g = groups.find((x) => String(x.id) === e.target.value); if (g) loadGroup(g); },
      })) : null));
  }
  /** Not selecting: shortcuts from the person's own panel (photos of them and their descendants, ancestors, brothers and sisters, whole family). */
  function shortcuts(id) {
    const seen = new Set();
    const link = (label, rule, sizeOf) => {
      const set = resolveRule(ix, rule), size = set.size, sig = [...set].sort().join(",");
      if (sizeOf && (size <= 1 || seen.has(sig))) return null; // nothing beyond themselves, or the same people as a line above
      seen.add(sig);
      const q = ruleQuery(rule);
      const cnt = h("small.muted", ` ${counted(size, "person", "people")}`);
      countOf(q).then((r) => { if (r && cnt.isConnected) cnt.textContent = ` ${counted(size, "person", "people")} · ${counted(r.n, "photo")}`; });
      return h("li", h("a", { href: `#/?${q}` }, label), cnt);
    };
    const one = (k) => ({ people: [], branches: [{ k, of: id }], partners: pick.partners });
    const more = [link("Them and their descendants", one("descendants"), true), link("Them and their ancestors", one("ancestors"), true),
      link("Them and their brothers and sisters", one("siblings"), true), link("Their whole family", one("tree"), true)].filter(Boolean);
    return h("div.shortcuts", photos(id) && !more.length ? null : h("b", "Photos of"),
      photos(id) && !more.length ? null : h("ul", photos(id) ? null : h("li.muted", "Nothing tagged for them yet"), more), // (their own photos: the link under their name)
      state.me.viewer ? null : h("p.about-link", h("a", { href: `#/people/${id}/about` }, `Read about ${personName(id).split(" ")[0]}`)),
      tickRow(h("input", { type: "checkbox", checked: pick.partners, onchange: (e) => { pick.partners = e.target.checked; keepPick(); drawSide(); } }), "Include partners", ".partners-opt"));
  }

  function go(id) {
    const hash = id ? `#/people/family?focus=${id}` : "#/people/map";
    if (location.hash !== hash) location.hash = hash; else show();
  }
  async function edit(id) {
    if (state.me.viewer) return;
    if (await editFamilyDialog(id)) { await loadFamily(); load(); draw(false); drawSide(); }
  }
  /** Name, dates, picture…: the People page's Edit dialog. Redraws with whatever changed (or the person gone, if merged). */
  async function details(id) {
    if (state.me.viewer || !people.has(id)) return;
    if (!(await editPerson(people.get(id)))) return;
    try { await Promise.all([loadPeople({ fresh: true }), loadFamily()]); } catch {}
    load();
    if (focus && !people.has(focus)) { go(null); return; }
    draw(false);
    drawSide();
  }
  function draw(refit = true) {
    refreshChosen();
    focus ? drawFocus(focus) : drawMap();
    views.set(focus ? "family" : "map");
    if (focus) state.familyLast = focus;
    if (refit) refitView();
    wantPictures();
  }
  function refitView() {
    fit();
    // The focus view stays readable: no smaller than this, centred on the person (pan to see the rest).
    if (focus && k < 0.62) {
      const r = svg.getBoundingClientRect();
      k = 0.62; tx = r.width / 2 - (CW / 2) * k; ty = r.height / 2;
      apply();
    }
  }
  function show() {
    const f = Number(params().get("focus")) || null;
    focus = f && people.has(f) ? f : null;
    // Family view with nobody named: the last person shown, else the top of the biggest tree.
    if (!focus && location.hash.startsWith("#/people/family")) {
      const to = [state.familyLast, overview(ix, state.people.map((p) => ({ id: p.id, photos: p.n })), { year }).trees[0]?.root].find((x) => x && people.has(x));
      if (to) { location.replace(`#/people/family?focus=${to}`); return; }
    }
    sel = focus ?? sel;
    draw();
    drawSide();
  }

  function drawSide() {
    if (pick.on) return drawSelect();
    if (suggesting) return drawSuggestions();
    if (!sel || !people.has(sel)) { clear(sideBody, h("div.side-empty", h("p.muted", focus ? "" : "Click anyone to see who they are to the family; double-click to see their family around them."))); return; }
    const p = people.get(sel), i = info.get(sel) || {};
    const list = (label, ids) => ids.length ? h("li", h("b", label), ids.map((x) => h("a", { href: `#/people/family?focus=${x}` }, personName(x))).flatMap((a, n) => (n ? [", ", a] : [a]))) : null;
    const prt = partnersInOrder(ix, sel, year);
    const { full, half } = siblingsOf(ix, sel);
    clear(sideBody,
      // The face and name, the link to their photos right under it, and the one big action on the right: on a phone these are
      // all that shows while the panel is collapsed. (Optional quiet lines about the name go in div.side-name.)
      h("div.side-head.person-head", h("span.avatar", p.cover ? h("img", { src: imgUrl(p.cover), alt: "", onerror: (e) => e.target.replaceWith(h("span", p.name[0])) }) : h("span", p.name[0])),
        h("div.side-name", h("h2", p.name),
          photos(sel) ? h("a.photos-link", { href: `#/?person=${sel}` }, `Photos of ${personName(sel).split(" ")[0]}`) : null,
          nameLine(p) ? h("p.muted.name-line", nameLine(p)) : null,
          h("p.muted", [i.born || i.died ? `${i.born || "?"} – ${i.died || ""}` : null, i.inTree === false ? "not in the family tree" : null].filter(Boolean).join(" · ") || "No dates yet")),
        sel !== focus ? h("button.primary.show-family", { type: "button", onclick: () => go(sel) }, "Show family") : null),
      sugg.some((x) => x.id === sel || x.other === sel) ? h("div.sg-mine", h("b", "Maybe family"), h("ul.sg-list", sugg.filter((x) => x.id === sel || x.other === sel).slice(0, 3).map(suggestionRow))) : null,
      shortcuts(sel),
      h("ul.family-list",
        list("Parents", parentsOf(ix, sel)),
        prt.length ? h("li", h("b", "Partners"), prt.map((x) => [h("a", { href: `#/people/family?focus=${x.id}` }, personName(x.id)), x.word !== "spouse" ? ` (${x.word})` : ""]).flatMap((a, n) => (n ? [", ", ...a] : a))) : null,
        list("Children", childrenOf(ix, sel)), list("Brothers and sisters", full), list("Half-siblings", half),
        list("Friends", (ix.friends.get(sel) || []).map((x) => x.id)),
        circlesFor(ix, cx, sel).length ? h("li", h("b", "Connections"), circlesFor(ix, cx, sel).map((c) => h("a.ce-link", { href: "#", onclick: (e) => { e.preventDefault(); openCircle(c.circle); } }, circleTitle(cx.circles.get(c.circle)))).flatMap((a, n) => (n ? [", ", a] : [a]))) : null),
      h("div.row-buttons",
        state.me.viewer ? null : h("button", { type: "button", title: "Name, other names, born, died, picture", onclick: () => details(sel) }, "Edit details…"),
        state.me.viewer ? null : h("button", { type: "button", title: "Parents, partners, children and friends", onclick: () => edit(sel) }, "Edit family…")));
  }

  // ---- search ----
  find.addEventListener("input", () => {
    const q = find.value.trim().toLowerCase();
    if (!q) { clear(findList); return; }
    const hits = state.people.filter((p) => nameHaystack(p).includes(foldName(q))).sort((a, b) => b.n - a.n).slice(0, 8);
    clear(findList, hits.length ? hits.map((p) => h("button", { type: "button", onclick: () => { find.value = ""; clear(findList); if (bar.classList.contains("finding")) finding(false); go(p.id); } }, p.name, h("small.muted", ` ${subline(p.id)}`))) : h("p.muted.small", "Nobody by that name."));
  });
  find.addEventListener("keydown", (e) => { if (e.key === "Enter") findList.querySelector("button")?.click(); if (e.key === "Escape") { find.value = ""; clear(findList); if (bar.classList.contains("finding")) { finding(false); findBtn.focus(); } } });
  // On phones the field closes again once it is left empty (a moment later, so a tap on a result still lands).
  find.addEventListener("blur", () => setTimeout(() => { if (bar.classList.contains("finding") && !find.value && !bar.contains(document.activeElement)) finding(false); }, 200));

  // Moving between views picks up changes made since (here or by others): the server answers 304 when nothing changed.
  const onHash = async () => {
    if (!/^#\/people\/(map|family)/.test(location.hash)) { unmount?.(); return; } // left for another page: give the page its scrolling back
    show();
    const before = state.family;
    try { await loadFamily(); } catch { return; }
    let more = false; // who is tagged with whom may have changed too (a 304 when it hasn't)
    if (canEdit) try { const t = await api("/api/family/together"); if (Array.isArray(t) && JSON.stringify(t) !== JSON.stringify(together)) { together = t; more = true; } } catch {}
    if (more || (state.family !== before && JSON.stringify(state.family) !== JSON.stringify(before))) { load(); draw(false); drawSide(); }
  };
  // The page is as tall as the visible area under the top bar and above the bottom nav (see .family-page in app.css).
  // Measured, not assumed: the bar's real height, the nav with the phone's safe area, and the visual viewport (which
  // follows the address bar and, with the keyboard up, the keyboard; the nav is then behind it).
  function sizePage() {
    const vv = window.visualViewport, vh = vv ? vv.height : window.innerHeight;
    const keyboard = vv && window.innerHeight - vv.height > 120;
    const top = document.querySelector(".top")?.offsetHeight || 0;
    const nav = keyboard ? 0 : document.querySelector("nav.bottom")?.offsetHeight || 0;
    page.style.setProperty("--fam-h", `${Math.max(200, Math.floor(vh - top - nav))}px`);
    if (window.scrollY) window.scrollTo(0, 0);
  }
  const onResize = () => { sizePage(); refitView(); };
  // Into or out of the phone layout (turning the phone, zooming the page): the cards change, and the panel starts as a peek.
  const onCompact = () => { openSheet(false); if (!compact.matches) finding(false); sizePage(); draw(); };
  document.body.classList.add("fam-open");
  sizePage();
  window.addEventListener("hashchange", onHash);
  window.addEventListener("resize", onResize);
  window.visualViewport?.addEventListener("resize", onResize);
  compact.addEventListener("change", onCompact);
  unmount = () => {
    window.removeEventListener("hashchange", onHash); window.removeEventListener("resize", onResize); window.visualViewport?.removeEventListener("resize", onResize);
    compact.removeEventListener("change", onCompact);
    document.body.classList.remove("fam-open");
    unmount = null;
  };
  page.classList.toggle("selecting", pick.on);
  setSelectLabel(pick.on);
  loadCollections().then(() => pick.on && drawSide()).catch(() => {});
  show();
  // Who is seen with whom: one cached list, asked once per visit, then the suggestions are worked out here.
  if (canEdit) api("/api/family/together").then((t) => { if (!Array.isArray(t)) return; together = t; load(); draw(false); drawSide(); }).catch(() => {});
}
