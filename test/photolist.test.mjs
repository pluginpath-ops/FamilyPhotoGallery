import { test } from "node:test";
import assert from "node:assert/strict";
import { CACHE_VERSION, MAX_AGE, validEntry, planFor, changesCover, applyChanges, photoStore, recordToSave } from "../public/js/lib/photocache.js";
import { testDb } from "./d1.mjs";
import { changes, LIST_FORMAT } from "../src/photos.js";
import { purgePhoto } from "../src/admin.js";
import { bootBody } from "../src/boot.js";
import { R } from "../public/js/grid.js";

const row = (id, flags = 0) => [id, "h", 4, 3, "2000-01-01", "2000-01-01", "2020-01-01", flags, "k", null, 0, null, null];
const entry = (o = {}) => ({ v: CACHE_VERSION, who: "device:a", format: 1, rev: 10, at: 1_000_000, rows: [row(1), row(2)], ...o });
const ctx = (o = {}) => ({ who: "device:a", format: 1, bootRev: null, now: 1_000_000 + 1000, ...o });

test("a held list is current when the boot rev equals it, and needs changes when the server is ahead", () => {
  assert.equal(planFor(entry(), ctx({ bootRev: 10 })), "current");
  assert.equal(planFor(entry(), ctx({ bootRev: 14 })), "changes");
  assert.equal(planFor(entry(), ctx({ bootRev: null })), "changes");
});

test("a copy is not used for someone else, another format, from too long ago, from the future, or ahead of the server", () => {
  assert.equal(planFor(entry(), ctx({ who: "device:b" })), "full");
  assert.equal(planFor(entry(), ctx({ format: 2 })), "full");
  assert.equal(planFor(entry(), ctx({ now: 1_000_000 + MAX_AGE + 1 })), "full");
  assert.equal(planFor(entry({ at: 1_000_000 + 3 * 864e5 }), ctx()), "full");
  assert.equal(planFor(entry(), ctx({ bootRev: 9 })), "full");
  assert.equal(planFor(null, ctx()), "full");
});

test("damaged entries are rejected", () => {
  for (const bad of [null, "x", {}, entry({ v: 0 }), entry({ who: "" }), entry({ rev: 0 }), entry({ rev: 1.5 }), entry({ at: NaN }), entry({ rows: "no" }), entry({ rows: [row(1), "x"] }), entry({ rows: [["1"]] })]) {
    assert.equal(validEntry(bad), false);
    assert.equal(planFor(bad, ctx()), "full");
  }
  assert.equal(validEntry(entry()), true);
});

test("changes cover a copy only when complete and nothing was permanently deleted since", () => {
  assert.equal(changesCover(10, { rev: 12, floor: 0, photos: [row(3)] }), true);
  assert.equal(changesCover(10, { rev: 12, photos: [] }), true); // an older server without `floor`
  assert.equal(changesCover(10, { rev: 12, floor: 11, photos: [] }), false);
  assert.equal(changesCover(10, { rev: 12, floor: 10, photos: [] }), true);
  assert.equal(changesCover(10, { rev: 12, floor: 0, photos: Array.from({ length: 500 }, (_, i) => row(i + 100)) }), false);
  assert.equal(changesCover(10, { rev: 9, floor: 0, photos: [] }), false); // the server went back
  assert.equal(changesCover(10, null), false);
  assert.equal(changesCover(10, { rev: 12, photos: [["x"]] }), false);
});

test("changes edit, add and remove rows: a trashed photo disappears, a restored one returns", () => {
  const rows = [row(1), row(2), row(3)];
  const out = applyChanges(rows, [row(2, 8), row(3, 4), row(9), row(77, 4)], R.flags);
  assert.deepEqual(out.map((r) => r[0]).sort((a, b) => a - b), [1, 2, 9]);
  assert.equal(out.find((r) => r[0] === 2)[R.flags], 8);
  assert.equal(rows.length, 3); // the input is left alone
  assert.deepEqual(applyChanges(out, [row(3)], R.flags).map((r) => r[0]).sort((a, b) => a - b), [1, 2, 3, 9]);
});

// A small IndexedDB stand-in: one object store, requests that fire when the transaction runs.
function fakeIdb({ failOpen = false } = {}) {
  const data = new Map();
  return {
    data,
    open() {
      const rq = {};
      queueMicrotask(() => {
        if (failOpen) return rq.onerror?.();
        rq.result = {
          createObjectStore() {},
          transaction() {
            const tx = {};
            tx.objectStore = () => ({
              get: (k) => { const r = { result: data.get(k) }; queueMicrotask(() => tx.oncomplete?.()); return r; },
              put: (v, k) => { data.set(k, v); const r = { result: k }; queueMicrotask(() => tx.oncomplete?.()); return r; },
              delete: (k) => { data.delete(k); const r = {}; queueMicrotask(() => tx.oncomplete?.()); return r; },
            });
            return tx;
          },
        };
        rq.onupgradeneeded?.();
        rq.onsuccess?.();
      });
      return rq;
    },
  };
}

test("the store keeps a list, reads it back, and forgets it", async () => {
  const idb = fakeIdb(); const s = photoStore(idb);
  assert.equal(await s.read(), null);
  await s.write({ who: "device:a", format: 1, rev: 10, at: 5, rows: [row(1)] });
  assert.deepEqual(await s.read(), { who: "device:a", format: 1, rev: 10, at: 5, rows: [row(1)], v: CACHE_VERSION });
  await s.clear();
  assert.equal(await s.read(), null);
});

test("a damaged or foreign-format stored value reads as no copy; unavailable storage never throws", async () => {
  const idb = fakeIdb(); const s = photoStore(idb);
  idb.data.set("all", "{not json"); assert.equal(await s.read(), null);
  idb.data.set("all", JSON.stringify({ ...entry(), v: 99 })); assert.equal(await s.read(), null);
  idb.data.set("all", 12); assert.equal(await s.read(), null);
  const dead = photoStore(fakeIdb({ failOpen: true }));
  assert.equal(await dead.read(), null);
  await dead.write(entry()); await dead.clear();
  const throwing = photoStore({ open() { throw new Error("blocked"); } });
  assert.equal(await throwing.read(), null);
});

const seed = (raw, n) => { for (let i = 1; i <= n; i++) raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, rev) VALUES (?, ?, ?, ?, 4, 3, 4, 3, 10, (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'rev'))").run(`s${i}`, `o/${i}`, `d/${i}`, `t/${"a".repeat(20)}${i}`); };
const json = async (res) => JSON.parse(await res.text());
const bump = (raw) => raw.exec("UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'rev'");

test("/api/changes reports the rev and a floor that moves when a photo is permanently deleted", async () => {
  const db = testDb(); const env = { DB: db, BUCKET: { delete: async () => {} } };
  seed(db.raw, 3); bump(db.raw);
  const before = await json(await changes(env, new URL("https://x/api/changes?since=0")));
  assert.equal(before.photos.length, 3); assert.equal(before.floor, 0);
  const rev0 = before.rev;
  db.raw.exec("UPDATE photos SET deleted_at = datetime('now'), rev = rev + 100 WHERE id = 2"); bump(db.raw);
  const trashed = await json(await changes(env, new URL(`https://x/api/changes?since=${rev0}`)));
  assert.equal(trashed.photos.length, 1); assert.equal(trashed.photos[0][R.flags] & 4, 4); // reported, so a held copy drops it
  await purgePhoto(new Request("https://x", { method: "POST", body: JSON.stringify({ confirm: true }), headers: { "content-type": "application/json" } }), env, { is_admin: true }, 2);
  const after = await json(await changes(env, new URL(`https://x/api/changes?since=${rev0}`)));
  assert.equal(after.photos.some((r) => r[0] === 2), false); // gone: nothing to report...
  assert.ok(after.floor > rev0); // ...so the floor tells a held copy to start again
  assert.ok(after.rev >= after.floor);
  assert.equal(changesCover(rev0, after), false);
  assert.equal(changesCover(after.rev, { ...after, photos: [] }), true);
});

test("the boot answer carries the rev and the list format", () => {
  const out = JSON.parse(bootBody({ title: "T" }, { id: "d" }, [{ name: "people", tag: '"p"', value: "[]" }], 42));
  assert.equal(out.rev, 42); assert.equal(out.list_format, LIST_FORMAT);
  assert.equal(JSON.parse(bootBody({}, {}, [{ name: "people", tag: "t", value: "[]" }])).rev, 0);
});

test("recordToSave fills the format once boot has told it, and refuses a copy that can't be keyed", () => {
  const e = { who: "u1", format: 0, rev: 5, at: 1, rows: [[1]] };
  assert.equal(recordToSave(e, null), null);
  assert.deepEqual(recordToSave(e, 1), { who: "u1", format: 1, rev: 5, at: 1, rows: [[1]] });
  assert.equal(recordToSave({ ...e, who: null }, 1), null);
  assert.equal(recordToSave(null, 1), null);
  assert.equal(recordToSave({ ...e, format: 2 }, 1).format, 2);
});
