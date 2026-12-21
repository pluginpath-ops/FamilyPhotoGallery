// The phone layout of the viewer: a tall photo must not push the edit panel off the bottom of the screen.
// (Found in a real browser at 375x812 with a 600x2400 photo: .lb-main grew to the photo's height.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
const phone = css.slice(css.indexOf("@media (max-width: 860px) and (orientation: portrait) {\n  .lb { flex-direction"));
const block = (sel) => [...phone.slice(0, phone.indexOf("\n}\n")).matchAll(new RegExp(`^\\s*${sel} \\{([^}]*)\\}`, "gm"))].map((m) => m[1]).join(" ");

test("phone viewer: the photo column can shrink below the photo's height", () => {
  assert.match(block("\\.lb-main"), /min-height: 0/);
  assert.match(block("\\.lb"), /overflow: hidden/);
});

test("phone viewer: the edit panel is capped to the dynamic viewport and scrolls", () => {
  const info = block("\\.lb-info");
  assert.match(info, /max-height: 62dvh/);
  assert.match(info, /max-height: 62vh/); // fallback for browsers without dvh
  assert.match(info, /min-height: 0/);
  assert.match(info, /safe-area-inset-bottom/);
  assert.match(css, /\.lb-info \{[^}]*overflow-y: auto/);
});

test("phone viewer: Edit sits beside the prompts over the photo (no bar), prompts scroll sideways, and the top bar has no Download", () => {
  assert.match(block("\\.lb-caption"), /position: absolute/);
  assert.match(block("\\.lb-caption"), /background: none/);
  assert.match(block("\\.lb-facts"), /flex-wrap: nowrap/);
  assert.match(block("\\.lb-facts"), /overflow-x: auto/);
  assert.match(block("\\.lb-fact"), /rgba\(0,0,0,\.5\)/);
  assert.match(block("\\.lb-edit-cap"), /display: inline-flex/);
  assert.match(block("\\.lb-top \\.lb-edit"), /display: none/);
  assert.doesNotMatch(readFileSync(new URL("../public/js/lightbox.js", import.meta.url), "utf8"), /lb-dl/); // Download is under Other sizes, on every screen
});

test("phone viewer: a top-right button hides everything but itself and the close button", () => {
  assert.match(block("\\.lb-bare-btn"), /display: inline-flex/);
  assert.match(phone, /\.lb\.lb-bare \.lb-top > :not\(:first-child\):not\(\.spacer\):not\(\.lb-bare-btn\)/);
  assert.match(css, /\.lb-edit-cap, \.lb-bare-btn \{ display: none; \}/); // desktop: none of these
});

test("edit pane, on every screen: the details, then This photo, Around then and the More list, in that order", () => {
  const editor = readFileSync(new URL("../public/js/editor.js", import.meta.url), "utf8");
  assert.match(editor, /dateField, h\("div\.who-block", peopleField, facesRow, facesAgain\), placeField, caption, tagsField, albumsField, storiesField,\s*(\/\/[^\n]*\n\s*)?thisPhoto, around, more\)/);
  assert.match(editor, /h\("h3\.lbl", "This photo"\)/);
  assert.match(editor, /iconButton\("rotl", "Turn left"/);
  assert.match(editor, /iconButton\("rotr", "Turn right"/);
  assert.match(css, /^\.info-actions \{ display: contents; \}/m); // the read-only view keeps its order rules
  assert.doesNotMatch(editor, /downloadButtons|"Download"\), h\("a\.link"/); // one set of buttons, not a second one for wide screens
});

test("the pane builds the sizes (Orig. / Full / HD downloads) and the lightbox the hide button", () => {
  const editor = readFileSync(new URL("../public/js/editor.js", import.meta.url), "utf8");
  const lb = readFileSync(new URL("../public/js/lightbox.js", import.meta.url), "utf8");
  assert.match(editor, /"Other sizes"/); // read-only view
  assert.match(editor, /src \? dl\("source", "Orig\."/); // only a format browsers don't show (HEIC) has an Orig.
  assert.match(editor, /dl\("original", "Full"/);
  assert.doesNotMatch(editor, /target: "_blank"/); // the sizes are downloads, not new tabs: the viewer already shows the photo
  assert.match(lb, /toggleBare/);
  assert.match(lb, /dragScrollFacts/); // a mouse drags the prompts row sideways
  assert.match(editor, /Math\.max\(photo\.width, photo\.height\) > 2048\) \? dl\("display", "HD"/); // only when there is a real HD copy
  assert.match(editor, /primary \? "\.primary" : ""/); // Full is the action only in the read-only view; while editing that's Done
  assert.match(editor, /const dl = [\s\S]{0,400}?icon\("download"\)/); // every size has the download icon
});

test("phone edit pane with the keyboard up (portrait): the panel takes nearly the whole short screen, and focused fields scroll clear of the header", () => {
  assert.match(css, /@media \(max-width: 860px\) and \(orientation: portrait\) and \(max-height: 520px\) \{\s*\.lb-info \{ max-height: calc\(100vh - 3\.5rem\); max-height: calc\(100dvh - 3\.5rem\)/);
  assert.match(block("\\.lb-info"), /scroll-padding-top/);
});

test("phone on its side keeps the side panel: the phone layout is portrait only", () => {
  assert.match(css, /@media \(max-width: 860px\) and \(orientation: portrait\) \{\n  \.lb \{ flex-direction: column; \}/);
  assert.match(readFileSync(new URL("../public/js/lightbox.js", import.meta.url), "utf8"), /matchMedia\("\(max-width: 860px\) and \(orientation: portrait\)"\)/);
  assert.doesNotMatch(css, /orientation: landscape\) and \(max-height/); // no separate full-screen panel for landscape
});

test("desktop and landscape: the When/Who/Where prompts stack on the right, right-aligned", () => {
  assert.match(css, /@media \(min-width: 861px\), \(orientation: landscape\) \{\s*\.lb-caption \{ left: auto;[^}]*background: none;[^}]*\}\s*\.lb-facts \{[^}]*flex-direction: column; align-items: flex-end;/);
});

test("desktop and landscape: with the panel open, the photo's buttons move to the top of the panel", () => {
  const lb = readFileSync(new URL("../public/js/lightbox.js", import.meta.url), "utf8");
  assert.match(lb, /placeActions\(\) \{\s*if \(this\.infoOpen && !this\.phone\(\)\)/);
  assert.match(css, /\.lb-info > \.lb-actions \{ position: sticky; top: 0;/);
});
