import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { DATE_ORDER, datedAroundSql } from "../src/dateorder.js";

// A small photos table with plenty of ties (same dates, same scan times), undated photos and trashed ones.
function makeDb(n, seed = 7) {
  let s = seed;
  const rnd = (k) => ((s = (s * 1103515245 + 12345) & 0x7fffffff), s % k);
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE photos (id INTEGER PRIMARY KEY AUTOINCREMENT, date_from TEXT, date_to TEXT, scanned_at TEXT, uploaded_at TEXT NOT NULL, deleted_at TEXT)");
  db.exec(readFileSync(new URL("../migrations/0017_taken_order_index.sql", import.meta.url), "utf8"));
  const ins = db.prepare("INSERT INTO photos (date_from, date_to, scanned_at, uploaded_at, deleted_at) VALUES (?, ?, ?, ?, ?)");
  for (let i = 0; i < n; i++) {
    const from = rnd(6) === 0 ? null : `19${50 + rnd(5)}-0${1 + rnd(3)}-1${rnd(3)}`;
    const to = from && (rnd(3) === 0 ? from.replace(/-1\d$/, "-28") : from);
    ins.run(from, to, rnd(4) === 0 ? `2026-01-0${1 + rnd(3)} 10:00:00` : null, `2026-02-0${1 + rnd(4)} 09:0${rnd(3)}:00`, rnd(10) === 0 ? "2026-03-01" : null);
  }
  return db;
}

// The way it used to be done: number every dated photo, take the ones within `range` of this one.
const byNumber = (db, id, before, after) => db.prepare(`WITH r AS (SELECT id, ROW_NUMBER() OVER (${DATE_ORDER}) AS n FROM photos p WHERE p.date_from IS NOT NULL AND p.deleted_at IS NULL)
  SELECT id FROM r WHERE n BETWEEN (SELECT n FROM r WHERE id = ?1) - ${before} AND (SELECT n FROM r WHERE id = ?1) + ${after}`).all(id).map((r) => r.id).sort((a, b) => a - b);
const byKey = (db, id, before, after) => db.prepare(datedAroundSql(before, after)).all(id, id).map((r) => r.id).sort((a, b) => a - b);

test("the photos just before and after one in date order match numbering every photo", () => {
  const db = makeDb(300);
  for (const [before, after] of [[6, 6], [150, 150], [0, 0], [2, 9]])
    for (let id = 1; id <= 300; id++) assert.deepEqual(byKey(db, id, before, after), byNumber(db, id, before, after), `photo ${id}, ${before}/${after}`);
});

test("the first and last dated photos have no neighbours on one side", () => {
  const db = makeDb(100);
  const ids = db.prepare(`SELECT id FROM photos p WHERE p.date_from IS NOT NULL AND p.deleted_at IS NULL ${DATE_ORDER}`).all().map((r) => r.id);
  const first = byKey(db, ids[0], 6, 6), last = byKey(db, ids.at(-1), 6, 6);
  assert.equal(first.length, 7); assert.ok(first.includes(ids[0]));
  assert.equal(last.length, 7); assert.ok(last.includes(ids.at(-1)));
  assert.deepEqual(first, ids.slice(0, 7).sort((a, b) => a - b));
  assert.deepEqual(last, ids.slice(-7).sort((a, b) => a - b));
});

test("an undated, trashed or missing photo has nothing around it", () => {
  const db = makeDb(100);
  const undated = db.prepare("SELECT id FROM photos WHERE date_from IS NULL").get().id;
  const trashed = db.prepare("SELECT id FROM photos WHERE deleted_at IS NOT NULL AND date_from IS NOT NULL").get().id;
  for (const id of [undated, trashed, 9999]) assert.deepEqual(byKey(db, id, 6, 6), []);
});

test("the walk uses the date-order index, not a scan of every photo", () => {
  const db = makeDb(100);
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${datedAroundSql(6, 6)}`).all(1, 1).map((r) => r.detail).join("\n");
  assert.match(plan, /USING (COVERING )?INDEX photos_taken_order/);
  assert.doesNotMatch(plan, /SCAN p\b/);
});
