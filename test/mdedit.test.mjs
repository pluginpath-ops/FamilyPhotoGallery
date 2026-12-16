// The story editor's toolbar maths (lib/mdedit.js): the caret ends where typing carries on, never with the text selected.
import { test } from "node:test";
import assert from "node:assert/strict";
import { wrapText, prefixText, linkText } from "../public/js/lib/mdedit.js";

test("bold with nothing selected: an empty pair, caret between them", () => {
  assert.deepEqual(wrapText("hello ", 6, 6, "**"), { value: "hello ****", start: 8, end: 8 });
});
test("bold on a selection: wrapped, caret after it, nothing selected", () => {
  const r = wrapText("a big day", 2, 5, "**");
  assert.equal(r.value, "a **big** day");
  assert.equal(r.start, r.end);
  assert.equal(r.value.slice(0, r.start), "a **big**");
});
test("the same button again takes it off", () => {
  const r = wrapText("a **big** day", 4, 7, "**");
  assert.equal(r.value, "a big day");
  assert.equal(r.start, r.end);
  assert.equal(r.value.slice(0, r.start), "a big");
});
test("italic is not mistaken for the inside of bold", () => {
  assert.equal(wrapText("**big**", 2, 5, "*").value, "***big***");
});
test("a heading on the current line, caret at the end of that line", () => {
  const r = prefixText("one\ntwo words\nthree", 6, 6, (ln) => `## ${ln}`);
  assert.equal(r.value, "one\n## two words\nthree");
  assert.equal(r.start, r.end);
  assert.equal(r.value.slice(0, r.start), "one\n## two words");
});
test("a list over several selected lines, and off again", () => {
  const on = prefixText("a\nb\nc", 0, 3, (ln) => `- ${ln}`);
  assert.equal(on.value, "- a\n- b\nc");
  const off = prefixText(on.value, 0, 7, (ln) => (/^- /.test(ln) ? ln.slice(2) : `- ${ln}`));
  assert.equal(off.value, "a\nb\nc");
});
test("a link: empty selection puts the caret in the brackets; a selection selects the address", () => {
  assert.deepEqual(linkText("see ", 4, 4), { value: "see [](https://)", start: 5, end: 5 });
  const r = linkText("see the page", 4, 12);
  assert.equal(r.value, "see [the page](https://)");
  assert.equal(r.value.slice(r.start, r.end), "https://");
});
