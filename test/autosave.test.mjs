// Text that saves itself (public/js/lib/autosave.js), shared by the story and biography editors (public/js/text-editor.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createAutosave } from "../public/js/lib/autosave.js";

const tick = () => new Promise((r) => setImmediate(r));
/** An editor with one box: `box.text` is typed, `box.stored` is saved. Time moves with `pass()`. */
function rig({ send, title = "ok", ...opts } = {}) {
  const box = { text: "", stored: "", title }, said = [], sent = [], timers = new Map();
  let n = 0;
  const auto = createAutosave({
    changed: () => (box.text !== box.stored ? { body: box.text } : null),
    ready: () => (box.title ? null : "Add a headline"),
    send: async (c, o) => { sent.push({ ...c, ...o }); await send?.(c, box); box.stored = c.body; },
    show: (kind, text) => said.push([kind, text]),
    setTimer: (fn) => { timers.set(++n, fn); return n; }, clearTimer: (id) => timers.delete(id), ...opts });
  return { box, said, sent, auto, timers, last: () => said.at(-1)?.[0], type(t) { box.text = t; auto.touch(); }, async pass() { const all = [...timers.values()]; timers.clear(); all.forEach((f) => f()); await tick(); await tick(); } };
}

test("typing starts one countdown, and it saves when that runs out", async () => {
  const r = rig();
  r.type("a"); r.type("ab");
  assert.equal(r.timers.size, 1);
  assert.deepEqual(r.said.at(-1), ["counting", "Saving in 10 seconds"]);
  assert.equal(r.sent.length, 0);
  await r.pass();
  assert.deepEqual(r.sent, [{ body: "ab", keepalive: false }]);
  assert.deepEqual(r.said.slice(-2).map(([k]) => k), ["saving", "saved"]);
  assert.equal(r.auto.dirty(), false);
});

test("typing back to what is saved stops the countdown and sends nothing", async () => {
  const r = rig();
  r.type("a"); r.type("");
  assert.equal(r.last(), "idle");
  await r.pass();
  assert.equal(r.sent.length, 0);
});

test("something missing is said, and holds the save up", async () => {
  const r = rig({ title: "" });
  r.type("a");
  assert.deepEqual(r.said.at(-1), ["idle", "Add a headline"]);
  await r.auto.save();
  assert.equal(r.sent.length, 0);
  assert.equal(r.auto.dirty(), true, "still there to save");
});

test("never two saves at once: what is typed during a save goes in the next one", async () => {
  let open; const gate = new Promise((r) => { open = r; });
  const r = rig({ send: (c) => (c.body === "one" ? gate : null) });
  r.type("one"); const first = r.auto.save(); await tick();
  r.type("one two"); const second = r.auto.save(); await tick();
  assert.equal(r.sent.length, 1);
  open(); await first; await second;
  assert.deepEqual(r.sent.map((x) => x.body), ["one", "one two"]);
  assert.equal(r.auto.dirty(), false);
});

test("typed during a save and nobody presses anything: the countdown starts again", async () => {
  const r = rig({ send: (c, box) => { if (c.body === "one") box.text = "one more"; } });
  r.type("one"); await r.pass();
  assert.equal(r.last(), "counting");
  await r.pass();
  assert.deepEqual(r.sent.map((x) => x.body), ["one", "one more"]);
});

test("leaving while a save is on its way waits for it, and sends nothing twice", async () => {
  let open; const gate = new Promise((r) => { open = r; });
  const r = rig({ send: () => gate });
  r.type("one"); r.auto.save(); await tick();
  const leaving = r.auto.save({ keepalive: true }); open(); await leaving;
  assert.equal(r.sent.length, 1);
  assert.equal(r.auto.dirty(), false);
});

test("a failed save keeps the text and says why", async () => {
  const errors = [], r = rig({ send: () => { throw Object.assign(new Error("No connection"), { status: 500 }); }, onError: (e) => errors.push(e.message) });
  r.type("a"); await r.auto.save();
  assert.deepEqual(r.said.at(-1), ["error", "Not saved: No connection"]);
  assert.deepEqual(errors, ["No connection"]);
  assert.equal(r.auto.dirty(), true);
});

test("someone else saved first: nothing more is sent until it is sorted out", async () => {
  let asked = 0, clash = true;
  const r = rig({ send: () => { if (clash) throw Object.assign(new Error("changed"), { status: 409 }); }, onConflict: () => { asked++; } });
  r.type("mine"); await r.auto.save();
  assert.equal(asked, 1);
  r.type("mine too"); await r.pass(); await r.auto.save();
  assert.equal(r.sent.length, 1, "held");
  clash = false; r.auto.release(); await r.auto.save();
  assert.equal(r.box.stored, "mine too");
});

test("both editors use it, and wait for each other's last save before showing the page", () => {
  const read = (f) => readFileSync(new URL(`../public/js/${f}`, import.meta.url), "utf8");
  for (const f of ["stories-page.js", "bio-page.js"]) {
    const src = read(f);
    assert.match(src, /textEditor\(\{/, f);
    assert.match(src, /await editorSaved\(\);[^\n]*\n\s+try \{ r = await api\(/, `${f}: the page waits for the editor just left`);
    assert.doesNotMatch(src, /story-status|story-conflict|\/api\/edits\/undo|visibilitychange/, `${f} has no copy of its own`);
  }
  const ed = read("text-editor.js");
  assert.match(ed, /pillView\(\{/, "the same pill as a photo's details");
  assert.match(read("savepill.js"), /export function savePill[\s\S]*pillView\(\{/);
  assert.match(ed, /"popstate", "hashchange"\]\) window\.addEventListener\(ev, onAddress, true\)/, "before the router moves on");
});
