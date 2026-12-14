import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { contrast, fitColor, roleColors, toOklch, THEME_BG } from "../public/js/lib/colors.js";

// The 10 default site colours, read from src/webapp.js so the test follows the list.
const webapp = readFileSync(new URL("../src/webapp.js", import.meta.url), "utf8");
const PALETTE = JSON.parse(webapp.match(/const PALETTE = (\[[^\]]*\])/)[1]);
// Plus awkward picks: pure yellow, lime, near-white, near-black, the dog site's orange, today's blue.
const COLOURS = [...PALETTE, "#ffeb3b", "#c0ca33", "#f5f5f5", "#111111", "#E07A30", "#3a6ff7"];
const hue = (hex) => (toOklch(hex)[2] * 180 / Math.PI + 360) % 360;

test("the palette is the 10 site colours", () => assert.equal(PALETTE.length, 10));

test("contrast is the WCAG ratio", () => {
  assert.equal(contrast("#ffffff", "#000000").toFixed(2), "21.00");
  assert.equal(contrast("#000000", "#ffffff").toFixed(2), "21.00");
  assert.equal(contrast("#3a6ff7", "#ffffff").toFixed(2), "4.38");
  assert.equal(contrast("#777", "#777"), 1);
});

test("fitColor leaves a colour that already passes alone, and moves one that doesn't until it does", () => {
  assert.equal(fitColor("#0F766E", "#ffffff", 4.5, true), "#0f766e");
  const darker = fitColor("#3a6ff7", "#ffffff", 4.6, true);
  assert.notEqual(darker, "#3a6ff7");
  assert.ok(contrast(darker, "#ffffff") >= 4.5);
  const lighter = fitColor("#1a1a40", "#16171a", 4.6, false);
  assert.ok(contrast(lighter, "#16171a") >= 4.5);
});

for (const theme of ["light", "dark"]) {
  test(`every role pair passes in the ${theme} theme`, () => {
    const bg = THEME_BG[theme];
    for (const c of COLOURS) {
      const r = roleColors(c, theme);
      const at = (what, n, min) => assert.ok(n >= min, `${c} ${theme} ${what}: ${n.toFixed(2)} < ${min}`);
      at("text on bg", contrast(r.text, bg), 4.5);
      at("on on fill", contrast(r.on, r.fill), 4.5);
      at("onTint on tint", contrast(r.onTint, r.tint), 4.5);
      at("line on bg", contrast(r.line, bg), 3);
      for (const v of Object.values(r)) assert.match(v, /^#[0-9a-f]{6}$/);
    }
  });
}

test("a darkened pure yellow leans to amber, not olive", () => {
  for (const c of ["#ffeb3b", "#ffff00"]) {
    const r = roleColors(c, "light");
    for (const k of ["text", "onTint", "line"]) assert.ok(hue(r[k]) <= 80, `${c} ${k} ${r[k]} hue ${hue(r[k]).toFixed(0)}°`);
  }
});

test("today's defaults give the approved values (docs/plans/design-pass/mockups/roles.css)", () => {
  assert.deepEqual(roleColors("#3a6ff7", "light"), { text: "#3568f0", fill: "#3568f0", on: "#ffffff", tint: "#e5ecfe", onTint: "#2d5ee5", line: "#3a6ff7" });
  assert.deepEqual(roleColors("#f5a524", "light"), { text: "#9f6806", fill: "#f5a524", on: "#14161a", tint: "#fef3e3", onTint: "#976308", line: "#cb8501" });
  assert.deepEqual(roleColors("#E07A30", "dark"), { text: "#e07a30", fill: "#e07a30", on: "#14161a", tint: "#3e2b1e", onTint: "#e37d34", line: "#e07a30" });
});
