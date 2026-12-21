// The photo panel's RAW file section, the one place a RAW is downloaded from: Attach RAW… when there is none, Download with
// Replace… and Remove for an attached RAW, and Download only (nothing to replace or attach) for a RAW in the RAW archive,
// which the site can only read. Also: the download row (Download / Full / HD) has no RAW, and wraps instead of running past the
// panel's edge (docs/design.md, "Page edges": buttons that don't fit).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// A tiny stand-in for the DOM, enough for h(): elements with classes, attributes, children and text.
class Node {}
class El extends Node {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.attrs = {}; this.style = {}; this.classList = { list: [], add: (c) => this.classList.list.push(c) }; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  addEventListener() {}
  append(...c) { this.children.push(...c); }
  get textContent() { return this.children.map((c) => c.textContent).join(" "); }
  set textContent(v) { this.children = [new Text(v)]; }
  all(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) if (c instanceof El) c.all(pred, out); return out; }
}
class Text extends Node { constructor(t) { super(); this.textContent = t; } }
globalThis.Node = Node;
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
globalThis.addEventListener ??= () => {};
globalThis.document = { createElement: (t) => new El(t), createElementNS: (_, t) => new El(t), createTextNode: (t) => new Text(t), querySelector: () => null };
const { rawField, archivedRaw } = await import("../public/js/files.js");
const { state } = await import("../public/js/api.js");
state.me = { is_admin: true, can_upload: true, status: "trusted" };

const ARCH = { name: "IMG_1.CR2", ext: "cr2", bytes: 23_500_000 };
const ATT = { id: 7, name: "IMG_1.CR2", ext: "cr2", bytes: 23_500_000, pending: false };
const draw = (photo, o = {}) => rawField({ id: 75, raw: null, raw_archive: null, ...photo }, { canAttach: true, canRemove: true, onChange() {}, ...o });
const links = (el) => el.all((e) => e.tag === "a").map((a) => [a.textContent.trim(), a.attrs.href]);
const buttons = (el) => el.all((e) => e.tag === "button" && !e.classList.list.includes("raw-info")).map((b) => b.textContent.trim());
const tip = (el) => el.all((e) => e.classList.list.includes("raw-info"))[0]?.attrs["data-tip"] ?? null;
const editor = readFileSync(new URL("../public/js/editor.js", import.meta.url), "utf8");
const DL = "Download 23.5 MB"; // the size is inside the button, like the photo's sizes

test("no RAW: one short line by the heading, 'None · Attach RAW' (a link), for uploaders only; no big button", () => {
  const el = draw({});
  const head = el.children[0];
  assert.equal(head.textContent.replace(/\s+/g, " ").trim(), "RAW file None · Attach RAW");
  const link = el.all((e) => e.tag === "button")[0];
  assert.deepEqual(link.classList.list.includes("link") || link.className.includes("link"), true, "a text link, not a button");
  assert.equal(el.all((e) => e.classList.list.includes("raw-actions")).length, 0);
  assert.deepEqual(links(el), []);
  assert.equal(tip(el), null);
  assert.equal(draw({}, { canAttach: false }), null);
});

test("only in the RAW archive: Download with its size, an ⓘ saying where it is kept, no file name, no Replace or Attach, for anyone", () => {
  for (const o of [{}, { canAttach: false, canRemove: false }]) {
    const el = draw({ raw_archive: ARCH }, o);
    assert.deepEqual(links(el), [[DL, "/api/photos/75/raw-archive"]]);
    assert.equal(tip(el), "Kept in a separate archive.");
    assert.doesNotMatch(el.textContent, /IMG_1\.CR2|No RAW file/, "the name is not shown (it is the download's name and the button's tooltip)");
    assert.deepEqual(buttons(el), [], "nothing that could look like it changes the archive");
  }
});

test("attached RAW: Download (with its size) gets the attached file, with Replace… and Remove; a copy in the archive is in the ⓘ", () => {
  const el = draw({ raw: ATT, raw_archive: ARCH });
  assert.equal(archivedRaw({ raw: ATT, raw_archive: ARCH }), null, "the same file in both places is one RAW");
  assert.deepEqual(links(el), [[DL, "/api/files/7/download"]]);
  assert.deepEqual(buttons(el), ["Replace…", "Remove"]);
  assert.equal(tip(el), "A copy is also kept in a separate archive.");
  const plain = draw({ raw: ATT });
  assert.deepEqual(buttons(plain), ["Replace…", "Remove"]);
  assert.equal(tip(plain), null);
  assert.doesNotMatch(plain.textContent, /archive|IMG_1/);
  assert.match(draw({ raw: { ...ATT, pending: true } }).textContent, /Waiting for the admin/);
  // a view-only visitor allowed RAWs: just the download
  assert.deepEqual(buttons(draw({ raw: ATT }, { canAttach: false, canRemove: false })), []);
});

test("attached and archived are different files: the attached one is the download, the archived one is linked by name", () => {
  const el = draw({ raw: ATT, raw_archive: { ...ARCH, name: "IMG_1.DNG", ext: "dng" } });
  assert.deepEqual(links(el), [["IMG_1.DNG (23.5 MB)", "/api/photos/75/raw-archive"], [DL, "/api/files/7/download"]]);
  assert.match(el.textContent, /also holds a different RAW/);
  assert.deepEqual(buttons(el), ["Replace…", "Remove"]);
});

test("the ⓘ adds no height to its heading, and has a 44 px tap area on touch screens", () => {
  const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
  // A button is 38 px tall by default; the ⓘ is 16 px and its heading line as tall as a plain one ("Other sizes").
  assert.match(css, /^\.raw-info \{[^}]*min-height: 0; height: 1rem; padding: 0;/m);
  assert.match(css, /^\.raw-field > \.lbl-row \{ min-height: 0; \}/m);
  const touch = css.slice(css.indexOf("/* ---------- touch targets"));
  assert.match(touch, /\.raw-info::after \{ content: ""; position: absolute; inset: calc\(\(var\(--control-h\) - 100%\) \/ -2\); \}/);
});

test("Other sizes has its heading on every screen", () => {
  assert.match(editor, /h\("div\.field\.dl-more", h\("span\.lbl", "Other sizes"\),/);
});

test("edit pane: Other sizes and the RAW are folded into Downloads, first in the More list (above Ask for a better copy), like History", () => {
  assert.match(editor, /const downloads = fold\("download", hasRaw \? "Downloads · with RAW" : "Downloads", h\("div\.dl-fold", otherSizes\(photo\), raw\)\);/);
  assert.match(editor, /h\("section\.info-group\.more-list",\s*downloads,\s*requestRows\(photo, onChange\),/);
  const thisPhoto = editor.slice(editor.indexOf('const thisPhoto = h("section.info-group"'), editor.indexOf("const strips = nearbyStrip"));
  assert.doesNotMatch(thisPhoto, /otherSizes|rawField/, "This photo keeps only Rotate, Delete and the duplicates hint");
  assert.match(editor, /downloads\.open = downloadsOpen;/); // stays open across the pane's rebuilds once opened
});

test("the download row has the photo's sizes only (Download / Full / HD), and the read-only view shows the RAW section", () => {
  const sizes = editor.slice(editor.indexOf("function otherSizes("), editor.indexOf("function renderReadOnly("));
  assert.doesNotMatch(sizes, /raw/i);
  assert.match(sizes, /view\("original", "Full"/);
  assert.doesNotMatch(sizes, /"Original"/);
  assert.match(editor, /h\("div\.info-actions", otherSizes\(photo, \{ primary: true \}\), rawField\(photo, \{ canAttach: false, canRemove: false/);
});

test("the download row wraps on a narrow panel, and each button keeps its label whole", () => {
  const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
  const rule = (sel) => (new RegExp(`^${sel.replace(/[.()]/g, "\\$&")} \\{([^}]*)\\}`, "m").exec(css) || [])[1] || "";
  assert.match(rule(".dl-more .dl-group"), /flex-wrap: wrap/);
  const btn = rule(".dl-more .dl-btn, a.button.dl-view");
  assert.match(btn, /flex: 1 1 auto/, "buttons size to their label and grow to fill their line, so a full line ends at the panel's edge");
  assert.match(btn, /max-width: 100%/);
  assert.doesNotMatch(btn, /flex: 1 1 0/, "a zero basis squeezes the buttons onto one line and the labels spill past the edge");
  assert.match(css, /\.info\.read-only \.dl-more, \.info\.read-only \.raw-field \{ order: 2; \}/);
});

test("the RAW buttons share one line (they fit with room to spare on a 320 px phone) and wrap rather than clip if text is huge", () => {
  const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
  assert.match(css, /^\.raw-actions \{ display: flex; flex-wrap: wrap; gap: 0\.25rem; \}/m);
  assert.match(css, /^\.raw-actions > \.button, \.raw-actions > button \{ flex: 1 1 auto; min-width: 0; padding-left: 0\.25rem; padding-right: 0\.25rem; white-space: nowrap;/m);
  const el = draw({ raw: ATT });
  const row = el.all((e) => e.classList.list.includes("raw-actions"))[0];
  assert.deepEqual(row.children.filter((c) => c.tag === "a" || c.tag === "button").map((c) => c.textContent.trim()), [DL, "Replace…", "Remove"]);
  assert.ok(!row.children.some((c) => c.attrs?.role === "status"), "the upload status line sits under the buttons, not in their line");
});
