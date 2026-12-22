// A button that asks the server (public/js/lib/attempt.js): never silent when it fails, and sent once however often it is tapped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createAttempt } from "../public/js/lib/attempt.js";

const rig = () => { const said = [], doc = { body: {}, activeElement: null }; return { said, doc, attempt: createAttempt((m, o) => said.push([m, !!o?.error]), doc) }; };
const button = (doc) => ({ disabled: false, isConnected: true, focus() { doc.activeElement = this; } });

test("it says what was done, in words or from the answer", async () => {
  const { said, attempt } = rig();
  assert.equal(await attempt(async () => ({ n: 3 }), { done: "Restored" }), true);
  assert.equal(await attempt(async () => ({ n: 3 }), { done: (r) => `Deleted ${r.n}` }), true);
  assert.equal(await attempt(async () => null), true);
  assert.deepEqual(said, [["Restored", false], ["Deleted 3", false]]);
});

test("a failure is always said, and the button works again", async () => {
  const { said, doc, attempt } = rig(), b = button(doc);
  assert.equal(await attempt(async () => { throw new Error("No luck"); }, { done: "Restored", button: b }), false);
  assert.deepEqual(said, [["No luck", true]]);
  assert.equal(b.disabled, false);
});

test("a double tap sends it once", async () => {
  const { doc, attempt } = rig(), b = button(doc);
  let sent = 0, open; const gate = new Promise((r) => { open = r; });
  const run = () => { sent++; return gate; };
  const first = attempt(run, { button: b });
  assert.equal(await attempt(run, { button: b }), false);
  open(); assert.equal(await first, true);
  assert.equal(sent, 1);
});

test("the focus comes back to the button, unless it went somewhere else or the button is gone", async () => {
  const { doc, attempt } = rig(), b = button(doc);
  b.focus(); await attempt(async () => { doc.activeElement = doc.body; }, { button: b });
  assert.equal(doc.activeElement, b);
  const other = {}; await attempt(async () => { doc.activeElement = other; }, { button: b });
  assert.equal(doc.activeElement, other);
  b.focus(); await attempt(async () => { doc.activeElement = doc.body; b.isConnected = false; }, { button: b });
  assert.equal(doc.activeElement, doc.body);
});

test("`false` means it didn't happen and has been said already", async () => {
  const { said, attempt } = rig();
  assert.equal(await attempt(async () => false, { done: "Done" }), false);
  assert.deepEqual(said, []);
});

test("nothing in the Trash or in Share codes is sent without saying how it went", () => {
  const read = (f) => readFileSync(new URL(`../public/js/${f}`, import.meta.url), "utf8");
  for (const f of ["admin-page.js", "share-sheet.js", "files.js"]) assert.doesNotMatch(read(f), /onclick: async \([^)]*\) => \{ await api\(/, f);
  assert.doesNotMatch(read("share-sheet.js"), /\n\s+await api\(`\/api\/share\/codes\/[^\n]*revoke/);
});
