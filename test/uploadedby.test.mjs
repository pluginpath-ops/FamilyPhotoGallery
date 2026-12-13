// Gallery filter "uploaded by me" (uploaded=me): this browser's uploads plus those of every browser in its sync group,
// never another person's or another group's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { listPhotos, countPhotos } from "../src/photos.js";

const H = (i) => String(i).padStart(64, "0");
const NOREQ = { headers: new Headers() };

function site() {
  const db = testDb(), raw = db.raw;
  for (const d of ["a1", "a2", "b1", "b2", "c1"]) raw.prepare("INSERT INTO devices (id, name, can_upload, status) VALUES (?, ?, 1, 'trusted')").run(d, d);
  raw.prepare("INSERT INTO device_syncs (id) VALUES ('sa'), ('sb')").run();
  raw.prepare("INSERT INTO device_sync_members (sync_id, device_id, via) VALUES ('sa','a1','first'), ('sa','a2','code'), ('sb','b1','first'), ('sb','b2','code')").run();
  const ins = raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_by) VALUES (?, ?, ?, ?, 10, 10, 1, 1, 1, ?)");
  // photo ids 1..5 by a1, a2, b1, b2, c1; 6 has no uploader
  ["a1", "a2", "b1", "b2", "c1", null].forEach((d, i) => ins.run(H(i + 1), `o/${i}`, `d/${i}`, `t/${i}`, d));
  return { env: { DB: db }, raw };
}
const url = (q) => new URL(`https://x/api/photos?${q}`);
const ids = async (env, dev, q) => (await (await listPhotos(NOREQ, env, dev, url(q))).json()).photos.map((r) => r[0]).sort((x, y) => x - y);

test("uploaded=me includes every browser in my sync group and nobody else's", async () => {
  const { env } = site();
  assert.deepEqual(await ids(env, { id: "a1", name: "a1" }, "uploaded=me"), [1, 2]);
  assert.deepEqual(await ids(env, { id: "a2", name: "a2" }, "uploaded=me"), [1, 2]);
  assert.deepEqual(await ids(env, { id: "b1", name: "b1" }, "uploaded=me"), [3, 4]);
});

test("uploaded=me for a browser in no group is just its own uploads", async () => {
  const { env } = site();
  assert.deepEqual(await ids(env, { id: "c1", name: "c1" }, "uploaded=me"), [5]);
});

test("uploaded=me is ignored for viewers, and combines with other filters", async () => {
  const { env } = site();
  assert.equal((await ids(env, { id: "a1", name: "a1", viewer: 1 }, "uploaded=me")).length, 6);
  assert.deepEqual(await ids(env, { id: "a1", name: "a1" }, "uploaded=me&starred=any"), []);
});

test("the count follows the filter, and the lookup uses an index", async () => {
  const { env, raw } = site();
  const c = await (await countPhotos(env, { id: "a1", name: "a1" }, url("uploaded=me"))).json();
  assert.equal(c.n, 2);
  const plan = raw.prepare("EXPLAIN QUERY PLAN SELECT COUNT(*) FROM photos p WHERE p.deleted_at IS NULL AND p.uploaded_by IN (SELECT 'a1' UNION SELECT device_id FROM device_sync_members WHERE sync_id = (SELECT sync_id FROM device_sync_members WHERE device_id = 'a1'))").all().map((r) => r.detail);
  assert.ok(!plan.some((d) => /^SCAN p\b(?! USING INDEX)/.test(d)), plan.join(" | "));
});
