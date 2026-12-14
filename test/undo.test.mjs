// The save pill's Undo: a browser takes back its own edits from the last few minutes (POST /api/edits/undo), including
// accepting a face suggestion and dismissing a face. Runs the Worker's real SQL on node:sqlite (test/d1.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import worker from "../src/index.js";
import { editPhotos } from "../src/photos.js";
import { nameFaces, rejectFaces } from "../src/faces.js";
import { undoOwnEdits } from "../src/admin.js";

const me = { id: "me", name: "Me", is_admin: false, can_upload: false, status: "trusted" };
const other = { id: "other", name: "Other", is_admin: false, can_upload: true, status: "trusted" };
const admin = { id: "adm", name: "Admin", is_admin: true, can_upload: true, status: "trusted" };
const post = (body) => new Request("https://x/", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

function setup() {
  const env = { DB: testDb(), BUCKET: { head: async () => null } };
  const raw = env.DB.raw;
  raw.prepare("INSERT INTO devices (id, name, status) VALUES ('me', 'Me', 'trusted'), ('other', 'Other', 'trusted'), ('adm', 'Admin', 'trusted')").run();
  raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, caption) VALUES ('s', 'o', 'd', 't', 10, 10, 10, 10, 1, 'Old')").run();
  raw.prepare("INSERT INTO people (id, name) VALUES (1, 'Clover')").run();
  raw.prepare("INSERT INTO face_clusters (id, centroid, count, person_id) VALUES (7, x'00', 2, 1)").run(); // the group suggests Clover
  const f = raw.prepare("INSERT INTO faces (photo_id, x, y, w, h, embedding, status, cluster_id, crop_key, score, source) VALUES (1, ?, 0.1, 0.2, 0.2, x'00', 'detected', 7, 'f/x.jpg', 0.9, 'det')");
  f.run(0.1); f.run(0.5);
  return env;
}
const edit = async (env, device, changes) => (await editPhotos(post(changes), env, device, 1, new URL("https://x/"))).json();
const undo = (env, device, ids) => undoOwnEdits(post({ ids }), env, device);
const status = async (p) => { try { return (await p).status; } catch (e) { return e.status; } };
const photo = (env) => env.DB.raw.prepare("SELECT caption, people_json FROM photos WHERE id = 1").get();
const face = (env, id) => ({ ...env.DB.raw.prepare("SELECT status, person_id FROM faces WHERE id = ?").get(id) });

test("a save says which edits it logged, and its own browser can take them back", async () => {
  const env = setup();
  const r = await edit(env, me, { caption: { value: "New" }, tags: { add: ["beach"] } });
  assert.deepEqual(Object.keys(r.mine).sort(), ["caption", "tags"]);
  assert.equal(photo(env).caption, "New");
  const res = await undo(env, me, Object.values(r.mine));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).undone, 2);
  assert.equal(photo(env).caption, "Old");
  assert.equal(env.DB.raw.prepare("SELECT tags_json FROM photos WHERE id = 1").get().tags_json, "[]");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM edits WHERE status = 'reverted'").get().n, 2);
  // again: nothing left to do, still fine
  assert.equal((await (await undo(env, me, Object.values(r.mine))).json()).undone, 0);
});

test("only the browser that made the edit, only for a few minutes, and only when nobody changed it since", async () => {
  const env = setup();
  const { mine } = await edit(env, me, { caption: { value: "Mine" } });
  assert.equal(await status(undo(env, other, [mine.caption])), 403, "someone else's");
  assert.equal(await status(undo(env, admin, [mine.caption])), 403, "not even the admin, here (they have the Edit log)");
  assert.equal(await status(undo(env, { ...me, viewer: true }, [mine.caption])), 403, "a view-only visitor");
  assert.equal(await status(undo(env, me, [9999])), 404);
  assert.equal(await status(undo(env, me, [])), 400);

  // Someone changed it since: refused, and nothing is reverted.
  const { mine: theirs } = await edit(env, other, { caption: { value: "Theirs" } });
  assert.equal(await status(undo(env, me, [mine.caption])), 409);
  assert.equal(photo(env).caption, "Theirs");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM edits WHERE status = 'reverted'").get().n, 0);
  // Theirs is the latest: they can.
  assert.equal(await status(undo(env, other, [theirs.caption])), 200);
  assert.equal(photo(env).caption, "Mine");

  // Too old.
  const { mine: late } = await edit(env, me, { place: { value: "Lake" } });
  env.DB.raw.prepare("UPDATE edits SET created_at = datetime('now', '-11 minutes') WHERE id = ?").run(late.place);
  assert.equal(await status(undo(env, me, [late.place])), 409);

  // Not a photo detail or a face's name (a new person, here).
  env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('person', 1, 'name', '\"A\"', '\"B\"', 'me', 'Me', 'accepted')").run();
  const personEdit = env.DB.raw.prepare("SELECT MAX(id) AS id FROM edits").get().id;
  assert.equal(await status(undo(env, me, [personEdit])), 400);
});

test("accepting a face suggestion can be undone: the face is unnamed again, with its suggestion", async () => {
  const env = setup();
  const r = await (await nameFaces(post({ faces: [1], person: 1, defer: true }), env, me)).json();
  assert.equal(r.edits.length, 1);
  assert.deepEqual(r.people, { 1: { add: [1] } }); // the tag waits in the browser's countdown
  assert.deepEqual(face(env, 1), { status: "named", person_id: 1 });
  const fn = Number(env.DB.raw.prepare("SELECT value FROM settings WHERE key = 'faces_n'").get().value);
  assert.equal((await undo(env, me, r.edits)).status, 200);
  assert.deepEqual(face(env, 1), { status: "detected", person_id: null });
  // The suggestion comes from the face's group, which still says Clover.
  assert.equal(env.DB.raw.prepare("SELECT c.person_id FROM faces f JOIN face_clusters c ON c.id = f.cluster_id WHERE f.id = 1").get().person_id, 1);
  assert.ok(Number(env.DB.raw.prepare("SELECT value FROM settings WHERE key = 'faces_n'").get().value) > fn, "the groups learn again");

  // The tag had been saved already (the countdown ran out): both go back together.
  const r2 = await (await nameFaces(post({ faces: [2], person: 1, defer: true }), env, me)).json();
  const { mine } = await edit(env, me, { people: r2.people[1] });
  assert.equal(photo(env).people_json, "[1]");
  assert.equal((await undo(env, me, [...r2.edits, mine.people])).status, 200);
  assert.deepEqual(face(env, 2), { status: "detected", person_id: null });
  assert.equal(photo(env).people_json, "[]");
});

test("dismissing a face can be undone by the browser that did it, not by another", async () => {
  const env = setup();
  const r = await (await rejectFaces(post({ faces: [1], defer: true }), env, me)).json();
  assert.equal(r.edits.length, 1);
  assert.deepEqual(face(env, 1), { status: "rejected", person_id: null });
  assert.equal(await status(undo(env, other, r.edits)), 403);
  assert.equal((await undo(env, me, r.edits)).status, 200);
  assert.deepEqual(face(env, 1), { status: "detected", person_id: null });
});

test("the route is there and needs a signed-in browser", async () => {
  const env = { ...setup(), ALLOW_HTTP: "1", FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), ASSETS: { fetch: async () => new Response("") } };
  const res = await worker.fetch(new Request("https://x/api/edits/undo", { method: "POST", body: "{}", headers: { "x-requested-with": "photos", "content-type": "application/json" } }), env, { waitUntil() {} });
  assert.notEqual(res.status, 404);
  assert.ok(res.status === 401 || res.status === 403, `${res.status}`);
});
