// The photo panel's RAW file section, the one place a RAW is downloaded from: Attach RAW… when there is none, Download RAW with
// Replace RAW… and Remove for an attached RAW, and Download RAW only (nothing to replace or attach) for a RAW in the RAW archive,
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
const buttons = (el) => el.all((e) => e.tag === "button").map((b) => b.textContent.trim());
const editor = readFileSync(new URL("../public/js/editor.js", import.meta.url), "utf8");

test("no RAW: says so, and Attach RAW… for uploaders only", () => {
  const el = draw({});
  assert.match(el.textContent, /No RAW file kept with this photo/);
  assert.deepEqual(buttons(el), ["Attach RAW…"]);
  assert.deepEqual(links(el), []);
  assert.equal(draw({}, { canAttach: false }), null);
});

test("only in the RAW archive: name, size, where it is kept and Download RAW; no Replace and no Attach, for anyone", () => {
  for (const o of [{}, { canAttach: false, canRemove: false }]) {
    const el = draw({ raw_archive: ARCH }, o);
    assert.match(el.textContent, /IMG_1\.CR2/);
    assert.match(el.textContent, /23\.5 MB/);
    assert.match(el.textContent, /Kept in the RAW archive/);
    assert.doesNotMatch(el.textContent, /No RAW file/);
    assert.deepEqual(links(el), [["Download RAW", "/api/photos/75/raw-archive"]]);
    assert.deepEqual(buttons(el), [], "nothing that could look like it changes the archive");
  }
});

test("attached RAW: Download RAW gets the attached file, with Replace RAW… and Remove; a copy in the archive is noted", () => {
  const el = draw({ raw: ATT, raw_archive: ARCH });
  assert.equal(archivedRaw({ raw: ATT, raw_archive: ARCH }), null, "the same file in both places is one RAW");
  assert.deepEqual(links(el), [["Download RAW", "/api/files/7/download"]]);
  assert.deepEqual(buttons(el), ["Replace RAW…", "Remove"]);
  assert.match(el.textContent, /copy is also kept in the RAW archive/);
  const plain = draw({ raw: ATT });
  assert.deepEqual(buttons(plain), ["Replace RAW…", "Remove"]);
  assert.doesNotMatch(plain.textContent, /archive/);
  // a view-only visitor allowed RAWs: just the download
  assert.deepEqual(buttons(draw({ raw: ATT }, { canAttach: false, canRemove: false })), []);
});

test("attached and archived are different files: the attached one is the download, the archived one is linked by name", () => {
  const el = draw({ raw: ATT, raw_archive: { ...ARCH, name: "IMG_1.DNG", ext: "dng" } });
  assert.deepEqual(links(el), [["IMG_1.DNG (23.5 MB)", "/api/photos/75/raw-archive"], ["Download RAW", "/api/files/7/download"]]);
  assert.match(el.textContent, /also holds a different file/);
  assert.deepEqual(buttons(el), ["Replace RAW…", "Remove"]);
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
