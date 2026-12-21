// Admin → Browsers & devices: "Remove duplicate script browsers…" hides older copies of an admin script's browser (each run used to sign
// in as a new one), keeping the newest of each name and anything that edits, uploads or links point at. Hidden, never deleted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { listDevices, scriptDuplicateDevices, removeScriptDuplicateDevices } from "../src/admin.js";
import { SCRIPT_DEVICE_NAMES, SCRIPT_DEVICE_NAME_LIST } from "../src/script-devices.js";
import { HttpError } from "../src/util.js";

const ADMIN = { id: "adm", is_admin: 1, status: "trusted" };
const RAW = SCRIPT_DEVICE_NAMES.rawArchive, SMOKE = SCRIPT_DEVICE_NAMES.smoke;
const at = (day) => `2026-12-${String(day).padStart(2, "0")} 10:00:00`;

function setup() {
  const env = { DB: testDb() };
  env.DB.raw.prepare("INSERT INTO devices (id, name, status, is_admin, last_seen) VALUES ('adm', 'Admin', 'trusted', 1, ?)").run(at(1));
  return env;
}
const add = (env, id, name, day, o = {}) => env.DB.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin, last_seen) VALUES (?, ?, ?, 1, ?, ?)")
  .run(id, name, o.status ?? "trusted", o.is_admin ?? 1, at(day));
const preview = async (env, who = ADMIN) => (await scriptDuplicateDevices(env, who)).json();
const remove = async (env, who = ADMIN) => (await removeScriptDuplicateDevices(env, who)).json();
const hidden = (env, id) => !!env.DB.raw.prepare("SELECT hidden_at FROM devices WHERE id = ?").get(id).hidden_at;
const listed = async (env) => (await (await listDevices(env, ADMIN)).json()).devices;

test("the names come from one list the scripts use too", () => {
  assert.deepEqual([...SCRIPT_DEVICE_NAME_LIST].sort(), ["Archive script", "Names seed script (test)", "Raw archive script", "Seed script", "Smoke test script"]);
});

test("hides only the older, unreferenced copies, and keeps the newest of each name", async () => {
  const env = setup();
  add(env, "r1", RAW, 2); add(env, "r2", RAW, 3); add(env, "r3", RAW, 5);
  add(env, "s1", SMOKE, 4, { is_admin: 0 }); add(env, "s2", SMOKE, 6, { is_admin: 0 });
  add(env, "lone", SCRIPT_DEVICE_NAMES.archive, 2); // the only one of its name
  add(env, "pat1", "Pat", 2); add(env, "pat2", "Pat", 3); // not a script name
  add(env, "near", "Raw archive script 2", 2); add(env, "near2", "raw archive script", 2); // not exactly a script name
  const p = await preview(env);
  assert.equal(p.count, 3);
  assert.deepEqual(p.sample.map((d) => d.id).sort(), ["r1", "r2", "s1"]);
  assert.ok(p.sample.every((d) => d.name && !("cookie" in d)));
  // The list flags them, so the page knows to show the link even with no idle browsers.
  assert.deepEqual((await listed(env)).filter((d) => d.script_dupe).map((d) => d.id).sort(), ["r1", "r2", "s1"]);
  assert.equal((await listed(env)).filter((d) => d.idle).length, 0);

  assert.deepEqual(await remove(env), { removed: 3 });
  for (const id of ["r1", "r2", "s1"]) assert.ok(hidden(env, id), id);
  for (const id of ["r3", "s2", "lone", "pat1", "pat2", "near", "near2", "adm"]) assert.ok(!hidden(env, id), id);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM devices").get().n, 11); // nothing deleted
  assert.equal((await preview(env)).count, 0);
  assert.deepEqual(await remove(env), { removed: 0 });
});

test("keeps copies that edits, uploads, links, share codes, claims, person requests or a group point at", async () => {
  const env = setup(); const d = env.DB.raw;
  const ids = ["edit", "up", "link", "code", "claim", "ask", "grp", "plain"];
  ids.forEach((id, i) => add(env, id, RAW, 2 + i));
  add(env, "newest", RAW, 20);
  d.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('photo', 1, 'caption', 'null', '\"x\"', 'edit', 'x', 'accepted')").run();
  d.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_by) VALUES ('s', 'o', 'd', 't', 1, 1, 1, 1, 1, 'up')").run();
  d.prepare("INSERT INTO share_links (token, device_id, author_name) VALUES ('tok', 'link', 'x')").run();
  d.prepare("INSERT INTO share_codes (device_id, hash) VALUES ('code', 'h')").run();
  d.prepare("INSERT INTO share_claims (id, device_id, created_at, expires_at, bytes, files) VALUES ('c', 'claim', 1, 2, 1, '[]')").run();
  d.prepare("INSERT INTO device_syncs (id) VALUES ('g2')").run();
  const person = d.prepare("INSERT INTO people (name) VALUES ('P')").run().lastInsertRowid;
  d.prepare("INSERT INTO alert_me_requests (sync_id, person_id, device_id) VALUES ('g2', ?, 'ask')").run(person);
  d.prepare("INSERT INTO device_syncs (id) VALUES ('g')").run(); d.prepare("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES ('grp', 'g', 'first')").run();
  const p = await preview(env);
  assert.deepEqual(p.sample.map((x) => x.id), ["plain"]);
  assert.deepEqual(await remove(env), { removed: 1 });
  for (const id of ids.filter((x) => x !== "plain")) assert.ok(!hidden(env, id), id);
});

test("never hides the asker's own browser, even an older copy", async () => {
  const env = setup();
  add(env, "mine", RAW, 2); add(env, "newer", RAW, 3);
  const me = { id: "mine", is_admin: 1, status: "trusted" };
  assert.equal((await preview(env, me)).count, 0);
  assert.deepEqual(await remove(env, me), { removed: 0 });
  assert.ok(!hidden(env, "mine"));
});

test("a hidden copy that is used again shows again, and is then the newest one kept", async () => {
  const env = setup();
  add(env, "old", RAW, 2); add(env, "new", RAW, 3);
  await remove(env);
  assert.ok(hidden(env, "old"));
  assert.ok(!(await listed(env)).some((x) => x.id === "old"));
  env.DB.raw.prepare("UPDATE devices SET last_seen = datetime('now', '+1 minute') WHERE id = 'old'").run();
  assert.ok((await listed(env)).some((x) => x.id === "old"));
  // Now "old" is the newest listed one: "new" is the duplicate.
  assert.deepEqual((await preview(env)).sample.map((x) => x.id), ["new"]);
});

test("refused for a browser that is not admin", async () => {
  const env = setup();
  add(env, "old", RAW, 2); add(env, "new", RAW, 3);
  const fam = { id: "fam", is_admin: 0, status: "trusted" };
  await assert.rejects(scriptDuplicateDevices(env, fam), (e) => e instanceof HttpError && e.status === 403);
  await assert.rejects(removeScriptDuplicateDevices(env, fam), (e) => e instanceof HttpError && e.status === 403);
  assert.ok(!hidden(env, "old"));
});
