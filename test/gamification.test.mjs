// Gamification integration tests against real SQLite (test/d1.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import * as gamification from "../src/gamification.js";
import * as admin from "../src/admin.js";
import * as coll from "../src/collections.js";
import { weekStart, addWeeks } from "../public/js/lib/scoring.js";

function setup() {
  const db = testDb();
  const env = { DB: db, FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32) };
  db.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('adm', 'Admin', 'trusted', 1, 1)").run();
  db.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('ann', 'Ann', 'trusted', 1, 0)").run();
  db.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('bob', 'Bob', 'trusted', 1, 0)").run();
  return env;
}

const addPhoto = (env, { sha, uploadedBy, uploadedAt, dateFrom = null }) => {
  const r = env.DB.raw.prepare(
    `INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_by, uploaded_at, date_from)
     VALUES (?, 'o', 'd', 't', 100, 100, 100, 100, 10, ?, ?, ?)`
  ).run(sha, uploadedBy, uploadedAt, dateFrom);
  return Number(r.lastInsertRowid);
};

test("leaderboard computes 2x points, bounty album multiplier, age bonus, and first-photo bounty", async () => {
  const env = setup();
  const now = new Date();
  const thisW = weekStart(now);
  const ts = `${thisW} 12:00:00`;
  const laterTs = `${thisW} 12:10:00`; // > 2 min after upload so detail edit counts

  const p1 = addPhoto(env, { sha: "a".repeat(64), uploadedBy: "ann", uploadedAt: ts, dateFrom: "1964-06-01" });
  const p2 = addPhoto(env, { sha: "b".repeat(64), uploadedBy: "bob", uploadedAt: ts, dateFrom: "1984-06-01" });
  const person1 = Number(env.DB.raw.prepare("INSERT INTO people (name, created_by) VALUES ('Grandma', 'adm')").run().lastInsertRowid);

  // Mark p2 in a bounty album (admin only)
  const albumId = Number(env.DB.raw.prepare("INSERT INTO albums (name, created_by, is_bounty) VALUES ('Xmas Bounty', 'adm', 1)").run().lastInsertRowid);
  env.DB.raw.prepare("INSERT INTO album_photos (album_id, photo_id, added_by) VALUES (?, ?, 'adm')").run(albumId, p2);

  // Ann adds place on p1 (+6) and tags Grandma without a pin (0 pts for unpinned name, +100 firstPhoto bounty)
  env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, created_at) VALUES ('photo', ?, 'place', 'null', '\"Home\"', 'ann', 'Ann', 'accepted', ?)").run(p1, laterTs);
  env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, created_at) VALUES ('photo', ?, 'people', '[]', ?, 'ann', 'Ann', 'accepted', ?)").run(p1, JSON.stringify([person1]), laterTs);

  // Bob adds place on bounty photo p2 (+6 * 2 = +12) and pins Grandma on bounty photo p2 (+10 * 2 = +20)
  env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, created_at) VALUES ('photo', ?, 'place', 'null', '\"Beach\"', 'bob', 'Bob', 'accepted', ?)").run(p2, laterTs);
  const ptId = Number(env.DB.raw.prepare("INSERT INTO photo_points (photo_id, person_id, x, y, created_by) VALUES (?, ?, 0.5, 0.5, 'bob')").run(p2, person1).lastInsertRowid);
  env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, created_at) VALUES ('point', ?, 'xy', 'null', '{\"x\":0.5,\"y\":0.5}', 'bob', 'Bob', 'accepted', ?)").run(ptId, laterTs);

  const res = await (await gamification.leaderboard(env, "week")).json();
  const byName = Object.fromEntries(res.scores.map((r) => [r.name, r]));

  const refYear = now.getUTCFullYear();
  const annAge = Math.floor((refYear - 1964) / 10) * 10;
  const bobAge = Math.floor((refYear - 1984) / 10) * 10;

  assert.equal(byName.Ann.points, annAge + 6 + 100);
  assert.equal(byName.Bob.points, bobAge + 12 + 20);
});

test("points_muted excludes a device from the leaderboard without blocking edits", async () => {
  const env = setup();
  const thisW = weekStart(new Date());
  const p = addPhoto(env, { sha: "c".repeat(64), uploadedBy: "bob", uploadedAt: `${thisW} 10:00:00`, dateFrom: "1970-01-01" });
  env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, created_at) VALUES ('photo', ?, 'place', 'null', '\"Park\"', 'bob', 'Bob', 'accepted', ?)").run(p, `${thisW} 11:00:00`);

  const adm = env.DB.raw.prepare("SELECT * FROM devices WHERE id = 'adm'").get();
  await admin.deviceAction(new Request("https://x", { method: "POST", body: JSON.stringify({ action: "mute_points" }) }), env, adm, "bob");

  const res = await (await gamification.leaderboard(env, "week")).json();
  assert.equal(res.scores.find((r) => r.name === "Bob"), undefined);
});

test("freezeClosedWeeks locks W-2 and leaves W-1 in the grace period", async () => {
  const env = setup();
  const now = new Date("2026-12-18T12:00:00Z"); // weekStart = 2026-12-14
  const w2 = addWeeks(weekStart(now), -2); // 2026-11-30 (freezable)
  const w1 = addWeeks(weekStart(now), -1); // 2026-12-07 (grace week)

  const pW2 = addPhoto(env, { sha: "d".repeat(64), uploadedBy: "ann", uploadedAt: `${w2} 10:00:00`, dateFrom: "1960-01-01" });
  const pW1 = addPhoto(env, { sha: "e".repeat(64), uploadedBy: "ann", uploadedAt: `${w1} 10:00:00`, dateFrom: "1960-01-01" });
  env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, created_at) VALUES ('photo', ?, 'caption', 'null', '\"Old\"', 'ann', 'Ann', 'accepted', ?)").run(pW2, `${w2} 11:00:00`);
  env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, created_at) VALUES ('photo', ?, 'caption', 'null', '\"Grace\"', 'ann', 'Ann', 'accepted', ?)").run(pW1, `${w1} 11:00:00`);

  const n = await gamification.freezeClosedWeeks(env, now);
  assert.equal(n, 1);

  const frozen = env.DB.raw.prepare("SELECT * FROM leaderboard_weeks").all();
  assert.equal(frozen.length, 1);
  assert.equal(frozen[0].week_start, w2);
  assert.equal(frozen[0].who, "n:ann");
});

test("only admin can toggle is_bounty on an album", async () => {
  const env = setup();
  const albumId = Number(env.DB.raw.prepare("INSERT INTO albums (name, created_by) VALUES ('Box 1', 'ann')").run().lastInsertRowid);
  const ann = env.DB.raw.prepare("SELECT * FROM devices WHERE id = 'ann'").get();
  const adm = env.DB.raw.prepare("SELECT * FROM devices WHERE id = 'adm'").get();

  await assert.rejects(() => coll.editAlbum(new Request("https://x", { method: "POST", body: JSON.stringify({ is_bounty: true }) }), env, ann, albumId));
  await coll.editAlbum(new Request("https://x", { method: "POST", body: JSON.stringify({ is_bounty: true }) }), env, adm, albumId);

  const row = env.DB.raw.prepare("SELECT is_bounty FROM albums WHERE id = ?").get(albumId);
  assert.equal(row.is_bounty, 1);
});

test("upload_points_cap_per_day setting caps upload age-bonus points when > 0", async () => {
  const env = setup();
  const thisW = weekStart(new Date());
  addPhoto(env, { sha: "1".repeat(64), uploadedBy: "ann", uploadedAt: `${thisW} 10:00:00`, dateFrom: "1960-01-01" });
  addPhoto(env, { sha: "2".repeat(64), uploadedBy: "ann", uploadedAt: `${thisW} 10:05:00`, dateFrom: "1960-01-01" });

  const adm = env.DB.raw.prepare("SELECT * FROM devices WHERE id = 'adm'").get();
  await admin.putSettings(new Request("https://x", { method: "POST", body: JSON.stringify({ upload_points_cap_per_day: 50 }) }), env, adm);

  const res = await (await gamification.leaderboard(env, "week")).json();
  const ann = res.scores.find((r) => r.name === "Ann");
  assert.equal(ann.points, 50);
});

test("vouchField awards 1 pt, prevents self-vouch, strips private identity, and clears on edit", async () => {
  const env = setup();
  const thisW = weekStart(new Date());
  const p = addPhoto(env, { sha: "9".repeat(64), uploadedBy: "ann", uploadedAt: `${thisW} 10:00:00` });
  env.DB.raw.prepare("UPDATE photos SET place = 'Lake Tahoe' WHERE id = ?").run(p);
  env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, created_at) VALUES ('photo', ?, 'place', 'null', '\"Lake Tahoe\"', 'ann', 'Ann', 'accepted', ?)").run(p, `${thisW} 11:00:00`);

  const ann = env.DB.raw.prepare("SELECT * FROM devices WHERE id = 'ann'").get();
  const bob = env.DB.raw.prepare("SELECT * FROM devices WHERE id = 'bob'").get();

  // Ann cannot vouch for her own edit
  await assert.rejects(() => gamification.vouchField(
    new Request("https://x", { method: "POST", body: JSON.stringify({ field: "place" }) }),
    env, ann, p
  ));

  // Bob vouches successfully -> gets +1 pt, public response has boolean only (no "by")
  const res = await (await gamification.vouchField(
    new Request("https://x", { method: "POST", body: JSON.stringify({ field: "place" }) }),
    env, bob, p
  )).json();
  assert.deepEqual(res.vouches, { place: true });
  assert.equal(res.awarded, 1);

  const stored = env.DB.raw.prepare("SELECT vouches_json FROM photos WHERE id = ?").get(p).vouches_json;
  assert.deepEqual(gamification.publicVouches(stored), { place: true });
  assert.equal(JSON.stringify(gamification.publicVouches(stored)).includes("bob"), false);

  // Vouch count shows up on Bob's leaderboard score
  const board = await (await gamification.leaderboard(env, "week", bob)).json();
  assert.equal(board.scores.find((r) => r.name === "Bob").points, 1);
  assert.equal(board.me.week_points, 1);
  assert.ok(board.computed_at > 0);
});

test("regression: answered question with multiple devices for same name scores 20 pts exact (not multiplied)", async () => {
  const env = setup();
  const thisW = weekStart(new Date());
  // Add 2 more devices with the same name 'Ann'
  env.DB.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('ann2', 'Ann', 'trusted', 1, 0)").run();
  env.DB.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('ann3', 'Ann', 'trusted', 1, 0)").run();

  const p = addPhoto(env, { sha: "7".repeat(64), uploadedBy: "bob", uploadedAt: `${thisW} 09:00:00` });
  env.DB.raw.prepare(
    `INSERT INTO photo_questions (photo_id, field, note, who, device_id, author_name, state, answered_at, answered_by)
     VALUES (?, 'place', 'Where?', 'n:bob', 'bob', 'Bob', 'answered', ?, 'Ann')`
  ).run(p, `${thisW} 10:00:00`);

  const board = await (await gamification.leaderboard(env, "week")).json();
  assert.equal(board.scores.find((r) => r.name === "Ann").points, 20);
});

test("regression: auto face suggestion confirm & face reject earn 1 pt each, while manual face naming earns 10 pts", async () => {
  const env = setup();
  const thisW = weekStart(new Date());
  const p = addPhoto(env, { sha: "6".repeat(64), uploadedBy: "adm", uploadedAt: `${thisW} 09:00:00` });
  const f1 = Number(env.DB.raw.prepare("INSERT INTO faces (photo_id, x, y, w, h) VALUES (?, 0.1, 0.1, 0.2, 0.2)").run(p).lastInsertRowid);
  const f2 = Number(env.DB.raw.prepare("INSERT INTO faces (photo_id, x, y, w, h) VALUES (?, 0.4, 0.1, 0.2, 0.2)").run(p).lastInsertRowid);
  const f3 = Number(env.DB.raw.prepare("INSERT INTO faces (photo_id, x, y, w, h) VALUES (?, 0.7, 0.1, 0.2, 0.2)").run(p).lastInsertRowid);

  // f1: confirming matching auto suggestion -> 1 pt
  env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, created_at) VALUES ('face', ?, 'person', '{\"p\":5,\"s\":\"suggested\"}', '{\"p\":5,\"s\":\"named\"}', 'ann', 'Ann', 'accepted', ?)").run(f1, `${thisW} 10:00:00`);
  // f2: rejecting face -> 1 pt
  env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, created_at) VALUES ('face', ?, 'person', '{\"p\":null,\"s\":\"detected\"}', '{\"p\":null,\"s\":\"rejected\"}', 'ann', 'Ann', 'accepted', ?)").run(f2, `${thisW} 10:01:00`);
  // f3: naming from scratch -> 10 pts
  env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, created_at) VALUES ('face', ?, 'person', '{\"p\":null,\"s\":\"detected\"}', '{\"p\":7,\"s\":\"named\"}', 'ann', 'Ann', 'accepted', ?)").run(f3, `${thisW} 10:02:00`);

  const board = await (await gamification.leaderboard(env, "week")).json();
  assert.equal(board.scores.find((r) => r.name === "Ann").points, 1 + 1 + 10);
});

test("regression: all-time breakdown bars include frozen weeks, and photoVouchMeta hides own edits", async () => {
  const env = setup();
  const now = new Date();
  const w2 = addWeeks(weekStart(now), -2);
  const p = addPhoto(env, { sha: "5".repeat(64), uploadedBy: "ann", uploadedAt: `${w2} 10:00:00`, dateFrom: "1970-01-01" });
  env.DB.raw.prepare("UPDATE photos SET place = 'Cabin' WHERE id = ?").run(p);
  env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, created_at) VALUES ('photo', ?, 'place', 'null', '\"Cabin\"', 'ann', 'Ann', 'accepted', ?)").run(p, `${w2} 11:00:00`);

  await gamification.freezeClosedWeeks(env, now);
  const allBoard = await (await gamification.leaderboard(env, "all")).json();
  assert.equal(allBoard.uploads.find((r) => r.name === "Ann")?.n, 1);
  assert.equal(allBoard.details.find((r) => r.name === "Ann")?.n, 1);

  const photo = env.DB.raw.prepare("SELECT * FROM photos WHERE id = ?").get(p);
  const ann = env.DB.raw.prepare("SELECT * FROM devices WHERE id = 'ann'").get();
  const bob = env.DB.raw.prepare("SELECT * FROM devices WHERE id = 'bob'").get();
  assert.equal((await gamification.photoVouchMeta(env, ann, photo)).vouchable.place, undefined);
  assert.equal((await gamification.photoVouchMeta(env, bob, photo)).vouchable.place, true);
});

test("stories earn 20 pts only when published, credited to author in published_at week, without double-counting album stories", async () => {
  const env = setup();
  const thisW = weekStart(new Date());
  const oldW = addWeeks(thisW, -3);

  // Draft story -> 0 pts
  env.DB.raw.prepare("INSERT INTO stories (title, body, draft, created_by, created_at) VALUES ('Draft', 'wip', 1, 'ann', ?)").run(`${thisW} 10:00:00`);
  // Story drafted 3 weeks ago, published this week -> 20 pts to author (Ann) this week
  env.DB.raw.prepare("INSERT INTO stories (title, body, draft, created_by, created_at, published_at) VALUES ('Published', 'done', 0, 'ann', ?, ?)").run(`${oldW} 10:00:00`, `${thisW} 11:00:00`);
  // Album about-story published this week by Bob -> 20 pts once (not 40)
  const aboutId = Number(env.DB.raw.prepare("INSERT INTO stories (title, body, draft, created_by, created_at, published_at) VALUES ('Album about', 'notes', 0, 'bob', ?, ?)").run(`${thisW} 10:00:00`, `${thisW} 12:00:00`).lastInsertRowid);
  env.DB.raw.prepare("INSERT INTO albums (name, created_by, story_id) VALUES ('Trip', 'adm', ?)").run(aboutId);

  const board = await (await gamification.leaderboard(env, "week")).json();
  assert.equal(board.scores.find((r) => r.name === "Ann").points, 20);
  assert.equal(board.scores.find((r) => r.name === "Bob").points, 20);
});
