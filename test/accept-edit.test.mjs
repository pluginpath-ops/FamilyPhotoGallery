// The admin can accept one edit that is waiting for review (an untrusted browser's) without trusting the browser, or accept all of a browser's
// edits without trusting it: Admin → Edit log has Accept beside Revert, and Browsers & devices has "Accept N edits".
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { editPersonFamily } from "../src/family.js";
import { acceptEdit, revertEdit, deviceAction } from "../src/admin.js";

const admin = { id: "adm", name: "Admin", is_admin: 1, can_upload: 1, status: "trusted" };
const untrusted = { id: "uu1", name: "Uma", is_admin: 0, can_upload: 0, status: "untrusted" };
const req = (b) => new Request("https://x/api", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", "x-requested-with": "photos" } });

function site() {
  const db = testDb();
  for (const d of [admin, untrusted]) db.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)").run(d.id, d.name, d.status, d.can_upload, d.is_admin);
  db.raw.prepare("INSERT INTO settings (key, value) VALUES ('rev', '0') ON CONFLICT(key) DO NOTHING").run();
  const joe = db.raw.prepare("INSERT INTO people (name) VALUES ('Joe') RETURNING id").get().id;
  return { env: { DB: db }, db, joe, edits: () => db.raw.prepare("SELECT id, field, status FROM edits WHERE entity = 'person' ORDER BY id").all() };
}

test("accepting one waiting edit: it counts, the browser stays untrusted, and only the admin can", async () => {
  const { env, db, joe, edits } = site();
  await editPersonFamily(env, untrusted, joe, { in_tree: false, sex: "M" });
  const [inTree, sex] = edits();
  assert.deepEqual([inTree.status, sex.status], ["provisional", "provisional"]);
  await assert.rejects(acceptEdit(env, untrusted, inTree.id), (e) => e.status === 403);
  await acceptEdit(env, admin, inTree.id);
  assert.deepEqual(edits().map((e) => e.status), ["accepted", "provisional"], "only that one");
  assert.equal(db.raw.prepare("SELECT status FROM devices WHERE id = 'uu1'").get().status, "untrusted");
  assert.equal(db.raw.prepare("SELECT in_tree FROM people WHERE id = ?").get(joe).in_tree, 0);
  await acceptEdit(env, admin, inTree.id); // again: nothing changes
  await revertEdit(env, admin, sex.id);
  await acceptEdit(env, admin, sex.id); // a reverted edit stays reverted
  assert.deepEqual(edits().map((e) => e.status), ["accepted", "reverted"]);
  await assert.rejects(acceptEdit(env, admin, 9999), (e) => e.status === 404);
});

test("'Accept N edits' on a browser accepts all of its edits and leaves it untrusted", async () => {
  const { env, db, joe, edits } = site();
  await editPersonFamily(env, untrusted, joe, { in_tree: false, sex: "M" });
  let r;
  do { r = await (await deviceAction(req({ action: "accept" }), env, admin, "uu1")).json(); } while (r.remaining);
  assert.deepEqual(edits().map((e) => e.status), ["accepted", "accepted"]);
  assert.equal(db.raw.prepare("SELECT status FROM devices WHERE id = 'uu1'").get().status, "untrusted");
});

test("a biography and a story written by an untrusted browser wait, are counted, and can be accepted one by one", async () => {
  const { saveBio } = await import("../src/bios.js");
  const { createStory } = await import("../src/stories.js");
  const { adminWaiting } = await import("../src/nudge.js");
  const { env, db, joe } = site();
  db.raw.prepare("UPDATE devices SET can_upload = 1 WHERE id = 'uu1'").run();
  const writer = { ...untrusted, can_upload: 1 };
  await saveBio(env, writer, joe, { body: "Joe built the cabin." });
  const s = await createStory(req({ title: "Cabin" }), env, writer);
  assert.ok(s);
  const waiting = () => db.raw.prepare("SELECT entity, status FROM edits WHERE device_id = 'uu1' AND status = 'provisional'").all();
  assert.ok(waiting().some((e) => e.entity === "person") && waiting().some((e) => e.entity === "story"));
  assert.equal((await adminWaiting(env)).review, 1, "one browser with edits waiting");
  for (const e of db.raw.prepare("SELECT id FROM edits WHERE device_id = 'uu1' AND status = 'provisional'").all()) await acceptEdit(env, admin, e.id);
  assert.deepEqual(waiting(), []);
  assert.equal((await adminWaiting(env)).review, 0);
  assert.equal(db.raw.prepare("SELECT bio FROM people WHERE id = ?").get(joe).bio, "Joe built the cabin.");
});

test("the Edit log for one person includes every browser put together with theirs", async () => {
  const { listEdits } = await import("../src/admin.js");
  const { env, db, joe } = site();
  db.raw.prepare("INSERT INTO devices (id, name, status, can_upload) VALUES ('uu2', 'Uma (laptop)', 'untrusted', 0), ('zz', 'Zed', 'untrusted', 0)").run();
  db.raw.prepare("INSERT INTO device_syncs (id) VALUES ('g1')").run();
  for (const d of ["uu1", "uu2"]) db.raw.prepare("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES (?, 'g1', 'first')").run(d);
  await editPersonFamily(env, untrusted, joe, { in_tree: false });
  await editPersonFamily(env, { ...untrusted, id: "uu2", name: "Uma (laptop)" }, joe, { sex: "M" });
  await editPersonFamily(env, { ...untrusted, id: "zz", name: "Zed" }, joe, { sex: "F" });
  const who = async (q) => (await (await listEdits(env, admin, new URL(`https://x/api/admin/edits${q}`))).json()).map((e) => e.device_id).sort();
  assert.deepEqual(await who("?person=uu1"), ["uu1", "uu2"], "the phone and the laptop together, not Zed");
  assert.deepEqual(await who("?device=uu1"), ["uu1"], "one browser still works");
  assert.deepEqual(await who("?person=zz"), ["zz"]);
});
