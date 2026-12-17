// Admin → Browsers & devices: hiding idle browsers (no name, no edits, nothing pointing at them) and "Not now" on the badge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { listDevices, idleDevices, removeIdleDevices, deviceAction } from "../src/admin.js";
import { adminWaiting } from "../src/nudge.js";

const ADMIN = { id: "adm", is_admin: 1, status: "trusted" };
const OLD = "2026-01-01 00:00:00";
const req = (b) => new Request("https://x/", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json" } });

function setup() {
  const env = { DB: testDb() };
  const d = env.DB.raw;
  d.prepare("INSERT INTO devices (id, name, status, is_admin, last_seen) VALUES ('adm', 'Admin', 'trusted', 1, ?)").run(OLD);
  return env;
}
const add = (env, id, o = {}) => env.DB.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin, last_seen) VALUES (?, ?, ?, ?, ?, ?)")
  .run(id, o.name ?? null, o.status ?? "trusted", o.can_upload ?? 1, o.is_admin ?? 0, o.seen ?? OLD);
const idleIds = async (env, hours) => (await (await idleDevices(env, ADMIN, new URL(`https://x/?hours=${hours ?? 24}`))).json());
const visible = async (env) => (await (await listDevices(env, ADMIN)).json()).devices;
const hidden = (env, id) => env.DB.raw.prepare("SELECT hidden_at FROM devices WHERE id = ?").get(id).hidden_at;

test("idle: a nameless, edit-less browser not seen for a day", async () => {
  const env = setup();
  add(env, "a1"); add(env, "a2", { name: "  " });
  add(env, "recent", { seen: new Date().toISOString().slice(0, 19).replace("T", " ") });
  const r = await idleIds(env);
  assert.equal(r.count, 2);
  assert.deepEqual(r.sample.map((s) => s.id).sort(), ["a1", "a2"]);
  assert.equal((await idleIds(env, 100000)).count, 0); // nothing is older than the cap (a year)
});

test("idle: never a browser with a name, edits, uploads, links, a group, the admin's own, or one the admin stopped", async () => {
  const env = setup(); const d = env.DB.raw;
  add(env, "named", { name: "Pat" });
  add(env, "edit"); d.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('photo', 1, 'caption', 'null', '\"x\"', 'edit', 'x', 'reverted')").run();
  add(env, "prov"); d.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('photo', 1, 'caption', 'null', '\"x\"', 'prov', 'x', 'provisional')").run();
  add(env, "up"); d.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_by) VALUES ('s', 'o', 'd', 't', 1, 1, 1, 1, 1, 'up')").run();
  add(env, "link"); d.prepare("INSERT INTO share_links (token, device_id, author_name) VALUES ('tok', 'link', 'x')").run();
  add(env, "grp"); d.prepare("INSERT INTO device_syncs (id) VALUES ('g')").run(); d.prepare("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES ('grp', 'g', 'first')").run();
  add(env, "adm2", { is_admin: 1 });
  add(env, "stopped", { can_upload: -1 });
  add(env, "blocked", { status: "blocked" });
  assert.equal((await idleIds(env)).count, 0);
  const r = await removeIdleDevices(req({ hours: 24 }), env, ADMIN);
  assert.equal((await r.json()).removed, 0);
  assert.equal((await visible(env)).length, 10); // all still listed
});

test("the asker's own browser is never idle, even when old and nameless", async () => {
  const env = setup();
  env.DB.raw.prepare("UPDATE devices SET name = NULL, is_admin = 0 WHERE id = 'adm'").run();
  assert.equal((await idleIds(env)).count, 0);
});

test("remove idle hides exactly the idle rows, keeps them in the database, and a returning browser shows again", async () => {
  const env = setup();
  add(env, "a1"); add(env, "a2"); add(env, "named", { name: "Pat" });
  const r = await (await removeIdleDevices(req({ hours: 24 }), env, ADMIN)).json();
  assert.equal(r.removed, 2);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM devices").get().n, 4); // nothing deleted
  assert.deepEqual((await visible(env)).map((d) => d.id).sort(), ["adm", "named"]);
  assert.ok(hidden(env, "a1")); assert.equal(hidden(env, "named"), null);
  // seen again after it was hidden: it is back in the list
  env.DB.raw.prepare("UPDATE devices SET last_seen = datetime('now', '+1 minute') WHERE id = 'a1'").run();
  assert.ok((await visible(env)).some((d) => d.id === "a1"));
});

test("the list flags idle rows, and a single row is removed only when idle", async () => {
  const env = setup();
  add(env, "a1"); add(env, "named", { name: "Pat" });
  const list = await visible(env);
  assert.equal(list.find((d) => d.id === "a1").idle, 1);
  assert.equal(list.find((d) => d.id === "named").idle, 0);
  assert.equal(list.find((d) => d.id === "adm").idle, 0);
  await deviceAction(req({ action: "remove" }), env, ADMIN, "a1");
  assert.ok(hidden(env, "a1"));
  await assert.rejects(deviceAction(req({ action: "remove" }), env, ADMIN, "named"), /isn't idle/);
  await assert.rejects(deviceAction(req({ action: "remove" }), env, ADMIN, "adm"), /isn't idle/);
  assert.equal(hidden(env, "named"), null);
});

test("only an admin may list, preview, remove or snooze", async () => {
  const env = setup(); add(env, "a1");
  const nobody = { id: "fam", is_admin: 0, status: "trusted" };
  await assert.rejects(async () => listDevices(env, nobody));
  await assert.rejects(async () => idleDevices(env, nobody, new URL("https://x/")));
  await assert.rejects(removeIdleDevices(req({}), env, nobody));
  await assert.rejects(deviceAction(req({ action: "snooze" }), env, nobody, "a1"));
  assert.equal(hidden(env, "a1"), null);
});

const prov = (env, id, n) => { for (let i = 0; i < n; i++) env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('photo', 1, 'caption', 'null', '\"x\"', ?, 'x', 'provisional')").run(id); };

test("Not now: clears the badge for that browser, shows as snoozed, and comes back on more edits", async () => {
  const env = setup(); add(env, "u1", { name: "Marzen", status: "untrusted", seen: new Date().toISOString().slice(0, 19).replace("T", " ") });
  prov(env, "u1", 5);
  assert.equal((await adminWaiting(env)).total, 1);
  await deviceAction(req({ action: "snooze" }), env, ADMIN, "u1");
  assert.equal((await adminWaiting(env)).total, 0);
  const row = (await visible(env)).find((d) => d.id === "u1");
  assert.ok(row.snoozed_until); assert.equal(row.waiting, 1);
  prov(env, "u1", 1); // one more provisional edit: it is waiting again
  assert.equal((await adminWaiting(env)).total, 1);
  assert.equal((await visible(env)).find((d) => d.id === "u1").snoozed_until, null);
});

test("Not now: runs out after its days, and a second browser still counts", async () => {
  const env = setup(); add(env, "u1", { name: "A", status: "untrusted" }); add(env, "u2", { name: "B", status: "untrusted" });
  prov(env, "u1", 2); prov(env, "u2", 1);
  assert.equal((await adminWaiting(env)).total, 2);
  await deviceAction(req({ action: "snooze" }), env, ADMIN, "u1");
  assert.equal((await adminWaiting(env)).total, 1);
  env.DB.raw.prepare("UPDATE devices SET snoozed_until = datetime('now', '-1 minute') WHERE id = 'u1'").run();
  assert.equal((await adminWaiting(env)).total, 2);
});

test("Trust & accept, Untrust, Revert all and Stop snoozing each end the snooze", async () => {
  for (const action of ["trust", "accept", "untrust", "revert", "unsnooze", "block"]) {
    const env = setup(); add(env, "u1", { name: "A", status: "untrusted" }); prov(env, "u1", 1);
    await deviceAction(req({ action: "snooze" }), env, ADMIN, "u1");
    assert.ok(env.DB.raw.prepare("SELECT snoozed_until FROM devices WHERE id = 'u1'").get().snoozed_until, action);
    await deviceAction(req({ action }), env, ADMIN, "u1");
    const r = env.DB.raw.prepare("SELECT snoozed_until, snoozed_prov FROM devices WHERE id = 'u1'").get();
    assert.deepEqual([r.snoozed_until, r.snoozed_prov], [null, 0], action);
  }
});

test("a snoozed untrusted browser in manual-trust mode is also off the badge", async () => {
  const env = setup(); add(env, "u1", { name: "A", status: "untrusted" });
  env.DB.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('trust_mode', 'manual')").run();
  assert.equal((await adminWaiting(env)).untrusted, 1);
  assert.equal((await (await listDevices(env, ADMIN)).json()).devices.find((d) => d.id === "u1").waiting, 1);
  await deviceAction(req({ action: "snooze" }), env, ADMIN, "u1");
  assert.equal((await adminWaiting(env)).untrusted, 0);
});
