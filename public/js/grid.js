// Justified photo grid with sections (decades or upload days), lazy tiles and multi-select.
import { askedLabel } from "./lib/questions.js";
import { h, clear } from "./ui.js";
import { thumbUrl } from "./api.js";
import { decadeOf } from "./lib/dates.js";
import { shuffleSeed } from "./news.js";
import { uploadSection } from "./lib/uploadbatches.js";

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

export function sectionOf(row, sort, batches = null) {
  if (sort === "random") return { key: "all", label: null };
  // One section per upload batch (two uploads on one day stay apart); `batches` is { id: [startedAt, who] } once loaded.
  if (sort === "added" || sort === "upload") return uploadSection(row[R.batch], row[R.day], batches?.[row[R.batch]]);
  if (sort === "place" || sort === "place_desc") {
    const p = placeOf(row);
    return p ? { key: "p:" + p.toLowerCase(), label: p } : { key: "noplace", label: "No place" };
  }
  if (sort === "people") {
    const n = row[R.np] || 0;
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

const byPlace = (dir) => (a, b) => {
  const pa = placeOf(a), pb = placeOf(b);
  return (!pa) - (!pb) || dir * pa.localeCompare(pb, undefined, { sensitivity: "base", numeric: true }) || dateAsc(a, b);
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
  if (sort === "people") return (a, b) => (b[R.np] || 0) - (a[R.np] || 0) || dateAsc(a, b);
  return dateAsc;
}

export class Grid {
  /** askedFirst (the Needs info and Questions lists): photos with questions first, under their own heading, each labelled with what's asked. */
  constructor(container, { onOpen, onSelect, askedFirst = false, empty = "No photos here yet." }) {
    this.askedFirst = askedFirst;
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
    this.rowEls = new Map(); // photo id -> row element
    this.io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { this.fill(e.target); this.io.unobserve(e.target); }
    }, { rootMargin: "1200px 0px" });
    let w = 0;
    this.ro = new ResizeObserver(() => {
      const nw = this.el.clientWidth;
      if (Math.abs(nw - w) > 8) { w = nw; this.render(true); }
    });
    this.ro.observe(this.el);
  }

  destroy() { this.io.disconnect(); this.ro.disconnect(); }

  setData(rows, sort) {
    this.sort = sort;
    this.rows = [...rows].sort(compareRows(sort, this.askedFirst)); // the server's order may not match exactly (and changes merge in at the end)
    this.byId = new Map(rows.map((r) => [r[R.id], r]));
    for (const id of [...this.selected]) if (!this.byId.has(id)) this.selected.delete(id);
    this.render(false);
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
      const s = this.askedFirst && r[R.asked] ? { key: "asked", label: "❓ Questions" } : sectionOf(r, this.sort, this.batches);
      if (!cur || cur.key !== s.key) { cur = { ...s, rows: [] }; out.push(cur); }
      cur.rows.push(r);
    }
    return out;
  }

  /** Re-render; with keepAnchor, keep the photo at the top of the viewport in place. */
  render(keepAnchor = true) {
    let anchor = null, offset = 0;
    if (keepAnchor) {
      const top = [...this.el.querySelectorAll(".row")].find((r) => r.getBoundingClientRect().bottom > 60);
      if (top) { anchor = Number(top.dataset.first); offset = top.getBoundingClientRect().top; }
    }
    this.io.disconnect();
    this.rowEls.clear();
    const W = this.el.clientWidth || window.innerWidth;
    // Phones: rows about half the screen width tall, so a row holds at most two landscape photos or three portrait ones.
    const target = W < 600 ? W * 0.52 : W < 1100 ? 170 : 210;
    const frag = document.createDocumentFragment();
    for (const sec of this.sections()) {
      // Shuffled: one section with no heading (just "Select all" while selecting).
      const header = sec.label === null
        ? (this.selecting ? h("div.sec-head", { "data-key": sec.key }, h("span.spacer"), h("button.link", { type: "button", onclick: () => this.selectAll(sec.rows) }, "Select all")) : null)
        : h(this.sort === "upload" || this.sort === "added" ? "div.sec-head.upload-div" : "div.sec-head", { "data-key": sec.key },
          h("h2", sec.label), h("span.count", `${sec.rows.length}`),
          this.selecting ? h("button.link", { type: "button", onclick: () => this.selectAll(sec.rows) }, "Select all") : null);
      const body = h("div.sec-body");
      for (const line of layout(sec.rows, W, target)) {
        const row = h("div.row", { style: { height: `${line.height}px` } });
        row.items = line.items;
        row.dataset.first = line.items[0].row[R.id];
        for (const it of line.items) this.rowEls.set(it.row[R.id], row);
        body.append(row);
        this.io.observe(row);
      }
      frag.append(h("section.sec", { id: `sec-${sec.key}` }, header, body));
    }
    clear(this.el, frag);
    if (!this.rows.length) this.el.append(h("p.empty", this.emptyText));
    if (anchor !== null && this.rowEls.has(anchor)) {
      const r = this.rowEls.get(anchor);
      window.scrollBy(0, r.getBoundingClientRect().top - offset);
    }
  }

  fill(row) {
    clear(row, row.items.map(({ row: r, width }) => this.tile(r, width)));
  }

  tile(r, width) {
    const id = r[R.id];
    const flags = r[R.flags];
    const t = h(`button.tile${this.selected.has(id) ? ".selected" : ""}${flags & 2 ? ".flagged" : ""}${id === this.mark ? ".marked" : ""}`, {
      type: "button", style: { width: `${width}px` }, "data-id": id, "aria-label": `Photo ${id}`,
    },
      h("img", { src: thumbUrl(r[R.hash]), loading: "lazy", decoding: "async", alt: "", draggable: false }),
      flags & 1 ? h("span.badge.prov", { title: "Has suggested (unconfirmed) info" }) : null,
      flags & 2 ? h("span.badge.del", { title: "Flagged for deletion" }, "🗑") : null,
      flags & 8 || flags & 16 || flags & 32 ? h("span.badge.votes", flags & 8 ? h("span.star", { title: "Starred" }, "★") : null, flags & 16 ? h("span.down", { title: "Someone voted this down" }, "👎") : null,
        flags & 32 ? h("span.req", { title: "Someone asked for a better copy, or for the original to be kept" }, "🛠") : null) : null,
      // What's been asked about: spelled out in the questions lists, just a ❓ elsewhere.
      r[R.asked] ? (this.askedFirst ? h("span.q-pill", `❓ ${askedLabel(r[R.asked])}`) : h("span.badge.q-badge", { title: `Someone asked: ${askedLabel(r[R.asked])}` }, "❓")) : null,
      h("span.check"));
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
    // Touch drags stay on this tile's listeners even after a re-render replaces it, so handle them here, not on the grid.
    t.addEventListener("touchmove", (e) => {
      if (!this.drag?.touch) return;
      e.preventDefault(); // slide to select instead of scrolling
      this.dragTo(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: false });
    const touchEnd = () => { if (this.drag?.touch) this.endDrag(); };
    t.addEventListener("touchend", touchEnd);
    t.addEventListener("touchcancel", touchEnd);
    t.addEventListener("contextmenu", (e) => { if (longPressed) e.preventDefault(); });
    t.addEventListener("click", (e) => {
      if (longPressed) { longPressed = false; return; }
      if (this.dragJustEnded) return; // the click that ends a mouse drag
      if (e.shiftKey && this.selecting && this.anchor != null && this.anchor !== id && this.byId.has(this.anchor)) {
        this.paintRange(this.anchor, id, !this.selected.has(id), new Set(this.selected));
        this.anchor = id;
      } else if (this.selecting || e.shiftKey || e.metaKey || e.ctrlKey) { this.setSelecting(true); this.toggle(id); }
      else this.onOpen(id);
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
    this.drag = { start: id, cur: id, on: !this.selected.has(id), base: new Set(this.selected), index, x, y, x0: x, y0: y, touch };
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
    this.anchor = this.drag.cur;
    this.drag = null;
  }

  /** Set every photo from `fromId` to `toId` (in grid order) to `on`, on top of the selection `base`. */
  paintRange(fromId, toId, on, base, index = new Map(this.rows.map((r, i) => [r[R.id], i]))) {
    const a = index.get(fromId), b = index.get(toId);
    if (a === undefined || b === undefined) return;
    this.selected.clear();
    for (const id of base) this.selected.add(id);
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) on ? this.selected.add(this.rows[i][R.id]) : this.selected.delete(this.rows[i][R.id]);
    this.el.querySelectorAll(".tile").forEach((t) => t.classList.toggle("selected", this.selected.has(Number(t.dataset.id))));
    this.onSelect(this.selected);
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
    this.el.querySelector(`.tile[data-id="${id}"]`)?.classList.toggle("selected", this.selected.has(id));
    this.onSelect(this.selected);
  }

  selectAll(rows) {
    const all = rows.every((r) => this.selected.has(r[R.id]));
    for (const r of rows) all ? this.selected.delete(r[R.id]) : this.selected.add(r[R.id]);
    this.el.querySelectorAll(".tile").forEach((t) => t.classList.toggle("selected", this.selected.has(Number(t.dataset.id))));
    this.onSelect(this.selected);
  }

  /** Apply live changes (compact rows). Returns true if anything visible changed. */
  patch(changed, { keepDeleted = false } = {}) {
    let touched = false;
    for (const c of changed) {
      const id = c[R.id];
      const removed = !keepDeleted && c[R.flags] & 4;
      const i = this.rows.findIndex((r) => r[R.id] === id);
      if (removed) { if (i >= 0) { this.rows.splice(i, 1); touched = true; } continue; }
      if (i >= 0) {
        if (JSON.stringify(this.rows[i]) !== JSON.stringify(c)) { this.rows[i] = c; touched = true; }
      } else { this.rows.push(c); touched = true; }
    }
    if (touched) {
      this.rows.sort(compareRows(this.sort, this.askedFirst));
      this.byId = new Map(this.rows.map((r) => [r[R.id], r]));
      this.render(true);
    }
    return touched;
  }

  /** Scroll to a photo, outlining `mark` (e.g. the one a "near" list is centred on). */
  scrollToPhoto(id, mark = id) {
    this.mark = mark;
    const row = this.rowEls.get(id);
    if (!row) return;
    this.fill(row);
    window.scrollTo({ top: row.getBoundingClientRect().top + window.scrollY - window.innerHeight / 3 });
  }

  scrollToSection(key) {
    const el = this.el.querySelector(`#sec-${CSS.escape(key)}`);
    if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 110, behavior: "smooth" });
  }
}

/** Greedy justified layout: fill rows to the container width at roughly the target height. */
function layout(rows, W, target) {
  const lines = [];
  let cur = [], sum = 0;
  for (const r of rows) {
    const aspect = Math.min(Math.max(r[R.w] / r[R.h], 0.4), 3.5);
    cur.push({ row: r, aspect });
    sum += aspect;
    const width = sum * target + GAP * (cur.length - 1);
    if (width >= W) {
      const height = (W - GAP * (cur.length - 1)) / sum;
      lines.push(finish(cur, height, W));
      cur = []; sum = 0;
    }
  }
  if (cur.length) lines.push(finish(cur, target, null));
  return lines;
}

function finish(items, height, W) {
  let used = 0;
  const out = items.map((it, i) => {
    let width = Math.floor(it.aspect * height);
    if (W && i === items.length - 1) width = W - used - GAP * i; // absorb rounding in the last tile
    used += width;
    return { row: it.row, width };
  });
  return { height: Math.round(height), items: out };
}
