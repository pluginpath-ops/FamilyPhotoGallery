// The Family view's panel on a phone: its collapsed bar shows the face, the name with "Photos of <name>" under it, and the
// "Show family" button without opening the panel. A source-level check (the page itself needs a browser).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const js = readFileSync(new URL("../public/js/family-page.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
const head = js.slice(js.indexOf('h("div.side-head.person-head"'), js.indexOf("sugg.some((x) => x.id === sel"));

test("the head holds the name, the photos link under it, and the Show family button", () => {
  assert.ok(head.indexOf('h("h2", p.name)') < head.indexOf("a.photos-link"), "the link follows the name");
  assert.ok(head.indexOf("a.photos-link") < head.indexOf("button.primary.show-family"), "the button comes last, on the right");
  assert.ok(head.includes('div.side-name'), "an element of its own for the name, so more lines can join it");
});
test("neither is repeated lower in the panel", () => {
  assert.equal(js.split("button.primary.show-family").length, 2);
  assert.equal(js.split('"Show their family"').length, 1);
  assert.equal(js.split("`Just ${").length, 1, "no second 'just them' photos link");
});
test("the collapsed bar keeps the button at full tap height, and only hides the dates", () => {
  const phone = css.slice(css.indexOf(".family-side .person-head { flex-wrap: nowrap;"));
  assert.match(phone, /\.show-family \{[^}]*min-height: var\(--control-h\)/);
  assert.match(css, /\.family-side:not\(\.open\) \.side-head p \{?[^{]*display: none|\.family-side:not\(\.open\) \.side-head p, /);
  assert.ok(!/:not\(\.open\)[^{]*\.photos-link[^{]*\{[^}]*display: none/.test(css), "the link isn't hidden when collapsed");
});

test("the drawing's pointer handling: a touch lands on its face or card, so losing that capture must not end the drag", () => {
  assert.match(js, /e\.type === "lostpointercapture" && e\.target !== svg\) return;/);
});

test("the handle is a real button, and the open list keeps its scrolling", () => {
  assert.match(js, /h\("button\.sheet-grab", \{ type: "button", "aria-expanded"/);
  assert.match(js, /if \(!grabbing && isOpen\(\) && !e\.target\.closest\("\.sheet-grab, \.person-head, \.sheet-toggle"\)\) return;/);
  assert.match(css, /\.family-side:not\(\.open\), \.family-side\.open \.sheet-grab[^{]*\{ touch-action: none; \}/);
  assert.match(js, /!still\.matches && Math\.abs\(to - from\) > 1 && side\.animate/, "no animation with reduced motion");
  assert.match(js, /side\.style\.transform = `translateY\(\$\{sheetResist\(/, "follows the finger by transform");
  assert.ok(!/sheetMs|animate/.test(css), "nothing animates height");
});
