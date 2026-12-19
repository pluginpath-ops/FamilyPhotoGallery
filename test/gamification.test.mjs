// Gamification against real SQLite (test/d1.mjs): what scores (once per outcome), who it belongs to (browser or
// "Treat as one person" group, never a typed name), the weekly freeze (cron only), the cache, mute, bounty albums and
// "Looks right". The scoring maths on its own is in test/scoring.test.mjs; the routes' roles are in test/roles.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import * as gamification from "../src/gamification.js";
import * as admin from "../src/admin.js";
import * as coll from "../src/collections.js";
import * as points from "../src/points.js";
import { applyPhotoEdits } from "../src/edits.js";
import { getPhoto } from "../src/photos.js";
import { weekStart, addWeeks, POINTS } from "../public/js/lib/scoring.js";

function setup() {
  const db = testDb();
  const env = { DB: db, FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), BUCKET: { head: async () => null } };
  const add = (id, name, status, admin = 0) => db.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, 1, ?)").run(id, name, status, admin);
  add("adm", "Admin", "trusted", 1);
  add("ann", "Ann", "trusted");
  add("bob", "Bob", "trusted");
  add("unt", "Una", "untrusted"); // edits are provisional
  return env;
}
const dev = (env, id) => env.DB.raw.prepare("SELECT * FROM devices WHERE id = ?").get(id);
const req = (b) => new Request("https://x", { method: "POST", body: JSON.stringify(b) });
const thisWeek = () => weekStart(new Date());
const at = (h = 10, m = 0) => `${thisWeek()} ${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00`; // Monday after 08:00 UTC: this week
let sha = 0;
const addPhoto = (env, { by = "adm", uploadedAt = `${addWeeks(thisWeek(), -10)} 10:00:00`, dateFrom = null, people = [] } = {}) => Number(env.DB.raw.prepare(
  `INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_by, uploaded_at, date_from, people_json)
   VALUES (?, 'o', 'd', 't', 100, 100, 100, 100, 10, ?, ?, ?, ?)`).run(String(++sha).padStart(64, "0"), by, uploadedAt, dateFrom, JSON.stringify(people)).lastInsertRowid);
const logEdit = (env, { entity = "photo", id, field, from = null, to, by, when = at(), status = "accepted" }) => env.DB.raw.prepare(
  "INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
  .run(entity, id, field, JSON.stringify(from), JSON.stringify(to), by, by, status, when);
const board = async (env, range = "week", device = null) => (await gamification.leaderboard(env, range, device)).json();
const fresh = async (env, range, device) => { env.DB.raw.prepare("DELETE FROM cached").run(); return board(env, range, device); };
const pointsOf = (b, name) => b.scores.filter((r) => r.name === name).map((r) => r.points);

// ---------- what scores ----------

test("details: 6 for filling one in, 1 for changing one, nothing for clearing or removing; once per photo, detail and person", async () => {
  const env = setup();
  const [p1, p2, p3] = [addPhoto(env), addPhoto(env), addPhoto(env)];
  logEdit(env, { id: p1, field: "place", from: null, to: "Home", by: "ann" }); // 6
  logEdit(env, { id: p1, field: "place", from: "Home", to: "Lake", by: "ann" }); // same outcome again: 0
  logEdit(env, { id: p1, field: "place", from: "Lake", to: "Home", by: "ann" }); // and back: 0
  logEdit(env, { id: p2, field: "caption", from: "X", to: "Y", by: "ann" }); // changed: 1
  logEdit(env, { id: p2, field: "date_text", from: "1980", to: "", by: "ann" }); // cleared: 0
  logEdit(env, { id: p3, field: "tags", from: [], to: ["beach"], by: "ann" }); // 6
  logEdit(env, { id: p3, field: "tags", from: ["beach"], to: [], by: "ann" }); // removed: 0
  logEdit(env, { id: p1, field: "place", from: "Home", to: "Shore", by: "bob" }); // another person changing it: 1
  const b = await board(env);
  assert.deepEqual(pointsOf(b, "Ann"), [6 + 1 + 6]);
  assert.deepEqual(pointsOf(b, "Bob"), [1]);
  assert.equal(b.details.find((r) => r.name === "Ann").n, 3);
});

test("pins and faces: moving a pin or renaming a face scores once, provisional (untrusted) edits included", async () => {
  const env = setup();
  const person = Number(env.DB.raw.prepare("INSERT INTO people (name, created_by) VALUES ('Grandpa', 'adm')").run().lastInsertRowid);
  const p = addPhoto(env, { people: [person] });
  for (let i = 0; i < 5; i++) await points.setPoint(req({ person, x: 0.1 + i / 10, y: 0.5 }), env, dev(env, "unt"), p);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM edits WHERE entity = 'point' AND status = 'provisional'").get().n, 5);
  const face = Number(env.DB.raw.prepare("INSERT INTO faces (photo_id, x, y, w, h) VALUES (?, 0.1, 0.1, 0.2, 0.2)").run(p).lastInsertRowid);
  logEdit(env, { entity: "face", id: face, field: "person", from: { p: null, s: "detected" }, to: { p: 1, s: "named" }, by: "unt", status: "provisional" });
  logEdit(env, { entity: "face", id: face, field: "person", from: { p: 1, s: "named" }, to: { p: 2, s: "named" }, by: "unt", status: "provisional" });
  logEdit(env, { entity: "face", id: face, field: "person", from: { p: 2, s: "named" }, to: { p: 1, s: "named" }, by: "unt", status: "provisional" });
  const b = await board(env);
  assert.deepEqual(pointsOf(b, "Una"), [POINTS.name + POINTS.name]);
});

test("faces: confirming a suggestion or dismissing a face is 1, naming one by hand 10", async () => {
  const env = setup();
  const p = addPhoto(env);
  const face = () => Number(env.DB.raw.prepare("INSERT INTO faces (photo_id, x, y, w, h) VALUES (?, 0.1, 0.1, 0.2, 0.2)").run(p).lastInsertRowid);
  logEdit(env, { entity: "face", id: face(), field: "person", from: { p: 5, s: "suggested" }, to: { p: 5, s: "named" }, by: "ann" });
  logEdit(env, { entity: "face", id: face(), field: "person", from: { p: null, s: "detected" }, to: { p: null, s: "rejected" }, by: "ann" });
  logEdit(env, { entity: "face", id: face(), field: "person", from: { p: null, s: "detected" }, to: { p: 7, s: "named" }, by: "ann" });
  assert.deepEqual(pointsOf(await board(env), "Ann"), [1 + 1 + 10]);
});

test("a rejected edit loses its points, in this week and in a frozen one (the next freeze re-checks it)", async () => {
  const env = setup();
  const adm = dev(env, "adm");
  const now = new Date();
  const old = addWeeks(weekStart(now), -3);
  const [p1, p2] = [addPhoto(env), addPhoto(env)];
  logEdit(env, { id: p1, field: "place", to: "Old", by: "unt", when: `${old} 10:00:00`, status: "provisional" });
  await applyPhotoEdits(env, dev(env, "unt"), [p2], { place: { value: "Now" } });
  await gamification.freezeWeeks(env, now);
  assert.equal(env.DB.raw.prepare("SELECT points FROM leaderboard_weeks WHERE who = 'd:unt'").get().points, 6);
  assert.deepEqual(pointsOf(await fresh(env, "all"), "Una"), [12]);

  await admin.deviceAction(req({ action: "revert" }), env, adm, "unt");
  assert.deepEqual(pointsOf(await fresh(env, "all"), "Una"), [6], "this week's is gone at once (once the board is recomputed)");
  await gamification.freezeWeeks(env, new Date(now.getTime() + 7 * 86400_000)); // next week's freeze
  assert.deepEqual(pointsOf(await fresh(env, "all"), "Una"), [], "and the frozen week's after the next freeze");
});

test("answers: to the browser that answered, never for your own question (even under another name)", async () => {
  const env = setup();
  const p = addPhoto(env);
  const ask = (asker, answerer, name) => env.DB.raw.prepare(
    `INSERT INTO photo_questions (photo_id, field, who, device_id, author_name, state, answered_at, answered_by, answered_device)
     VALUES (?, 'place', ?, ?, ?, 'answered', ?, ?, ?)`).run(p, asker, asker, asker, at(), name, answerer);
  ask("bob", "bob", "Robert"); // Bob answers his own question after renaming: 0
  ask("bob", "ann", "Bob"); // Ann answers, whatever name she typed: 20 to Ann
  // An answer from before answered_device: the latest browser with that name (once, however many share it).
  env.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES ('ann2', 'Ann', 'trusted')").run();
  env.DB.raw.prepare(`INSERT INTO photo_questions (photo_id, field, who, device_id, author_name, state, answered_at, answered_by)
    VALUES (?, 'date', 'bob', 'bob', 'Bob', 'answered', ?, 'Ann')`).run(p, at());
  const b = await board(env);
  assert.deepEqual(pointsOf(b, "Bob"), []);
  assert.equal(pointsOf(b, "Ann").reduce((s, n) => s + n, 0), 40);
});

test("stories: 20 when published, to the author, in the week first published; an album note counts once", async () => {
  const env = setup();
  env.DB.raw.prepare("INSERT INTO stories (title, body, draft, created_by) VALUES ('Draft', 'wip', 1, 'ann')").run();
  env.DB.raw.prepare("INSERT INTO stories (title, body, draft, created_by, published_at) VALUES ('Published', 'done', 0, 'ann', ?)").run(at(11));
  const about = Number(env.DB.raw.prepare("INSERT INTO stories (title, body, draft, created_by, published_at) VALUES ('About', 'notes', 0, 'bob', ?)").run(at(12)).lastInsertRowid);
  env.DB.raw.prepare("INSERT INTO albums (name, created_by, story_id) VALUES ('Trip', 'adm', ?)").run(about);
  const b = await board(env);
  assert.deepEqual(pointsOf(b, "Ann"), [20]);
  assert.deepEqual(pointsOf(b, "Bob"), [20]);
  assert.equal(b.stories.find((r) => r.name === "Ann").n, 1);
});

test("bounty albums double details, pins and names; old uploads earn their age; a first photo of someone earns 100 once", async () => {
  const env = setup();
  const grandma = Number(env.DB.raw.prepare("INSERT INTO people (name, created_by) VALUES ('Grandma', 'adm')").run().lastInsertRowid);
  const year = new Date().getUTCFullYear();
  const p1 = addPhoto(env, { by: "ann", uploadedAt: at(9), dateFrom: "1964-06-01" });
  const p2 = addPhoto(env, { by: "bob", uploadedAt: at(9), dateFrom: "1984-06-01" });
  const p3 = addPhoto(env);
  const album = Number(env.DB.raw.prepare("INSERT INTO albums (name, created_by, is_bounty) VALUES ('Box', 'adm', 1)").run().lastInsertRowid);
  env.DB.raw.prepare("INSERT INTO album_photos (album_id, photo_id, added_by) VALUES (?, ?, 'adm')").run(album, p2);
  logEdit(env, { id: p1, field: "place", to: "Home", by: "ann", when: at(11) }); // 6
  logEdit(env, { id: p1, field: "people", from: [], to: [grandma], by: "ann", when: at(11) }); // first photo of Grandma: 100
  logEdit(env, { id: p3, field: "people", from: [], to: [grandma], by: "bob", when: at(12) }); // not her first: 0
  logEdit(env, { id: p2, field: "place", to: "Beach", by: "bob", when: at(11) }); // 6 x 2
  const pin = Number(env.DB.raw.prepare("INSERT INTO photo_points (photo_id, person_id, x, y, created_by) VALUES (?, ?, 0.5, 0.5, 'bob')").run(p2, grandma).lastInsertRowid);
  logEdit(env, { entity: "point", id: pin, field: "xy", to: { x: 0.5, y: 0.5 }, by: "bob", when: at(11) }); // 10 x 2
  const b = await board(env);
  assert.deepEqual(pointsOf(b, "Ann"), [Math.floor((year - 1964) / 10) * 10 + 6 + 100]);
  assert.deepEqual(pointsOf(b, "Bob"), [Math.floor((year - 1984) / 10) * 10 + 12 + 20]);
});

test("the upload age-bonus cap, when set, caps it per person per day", async () => {
  const env = setup();
  addPhoto(env, { by: "ann", uploadedAt: at(10), dateFrom: "1960-01-01" });
  addPhoto(env, { by: "ann", uploadedAt: at(10, 5), dateFrom: "1960-01-01" });
  await admin.putSettings(req({ upload_points_cap_per_day: 50 }), env, dev(env, "adm"));
  assert.deepEqual(pointsOf(await board(env), "Ann"), [50]);
});

// ---------- who ----------

test("who: a sync group is one person; browsers that only share a typed name are not; `me` is found by browser", async () => {
  const env = setup();
  env.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES ('imp', 'Ann', 'trusted'), ('ann2', 'Ann tablet', 'trusted')").run();
  const [p1, p2, p3] = [addPhoto(env), addPhoto(env), addPhoto(env)];
  logEdit(env, { id: p1, field: "place", to: "A", by: "ann" });
  logEdit(env, { id: p2, field: "place", to: "B", by: "ann2" });
  logEdit(env, { id: p3, field: "place", to: "C", by: "imp" });
  logEdit(env, { id: p1, field: "place", from: "A", to: "B", by: "ann2" }); // Ann's group already filled in p1's place: 0
  env.DB.raw.prepare("INSERT INTO device_syncs (id, name) VALUES ('g1', 'Ann')").run();
  env.DB.raw.prepare("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES ('ann', 'g1', 'first'), ('ann2', 'g1', 'code')").run();
  const b = await board(env, "week", dev(env, "imp"));
  assert.deepEqual(b.scores.map((r) => [r.name, r.points, !!r.you]).sort(), [["Ann", 12, false], ["Ann", 6, true]].sort());
  assert.equal(b.me.week_points, 6, "the impostor sees their own points, not Ann's");
  assert.equal((await board(env, "week", dev(env, "ann2"))).me.week_points, 12);
});

test("mute: hides a browser's whole group from the board, and tells the browser", async () => {
  const env = setup();
  env.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES ('bob2', 'Bob phone', 'trusted')").run();
  env.DB.raw.prepare("INSERT INTO device_syncs (id) VALUES ('gb')").run();
  env.DB.raw.prepare("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES ('bob', 'gb', 'first'), ('bob2', 'gb', 'code')").run();
  logEdit(env, { id: addPhoto(env), field: "place", to: "Park", by: "bob2" });
  assert.equal((await board(env)).scores.length, 1);
  await admin.deviceAction(req({ action: "mute_points" }), env, dev(env, "adm"), "bob");
  assert.equal(dev(env, "bob2").points_muted, 1);
  const b = await board(env, "week", dev(env, "bob2"));
  assert.deepEqual(b.scores, []);
  assert.deepEqual(b.me, { muted: true });
});

// ---------- when, and what it costs ----------

test("weeks start Monday 08:00 UTC; the freeze writes weeks two or more back and nothing when none is due", async () => {
  const env = setup();
  const now = new Date();
  const w = weekStart(now), w2 = addWeeks(w, -2), w3 = addWeeks(w, -3);
  logEdit(env, { id: addPhoto(env), field: "place", to: "Before", by: "ann", when: `${w2} 07:59:00` }); // still week w3
  logEdit(env, { id: addPhoto(env), field: "place", to: "After", by: "ann", when: `${w2} 08:00:00` }); // week w2
  logEdit(env, { id: addPhoto(env), field: "place", to: "Grace", by: "ann", when: `${addWeeks(w, -1)} 09:00:00` }); // last week: live

  await board(env, "all");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM leaderboard_weeks").get().n, 0, "reading the board never freezes");

  assert.ok(await gamification.freezeWeeks(env, now) >= 2);
  assert.deepEqual(env.DB.raw.prepare("SELECT week_start, points FROM leaderboard_weeks WHERE who = 'd:ann' ORDER BY week_start").all().map((r) => [r.week_start, r.points]), [[w3, 6], [w2, 6]]);
  assert.equal(await gamification.freezeWeeks(env, now), 0, "nothing due: no work");
  assert.deepEqual(pointsOf(await fresh(env, "all"), "Ann"), [18]);
});

test("streaks: 100+ points in consecutive weeks add 20, 40, 60, across frozen and live weeks", async () => {
  const env = setup();
  const now = new Date();
  for (let k = 3; k >= 0; k--) {
    const w = addWeeks(weekStart(now), -k);
    for (let i = 0; i < 17; i++) logEdit(env, { id: addPhoto(env), field: "place", to: `P${k}-${i}`, by: "ann", when: `${w} 10:00:00` }); // 102 a week
  }
  await gamification.freezeWeeks(env, now);
  const b = await fresh(env, "all", dev(env, "ann"));
  assert.equal(b.me.streak_len, 4);
  assert.equal(b.me.all_points, 4 * 102 + 20 + 40 + 60);
});

test("saves don't clear the cached board (the browser shows its own points at once); mute, bounty and groups do", async () => {
  const env = setup();
  const p = addPhoto(env);
  logEdit(env, { id: p, field: "place", to: "Park", by: "bob" });
  const first = await board(env);
  await applyPhotoEdits(env, dev(env, "ann"), [addPhoto(env)], { place: { value: "Lake" } });
  assert.deepEqual(await board(env), first, "an edit leaves the cached board alone");
  const album = Number(env.DB.raw.prepare("INSERT INTO albums (name, created_by) VALUES ('Box', 'adm')").run().lastInsertRowid);
  await coll.editAlbum(req({ is_bounty: true }), env, dev(env, "adm"), album);
  assert.deepEqual(pointsOf(await board(env), "Ann"), [6], "a bounty change recomputes it");
});

test("only the admin can mark a bounty album", async () => {
  const env = setup();
  const album = Number(env.DB.raw.prepare("INSERT INTO albums (name, created_by) VALUES ('Box', 'ann')").run().lastInsertRowid);
  await assert.rejects(() => coll.editAlbum(req({ is_bounty: true }), env, dev(env, "ann"), album));
  await coll.editAlbum(req({ is_bounty: true }), env, dev(env, "adm"), album);
  assert.equal(env.DB.raw.prepare("SELECT is_bounty FROM albums WHERE id = ?").get(album).is_bounty, 1);
});

// ---------- "Looks right" ----------

test("Looks right: trusted browsers only, someone else's settled detail, once; who vouched never leaves the server; an edit clears it", async () => {
  const env = setup();
  const p = addPhoto(env, { by: "ann" });
  env.DB.raw.prepare("UPDATE photos SET place = 'Lake', caption = 'Picnic' WHERE id = ?").run(p);
  logEdit(env, { id: p, field: "place", to: "Lake", by: "ann" });
  const vouch = (who, field = "place") => gamification.vouchField(req({ field }), env, dev(env, who), p);

  await assert.rejects(vouch("unt"), /Trusted browsers only/);
  await assert.rejects(vouch("ann"), /someone else/, "not your own edit");
  await assert.rejects(vouch("ann", "caption"), /someone else/, "nor your own upload's details");

  const r = await (await vouch("bob")).json();
  assert.deepEqual(r.vouches, { place: true });
  assert.equal(r.awarded, 1);
  await assert.rejects(vouch("adm"), /nobody has confirmed yet/, "once per detail");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM vouch_events").get().n, 1);

  // Untrusted browsers don't see vouches at all; trusted ones see true/false, never who.
  const seen = async (who) => (await getPhoto(env, dev(env, who), p)).json();
  const u = await seen("unt");
  assert.equal(u.vouches, undefined);
  assert.equal(u.vouchable, undefined);
  const a = await seen("adm");
  assert.deepEqual(a.vouches, { place: true });
  assert.ok(!JSON.stringify(a).includes("d:bob"));

  // A provisional value waiting for review can't be vouched for; editing the field clears its vouch.
  await applyPhotoEdits(env, dev(env, "unt"), [p], { caption: { value: "Lunch" } });
  await assert.rejects(vouch("bob", "caption"), /someone else/);
  await applyPhotoEdits(env, dev(env, "adm"), [p], { place: { value: "River" } });
  assert.deepEqual(gamification.publicVouches(env.DB.raw.prepare("SELECT vouches_json FROM photos WHERE id = ?").get(p).vouches_json), {});
  assert.deepEqual(pointsOf(await fresh(env), "Bob"), [1]);
});

test("admin knobs: site settings (agePerDecade, bountyMult, streakThreshold) and per-person exclude_uploads + reset/clear", async () => {
  const env = setup();
  const thisW = weekStart(new Date());
  const oldTs = `${thisW} 08:05:00`;
  const p = addPhoto(env, { by: "ann", uploadedAt: oldTs, dateFrom: "1964-06-01" });
  const albumId = Number(env.DB.raw.prepare("INSERT INTO albums (name, created_by, is_bounty) VALUES ('Bounty', 'adm', 1)").run().lastInsertRowid);
  env.DB.raw.prepare("INSERT INTO album_photos (album_id, photo_id, added_by) VALUES (?, ?, 'adm')").run(albumId, p);
  env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, created_at) VALUES ('photo', ?, 'place', 'null', '\"Home\"', 'ann', 'Ann', 'accepted', ?)").run(p, `${thisW} 08:15:00`);

  // Default knobs: agePerDecade=10 (60 pts for 1964 in 2026) + detail 6 * 2x bounty = 12 => 72 pts
  const refYear = new Date().getUTCFullYear();
  const decades = Math.floor((refYear - 1964) / 10);
  assert.deepEqual(pointsOf(await fresh(env), "Ann"), [decades * 10 + 12]);

  // Change site knobs: agePerDecade=5, bountyMult=3, streakThreshold=50
  await admin.putSettings(req({ points_age_per_decade: 5, points_bounty_mult: "3", points_streak_threshold: 50 }), env, dev(env, "adm"));
  const b1 = await fresh(env);
  assert.equal(b1.streak_threshold, 50);
  assert.equal(b1.rules.agePerDecade, 5);
  assert.equal(b1.rules.bountyMultiplier, 3);
  assert.deepEqual(pointsOf(b1, "Ann"), [decades * 5 + 18]);

  // Exclude upload age bonuses for Ann -> only the 18-pt detail remains
  await gamification.updateDevicePoints(req({ exclude_uploads: true }), env, dev(env, "adm"), "ann");
  assert.deepEqual(pointsOf(await fresh(env), "Ann"), [18]);

  // Reset Ann's score from now to 250 -> ignores earlier edits and starts at 250
  await gamification.updateDevicePoints(req({ reset: { base_points: 250 } }), env, dev(env, "adm"), "ann");
  assert.deepEqual(pointsOf(await fresh(env), "Ann"), [250]);

  // Clear reset -> restores Ann's 18 pts (exclude_uploads still on)
  await gamification.updateDevicePoints(req({ clear_reset: true }), env, dev(env, "adm"), "ann");
  assert.deepEqual(pointsOf(await fresh(env), "Ann"), [18]);
});
