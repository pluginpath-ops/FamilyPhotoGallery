// A view-only visitor never gets the full birth date of a living person (src/privacy.js); the year alone is fine.
// Runs the real Worker on node:sqlite with a public site, and checks every VIEW route that could carry a person's dates.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import worker from "../src/index.js";
import { forgetSetting } from "../src/auth.js";
import { safeBorn, birthYear } from "../src/privacy.js";

const FULL = "1962-04-17", GONE = "1930-01-02";

function site() {
  const db = testDb(), raw = db.raw;
  const env = { DB: db, FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), SITE_TITLE: "T", BUCKET: { head: async () => null, get: async () => null }, ASSETS: { fetch: async () => new Response("") } };
  raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('fam', 'Fam', 'trusted', 1, 1)").run();
  raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('view_mode', 'public')").run();
  forgetSetting("view_mode");
  raw.prepare("INSERT INTO people (id, name, born_text, born_from, born_to) VALUES (1, 'Ann', ?, ?, ?)").run(FULL, FULL, FULL); // living
  raw.prepare("INSERT INTO people (id, name, born_text, born_from, died_text, died_from) VALUES (2, 'Bo', ?, ?, '1999-12-31', '1999-12-31')").run(GONE, GONE); // has died
  raw.prepare("INSERT INTO people (id, name, born_text) VALUES (3, 'Cy', 'April 17')").run(); // living, no year
  raw.prepare("INSERT INTO people (id, name, born_text, born_from) VALUES (4, 'Di', '17 Apr 1962', '1962-04-17')").run();
  return env;
}
const get = (env, path, headers = {}) => worker.fetch(new Request(`https://x${path}`, { headers }), env, { waitUntil() {} });

test("safeBorn: viewers get the year of a living person, everyone else the full text", () => {
  const live = { born_text: FULL, born_from: FULL }, dead = { ...live, died_text: "2001" }, noYear = { born_text: "April 17" };
  assert.equal(safeBorn(live, true), "1962");
  assert.equal(safeBorn(live, false), FULL);
  assert.equal(safeBorn(dead, true), FULL);
  assert.equal(safeBorn({ ...live, died_from: "2001" }, true), FULL);
  assert.equal(safeBorn(noYear, true), null);
  assert.equal(safeBorn(noYear, false), "April 17");
  assert.equal(safeBorn({ born_text: "17 Apr 1962" }, true), "1962");
  assert.equal(safeBorn({}, true), null);
  assert.equal(birthYear({ born_text: "before 1900" }), "1900");
});

test("/api/family for a viewer: year only for the living, full dates for the dead, no full date anywhere", async () => {
  const env = site();
  const res = await get(env, "/api/family");
  const text = await res.text();
  assert.equal(res.status, 200);
  assert.ok(!text.includes(FULL) && !text.includes("17 Apr") && !text.includes("April 17"), text);
  const byId = Object.fromEntries(JSON.parse(text).people.map((p) => [p[0], p]));
  assert.equal(byId[1][1], "1962");
  assert.equal(byId[2][1], GONE);
  assert.equal(byId[2][2], "1999-12-31");
  assert.equal(byId[3]?.[1] ?? null, null);
  assert.equal(byId[4][1], "1962");
  assert.match(res.headers.get("etag"), /family-view/);
});

test("a members copy cached first is never served to a viewer, and an edit clears both", async () => {
  const env = site();
  const { computeFamily } = await import("../src/family.js");
  const { computeCached } = await import("../src/util.js");
  await computeCached(env, "family", () => computeFamily(env)); // warm the cache with the full-date copy
  assert.ok(!(await (await get(env, "/api/family")).text()).includes(FULL));
  env.DB.raw.prepare("UPDATE people SET died_text = '2020', died_from = '2020' WHERE id = 1").run();
  env.DB.raw.prepare("DELETE FROM cached WHERE key = 'family'").run(); // what every born/died edit does (edits.js)
  const after = JSON.parse(await (await get(env, "/api/family")).text()).people.find((p) => p[0] === 1);
  assert.equal(after[1], FULL, "once they have died the full date is shown");
});

test("other view routes carry no birth date at all", async () => {
  const env = site();
  for (const path of ["/api/people", "/api/boot", "/api/facets", "/api/collections", "/api/stories", "/api/bios", "/api/bios/ids", "/api/files", "/api/photos", "/api/people/1/about", "/api/people/3/about"]) {
    const t = await (await get(env, path)).text();
    assert.ok(!t.includes(FULL) && !t.includes("17 Apr") && !t.includes("April 17"), `${path} leaked a birth date`);
  }
});

test("members still get full dates", async () => {
  const env = site();
  env.DB.raw.prepare("INSERT INTO settings (key, value) VALUES ('view_mode', 'private') ON CONFLICT(key) DO UPDATE SET value = 'private'").run();
  forgetSetting("view_mode");
  const { computeFamily } = await import("../src/family.js");
  const all = JSON.parse(await computeFamily(env)).people;
  assert.equal(all.find((p) => p[0] === 1)[1], FULL);
});
