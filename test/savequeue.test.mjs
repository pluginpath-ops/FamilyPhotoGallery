// The Alerts page's switch saving: requests one at a time, rapid clicks collapsed, newest draw wins, a failure puts the switch back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSerial, createGuard, createSaveQueue } from "../public/js/lib/savequeue.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("serial: runs one at a time in order, even when an earlier one is slow or fails", async () => {
  const s = createSerial(), log = [];
  const a = s.run(async () => { log.push("a1"); await wait(30); log.push("a2"); });
  const b = s.run(async () => { log.push("b1"); throw new Error("no"); });
  const c = s.run(async () => { log.push("c1"); });
  await assert.rejects(b);
  await Promise.all([a, c]);
  assert.deepEqual(log, ["a1", "a2", "b1", "c1"]);
});

test("guard: only the newest ticket is current", () => {
  const g = createGuard();
  const t1 = g.next(), t2 = g.next();
  assert.equal(g.isCurrent(t1), false);
  assert.equal(g.isCurrent(t2), true);
});

test("queue: rapid toggles never overlap, and a key clicked again before its request goes out is sent once with the last value", async () => {
  let inFlight = 0, maxInFlight = 0;
  const sent = [];
  const q = createSaveQueue({ send: async (b) => { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); sent.push(b); await wait(20 + Math.random() * 20); inFlight--; } });
  q.set("a", true, false); q.set("b", true, false); q.set("a", false, true); q.set("c", true, false); q.set("b", false, true);
  await q.idle();
  assert.equal(maxInFlight, 1);
  const final = Object.assign({}, ...sent);
  assert.deepEqual(final, { a: false, b: false, c: true });
  assert.deepEqual(q.intent(), { a: false, b: false, c: true });
});

test("queue: events say saving, then saved once everything is in", async () => {
  const q = createSaveQueue({ send: async () => wait(5) }), ev = [];
  q.subscribe((e) => ev.push(e.type));
  q.set("a", true, false); q.set("b", true, false);
  await q.idle();
  assert.equal(ev.at(-1), "saved");
  assert.equal(ev.filter((t) => t === "saved").length, 1);
});

test("queue: a failure puts that switch back to the last confirmed value, and keeps a newer choice that is still waiting", async () => {
  let n = 0;
  const q = createSaveQueue({ send: async (b) => { await wait(10); if (++n === 1) throw new Error("nope"); } });
  const ev = [];
  q.subscribe((e) => e.type === "error" && ev.push(e));
  q.set("a", true, false); q.set("b", true, false);   // request 1 holds a and b and fails
  await wait(2);
  q.set("b", false, true);                              // b chosen again while request 1 is in flight
  await q.idle();
  assert.equal(ev.length, 1);
  assert.deepEqual(ev[0].reverted, { a: false });       // b has a newer choice on its way
  assert.equal(q.intent().a, false);
  assert.equal(q.intent().b, false);
});
