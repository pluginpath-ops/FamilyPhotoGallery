// Only a trusted browser (or the admin) is sent the full birth date of a living person (src/privacy.js); a view-only visitor,
// an untrusted member and an untrusted uploader get the year alone. People who have died keep their full dates for everyone.
// Runs the real Worker on node:sqlite with real signed cookies, and checks every route that could carry a person's dates.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import worker from "../src/index.js";
import { forgetSetting, sign } from "../src/auth.js";
import { safeBorn, birthYear, trustLevel } from "../src/privacy.js";

const FULL = "1962-04-17", GONE = "1930-01-02";
const FULLS = [FULL, "17 Apr", "April 17"];
const leaks = (t) => FULLS.some((x) => t.includes(x));

async function site(view = "private") {
  for (const k of ["view_mode", "warmup"]) forgetSetting(k);
  const db = testDb(), raw = db.raw;
  const env = { DB: db, FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), SITE_TITLE: "T", BUCKET: { head: async () => null, get: async () => null }, ASSETS: { fetch: async () => new Response("") } };
  const dev = raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)");
  dev.run("adm", "Adm", "trusted", 1, 1); dev.run("tru", "Tru", "trusted", 0, 0); dev.run("unt", "Unt", "untrusted", 0, 0); dev.run("upl", "Upl", "untrusted", 1, 0);
  raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('view_mode', ?)").run(view);
  raw.prepare("INSERT INTO people (id, name, born_text, born_from, born_to) VALUES (1, 'Ann', ?, ?, ?)").run(FULL, FULL, FULL); // living
  raw.prepare("INSERT INTO people (id, name, born_text, born_from, died_text, died_from) VALUES (2, 'Bo', ?, ?, '1999-12-31', '1999-12-31')").run(GONE, GONE); // has died
  raw.prepare("INSERT INTO people (id, name, born_text) VALUES (3, 'Cy', 'April 17')").run(); // living, no year
  raw.prepare("INSERT INTO people (id, name, born_text, born_from) VALUES (4, 'Di', '17 Apr 1962', '1962-04-17')").run();
  const cookies = { viewer: await sign(env, { v: 1, t: 1 }) };
  for (const d of ["adm", "tru", "unt", "upl"]) cookies[d] = await sign(env, { d, t: 1 });
  return { env, raw, cookies };
}
const get = (s, who, path, headers = {}) => worker.fetch(new Request(`https://x${path}`, { headers: { cookie: `ph=${s.cookies[who]}`, ...headers } }), s.env, { waitUntil() {} });
const family = async (s, who) => Object.fromEntries(JSON.parse(await (await get(s, who, "/api/family")).text()).people.map((p) => [p[0], p]));

test("safeBorn: only a trusted caller sees a living person's full date", () => {
  const live = { born_text: FULL, born_from: FULL }, dead = { ...live, died_text: "2001" };
  for (const lvl of ["viewer", "untrusted"]) {
    assert.equal(safeBorn(live, lvl), "1962");
    assert.equal(safeBorn(dead, lvl), FULL);
    assert.equal(safeBorn({ ...live, died_from: "2001" }, lvl), FULL);
    assert.equal(safeBorn({ born_text: "April 17" }, lvl), null);
    assert.equal(safeBorn({ born_text: "17 Apr 1962" }, lvl), "1962");
    assert.equal(safeBorn(live, lvl, true), FULL, "the person themself / their own edit");
  }
  assert.equal(safeBorn(live, "trusted"), FULL);
  assert.equal(safeBorn({ born_text: "April 17" }, "trusted"), "April 17");
  assert.equal(safeBorn({}, "viewer"), null);
  assert.equal(birthYear({ born_text: "before 1900" }), "1900");
  assert.equal(trustLevel({ viewer: true }), "viewer");
  assert.equal(trustLevel({ status: "untrusted", can_upload: 1 }), "untrusted");
  assert.equal(trustLevel({ status: "trusted" }), "trusted");
  assert.equal(trustLevel({ status: "trusted", can_upload: 1, warmup: 1 }), "trusted", "warm-up only adds upload rights");
});

test("/api/family: viewer, untrusted member and untrusted uploader get the year; trusted and admin get everything", async () => {
  const s = await site("public");
  for (const who of ["viewer", "unt", "upl"]) {
    const res = await get(s, who, "/api/family"), text = await res.text(), by = Object.fromEntries(JSON.parse(text).people.map((p) => [p[0], p]));
    assert.ok(!leaks(text), `${who}: ${text}`);
    assert.equal(by[1][1], "1962", who);
    assert.equal(by[2][1], GONE, who);
    assert.equal(by[3]?.[1] ?? null, null, who);
    assert.match(res.headers.get("etag"), /family-(viewer|untrusted)/);
  }
  for (const who of ["tru", "adm"]) {
    const by = await family(s, who);
    assert.equal(by[1][1], FULL, who); assert.equal(by[3][1], "April 17", who);
  }
});

test("a trusted copy cached first is never served to an untrusted caller, in either order", async () => {
  for (const order of [["tru", "unt"], ["unt", "tru"]]) {
    const s = await site();
    for (const who of order) assert.equal((await family(s, who))[1][1], who === "unt" ? "1962" : FULL, `${order} ${who}`);
    // a born/died edit clears the one cached row (edits.js); every copy follows
    s.raw.prepare("UPDATE people SET died_text = '2020', died_from = '2020' WHERE id = 1").run();
    s.raw.prepare("DELETE FROM cached WHERE key = 'family'").run();
    assert.equal((await family(s, "unt"))[1][1], FULL, "once they have died the full date is shown");
  }
});

test("an untrusted browser still sees its own provisional birth date, and the person it said 'this is me' for", async () => {
  const s = await site();
  const edit = s.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('person', ?, 'born', 'null', ?, ?, ?, ?)");
  edit.run(1, JSON.stringify(FULL), "unt", "Unt", "provisional");
  const before = await get(s, "unt", "/api/family");
  assert.equal((await family(s, "unt"))[1][1], FULL, "own edit shows back");
  assert.equal((await family(s, "upl"))[1][1], "1962", "someone else's does not");
  assert.notEqual(before.headers.get("etag"), (await get(s, "upl", "/api/family")).headers.get("etag"));
  // "this is me"
  s.raw.prepare("INSERT INTO device_syncs (id) VALUES ('g1')").run();
  s.raw.prepare("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES ('upl', 'g1', 'first')").run();
  s.raw.prepare("INSERT INTO alert_prefs (sync_id, me_person_id) VALUES ('g1', 4)").run();
  assert.equal((await family(s, "upl"))[4][1], "17 Apr 1962");
  assert.equal((await family(s, "upl"))[1][1], "1962");
});

test("biography page: the life line follows the same rule", async () => {
  const s = await site();
  s.raw.prepare("UPDATE people SET bio = 'hello' WHERE id = 1").run();
  const life = async (who) => JSON.parse(await (await get(s, who, "/api/people/1/about")).text()).person.life;
  assert.match(await life("tru"), /1962-04-17/);
  assert.equal(await life("unt"), "1962 –");
  assert.equal(await life("upl"), "1962 –");
});

test("other routes carry no birth date to a viewer or an untrusted member", async () => {
  const s = await site("public");
  for (const who of ["viewer", "unt", "upl"])
    for (const path of ["/api/people", "/api/boot", "/api/facets", "/api/collections", "/api/stories", "/api/bios", "/api/bios/ids", "/api/files", "/api/photos", "/api/people/1/about", "/api/people/3/about", "/api/people/4/about"])
      assert.ok(!leaks(await (await get(s, who, path)).text()), `${who} ${path} leaked a birth date`);
});
