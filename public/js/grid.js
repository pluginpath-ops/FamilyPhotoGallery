// Justified photo grid with sections (decades or upload days), lazy tiles and multi-select.
import { askedLabel } from "./lib/questions.js";
import { h, clear, icon } from "./ui.js";
import { thumbUrl } from "./api.js";
import { decadeOf } from "./lib/dates.js";
import { shuffleSeed } from "./news.js";
import { uploadSection } from "./lib/uploadbatches.js";
import { clampAspect, justifyRows, stack, entryAt, visibleRange, bufferFor } from "./lib/windowing.js";

// Compact row from the API: [id, thumbHash, thumbW, thumbH, dateFrom, dateTo, uploadedDay, flags, sortKey, place, peopleCount, asked, batchId]
// (asked: the details someone asked about, "date,people", or null)
export const R = { id: 0, hash: 1, w: 2, h: 3, from: 4, to: 5, day: 6, flags: 7, key: 8, place: 9, np: 10, asked: 11, batch: 12 };
const GAP = 3;

/** Where a photo lands in the shuffled order: a hash of its id and this visit's seed (stable as photos come and go). */
function shuffleKey(id, seed) {
  let x = Math.imul(id ^ seed, 0x9e3779b1);
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
}

/** The orders: random (shuffled), date / date_desc, upload (oldest upload first) / added (newest first),
 *  place / place_desc (by place name), people (most people first). */
export const SORT_KEYS = ["random", "date", "date_desc", "upload", "added", "place", "place_desc", "people"];

const placeOf = (row) => (row[R.place] || "").trim();
/** How many people are named on it. "No one to name" (flag 64) is an answer, not a person. */
const headcount = (row) => (row[R.flags] & 64 ? 0 : row[R.np] || 0);

export function sectionOf(row, sort, batches = null) {
  if (sort === "random") return { key: "all", label: null };
  // One section per upload batch (two uploads on one day stay apart); `batches` is { id: [startedAt, who] } once loaded.
  if (sort === "added" || sort === "upload") return uploadSection(row[R.batch], row[R.day], batches?.[row[R.batch]]);
  if (sort === "place" || sort === "place_desc") {
    const p = placeOf(row);
    return p ? { key: "p:" + p.toLowerCase(), label: p } : { key: "noplace", label: "No place" };
  }
  if (sort === "people") {
    const n = headcount(row);
    return { key: "n" + n, label: n === 0 ? "Nobody named" : n === 1 ? "1 person" : `${n} people` };
  }
  if (!row[R.from]) return { key: "undated", label: "Undated" };
  const d = decadeOf(row[R.from], row[R.to]);
  return { key: String(d), label: `${d}s` };
}

const dateAsc = (a, b) =>
  (a[R.from] === null) - (b[R.from] === null) ||
  String(a[R.from]).localeCompare(String(b[R.from])) ||
  String(a[R.to]).localeCompare(String(b[R.to])) ||
  String(a[R.key]).localeCompare(String(b[R.key])) ||
  a[R.id] - b[R.id];

const dateDesc = (a, b) =>
  (a[R.from] === null) - (b[R.from] === null) ||
  String(b[R.to]).localeCompare(String(a[R.to])) ||
  String(b[R.from]).localeCompare(String(a[R.from])) ||
  String(b[R.key]).localeCompare(String(a[R.key])) ||
  b[R.id] - a[R.id];

const placeCollator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
const byPlace = (dir) => (a, b) => {
  const pa = placeOf(a), pb = placeOf(b);
  return (!pa) - (!pb) || dir * placeCollator.compare(pa, pb) || dateAsc(a, b);
};

/** The order for `sort`; with askedFirst, photos someone asked about come first (in that order among themselves). */
export function compareRows(sort, askedFirst = false) {
  const cmp = sortOrder(sort);
  return askedFirst ? (a, b) => !a[R.asked] - !b[R.asked] || cmp(a, b) : cmp;
}

function sortOrder(sort) {
  if (sort === "added") return (a, b) => b[R.id] - a[R.id];
  if (sort === "upload") return (a, b) => a[R.id] - b[R.id];
  if (sort === "random") { const seed = shuffleSeed(); return (a, b) => shuffleKey(a[R.id], seed) - shuffleKey(b[R.id], seed) || a[R.id] - b[R.id]; }
  if (sort === "date_desc") return dateDesc;
  if (sort === "place") return byPlace(1);
  if (sort === "place_desc") return byPlace(-1);
  if (sort === "people") return (a, b) => headcount(b) - headcount(a) || dateAsc(a, b);
  return dateAsc;
}

export class Grid {
  /** askedFirst (the Needs info and Questions lists): photos with questions first, under their own heading, each labelled with what's asked. */
  constructor(container, { onOpen, onSelect, askedFirst = false, keepSelecting = false, empty = "No photos here yet." }) {
    this.askedFirst = askedFirst;
    this.keepSelecting = keepSelecting; // taking the last tick off stays in Select (a screen that is for ticking)
    this.emptyText = empty;
    this.el = h("div.grid");
    container.append(this.el);
    this.el.addEventListener("dragstart", (e) => e.preventDefault()); // the browser's own image drag would cut drag-select short
    this.onOpen = onOpen;
    this.onSelect = onSelect;
    this.rows = [];
    this.sort = "date";
    this.batches = null; // upload batches by id, for the headings in the upload orders
    this.selecting = false;
    this.selected = new Set();
    this.anchor = null; // the last photo picked, for shift-click ranges
    this.drag = null;
    this.dragJustEnded = false;
    // Windowed: the layout of every row is worked out up front (cheap, pure maths), but only the headings and rows near
    // the viewport are real elements. `entries` is the whole stack (headings and rows); `mounted` maps entry index -> element.
    this.entries = [];
    this.tops = [];
    this.heights = [];
    this.entryOf = new Map(); // photo id -> index of its row entry
    this.secEntry = new Map(); // section key -> index of its heading entry (or first row)
    this.mounted = new Map();
    this.raf = 0;
    this.onScroll = () => { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.update(); }); };
    window.addEventListener("scroll", this.onScroll, { passive: true });
    this.laidOut = 0; // the width the rows on screen were worked out for
    this.roRaf = 0;
    // Only a real change of width lays the photos out again. (The observer also reports once when it starts: that is no change,
    // and drawing everything a second time then would throw away the pictures that had just begun to load.)
    this.ro = new ResizeObserver(() => {
      if (this.roRaf) return;
      this.roRaf = requestAnimationFrame(() => {
        this.roRaf = 0;
        const w = this.el.clientWidth;
        if (w && this.entries.length && Math.abs(w - this.laidOut) > 8) this.render(true);
      });
    });
    this.ro.observe(this.el);
  }

  destroy() { window.removeEventListener("scroll", this.onScroll); cancelAnimationFrame(this.raf); cancelAnimationFrame(this.roRaf); this.endDrag(); this.ro.disconnect(); }

  setData(rows, sort) {
    this.sort = sort;
    this.order = compareRows(sort, this.askedFirst); // kept: a shuffled page isn't dealt again when a change comes in after a long break
    this.rows = [...rows].sort(this.order); // the server's order may not match exactly (and changes merge in at the end)
    this.byId = new Map(rows.map((r) => [r[R.id], r]));
    const were = this.selected.size;
    for (const id of [...this.selected]) if (!this.byId.has(id)) this.selected.delete(id);
    this.render(false);
    if (this.selected.size !== were) this.showSelected(); // the bar's count follows
  }

  /** The batches' start times and uploaders have arrived: relabel the upload headings. */
  setBatches(batches) {
    this.batches = batches;
    if (this.sort === "added" || this.sort === "upload") this.render(true);
  }

  ids() { return this.rows.map((r) => r[R.id]); }

  sections() {
    const out = [];
    let cur = null;
    for (const r of this.rows) {
      const s = this.askedFirst && r[R.asked] ? { key: "asked", label: "Questions", icon: "help" } : sectionOf(r, this.sort, this.batches);
      if (!cur || cur.key !== s.key) { cur = { ...s, rows: [] }; out.push(cur); }
      cur.rows.push(r);
    }
    return out;
  }

  /** Viewport y of the top of the grid. */
  gridTop() { return this.el.getBoundingClientRect().top; }

  /** Heights of the section headings (they depend on the fonts and the theme, so measure real ones, not guess). */
  measureHeads(W) {
    if (this._headCacheW !== W) { this._headCacheW = W; this._headCache = {}; }
    const probe = (sec, first) => {
      const el = this.head(sec, first);
      el.style.cssText = "position:absolute;visibility:hidden;left:0;right:0;top:0";
      this.el.append(el);
      const hgt = Math.ceil(el.getBoundingClientRect().height + (parseFloat(getComputedStyle(el).marginTop) || 0));
      el.remove();
      return hgt;
    };
    const cache = this._headCache;
    return (sec, first) => {
      const k = (sec.label === null ? "n" : this.sort === "upload" || this.sort === "added" ? "u" : "d") + (first ? "1" : "0");
      return (cache[k] ??= probe({ ...sec, label: sec.label === null ? null : "Xy", rows: [] }, first));
    };
  }

  /** A section heading element. */
  head(sec, first) {
    // Shuffled: one section with no heading (just "Select all" while selecting).
    return sec.label === null
      ? h("div.sec-head", { "data-key": sec.key }, h("span.spacer"), h("button.link", { type: "button", onclick: () => this.selectAll(sec.rows) }, "Select all"))
      : h(`${this.sort === "upload" || this.sort === "added" ? "div.sec-head.upload-div" : "div.sec-head"}${first ? ".first" : ""}`, { "data-key": sec.key },
        h("h2", sec.icon ? icon(sec.icon) : null, sec.label), h("span.count", `${sec.rows.length}`),
        this.selecting ? h("button.link", { type: "button", onclick: () => this.selectAll(sec.rows) }, "Select all") : null);
  }

  /** Re-render; with keepAnchor, keep the photo at the top of the viewport in place. */
  render(keepAnchor = true) {
    let anchor = null, offset = 0;
    if (keepAnchor && this.entries.length) {
      const g = this.gridTop();
      for (let i = entryAt(this.tops, this.heights, 60 - g); i < this.entries.length; i++) {
        if (this.entries[i].rows) { anchor = this.entries[i].rows[0][R.id]; offset = g + this.tops[i]; break; }
      }
    }
    for (const el of this.mounted.values()) el.remove();
    this.mounted.clear();
    const W = this.el.clientWidth || window.innerWidth;
    this.laidOut = W;
    // Phones: rows about half the screen width tall, so a row holds at most two landscape photos or three portrait ones.
    const target = W < 600 ? W * 0.52 : W < 1100 ? 170 : 210;
    const sections = this.sections();
    const headH = this.measureHeads(W);
    const entries = [];
    this.entryOf.clear();
    this.secEntry.clear();
    sections.forEach((sec, si) => {
      const first = si === 0;
      const hasHead = sec.label !== null || this.selecting;
      this.secEntry.set(sec.key, entries.length);
      if (hasHead) entries.push({ head: sec, first, height: headH(sec, first), measured: false });
      const lines = justifyRows(sec.rows.map((r) => clampAspect(r[R.w], r[R.h])), W, target, GAP);
      for (const line of lines) {
        const rows = sec.rows.slice(line.start, line.end);
        for (const r of rows) this.entryOf.set(r[R.id], entries.length);
        entries.push({ rows, widths: line.widths, height: line.height + GAP, rowHeight: line.height });
      }
    });
    this.entries = entries;
    this.heights = entries.map((e) => e.height);
    this.restack();
    this.empty?.remove();
    this.empty = null;
    if (!this.rows.length) { this.empty = this.emptyText instanceof Node ? this.emptyText : h("p.empty", this.emptyText); this.el.append(this.empty); }
    if (anchor !== null && this.entryOf.has(anchor)) {
      window.scrollBy(0, this.gridTop() + this.tops[this.entryOf.get(anchor)] - offset);
    }
    this.update();
  }

  restack() {
    const { tops, total } = stack(this.heights);
    this.tops = tops;
    this.el.style.height = total ? `${total}px` : "";
  }

  /** Mount the entries near the viewport and release the rest (a tile and its image are dropped once well off-screen). */
  update() {
    const n = this.entries.length;
    if (!n) return;
    const g = this.gridTop();
    const buf = bufferFor(window.innerHeight);
    const [a, b] = visibleRange(this.tops, this.heights, -g - buf, -g + window.innerHeight + buf);
    // A touch drag keeps listening on the tile it started on, so while one runs nothing is released.
    if (!this.drag?.touch) for (const [i, el] of this.mounted) if (i < a || i >= b) { el.remove(); this.mounted.delete(i); }
    let low = Infinity;
    for (const i of this.mounted.keys()) if (i < low) low = i;
    const before = document.createDocumentFragment(), after = document.createDocumentFragment();
    for (let i = a; i < b; i++) {
      if (this.mounted.has(i)) continue;
      const el = this.build(i);
      this.mounted.set(i, el);
      (i < low ? before : after).append(el);
    }
    this.el.prepend(before);
    this.el.append(after);
    // A heading that wrapped onto more lines than the sample: use its real height and shift everything below.
    let moved = false;
    for (const [i, el] of this.mounted) {
      const e = this.entries[i];
      if (!e.head || e.measured) continue;
      e.measured = true;
      const real = Math.ceil(el.getBoundingClientRect().height + (parseFloat(getComputedStyle(el).marginTop) || 0));
      if (real !== e.height) { e.height = real; this.heights[i] = real; moved = true; }
    }
    if (moved) {
      const at = entryAt(this.tops, this.heights, 60 - g), was = this.tops[at];
      this.restack();
      for (const [i, el] of this.mounted) el.style.top = `${this.tops[i]}px`;
      window.scrollBy(0, this.tops[at] - was);
      this.update();
    }
  }

  build(i) {
    const e = this.entries[i];
    if (e.head) {
      const el = this.head(e.head, e.first);
      el.style.top = `${this.tops[i]}px`;
      el.id = `sec-${e.head.key}`;
      return el;
    }
    const el = h("div.row", { style: { top: `${this.tops[i]}px`, height: `${e.rowHeight}px` } });
    // First screenful loads eagerly at high priority; off-screen buffered rows stay lazy.
    const eager = this.tops[i] < window.innerHeight + 100;
    e.rows.forEach((r, k) => el.append(this.tile(r, e.widths[k], eager)));
    return el;
  }

  tile(r, width, eager = false) {
    const id = r[R.id];
    const flags = r[R.flags];
    const imgProps = { src: thumbUrl(r[R.hash]), decoding: "async", alt: "", draggable: false };
    if (eager) imgProps.fetchPriority = "high";
    else imgProps.loading = "lazy";
    const t = h(`button.tile${this.selected.has(id) ? ".selected" : ""}${flags & 2 ? ".flagged" : ""}${id === this.mark ? ".marked" : ""}`, {
      type: "button", style: { width: `${width}px` }, "data-id": id, "aria-label": `Photo ${id}`, "aria-pressed": this.selecting ? String(this.selected.has(id)) : null,
    },
      h("img", imgProps),
      flags & 1 ? h("span.badge.prov", { title: "Has suggested (unconfirmed) info" }) : null,
      flags & 2 ? h("span.badge.del", { title: "Flagged for deletion" }, icon("trash")) : null,
      flags & 8 || flags & 16 || flags & 32 ? h("span.badge.votes", flags & 8 ? h("span.star", { title: "Starred" }, icon("star")) : null, flags & 16 ? h("span.down", { title: "Someone voted this down" }, icon("down")) : null,
        flags & 32 ? h("span.req", { title: "Someone asked for a better copy, or for the original to be kept" }, icon("wrench")) : null) : null,
      // What's been asked about: spelled out in the questions lists, just a question mark elsewhere.
      r[R.asked] ? (this.askedFirst ? h("span.q-pill", icon("help"), askedLabel(r[R.asked])) : h("span.badge.q-badge", { title: `Someone asked: ${askedLabel(r[R.asked])}` }, icon("help"))) : null,
      h("span.check", { title: "Select photo" }));
    let timer = null, longPressed = false;
    t.addEventListener("pointerdown", (e) => {
      longPressed = false;
      if (e.pointerType === "touch") {
        // Long-press: start selecting, then keep the finger down and slide to select a run of photos.
        const x = e.clientX, y = e.clientY;
        timer = setTimeout(() => { longPressed = true; this.setSelecting(true); this.beginDrag(id, x, y, true); navigator.vibrate?.(20); }, 450);
        return;
      }
      if (e.button === 0 && !e.shiftKey && !e.metaKey && !e.ctrlKey) this.armMouseDrag(id);
    });
    const cancel = () => clearTimeout(timer);
    t.addEventListener("pointerup", cancel);
    t.addEventListener("pointercancel", cancel);
    t.addEventListener("pointermove", (e) => { if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) cancel(); });
    t.addEventListener("contextmenu", (e) => { if (longPressed) e.preventDefault(); });
    t.addEventListener("click", (e) => {
      if (longPressed) { longPressed = false; return; }
      if (this.dragJustEnded) return; // the click that ends a mouse drag
      const hitCheck = !!e.target.closest(".check");
      if (e.shiftKey && this.selecting && this.anchor != null && this.anchor !== id && this.byId.has(this.anchor)) {
        this.paintRange(this.anchor, id, !this.selected.has(id), new Set(this.selected));
        this.anchor = id;
      } else if (hitCheck || this.selecting || e.shiftKey || e.metaKey || e.ctrlKey) {
        this.setSelecting(true);
        this.toggle(id);
        if (this.selecting && !this.selected.size && !this.keepSelecting) this.setSelecting(false);
      } else this.onOpen(id);
    });
    return t;
  }

  /** Mouse: press on a photo and move onto another to select everything in between (starts selecting if needed). */
  armMouseDrag(id) {
    const move = (e) => {
      if (!this.drag) {
        const over = this.tileAt(e.clientX, e.clientY);
        if (over === null || over === id) return;
        this.setSelecting(true);
        this.beginDrag(id, e.clientX, e.clientY, false);
      }
      e.preventDefault();
      this.dragTo(e.clientX, e.clientY);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (this.drag) { this.endDrag(); this.dragJustEnded = true; setTimeout(() => { this.dragJustEnded = false; }); } // the click comes in the same task
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  tileAt(x, y) {
    const t = document.elementFromPoint(x, y)?.closest?.(".tile");
    return t && this.el.contains(t) ? Number(t.dataset.id) : null;
  }

  /** Drag-select: everything from the first photo to the one under the pointer (in grid order) takes the first photo's new state. */
  beginDrag(id, x, y, touch) {
    this.endDrag();
    const index = new Map(this.rows.map((r, i) => [r[R.id], i]));
    let onTouchMove = null, onTouchEnd = null;
    if (touch) {
      // Only attach a non-passive touchmove listener while a long-press drag is active, so normal scrolling stays compositor-driven.
      onTouchMove = (e) => {
        if (!this.drag?.touch) return;
        e.preventDefault();
        this.dragTo(e.touches[0].clientX, e.touches[0].clientY);
      };
      onTouchEnd = () => { if (this.drag?.touch) this.endDrag(); };
      window.addEventListener("touchmove", onTouchMove, { passive: false });
      window.addEventListener("touchend", onTouchEnd);
      window.addEventListener("touchcancel", onTouchEnd);
    }
    this.drag = { start: id, cur: id, on: !this.selected.has(id), base: new Set(this.selected), index, x, y, x0: x, y0: y, touch, onTouchMove, onTouchEnd };
    this.anchor = id;
    this.paintRange(id, id, this.drag.on, this.drag.base, index);
    const step = () => {
      const d = this.drag;
      if (!d) return;
      if (Math.abs(d.x - d.x0) + Math.abs(d.y - d.y0) > 12) d.moved = true; // not just for holding still near an edge
      // Scroll when the pointer is held near the top (under the sticky header) or bottom edge.
      const top = (document.querySelector(".photos-head")?.getBoundingClientRect().bottom ?? 0) + 40;
      const bottom = window.innerHeight - 50;
      const dy = d.y < top ? -Math.min(28, (top - d.y) / 2 + 3) : d.y > bottom ? Math.min(28, (d.y - bottom) / 2 + 3) : 0;
      if (dy && d.moved) { window.scrollBy(0, dy); this.dragTo(d.x, d.y); }
      d.raf = requestAnimationFrame(step);
    };
    this.drag.raf = requestAnimationFrame(step);
  }

  dragTo(x, y) {
    const d = this.drag;
    if (!d) return;
    d.x = x; d.y = y;
    const id = this.tileAt(x, y);
    if (id === null || id === d.cur) return;
    d.cur = id;
    this.paintRange(d.start, id, d.on, d.base, d.index);
  }

  endDrag() {
    if (!this.drag) return;
    cancelAnimationFrame(this.drag.raf);
    if (this.drag.onTouchMove) window.removeEventListener("touchmove", this.drag.onTouchMove);
    if (this.drag.onTouchEnd) {
      window.removeEventListener("touchend", this.drag.onTouchEnd);
      window.removeEventListener("touchcancel", this.drag.onTouchEnd);
    }
    this.anchor = this.drag.cur;
    const touch = this.drag.touch;
    this.drag = null;
    if (touch) this.update(); // release the tiles kept for the drag
  }

  /** Set every photo from `fromId` to `toId` (in grid order) to `on`, on top of the selection `base`. */
  paintRange(fromId, toId, on, base, index = new Map(this.rows.map((r, i) => [r[R.id], i]))) {
    const a = index.get(fromId), b = index.get(toId);
    if (a === undefined || b === undefined) return;
    this.selected.clear();
    for (const id of base) this.selected.add(id);
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) on ? this.selected.add(this.rows[i][R.id]) : this.selected.delete(this.rows[i][R.id]);
    this.showSelected();
  }

  setSelecting(on) {
    if (this.selecting === on) return;
    this.selecting = on;
    if (!on) { this.selected.clear(); this.anchor = null; this.endDrag(); }
    this.el.classList.toggle("selecting", on);
    this.render(true);
    this.onSelect(this.selected);
  }

  toggle(id) {
    this.anchor = id;
    this.selected.has(id) ? this.selected.delete(id) : this.selected.add(id);
    this.showSelected();
  }

  /** Take the ticks off, and stay in Select. */
  clearSelection() {
    this.selected.clear();
    this.anchor = null;
    this.showSelected();
  }

  /** Make the ticks on the photos and the bar's count say what is selected. Whatever changes `selected` ends here or in render(). */
  showSelected() {
    for (const t of this.el.querySelectorAll(".tile")) {
      const on = this.selected.has(Number(t.dataset.id));
      t.classList.toggle("selected", on);
      if (this.selecting) t.setAttribute("aria-pressed", String(on));
    }
    this.onSelect(this.selected);
  }

  selectAll(rows) {
    const all = rows.every((r) => this.selected.has(r[R.id]));
    for (const r of rows) all ? this.selected.delete(r[R.id]) : this.selected.add(r[R.id]);
    this.showSelected();
  }

  /** Apply live changes (compact rows). Returns true if anything visible changed. */
  patch(changed, { keepDeleted = false } = {}) {
    let touched = false, dropped = false; // dropped: a selected photo is gone, so nothing may be done to it from the bar
    for (const c of changed) {
      const id = c[R.id];
      const removed = !keepDeleted && c[R.flags] & 4;
      const i = this.rows.findIndex((r) => r[R.id] === id);
      if (removed) { if (i >= 0) { this.rows.splice(i, 1); touched = true; } dropped = this.selected.delete(id) || dropped; continue; }
      if (i >= 0) {
        if (JSON.stringify(this.rows[i]) !== JSON.stringify(c)) { this.rows[i] = c; touched = true; }
      } else { this.rows.push(c); touched = true; }
    }
    if (touched) {
      this.rows.sort(this.order);
      this.byId = new Map(this.rows.map((r) => [r[R.id], r]));
      this.render(true);
    }
    if (dropped) this.showSelected();
    return touched;
  }

  /** Scroll to a photo, outlining `mark` (e.g. the one a "near" list is centred on). */
  scrollToPhoto(id, mark = id) {
    this.mark = mark;
    const i = this.entryOf.get(id);
    if (i === undefined) return;
    for (const el of this.mounted.values()) el.remove(); // so the outline shows on a tile that is already up
    this.mounted.clear();
    window.scrollTo({ top: this.gridTop() + window.scrollY + this.tops[i] - window.innerHeight / 3 });
    this.update();
  }

  scrollToSection(key) {
    const i = this.secEntry.get(key);
    if (i === undefined) return;
    window.scrollTo({ top: this.gridTop() + window.scrollY + this.tops[i] - 110, behavior: "smooth" });
  }
}
