// A list that follows a search box (public/js/lib/livesearch.js): one question per pause, and only the newest answer is drawn.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSearch } from "../public/js/lib/livesearch.js";

const tick = () => new Promise((r) => setImmediate(r));
function rig() {
  const asked = [], shown = [], failed = [], timers = new Map(); let n = 0;
  const s = createSearch({ ask: (text) => new Promise((res, rej) => asked.push({ text, res, rej })), show: (r, text) => shown.push([text, r]), fail: (e) => failed.push(e.message),
    setTimer: (f) => { timers.set(++n, f); return n; }, clearTimer: (id) => timers.delete(id) });
  return { s, asked, shown, failed, pause() { const t = [...timers.values()]; timers.clear(); t.forEach((f) => f()); } };
}

test("typing asks once, when it pauses", () => {
  const { s, asked, pause } = rig();
  s.typed("l"); s.typed("la"); s.typed("lake");
  assert.equal(asked.length, 0);
  pause();
  assert.deepEqual(asked.map((a) => a.text), ["lake"]);
});

test("a slow answer to an older question never replaces a newer one", async () => {
  const { s, asked, shown } = rig();
  s.now("la"); s.now("lake");
  asked[1].res("new"); await tick(); asked[0].res("old"); await tick();
  assert.deepEqual(shown, [["lake", "new"]]);
});

test("nor does an older question's failure; the newest one's is said", async () => {
  const { s, asked, shown, failed } = rig();
  s.now("la"); s.now("lake");
  asked[1].res("new"); await tick(); asked[0].rej(new Error("old trouble")); await tick();
  assert.deepEqual([shown.length, failed], [1, []]);
  s.now("lakes"); asked[2].rej(new Error("No connection")); await tick();
  assert.deepEqual(failed, ["No connection"]);
});

test("asking now, or cancelling, drops what was waiting", async () => {
  const { s, asked, shown, pause } = rig();
  s.typed("lake"); s.now(""); pause();
  assert.deepEqual(asked.map((a) => a.text), [""]);
  s.cancel(); asked[0].res("late"); await tick();
  assert.deepEqual(shown, []);
});

test("the pages with a searched list use it, and keep no timers of their own", () => {
  for (const [f, n] of [["stories-page.js", 3], ["files.js", 2]]) {
    const src = readFileSync(new URL(`../public/js/${f}`, import.meta.url), "utf8");
    assert.equal((src.match(/liveSearch\(/g) || []).length, n, f);
    assert.doesNotMatch(src, /mine !== seq/, f);
  }
});
