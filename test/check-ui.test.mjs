// The rules check (scripts/check-ui.mjs): each rule fires on the thing it names, and not on comments or the shared piece's own use.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RULES, stripComments, calls, moduleProblems, smallType } from "../scripts/check-ui.mjs";

const fires = (rule, code) => RULES.find(([name]) => name === rule)[2](stripComments(code)).length;

test("comments are blanked, strings and regexes are not", () => {
  const out = stripComments('const a = "// not a comment"; // Tap here\n/* alert(1) */ const r = /["\']/g; const t = `x ${"}"} // y`;');
  assert.ok(out.includes('"// not a comment"') && out.includes('/["\']/g') && out.includes("} // y`"));
  assert.ok(!out.includes("Tap here") && !out.includes("alert"));
  assert.equal(out.split("\n").length, 2);
});

test("each rule fires on what it forbids, and only that", () => {
  const cases = [
    ["own-dialog", 'h("dialog.mine", x); el.showModal();', 'dialog("Title", h("p"));'],
    ["browser-box", 'if (window.confirm("x")) alert("y");', 'installPrompt.prompt(); confirm(true);'],
    ["picker-in-label", 'const p = chipList(items, {}); h("label.field", h("span", "Who"), p);', 'const p = chipList(items, {}); pickerField("Who", p); h("label.field", h("span", "p"));'],
    ["own-tick-row", 'h("label.mine", h("input", { type: "checkbox" }), "Yes");', 'tickRow(h("input", { type: "checkbox" }), "Yes"); h("label.tickrow", h("input", { type: "radio" }));'],
    ["input-without-type", 'h("input", { value: "x" }); h("input.box");', 'h("input", { type: "text" }); h("input", { id, type }); h("input", props);'],
    ["typed-back-arrow", 'h("a", "‹ Stories");', 'backLink("#/stories", "Stories"); "Tap ‹ to leave";'],
    ["hand-plural", '`${n} photo${n === 1 ? "" : "s"}`', '`${plural(n, "photo")} ${n === 1 ? "it" : "them"}`'],
    ["emoji", 'h("p", "Saved 🎉");', 'h("p", "Nothing waiting. 🎂 ✓ ✕");'],
    ["tap-instruction", 'h("p", "Tap a face");', '// Tap a face\nh("p", "a double tap");'],
  ];
  for (const [rule, bad, good] of cases) {
    assert.ok(fires(rule, bad), `${rule} should fire on ${bad}`);
    assert.equal(fires(rule, good), 0, `${rule} should not fire on ${good}`);
  }
});

test("a call is read to its own closing bracket, past brackets in strings", () => {
  assert.equal(calls('h("label.a", "(", x()) + h("label", y)', "label")[0].body, '"label.a", "(", x()');
});

test("a new import cycle, a page module in lib/, and a lazy page loaded at start are all reported", () => {
  const problems = moduleProblems({
    "app.js": 'import "./a.js";\nconst later = () => import("./page.js");', "a.js": 'import { x } from "./b.js";',
    "b.js": 'import { y } from "./a.js";\nimport "./page.js";', "page.js": "", "lib/c.js": 'import "../a.js";',
  });
  assert.equal(problems.length, 3, problems.join("\n"));
});

test("type under 12 px is found, in rem and px", () => {
  assert.equal(smallType(".a { font-size: 0.7rem; } .b { font-size: 12px; } .c { font-size: 11px; }").length, 2);
});
