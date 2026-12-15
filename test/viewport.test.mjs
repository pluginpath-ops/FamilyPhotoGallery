// The keyboard maths (lib/viewport.js), the listeners that apply it (viewport.js, with a fake window), and the CSS that uses it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { measureViewport, MIN_HEIGHT } from "../public/js/lib/viewport.js";
import { watchViewport } from "../public/js/viewport.js";

test("no keyboard: the layout is left alone", () => {
  assert.deepEqual(measureViewport({ innerHeight: 852, height: 852 }), { keyboard: false, height: 852, top: 0, photo: 0 });
});
test("the address bar collapsing is not a keyboard", () => {
  assert.equal(measureViewport({ innerHeight: 800, height: 852 }).keyboard, false);
  assert.equal(measureViewport({ innerHeight: 852, height: 760 }).keyboard, false); // 92px difference
});
test("keyboard up: the visible height, and room for a strip of photo when there is plenty", () => {
  const m = measureViewport({ innerHeight: 852, height: 520, offsetTop: 0 });
  assert.deepEqual(m, { keyboard: true, height: 520, top: 0, photo: 80 });
});
test("keyboard up on a small phone: no photo, the panel takes the lot", () => {
  const m = measureViewport({ innerHeight: 568, height: 280 });
  assert.equal(m.keyboard, true);
  assert.equal(m.height, 280);
  assert.equal(m.photo, 0);
});
test("the browser has panned the page: the layer follows offsetTop, never past the bottom", () => {
  assert.equal(measureViewport({ innerHeight: 852, height: 500, offsetTop: 120 }).top, 120);
  assert.equal(measureViewport({ innerHeight: 852, height: 500, offsetTop: 900 }).top, 352);
  assert.equal(measureViewport({ innerHeight: 852, height: 500, offsetTop: -5 }).top, 0);
});
test("tiny or missing heights never collapse the layer", () => {
  assert.equal(measureViewport({ innerHeight: 852, height: 30 }).height, MIN_HEIGHT);
  assert.equal(measureViewport({ innerHeight: 852, height: 0 }).keyboard, false);
  assert.equal(measureViewport({ innerHeight: 852 }).keyboard, false);
  assert.equal(measureViewport({ innerHeight: 0, height: 0 }).keyboard, false);
});
test("pinch-zoomed in is not a keyboard", () => {
  assert.equal(measureViewport({ innerHeight: 852, height: 400, scale: 2 }).keyboard, false);
});
test("a larger text size keeps the photo threshold in rem", () => {
  assert.equal(measureViewport({ innerHeight: 900, height: 500, rem: 20 }).photo, 0); // 500 < 28 * 20
  assert.equal(measureViewport({ innerHeight: 900, height: 600, rem: 20 }).photo, 100);
});

function fakeWin(innerHeight, vv) {
  const listeners = {}, vvl = {}, props = new Map(), classes = new Set();
  const root = {
    style: { setProperty: (k, v) => props.set(k, v), removeProperty: (k) => props.delete(k) },
    classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
  };
  const win = {
    innerHeight, scrollY: 0, scrolled: 0, visualViewport: { ...vv, addEventListener: (t, f) => (vvl[t] = f), removeEventListener() {} },
    addEventListener: (t, f) => (listeners[t] = f), removeEventListener() {}, getComputedStyle: () => ({ fontSize: "16px" }),
    setTimeout: () => 0, clearTimeout() {}, scrollTo() { win.scrolled++; win.scrollY = 0; },
  };
  const doc = { documentElement: root, addEventListener: (t, f) => (listeners["d" + t] = f), removeEventListener() {}, querySelector: () => ({}) };
  return { win, doc, props, classes, vvl };
}

test("watchViewport sets the variables with the keyboard up, removes them when it goes, and puts the page back at the top", () => {
  const { win, doc, props, classes, vvl } = fakeWin(852, { height: 852, offsetTop: 0, scale: 1 });
  watchViewport(win, doc);
  assert.equal(props.size, 0);
  assert.equal(classes.has("kb-up"), false);
  win.visualViewport.height = 500; win.visualViewport.offsetTop = 40; win.scrollY = 40;
  vvl.resize();
  assert.equal(props.get("--vv-h"), "500px");
  assert.equal(props.get("--vv-top"), "40px");
  assert.equal(props.get("--vv-photo"), "80px");
  assert.ok(classes.has("kb-up") && !classes.has("kb-nophoto"));
  assert.equal(win.scrolled, 1);
  win.visualViewport.height = 300; vvl.scroll();
  assert.ok(classes.has("kb-nophoto"));
  win.visualViewport.height = 852; win.visualViewport.offsetTop = 0; vvl.resize();
  assert.equal(props.size, 0);
  assert.equal(classes.has("kb-up"), false);
});

const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
test("CSS: with the keyboard up the viewer sits over the visible area and the panel keeps clear of it", () => {
  assert.match(css, /html\.kb-up \.lb \{[^}]*top: var\(--vv-top, 0px\)[^}]*height: var\(--vv-h, 100dvh\)/);
  assert.match(css, /html\.kb-up \.lb-info \{[^}]*max-height: calc\(var\(--vv-h, 100dvh\) - var\(--vv-photo, 0px\)\)[^}]*padding-bottom: 1.5rem/);
  assert.match(css, /html\.kb-nophoto \.lb-main \{ display: none; \}/);
  assert.match(css, /html\.kb-up dialog\.dlg \{[^}]*max-height: calc\(var\(--vv-h, 100dvh\) - 1rem\)/);
  // phones upright only: the rules sit inside the portrait media query
  assert.match(css, /@media \(max-width: 860px\) and \(orientation: portrait\) \{\n  html\.kb-up \.lb \{/);
});

test("keyboard up: a dialog's buttons wrap, never run off the side where the left ones can't be reached", () => {
  const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
  const rules = css.split("\n").filter((l) => /^html\.kb-up dialog\.dlg \.dlg-actions/.test(l));
  assert.ok(rules.length >= 2);
  for (const r of rules) assert.doesNotMatch(r, /nowrap|overflow-x/);
});
