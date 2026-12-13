// View-only visitors (share links, public site) get photos, names and places, and nothing that only the face tools need:
// no face ids, status, suggestions, cluster ids, embeddings, scan state or face-crop pictures (`f/` keys).
// This runs the real Worker on node:sqlite (test/d1.mjs) with a public site, and checks every VIEW route's answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDb } from "./d1.mjs";
import worker from "../src/index.js";
import { forgetSetting } from "../src/auth.js";

const CROP = /(^|\/)f\/[0-9a-f]{20}\.jpg$/;
const H = (c) => c.repeat(20);

function site() {
  const db = testDb(), raw = db.raw;
  const env = { DB: db, FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), SITE_TITLE: "T", BUCKET: { head: async () => null, get: async () => null }, ASSETS: { fetch: async () => new Response("") } };
  raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('fam', 'Fam', 'trusted', 1, 1)").run();
  raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('view_mode', 'public')").run();
  forgetSetting("view_mode");
  raw.prepare("INSERT INTO people (id, name) VALUES (1, 'Ann'), (2, 'Bo'), (3, 'Cy')").run();
  const p = raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, people_json, place, faces_scanned) VALUES (?, ?, ?, ?, 10, 10, 10, 10, 1, ?, 'Paris', 'det-v1')");
  p.run("1".repeat(64), "o/1", `d/${H("a")}.jpg`, `t/${H("b")}.jpg`, "[1,2]");
  p.run("2".repeat(64), "o/2", `d/${H("c")}.jpg`, `t/${H("d")}.jpg`, "[1]");
  raw.prepare("INSERT INTO face_clusters (id, centroid, count, person_id) VALUES (7, x'00112233', 3, 3)").run();
  const f = raw.prepare("INSERT INTO faces (photo_id, person_id, x, y, w, h, embedding, status, cluster_id, crop_key, score, source) VALUES (?, ?, 0.1, 0.1, 0.2, 0.2, x'deadbeef', ?, ?, ?, 0.9, 'det')");
  f.run(1, 1, "named", 7, `f/${H("1")}.jpg`); // named
  f.run(1, 2, "named", 7, `f/${H("2")}.jpg`); // named
  f.run(1, null, "detected", 7, `f/${H("3")}.jpg`); // unconfirmed, with a suggestion (Cy, from the cluster)
  f.run(1, null, "rejected", null, `f/${H("4")}.jpg`);
  f.run(2, 1, "named", 7, `f/${H("5")}.jpg`);
  raw.prepare("UPDATE people SET cover_face_id = 1 WHERE id = 1").run();
  raw.prepare("INSERT INTO face_not (face_id, person_id) VALUES (3, 1)").run();
  return env;
}

const get = async (env, path, headers = {}) => worker.fetch(new Request(`https://x${path}`, { headers }), env, { waitUntil() {} });
const post = async (env, path, body = {}) => worker.fetch(new Request(`https://x${path}`, { method: "POST", body: JSON.stringify(body), headers: { "x-requested-with": "photos", "content-type": "application/json" } }), env, { waitUntil() {} });
const ENV = { ALLOW_HTTP: "1" };

// Every key a view-only visitor may find in a face object, a person row and the photo's own fields.
const FACE_KEYS = ["id", "x", "y", "w", "h", "person_id", "name"];
const PERSON_KEYS = ["id", "name", "aliases", "n", "cover"];
const FORBIDDEN = ["embedding", "descriptor", "centroid", "cluster_id", "cluster", "crop_key", "crop_o", "suggest_id", "suggest_name", "faces_scanned", "faces_scan_o", "face_id", "score", "source", "suggestions", "rejects", "unscanned", "stale", "thumb"];

const entries = (v, path = "$", out = []) => {
  out.push([path, v]);
  if (Array.isArray(v)) v.forEach((x, i) => entries(x, `${path}[${i}]`, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) entries(x, `${path}.${k}`, out);
  return out;
};

const VIEW_GETS = ["/api/me", "/api/boot", "/api/photos", "/api/photos/count", "/api/rev", "/api/changes?since=0", "/api/facets", "/api/photos/copies?ids=1,2",
  "/api/photos/1", "/api/photos/2", "/api/upload-batches", "/api/people", "/api/collections", "/api/family", "/api/questions/answered"];

test("viewer answers from every VIEW route carry no face-tool data and no face-crop picture", async () => {
  const env = site();
  for (const path of VIEW_GETS) {
    const res = await get({ ...env, ...ENV }, path);
    assert.equal(res.status, 200, `${path}: ${res.status}`);
    const data = await res.json();
    for (const [where, v] of entries(data)) {
      const key = where.split(".").pop().replace(/\[\d+\]$/, "");
      assert.ok(!FORBIDDEN.includes(key), `${path} ${where}`);
      if (typeof v === "string") assert.ok(!CROP.test(v), `${path} ${where} is a face crop: ${v}`);
    }
  }
});

test("a photo gives a viewer only the named faces, with just where, who and a number of their own", async () => {
  const env = { ...site(), ...ENV };
  const photo = await (await get(env, "/api/photos/1")).json();
  assert.equal(photo.faces.length, 2); // not the unconfirmed one, not the rejected one
  for (const f of photo.faces) assert.deepEqual(Object.keys(f).sort(), [...FACE_KEYS].sort());
  assert.deepEqual(photo.faces.map((f) => f.name), ["Ann", "Bo"]);
  assert.ok(photo.faces.every((f) => !/^\d+$/.test(String(f.id)))); // not the database id
  assert.ok(!("faces_scanned" in photo) && !("faces_scan_o" in photo));
  assert.deepEqual(photo.people.map((x) => x.name), ["Ann", "Bo"]);
  assert.equal(photo.place, "Paris");
  // a signed-in member still gets the full picture
});

test("a signed-in member still gets the full face rows", async () => {
  const env = { ...site(), ...ENV };
  const { sign } = await import("../src/auth.js");
  const cookie = `ph=${await sign(env, { d: "fam", t: Date.now() })}`;
  const photo = await (await get(env, "/api/photos/1", { cookie })).json();
  assert.equal(photo.faces.length, 3);
  assert.ok(photo.faces.every((f) => f.crop_key && f.status));
  assert.ok("faces_scanned" in photo && "faces_scan_o" in photo);
});

test("people: viewers get an allow-listed row and a photo thumbnail instead of a face crop, in /api/people and in boot", async () => {
  const env = { ...site(), ...ENV };
  const list = await (await get(env, "/api/people")).json();
  const boot = (await (await get(env, "/api/boot")).json()).people;
  for (const rows of [list, boot]) {
    assert.ok(rows.length >= 2);
    for (const r of rows) {
      assert.ok(Object.keys(r).every((k) => PERSON_KEYS.includes(k)), JSON.stringify(r));
      assert.ok(!r.cover || /^t\//.test(r.cover), `${r.name}: ${r.cover}`);
    }
  }
  // the member's list keeps the face crop as the picture
  const { sign } = await import("../src/auth.js");
  const cookie = `ph=${await sign(env, { d: "fam", t: Date.now() })}`;
  const mine = await (await get(env, "/api/people", { cookie })).json();
  assert.match(mine.find((r) => r.name === "Ann").cover, /^f\//);
  // and the two lists never share a version tag
  const a = (await get(env, "/api/people")).headers.get("etag"), b = (await get(env, "/api/people", { cookie })).headers.get("etag");
  assert.notEqual(a, b);
});

test("viewers can't fetch a face crop picture; other pictures still work", async () => {
  const env = { ...site(), ...ENV };
  env.BUCKET.get = async () => ({ body: "x", size: 1 });
  assert.equal((await get(env, `/img/f/${H("1")}.jpg`)).status, 404);
  assert.equal((await get(env, `/img/t/${H("b")}.jpg`)).status, 200);
  const { sign } = await import("../src/auth.js");
  const cookie = `ph=${await sign(env, { d: "fam", t: Date.now() })}`;
  assert.equal((await get(env, `/img/f/${H("1")}.jpg`, { cookie })).status, 200);
});

test("every /api/faces route (and the ones that save a photo's faces) refuses viewers", async () => {
  const env = { ...site(), ...ENV };
  const src = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  const lines = src.split("\n").filter((l) => /^\s*\["(GET|POST)", \/\^\\\/api\\\/(faces|photos\\\/\(\\d\+\)\\\/faces|people\\\/\(\\d\+\)\\\/faces)/.test(l));
  assert.ok(lines.length >= 12, `found ${lines.length}`);
  for (const l of lines) assert.ok(!/\bVIEW\]/.test(l), `a face route is open to viewers: ${l.trim()}`);
  for (const [m, path] of [["GET", "/api/faces/clusters"], ["GET", "/api/faces/clusters/7"], ["GET", "/api/faces/todo"], ["GET", "/api/faces/recrop"], ["POST", "/api/faces/recrop"],
    ["GET", "/api/faces/groups"], ["GET", "/api/faces/learn"], ["POST", "/api/faces/name"], ["POST", "/api/faces/reject"], ["POST", "/api/faces/split"], ["POST", "/api/faces/regroup"],
    ["POST", "/api/photos/1/faces"], ["GET", "/api/people/1/faces"]]) {
    const res = m === "GET" ? await get(env, path) : await post(env, path);
    assert.equal(res.status, 403, `${m} ${path}`);
  }
});
