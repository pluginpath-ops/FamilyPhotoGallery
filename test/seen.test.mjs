// What a person has seen (src/seen.js): marks only move forward, belong to the person and not the browser, and count others' photos only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { requireDevice, sign } from "../src/auth.js";
import { HttpError } from "../src/util.js";
import { getSeen, putSeen, FRESH_MAX } from "../src/seen.js";
import { boot, whoAmI } from "../src/boot.js";
import * as sync from "../src/sync.js";
import * as questions from "../src/questions.js";
import { applyPhotoEdits } from "../src/edits.js";
import { listPhotos } from "../src/photos.js";
import { weekStart, addWeeks } from "../public/js/lib/scoring.js";
import { LATEST_CHANGE } from "../public/js/lib/changelog-meta.js";

const SQL = `INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_by) VALUES (?, 'o', 'd', 't', 1, 1, 1, 1, 1, ?)`;
function setup() {
  const env = { DB: testDb(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32) };
  const raw = env.DB.raw;
  for (const id of ["phone", "laptop", "tablet", "ben"]) raw.prepare("INSERT INTO devices (id, name, status, can_upload) VALUES (?, ?, 'trusted', 1)").run(id, id);
  raw.prepare("INSERT INTO devices (id, name, status, is_admin) VALUES ('adm', 'adm', 'trusted', 1)").run();
  let n = 0;
  const add = (by, count = 1) => { for (let i = 0; i < count; i++) raw.prepare(SQL).run(`${++n}`, by); return n; };
  return { env, raw, add };
}
const dev = async (env, id) => requireDevice(new Request("https://x/", { headers: { cookie: `ph=${await sign(env, { d: id, t: 1 })}` } }), env);
const post = (b) => new Request("https://x/api/seen", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json" } });
const mark = async (env, id, b) => (await putSeen(post(b), env, await dev(env, id))).json();
const seen = async (env, id) => (await getSeen(env, await dev(env, id))).json();
const refused = async (p, status) => { try { await p; } catch (e) { assert.ok(e instanceof HttpError, e); assert.equal(e.status, status); return; } assert.fail("allowed"); };
const code = async (env, id) => (await (await sync.startPairing(post({}), env, await dev(env, id))).json()).code;
const join = async (env, id, c) => sync.joinWithCode(post({ code: c }), env, await dev(env, id));

test("a browser that has never looked has no marks and nothing new", async () => {
  const { env, add } = setup();
  add("ben", 3);
  assert.deepEqual(await seen(env, "phone"), { seen: null, fresh: 0, new_questions: 0, answered: 0 });
});

test("new: others' photos after the mark; not your own, not deleted ones; no known uploader counts", async () => {
  const { env, raw, add } = setup();
  add("ben", 2);
  const m = await mark(env, "phone", { photo_id: 2 });
  assert.equal(m.fresh, 0);
  assert.ok(m.seen.photo_at);
  add("ben", 3); add("phone", 40); add(null);
  assert.equal((await seen(env, "phone")).fresh, 4);
  raw.prepare("UPDATE photos SET deleted_at = '2026-12-01' WHERE id = 3").run();
  assert.equal((await seen(env, "phone")).fresh, 3);
});

test("counting stops at the limit", async () => {
  const { env, raw, add } = setup();
  await mark(env, "phone", { photo_id: 0 });
  raw.exec("BEGIN"); add("ben", FRESH_MAX + 20); raw.exec("COMMIT");
  assert.equal((await seen(env, "phone")).fresh, FRESH_MAX);
});

test("a mark only moves forward, and each kind is kept apart", async () => {
  const { env, add } = setup();
  add("ben", 9);
  await mark(env, "phone", { photo_id: 7, change_id: 40 });
  const old = await mark(env, "phone", { photo_id: 4, change_id: 12 }); // an old tab
  assert.deepEqual([old.seen.photo_id, old.seen.change_id], [7, 40]);
  const week = weekStart();
  const p = await mark(env, "phone", { points_week: week });
  assert.deepEqual([p.seen.photo_id, p.seen.change_id, p.seen.points_week], [7, 40, week]);
  assert.equal((await mark(env, "phone", { points_week: addWeeks(week, -1) })).seen.points_week, week);
  assert.equal((await mark(env, "phone", { change_id: 1e6 })).seen.change_id, LATEST_CHANGE, "no further than there are entries");
});

test("an id above the newest photo, nonsense and a week to come are refused; a view-only visitor gets a 403", async () => {
  const { env, add } = setup();
  add("ben", 2);
  for (const b of [{ photo_id: 3 }, { photo_id: -1 }, { photo_id: "2" }, { change_id: 1.5 }, { points_week: "soon" }, { points_week: 5 }, { points_week: addWeeks(weekStart(), 1) }, {}]) await refused(mark(env, "phone", b), 400);
  assert.equal((await seen(env, "phone")).seen, null);
  await refused(putSeen(post({ photo_id: 1 }), env, { viewer: true }), 403);
  await assert.rejects(async () => getSeen(env, { viewer: true }), (e) => e.status === 403);
});

test("moving over: what a browser kept fills in what is missing and never replaces what's there", async () => {
  const { env, add } = setup();
  add("ben", 9);
  const first = await mark(env, "phone", { photo_id: 5, change_id: 30, kept: true });
  assert.deepEqual([first.seen.photo_id, first.seen.photo_at, first.fresh], [5, null, 4], "nobody's dot starts over, and no made-up date");
  const again = await mark(env, "phone", { photo_id: 9, change_id: 50, kept: true });
  assert.deepEqual([again.seen.photo_id, again.seen.change_id], [5, 30]);
});

test("joined devices share the marks: the group's win on joining, and looking on one clears both", async () => {
  const { env, add } = setup();
  add("ben", 9);
  await mark(env, "phone", { photo_id: 4 });
  await mark(env, "laptop", { photo_id: 9 });
  const c = await code(env, "phone"); // makes the group: the phone's marks go with it
  assert.equal((await seen(env, "phone")).seen.photo_id, 4);
  await join(env, "laptop", c);
  assert.equal((await seen(env, "laptop")).seen.photo_id, 4, "a photo shown twice rather than hidden");
  add("laptop", 2);
  assert.equal((await seen(env, "phone")).fresh, 5, "the laptop's uploads are the same person's");
  await mark(env, "phone", { photo_id: 11 });
  assert.equal((await seen(env, "laptop")).fresh, 0);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM seen_marks").get().n, 1);
});

test("a device that leaves takes a copy; the last one out leaves nothing behind", async () => {
  const { env, add } = setup();
  add("ben", 9);
  await mark(env, "phone", { photo_id: 6 });
  await join(env, "laptop", await code(env, "phone"));
  await sync.leave(env, await dev(env, "laptop"));
  assert.equal((await seen(env, "laptop")).seen.photo_id, 6);
  await mark(env, "laptop", { photo_id: 9 });
  assert.equal((await seen(env, "phone")).seen.photo_id, 6, "apart again");
  await sync.leave(env, await dev(env, "phone"));
  assert.equal((await seen(env, "phone")).seen.photo_id, 6);
  assert.deepEqual(env.DB.raw.prepare("SELECT who FROM seen_marks ORDER BY who").all().map((r) => r.who), ["d:laptop", "d:phone"]);
});

test("the admin puts devices together: a new group keeps the older mark; an existing group's wins", async () => {
  const { env, add } = setup();
  add("ben", 9);
  await mark(env, "phone", { photo_id: 8 });
  await mark(env, "laptop", { photo_id: 3 });
  const group = async (ids) => sync.adminGroup(post({ device_ids: ids, name: "Sam" }), env, await dev(env, "adm"));
  await group(["phone", "laptop"]);
  assert.equal((await seen(env, "phone")).seen.photo_id, 3);
  await mark(env, "tablet", { photo_id: 1 });
  await group(["phone", "tablet"]);
  assert.equal((await seen(env, "tablet")).seen.photo_id, 3);
  await sync.adminSeparate(post({ device_id: "tablet" }), env, await dev(env, "adm"));
  assert.equal((await seen(env, "tablet")).seen.photo_id, 3);
});

const ask = async (env, id, photo, fields) => (await questions.ask(post({ fields }), env, await dev(env, id), photo)).json();
const asked = async (env, id) => { const { new_questions, answered } = await seen(env, id); return [new_questions, answered]; };

test("questions: others' open ones asked since you looked, one for each photo; never your own, from any of your devices", async () => {
  const { env, raw, add } = setup();
  add("ben", 4);
  await ask(env, "ben", 1, ["date"]);
  await mark(env, "phone", { photo_id: 4, kept: true }); // the first time here
  await mark(env, "ben", { photo_id: 4, kept: true });
  assert.deepEqual(await asked(env, "phone"), [0, 0], "one asked before you came isn't new");
  await ask(env, "ben", 2, ["date", "people"]);
  await ask(env, "ben", 3, ["place"]);
  assert.deepEqual(await asked(env, "phone"), [2, 0]);
  assert.deepEqual(await asked(env, "ben"), [0, 0], "not the one who asked");
  raw.prepare("UPDATE photos SET deleted_at = '2026-12-01' WHERE id = 3").run();
  assert.deepEqual(await asked(env, "phone"), [1, 0], "nor on a photo in the trash");
  await join(env, "laptop", await code(env, "phone"));
  assert.deepEqual(await asked(env, "laptop"), [1, 0]);
  const newest = raw.prepare("SELECT MAX(id) AS id FROM photo_questions").get().id;
  assert.equal((await mark(env, "laptop", { question_id: newest })).new_questions, 0);
  assert.deepEqual(await asked(env, "phone"), [0, 0], "seen on one joined device is seen on the other");
  await ask(env, "laptop", 4, ["tags"]);
  assert.deepEqual(await asked(env, "phone"), [0, 0], "asked on your other device");
  assert.deepEqual(await asked(env, "ben"), [1, 0]);
  await mark(env, "phone", { question_id: 1 }); // an old tab
  assert.equal((await seen(env, "phone")).seen.question_id, newest);
  assert.equal((await mark(env, "phone", { question_id: 1e6 })).seen.question_id, newest + 1, "no further than there are questions");
  await refused(mark(env, "phone", { question_id: "2" }), 400);
});

test("questions: one that is answered or taken back is no longer new, and the asker hears of the answer", async () => {
  const { env, raw, add } = setup();
  add("ben", 2);
  await mark(env, "phone", { photo_id: 2, kept: true });
  await mark(env, "ben", { photo_id: 2, kept: true });
  await ask(env, "ben", 1, ["date"]);
  const { questions: [q] } = await ask(env, "ben", 2, ["people"]);
  assert.deepEqual(await asked(env, "phone"), [2, 0]);
  await questions.withdraw(env, await dev(env, "ben"), q.id);
  assert.deepEqual(await asked(env, "phone"), [1, 0]);
  await applyPhotoEdits(env, await dev(env, "phone"), [1], { date_text: { value: "1984" } });
  assert.deepEqual(await asked(env, "phone"), [0, 0]);
  assert.deepEqual(await asked(env, "ben"), [0, 1]);
});

test("the lists of questions say how far they go, and no other list does", async () => {
  const { env, add } = setup();
  add("ben", 2);
  await ask(env, "ben", 1, ["date"]);
  const list = async (id, q) => { const url = new URL(`https://x/api/photos?${q}`); return (await listPhotos(new Request(url), env, id === "viewer" ? { viewer: true } : await dev(env, id), url)).json(); };
  for (const q of ["needs=1", "asked=open"]) assert.equal((await list("phone", q)).newest_question, 1, q);
  assert.ok(!("newest_question" in (await list("phone", "sort=date"))));
  assert.ok(!("newest_question" in (await list("viewer", "needs=1"))));
});

test("the daily job forgets the marks of browsers and groups that are gone", async () => {
  const { env, raw, add } = setup();
  add("ben", 2);
  await mark(env, "phone", { photo_id: 1 });
  raw.prepare("INSERT INTO seen_marks (who, photo_id) VALUES ('d:gone', 1), ('g:gone', 1)").run();
  await sync.cleanup(env);
  assert.deepEqual(raw.prepare("SELECT who FROM seen_marks").all().map((r) => r.who), ["d:phone"]);
});

test("boot and /api/me carry the marks and the count; a view-only visitor gets neither", async () => {
  const { env, add } = setup();
  add("ben", 5);
  await mark(env, "phone", { photo_id: 2, change_id: 12 });
  const d = await dev(env, "phone");
  const { me } = await (await boot(env, d, new URL("https://x/api/boot"))).json();
  assert.equal(me.fresh, 3);
  assert.deepEqual([me.seen.photo_id, me.seen.change_id], [2, 12]);
  assert.equal(me.answered, 0);
  assert.ok("trust_mode" in me);
  assert.equal((await whoAmI(env, d)).fresh, 3);
  assert.deepEqual([me.person_id, me.devices], [null, 0]);
  const id = env.DB.raw.prepare("INSERT INTO people (name) VALUES ('Anna') RETURNING id").get().id;
  await join(env, "laptop", await code(env, "phone"));
  env.DB.raw.prepare("INSERT INTO alert_prefs (sync_id, me_person_id) SELECT id, ? FROM device_syncs").run(id);
  const both = await whoAmI(env, await dev(env, "laptop"));
  assert.deepEqual([both.person_id, both.devices], [id, 2], "who the person is linked to, for the circle's menu");
  env.DB.raw.prepare("UPDATE people SET hidden = 1").run();
  assert.equal((await whoAmI(env, await dev(env, "laptop"))).person_id, null, "not someone taken off the list");
  const v = (await (await boot(env, { viewer: true, via: "link" }, new URL("https://x/api/boot"))).json()).me;
  assert.ok(!("seen" in v) && !("fresh" in v) && !("person_id" in v));
});
