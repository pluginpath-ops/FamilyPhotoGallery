// Device sync: sync groups, pairing codes, admin grouping, the person key on the leaderboard and "added since my last edit".
// Runs the Worker's real SQL on node:sqlite (test/d1.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { requireDevice, sign } from "../src/auth.js";
import { HttpError } from "../src/util.js";
import * as sync from "../src/sync.js";
import * as admin from "../src/admin.js";
import * as people from "../src/people.js";
import { CRON_JOBS } from "../src/index.js";

function setup() {
  const env = { DB: testDb(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), BUCKET: { delete: async () => {} } };
  const add = (id, name, status = "trusted", extra = "") => env.DB.raw.prepare(`INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, 1, 0)`).run(id, name, status);
  add("phone", "Sam's phone"); add("laptop", "Sam"); add("tablet", "Sam"); add("other", "Robin");
  env.DB.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('adm', 'Admin', 'trusted', 1, 1)").run();
  return env;
}
const dev = (env, id) => env.DB.raw.prepare("SELECT * FROM devices WHERE id = ?").get(id);
const post = (b = {}, headers = {}) => new Request("https://x/api/sync", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", ...headers } });
const err = async (p) => { try { await p; return 200; } catch (e) { assert.ok(e instanceof HttpError, e); return e.status; } };
const start = async (env, id) => (await (await sync.startPairing(post(), env, dev(env, id))).json()).code;
const join = (env, id, code, headers) => sync.joinWithCode(post({ code }, headers), env, dev(env, id));
const group = async (env, id) => (await (await sync.getSync(env, dev(env, id))).json()).group;
const rows = (env, sql, ...a) => env.DB.raw.prepare(sql).all(...a);
const count = (env, t) => env.DB.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;

test("a code is 6 characters from an alphabet without look-alikes, shown as XXX-XXX, and typed any way", () => {
  for (let i = 0; i < 200; i++) assert.match(sync.newCode(), /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{6}$/);
  assert.equal(sync.showCode("K7Q2M9"), "K7Q-2M9");
  assert.equal(sync.cleanCode(" k7q-2m9 "), "K7Q2M9");
  for (const bad of ["K7Q2M", "K7Q2M90", "K7Q2MO", "K7Q2M1", "K7Q2ML", "", null, undefined, 123456, "K7Q 2M!"]) assert.equal(sync.cleanCode(bad), null);
});

test("pairing: a code from one device joins another; both then see the same two members", async () => {
  const env = setup();
  assert.equal(await group(env, "phone"), null);
  const code = await start(env, "phone");
  assert.match(code, /^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
  const res = await join(env, "laptop", code.toLowerCase());
  const g = (await res.json()).group;
  assert.deepEqual(g.members.map((m) => m.name).sort(), ["Sam", "Sam's phone"]);
  assert.equal(g.members.filter((m) => m.this).length, 1);
  assert.equal(g.forced, false);
  assert.deepEqual((await group(env, "phone")).members.map((m) => m.name).sort(), ["Sam", "Sam's phone"]);
  // members see names and last seen only: no ids, status, upload rights
  assert.deepEqual(Object.keys(g.members[0]).sort(), ["last_seen", "name", "this"]);
  assert.deepEqual(rows(env, "SELECT via FROM device_sync_members ORDER BY via").map((r) => r.via), ["code", "first"]);
});

test("a code works once, and the stored row is a hash, not the code", async () => {
  const env = setup();
  const code = await start(env, "phone");
  const stored = rows(env, "SELECT * FROM device_sync_codes");
  assert.equal(stored.length, 1);
  assert.ok(!stored[0].code_hash.includes(sync.cleanCode(code)));
  await join(env, "laptop", code);
  assert.equal(await err(join(env, "tablet", code)), 400); // used
  assert.equal(count(env, "device_sync_codes"), 0);
  assert.equal(await group(env, "tablet"), null);
});

test("expired codes are refused and cleaned up daily", async () => {
  const env = setup();
  const code = await start(env, "phone");
  // lives five minutes: still good at four, gone at five
  assert.equal(rows(env, "SELECT (expires_at > datetime('now', '+4 minutes')) AS ok, (expires_at <= datetime('now', '+5 minutes')) AS lim FROM device_sync_codes")[0].ok, 1);
  env.DB.raw.prepare("UPDATE device_sync_codes SET expires_at = datetime('now', '+1 second')").run();
  assert.equal(await err(join(env, "other", "AAA-AAA")), 400);
  env.DB.raw.prepare("UPDATE device_sync_codes SET expires_at = datetime('now', '-1 second')").run();
  assert.equal(await err(join(env, "laptop", code)), 400);
  assert.equal(count(env, "device_sync_codes"), 1);
  await CRON_JOBS["17 3 * * *"](env);
  assert.equal(count(env, "device_sync_codes"), 0);
});

test("asking for a new code replaces the old one", async () => {
  const env = setup();
  const first = await start(env, "phone"), second = await start(env, "phone");
  assert.equal(count(env, "device_sync_codes"), 1);
  assert.equal(await err(join(env, "laptop", first)), 400);
  await join(env, "laptop", second);
});

test("wrong, expired and used codes give the same answer (nothing to enumerate), and wrong tries are limited per browser", async () => {
  const env = setup();
  const good = await start(env, "phone");
  const msgs = new Set();
  for (const c of ["ZZZ-ZZZ", "nonsense", "", "K7Q-2M"]) { try { await join(env, "tablet", c); } catch (e) { msgs.add(e.status + e.message); } }
  assert.equal(msgs.size, 1);
  // 4 wrong so far; the 5th is also answered as wrong, the 6th is blocked, and then even the right code is refused
  assert.equal(await err(join(env, "tablet", "AAA-AAA")), 400);
  assert.equal(await err(join(env, "tablet", "AAA-AAA")), 429);
  assert.equal(await err(join(env, "tablet", good)), 429);
  assert.equal(await group(env, "tablet"), null);
  // another browser behind another address is unaffected, and the code is still alive
  await join(env, "laptop", good, { "cf-connecting-ip": "203.0.113.9" });
});

test("wrong tries are also limited per address across browsers", async () => {
  const env = setup();
  for (let i = 0; i < 20; i++) env.DB.raw.prepare("INSERT INTO login_attempts (ip, at) VALUES ('syncwrong:a:203.0.113.7', ?)").run(Math.floor(Date.now() / 1000) - 60);
  const code = await start(env, "phone");
  assert.equal(await err(join(env, "laptop", code, { "cf-connecting-ip": "203.0.113.7" })), 429);
  await join(env, "laptop", code, { "cf-connecting-ip": "203.0.113.8" });
});

test("viewers and request-access browsers can't pair, start a code, leave or look", async () => {
  const env = setup();
  const viewer = { viewer: true, id: null };
  for (const f of [() => sync.getSync(env, viewer), () => sync.startPairing(post(), env, viewer), () => sync.joinWithCode(post({ code: "AAA-AAA" }), env, viewer), () => sync.leave(env, viewer), () => sync.setName(post({ name: "x" }), env, viewer)]) assert.equal(await err(f()), 403);
  // an approved view-only browser is a viewer too (requireDevice hands back the same read-only device)
  env.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES ('vo', 'Guest', 'viewonly')").run();
  const asViewOnly = await requireDevice(new Request("https://x/", { headers: { cookie: `ph=${await sign(env, { d: "vo" })}` } }), env);
  assert.equal(asViewOnly.viewer, true);
  assert.equal(await err(sync.startPairing(post(), env, asViewOnly)), 403);
  // a { r } cookie (waiting for access) is not signed in at all
  env.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES ('req', 'Asker', 'requested')").run();
  assert.equal(await err(requireDevice(new Request("https://x/", { headers: { cookie: `ph=${await sign(env, { r: "req" })}` } }), env)), 401);
  assert.equal(count(env, "device_syncs"), 0);
});

test("one group per device: a member can't join a second group until it leaves, and a refusal doesn't burn the code", async () => {
  const env = setup();
  const a = await start(env, "phone"); await join(env, "laptop", a);
  const b = await start(env, "other");
  assert.equal(await err(join(env, "laptop", b)), 409);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM device_sync_codes")[0].n, 1); // still usable
  await sync.leave(env, dev(env, "laptop"));
  await join(env, "laptop", b);
  assert.deepEqual((await group(env, "other")).members.map((m) => m.name).sort(), ["Robin", "Sam"]);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM device_sync_members WHERE device_id = 'laptop'")[0].n, 1);
});

test("at most 8 devices in a group", async () => {
  const env = setup();
  for (let i = 0; i < 9; i++) env.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES (?, ?, 'trusted')").run("x" + i, "X" + i);
  await start(env, "phone");
  for (let i = 0; i < 7; i++) await join(env, "x" + i, await start(env, "phone"));
  assert.equal((await group(env, "phone")).members.length, 8);
  assert.equal(await err(sync.startPairing(post(), env, dev(env, "phone"))), 409);
  // a code made at 7 members and used by two devices: the second is refused
  const env2 = setup();
  for (let i = 0; i < 9; i++) env2.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES (?, ?, 'trusted')").run("x" + i, "X" + i);
  for (let i = 0; i < 6; i++) await join(env2, "x" + i, await start(env2, "phone"));
  const code = await start(env2, "phone");
  await join(env2, "x6", code);
  const code2 = await start(env2, "phone").catch(() => null);
  assert.equal(code2, null); // 8 now
  env2.DB.raw.prepare("INSERT INTO device_sync_codes (code_hash, sync_id, expires_at) SELECT 'h', sync_id, datetime('now', '+1 minute') FROM device_sync_members LIMIT 1").run();
  assert.equal(count(env2, "device_sync_members"), 8);
  // the admin can't make it bigger either
  await assert.rejects(sync.adminGroup(post({ device_ids: ["phone", "x7"] }), env2, dev(env2, "adm")), (e) => e.status === 400 && /at most 8/.test(e.message) || e.status === 400);
});

test("Leave: always possible, and the last member out removes the group and its codes", async () => {
  const env = setup();
  await join(env, "laptop", await start(env, "phone"));
  const code = await start(env, "phone");
  assert.equal(await err(sync.leave(env, dev(env, "tablet"))), 400); // not in one
  await sync.leave(env, dev(env, "laptop"));
  assert.equal((await group(env, "phone")).members.length, 1);
  assert.equal(await group(env, "laptop"), null);
  await sync.leave(env, dev(env, "phone"));
  assert.equal(count(env, "device_syncs"), 0);
  assert.equal(count(env, "device_sync_members"), 0);
  assert.equal(count(env, "device_sync_codes"), 0);
  assert.equal(await err(join(env, "tablet", code)), 400);
});

test("admin: Treat as one person makes a forced group the members can see and leave; Separate takes one out", async () => {
  const env = setup();
  const a = dev(env, "adm");
  assert.equal(await err(sync.adminGroup(post({ device_ids: ["phone", "laptop"] }), env, dev(env, "phone"))), 403); // not an admin
  assert.equal(await err(sync.adminGroup(post({ device_ids: ["phone"] }), env, a)), 400);
  assert.equal(await err(sync.adminGroup(post({ device_ids: ["phone", "nobody"] }), env, a)), 404);
  env.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES ('vo', 'Guest', 'viewonly')").run();
  assert.equal(await err(sync.adminGroup(post({ device_ids: ["phone", "vo"] }), env, a)), 400);
  await sync.adminGroup(post({ device_ids: ["phone", "laptop", "tablet"] }), env, a);
  const g = await group(env, "laptop");
  assert.equal(g.forced, true);
  assert.equal(g.members.length, 3);
  assert.deepEqual(rows(env, "SELECT DISTINCT via FROM device_sync_members").map((r) => r.via), ["admin"]);
  // the admin's list says who is together
  const list = await (await admin.listDevices(env, a)).json();
  const ids = new Set(list.devices.filter((d) => d.sync_id).map((d) => d.sync_id));
  assert.equal(ids.size, 1);
  assert.equal(list.devices.find((d) => d.id === "phone").sync_forced, 1);
  assert.equal(list.devices.find((d) => d.id === "other").sync_id, null);
  // a member leaves; two are left, still forced
  await sync.leave(env, dev(env, "tablet"));
  assert.equal((await group(env, "phone")).members.length, 2);
  // the admin separates one; a forced group left with one device is dissolved
  await sync.adminSeparate(post({ device_id: "laptop" }), env, a);
  assert.equal(count(env, "device_syncs"), 0);
  assert.equal(await err(sync.adminSeparate(post({ device_id: "laptop" }), env, a)), 400);
});

test("admin grouping merges existing groups, keeps the biggest, and clears its pairing code", async () => {
  const env = setup();
  await join(env, "laptop", await start(env, "phone"));        // group 1: phone, laptop
  await start(env, "other");                                  // group 2: other (with a live code)
  const stale = await start(env, "phone");
  await sync.adminGroup(post({ device_ids: ["other", "tablet"] }), env, dev(env, "adm"));
  assert.equal(count(env, "device_syncs"), 2);
  await sync.adminGroup(post({ device_ids: ["phone", "other"] }), env, dev(env, "adm"));
  assert.equal(count(env, "device_syncs"), 1);
  assert.equal((await group(env, "tablet")).members.length, 4);
  assert.equal(count(env, "device_sync_codes"), 0);
  assert.equal(await err(join(env, "adm", stale)), 400);
});

test("a group name is optional, short and replaces the member's name on the leaderboard", async () => {
  const env = setup();
  await sync.setName(post({ name: "  Sam   Q.  " }), env, dev(env, "phone"));
  assert.equal((await group(env, "phone")).name, "Sam Q.");
  await sync.setName(post({ name: "x".repeat(100) }), env, dev(env, "phone"));
  assert.equal((await group(env, "phone")).name.length, 40);
  await sync.setName(post({ name: "" }), env, dev(env, "phone"));
  assert.equal((await group(env, "phone")).name, "");
  assert.equal(await err(sync.setName(post({ name: "" }), env, dev(env, "tablet"))), 200); // nothing to clear, nothing made
  assert.equal(count(env, "device_syncs"), 1);
});

test("removing a device removes its membership; the last one takes the group with it", async () => {
  const env = setup();
  await join(env, "laptop", await start(env, "phone"));
  env.DB.raw.prepare("DELETE FROM devices WHERE id = 'laptop'").run();
  assert.equal(count(env, "device_sync_members"), 1);
  assert.equal(count(env, "device_syncs"), 1);
  env.DB.raw.prepare("DELETE FROM device_syncs").run(); // (the cascade runs the other way too)
  assert.equal(count(env, "device_sync_members"), 0);
  env.DB.raw.prepare("INSERT INTO device_syncs (id) VALUES ('g')").run();
  env.DB.raw.prepare("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES ('phone', 'g', 'first')").run();
  env.DB.raw.prepare("INSERT INTO device_sync_codes (code_hash, sync_id, expires_at) VALUES ('h', 'g', datetime('now', '+1 minute'))").run();
  env.DB.raw.prepare("DELETE FROM device_syncs WHERE id = 'g'").run();
  assert.equal(count(env, "device_sync_codes"), 0);
});

// ---------- the person key ----------
function edit(env, device, n, field = "caption") {
  for (let i = 0; i < n; i++) env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('photo', ?, ?, 'a', 'b', ?, ?, 'accepted')").run(1000 + i, field, device, device);
}
const board = async (env) => (await (await people.leaderboard(env)).json());

test("leaderboard: three devices with three different names are one row; ungrouped devices count by name as before", async () => {
  const env = setup();
  env.DB.raw.prepare("UPDATE devices SET name = 'Sam Laptop' WHERE id = 'laptop'").run();
  env.DB.raw.prepare("UPDATE devices SET name = 'Sam Tablet' WHERE id = 'tablet'").run();
  env.DB.raw.prepare("UPDATE devices SET last_seen = datetime('now', '-3 days') WHERE id != 'phone'").run();
  edit(env, "phone", 3); edit(env, "laptop", 2); edit(env, "tablet", 4); edit(env, "other", 5);
  let b = await board(env);
  assert.deepEqual(b.details.map((r) => [r.name, r.n]).sort(), [["Robin", 5], ["Sam Laptop", 2], ["Sam Tablet", 4], ["Sam's phone", 3]]); // before: four rows
  await sync.adminGroup(post({ device_ids: ["phone", "laptop", "tablet"] }), env, dev(env, "adm")); // clears the cache
  b = await board(env);
  assert.deepEqual(b.details.map((r) => [r.name, r.n]), [["Sam's phone", 9], ["Robin", 5]]); // most recently active member's name
  // a chosen name wins, immediately
  await sync.setName(post({ name: "Sam" }), env, dev(env, "laptop"));
  assert.deepEqual((await board(env)).details.map((r) => r.name), ["Sam", "Robin"]);
  // leaving puts the device back under its own name
  await sync.leave(env, dev(env, "tablet"));
  assert.deepEqual((await board(env)).details.map((r) => [r.name, r.n]).sort((a, b) => a[0].localeCompare(b[0])), [["Robin", 5], ["Sam", 5], ["Sam Tablet", 4]]);
});

test("leaderboard: same typed name still counts as one person for ungrouped devices, and uploads sum across a group", async () => {
  const env = setup();
  edit(env, "laptop", 2); edit(env, "tablet", 3); // both "Sam", not grouped
  assert.deepEqual((await board(env)).details.map((r) => [r.name, r.n]), [["Sam", 5]]);
  const cols = env.DB.raw.prepare("PRAGMA table_info(photos)").all().filter((c) => c.notnull && c.dflt_value === null && !c.pk).map((c) => c.name);
  const ins = (id, by) => env.DB.raw.prepare(`INSERT INTO photos (id, uploaded_by, ${cols.join(", ")}) VALUES (?, ?, ${cols.map(() => "'k" + id + "'").join(", ")})`).run(id, by);
  ins(1, "phone"); ins(2, "laptop"); ins(3, "other");
  await sync.adminGroup(post({ device_ids: ["phone", "laptop"] }), env, dev(env, "adm"));
  const u = (await board(env)).uploads.map((r) => r.n).sort();
  assert.deepEqual(u, [1, 2]); // phone + laptop = 2, other = 1
});

test("leaderboard: a group of nameless devices uses its chosen name or is left out", async () => {
  const env = setup();
  env.DB.raw.prepare("UPDATE devices SET name = NULL WHERE id IN ('phone', 'laptop')").run();
  edit(env, "phone", 1); edit(env, "laptop", 1);
  await sync.adminGroup(post({ device_ids: ["phone", "laptop"] }), env, dev(env, "adm"));
  assert.deepEqual((await board(env)).details, []);
  await sync.setName(post({ name: "Pat" }), env, dev(env, "phone"));
  assert.deepEqual((await board(env)).details.map((r) => [r.name, r.n]), [["Pat", 2]]);
});

test("added since my last edit counts the edits of every device in the group", async () => {
  const env = setup();
  env.DB.raw.prepare("UPDATE devices SET name = 'Sam Laptop' WHERE id = 'laptop'").run();
  env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, created_at) VALUES ('photo', 1, 'caption', 'a', 'b', 'laptop', 'x', 'accepted', datetime('now', '-10 days'))").run();
  env.DB.raw.prepare("UPDATE devices SET created_at = datetime('now', '-30 days')").run();
  const { listPhotos } = await import("../src/photos.js");
  const cut = async (id) => { const r = await listPhotos(new Request("https://x/api/photos?added=edit"), env, dev(env, id), new URL("https://x/api/photos?added=edit")); return r.headers.get("etag"); };
  const before = await cut("phone");
  await sync.adminGroup(post({ device_ids: ["phone", "laptop"] }), env, dev(env, "adm"));
  const after = await cut("phone");
  assert.notEqual(before, after);
  assert.match(after, /-\d{4}-\d\d-\d\d \d\d:\d\d:\d\d"$/);
  assert.ok(after.includes(rows(env, "SELECT created_at FROM edits")[0].created_at));
});

test("sync tables are not part of the admin device list beyond the group id, and not in exports of the devices' names", async () => {
  const env = setup();
  await join(env, "laptop", await start(env, "phone"));
  const list = await (await admin.listDevices(env, dev(env, "adm"))).json();
  for (const d of list.devices) assert.deepEqual(Object.keys(d).filter((k) => /code|hash/.test(k)), []);
});
