// Performance survey 11 and 12: the sweep's event and photo scans start at a floor (same answers as scanning from the cursor), the
// duplicate check of recordEvent looks only at the last minute, the fingerprint list and the upload-batch list are cheap to re-ask.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { testDb } from "./d1.mjs";
import { encryptText, addressHash } from "../src/alertskey.js";
import { sweep } from "../src/sweep.js";
import { idFloor } from "../src/alertnews.js";
import { recordEvent, sqlTime } from "../src/alertevents.js";
import { fingerprints, saveDupes } from "../src/dupes.js";
import { uploadBatches } from "../src/photos.js";

const KEY = Buffer.alloc(32, 7).toString("base64");
const T0 = Date.parse("2026-12-10T12:00:00Z");
const HOUR = 3600_000, DAY = 86400_000;
const at = (ms) => sqlTime(ms);

function setup() {
  const env = { DB: testDb(), SITE_TITLE: "T", SITE_URL: "https://photos.example.com", MAIL_FROM: "a@mail.example.com", ALERTS_KEY: KEY, EMAIL: { send: async () => ({}) } };
  env.DB.raw.prepare("INSERT INTO settings (key, value) VALUES ('alerts_enabled', 'on') ON CONFLICT(key) DO UPDATE SET value = 'on'").run();
  return env;
}
const db = (env) => env.DB.raw;
let n = 0;
const photo = (env, whenMs, extra = {}) => db(env).prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_at, updated_at, batch_id, uploaded_by) VALUES (?, 'o', 'd', 't', 1, 1, 1, 1, 1, ?, ?, ?, ?) RETURNING id")
  .get(`sha${++n}`, at(whenMs), at(whenMs), extra.batch ?? null, extra.by ?? null).id;
const event = (env, kind, whenMs, p) => db(env).prepare("INSERT INTO alert_events (kind, photo_id, person_id, device_id, created_at) VALUES (?, ?, ?, ?, ?)").run(kind, p.photo, p.person ?? null, p.device ?? null, at(whenMs));

/** One group that wants "I was tagged" and "new photos", has visited at `visit`, and was last mailed never (so every run looks at it). */
async function group(env, visit) {
  const id = "dev1", sync = createHash("sha256").update(id).digest("hex").slice(0, 32);
  const me = db(env).prepare("INSERT INTO people (name) VALUES ('Me') RETURNING id").get().id;
  db(env).prepare("INSERT INTO devices (id, name, status, can_upload, is_admin, last_seen) VALUES (?, ?, 'trusted', 1, 0, ?)").run(id, id, at(visit));
  db(env).prepare("INSERT INTO device_visits (device_id, at) VALUES (?, ?)").run(id, at(visit));
  db(env).prepare("INSERT INTO device_syncs (id, name) VALUES (?, ?)").run(sync, id);
  db(env).prepare("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES (?, ?, 'first')").run(id, sync);
  const addr = "dev1@example.com";
  db(env).prepare("INSERT INTO alert_email (sync_id, email_enc, email_hash) VALUES (?, ?, ?)").run(sync, await encryptText(env, addr), await addressHash(env, addr));
  db(env).prepare("INSERT INTO alert_prefs (sync_id, email_on, me_person_id, a_photos, a_me_tagged) VALUES (?, 1, ?, 1, 1)").run(sync, me);
  db(env).prepare("INSERT INTO alert_state (sync_id, event_cursor, photo_cursor, since, tags_since, asks_since) VALUES (?, 0, 0, ?, ?, ?)").run(sync, at(T0 - 60 * DAY), at(T0 - 60 * DAY), at(T0 - 60 * DAY));
  return { me, sync };
}
const tagOn = (env, g, whenMs) => { const p = photo(env, T0 - 50 * DAY); db(env).prepare("INSERT INTO photo_people (photo_id, person_id, pos) VALUES (?, ?, 0)").run(p, g.me); event(env, "tag", whenMs, { photo: p, person: g.me }); return p; };

test("floors: only events and photos after the last visit count, however long the backlog before it, and the edge is the same as before", async () => {
  const env = setup();
  const visit = T0 - 2 * DAY;
  const g = await group(env, visit);
  for (let i = 0; i < 300; i++) { tagOn(env, g, T0 - 20 * DAY + i * 1000); photo(env, T0 - 20 * DAY + i * 1000); } // a long backlog before the visit
  tagOn(env, g, visit - 1000);   // just before the visit: cancelled by it
  tagOn(env, g, visit);          // at the visit: the test is "after", so cancelled
  let out = await sweep(env, { dry: true, now: T0, record: false });
  assert.equal(out.would_send, 0, "nothing after the visit: nothing to say");
  const first = tagOn(env, g, visit + 1000);
  tagOn(env, g, visit + HOUR);
  const newest = photo(env, visit + 2 * HOUR); photo(env, visit + 3 * HOUR);
  out = await sweep(env, { dry: true, now: T0, record: false });
  assert.equal(out.would_send, 1);
  assert.equal(out.samples.length, 1);
  assert.equal(out.reasons.tagged_me, 1);
  assert.equal(out.reasons.photos, 1);
  const text = out.samples[0].text;
  assert.ok(/2 photos/.test(text) || /photos/.test(text), text);
  assert.ok(first > 0 && newest > first);
});

test("floors: a group that never visited reads from its cursor, and a moved cursor is respected", async () => {
  const env = setup();
  const g = await group(env, T0 - 100 * DAY);
  db(env).prepare("DELETE FROM device_visits").run();
  db(env).prepare("UPDATE alert_prefs SET a_photos = 0").run(); // (the tagged photos are old uploads: only tags are under test)
  db(env).prepare("UPDATE alert_state SET since = ?, tags_since = ?").run(at(T0 - 90 * DAY), at(T0 - 90 * DAY));
  const old = tagOn(env, g, T0 - 30 * DAY);
  tagOn(env, g, T0 - 10 * DAY);
  let out = await sweep(env, { dry: true, now: T0, record: false });
  assert.equal(out.reasons.tagged_me, 1);
  const ids = db(env).prepare("SELECT id FROM alert_events ORDER BY id").all().map((r) => r.id);
  db(env).prepare("UPDATE alert_state SET event_cursor = ?").run(ids[1]);
  out = await sweep(env, { dry: true, now: T0, record: false });
  assert.equal(out.would_send, 0, "both events are behind the cursor");
  assert.ok(old);
});

test("idFloor: the last row at least an hour before the time; 0 for 'never' and for nonsense", async () => {
  const env = setup();
  const a = photo(env, T0 - 5 * DAY), b = photo(env, T0 - 3 * DAY), c = photo(env, T0 - DAY);
  assert.equal(await idFloor(env, "photos", at(T0 - 2 * DAY)), b);
  assert.equal(await idFloor(env, "photos", at(T0 - 3 * DAY + 30 * 60_000)), a, "an hour of margin: a row 30 minutes older is not the floor");
  assert.equal(await idFloor(env, "photos", at(T0)), c);
  assert.equal(await idFloor(env, "photos", "0"), 0);
  assert.equal(await idFloor(env, "photos", "nonsense"), 0);
  assert.equal(await idFloor(env, "photos", at(T0 - 30 * DAY)), 0);
  const e = db(env).prepare("INSERT INTO alert_events (kind, created_at) VALUES ('tag', ?) RETURNING id").get(at(T0 - 5 * DAY)).id;
  assert.equal(await idFloor(env, "alert_events", at(T0 - 4 * DAY)), e);
});

test("recordEvent: the duplicate check reads the last minute through the time index, and still dedupes", async () => {
  const env = setup();
  for (let i = 0; i < 50; i++) db(env).prepare("INSERT INTO alert_events (kind, device_id, created_at) VALUES ('newdev', 'd', ?)").run(at(Date.now() - 3 * DAY + i));
  const first = await recordEvent(env, "newdev", { deviceId: "d" });
  assert.ok(first);
  assert.equal(await recordEvent(env, "newdev", { deviceId: "d" }), null, "same kind and device within a minute");
  assert.ok(await recordEvent(env, "newdev", { deviceId: "e" }), "another device is another fact");
  assert.ok(await recordEvent(env, "elevate", { deviceId: "d" }), "another kind is another fact");
  const plan = db(env).prepare("EXPLAIN QUERY PLAN SELECT 1 FROM alert_events WHERE created_at > ?4 AND +kind = ?1 AND COALESCE(detail, '') = COALESCE(?2, '') AND COALESCE(device_id, '') = COALESCE(?3, '')").all(1, 2, 3, 4).map((r) => r.detail).join(" ");
  assert.match(plan, /alert_events_created/);
});

test("fingerprints: a 304 needs no scan of the photos; a saved fingerprint, an upload or a trash changes the tag", async () => {
  const env = setup();
  const device = { id: "u", can_upload: 1 };
  db(env).prepare("INSERT INTO settings (key, value) VALUES ('rev', '5') ON CONFLICT(key) DO UPDATE SET value = '5'").run();
  const p1 = photo(env, T0), p2 = photo(env, T0);
  const ask = (tag) => fingerprints(new Request("https://x.example/api/dupes/fingerprints", { headers: tag ? { "if-none-match": tag } : {} }), env, device);
  const r1 = await ask();
  assert.equal(r1.status, 200);
  assert.deepEqual(await r1.json(), { n: 0, fps: [] });
  const tag = r1.headers.get("etag");
  assert.equal((await ask(tag)).status, 304);
  const save = (id, phash) => saveDupes(new Request("https://x.example/api", { method: "POST", body: JSON.stringify({ phash, matches: [] }) }), env, device, id);
  await save(p1, "0123456789abcdef0123456789abcdef");
  const r2 = await ask(tag);
  assert.equal(r2.status, 200, "a new fingerprint is a new list");
  assert.deepEqual((await r2.json()).fps, [[p1, "0123456789abcdef0123456789abcdef"]]);
  const tag2 = r2.headers.get("etag");
  assert.notEqual(tag, tag2);
  await save(p1, "fedcba9876543210fedcba9876543210"); // already has one: nothing changes
  assert.equal((await ask(tag2)).status, 304);
  db(env).prepare("UPDATE settings SET value = '6' WHERE key = 'rev'").run(); // any photo edit
  assert.equal((await ask(tag2)).status, 200);
  assert.ok(p2);
});

test("upload batches: kept per rev, the same for everyone, names hidden from viewers, rebuilt after an edit", async () => {
  const env = setup();
  db(env).prepare("INSERT INTO settings (key, value) VALUES ('rev', '3') ON CONFLICT(key) DO UPDATE SET value = '3'").run();
  db(env).prepare("INSERT INTO devices (id, name, status) VALUES ('d1', 'Sam', 'trusted')").run();
  photo(env, T0, { batch: "b1", by: "d1" }); photo(env, T0 + HOUR, { batch: "b1", by: "d1" });
  const get = async (device, tag) => uploadBatches(new Request("https://x.example/api/upload-batches", { headers: tag ? { "if-none-match": tag } : {} }), env, device);
  const member = await get({ id: "m" });
  assert.deepEqual((await member.json()).batches, { b1: [at(T0), "Sam"] });
  const view = await get({ id: "v", viewer: true });
  assert.deepEqual((await view.json()).batches, { b1: [at(T0), null] });
  assert.equal((await get({ id: "m" }, member.headers.get("etag"))).status, 304);
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM cached WHERE key = 'upload-batches'").get().n, 1);
  // a new batch without a rev change is not seen (as before: the tag is the rev); after an edit it is
  photo(env, T0 + 2 * HOUR, { batch: "b2", by: "d1" });
  assert.deepEqual(Object.keys((await (await get({ id: "m" })).json()).batches), ["b1"]);
  db(env).prepare("UPDATE settings SET value = '4' WHERE key = 'rev'").run();
  assert.deepEqual(Object.keys((await (await get({ id: "m" })).json()).batches).sort(), ["b1", "b2"]);
});
