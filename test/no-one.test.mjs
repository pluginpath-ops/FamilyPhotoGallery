// "No one to name" (public/js/lib/noone.js, migration 0058): the built-in entry that answers "who" for a photo with nobody to name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDb } from "./d1.mjs";
import { NO_ONE, NO_ONE_NAME, noOneOffer } from "../public/js/lib/noone.js";
import { applyPending, rowFacts } from "../public/js/lib/pending.js";
import { R, compareRows, sectionOf } from "../public/js/grid.js";
import { photoFilename } from "../public/js/lib/names.js";
import { saveFaces, rejectFaces, restoreFaces, nameFaces, noOneBatch } from "../src/faces.js";
import { editPhotos, getPhoto, listPhotos, computeFacets } from "../src/photos.js";
import { ask } from "../src/questions.js";
import { addPerson, computePeople, editPerson, mergePeople } from "../src/people.js";
import { cleanNewPeople } from "../src/newpeople.js";
import { undoOwnEdits } from "../src/admin.js";

const me = { id: "me", name: "Me", is_admin: false, can_upload: true, status: "trusted" };
const admin = { id: "adm", name: "Admin", is_admin: true, can_upload: true, status: "trusted" };
const post = (body) => new Request("https://x/", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const status = async (p) => { try { return (await p).status; } catch (e) { return e.status; } };

const addPhoto = (raw, id, people = "[]", asked = null) => raw.prepare(
  "INSERT INTO photos (id, sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, people_json, asked, uploaded_by) VALUES (?, ?, 'o', 'dk', 't', 10, 10, 10, 10, 1, ?, ?, 'me')")
  .run(id, `s${id}`, people, asked);
const addFace = (raw, photo, status = "detected", person = null) => raw.prepare(
  "INSERT INTO faces (photo_id, x, y, w, h, embedding, status, person_id, crop_key, score, source) VALUES (?, 0.1, 0.1, 0.2, 0.2, x'00', ?, ?, 'f/x.jpg', 0.9, 'det') RETURNING id")
  .get(photo, status, person).id;

function setup(db = testDb()) {
  const env = { DB: db, BUCKET: { head: async () => null } };
  db.raw.prepare("INSERT INTO devices (id, name, status) VALUES ('me', 'Me', 'trusted'), ('adm', 'Admin', 'trusted')").run();
  db.raw.prepare("INSERT INTO people (name) VALUES ('Clover')").run();
  return env;
}
const people = (env, id = 1) => JSON.parse(env.DB.raw.prepare("SELECT people_json FROM photos WHERE id = ?").get(id).people_json);
const rows = (env, id = 1) => env.DB.raw.prepare("SELECT person_id FROM photo_people WHERE photo_id = ? ORDER BY pos").all(id).map((r) => r.person_id);
const edit = async (env, changes, id = 1, device = me) => (await editPhotos(post(changes), env, device, id, new URL("https://x/"))).json();
const list = async (env, query) => (await (await listPhotos(new Request("https://x/"), env, me, new URL(`https://x/?${query}`))).json()).photos.map((r) => r[0]).sort();

test("the entry is there on every site, with its fixed id, listed as nobody", async () => {
  const env = setup();
  assert.deepEqual({ ...env.DB.raw.prepare("SELECT name, hidden, in_tree FROM people WHERE id = ?").get(NO_ONE) }, { name: NO_ONE_NAME, hidden: 1, in_tree: 0 });
  assert.equal(env.DB.raw.prepare("SELECT id FROM people WHERE name = 'Clover'").get().id, 1); // real people still start at 1
  assert.deepEqual(JSON.parse(await computePeople(env)).map((p) => p.name), ["Clover"]);
});

test("0058 answers the photos whose faces were all marked “Not a face” already, and no others", async () => {
  const db = testDb({ before: "0058" });
  const raw = db.raw;
  raw.prepare("INSERT INTO devices (id, name) VALUES ('me', 'Me')").run();
  raw.prepare("INSERT INTO people (name) VALUES ('Clover')").run();
  addPhoto(raw, 1); addFace(raw, 1, "rejected"); addFace(raw, 1, "rejected");
  addPhoto(raw, 2); addFace(raw, 2, "rejected"); addFace(raw, 2); // one face still to name
  addPhoto(raw, 3); // no faces: never guessed
  addPhoto(raw, 4, "[]", "people"); addFace(raw, 4, "rejected"); // someone is asking who
  addPhoto(raw, 5, "[1]"); addFace(raw, 5, "rejected"); // somebody is named
  raw.prepare("INSERT INTO photos_fts (rowid, body) VALUES (1, 'beach')").run();
  const rev = Number(raw.prepare("SELECT value FROM settings WHERE key = 'rev'").get().value);
  raw.exec(readFileSync(new URL("../migrations/0058_no_one.sql", import.meta.url), "utf8"));
  const env = { DB: db };
  assert.deepEqual([1, 2, 3, 4, 5].map((id) => people(env, id)), [[NO_ONE], [], [], [], [1]]);
  assert.deepEqual(rows(env, 1), [NO_ONE]);
  assert.deepEqual(raw.prepare("SELECT rowid AS id FROM photos_fts WHERE photos_fts MATCH 'qqpm1 AND beach'").all().map((r) => r.id), [1]);
  assert.equal(Number(raw.prepare("SELECT value FROM settings WHERE key = 'rev'").get().value), rev + 1);
  assert.equal(raw.prepare("SELECT rev FROM photos WHERE id = 1").get().rev, rev + 1); // open lists learn of it
});

test("marking the last face “Not a face” gives the answer; bringing one back takes it away", async () => {
  const env = setup();
  addPhoto(env.DB.raw, 1);
  const a = addFace(env.DB.raw, 1), b = addFace(env.DB.raw, 1);
  await rejectFaces(post({ faces: [a] }), env, me);
  assert.deepEqual(people(env), []);
  await rejectFaces(post({ faces: [b] }), env, me);
  assert.deepEqual(people(env), [NO_ONE]);
  assert.deepEqual(rows(env), [NO_ONE]);
  await restoreFaces(post({ faces: [b] }), env, me);
  assert.deepEqual(people(env), []);
});

test("from a photo's details the answer comes back to be saved with the rest, so Undo can take it", async () => {
  const env = setup();
  addPhoto(env.DB.raw, 1);
  const a = addFace(env.DB.raw, 1), b = addFace(env.DB.raw, 1);
  const r = await (await rejectFaces(post({ faces: [a, b], defer: true }), env, me)).json();
  assert.deepEqual(r.people, { 1: { add: [NO_ONE] } });
  assert.deepEqual(people(env), []); // the browser saves it
  assert.equal(r.edits.length, 2);
});

test("no answer while a face is left, someone is named, or someone is asking who", async () => {
  const env = setup();
  addPhoto(env.DB.raw, 1, "[1]"); const a = addFace(env.DB.raw, 1);
  addPhoto(env.DB.raw, 2, "[]", "people"); const b = addFace(env.DB.raw, 2);
  await rejectFaces(post({ faces: [a, b] }), env, me);
  assert.deepEqual([people(env, 1), people(env, 2)], [[1], []]);
});

test("removing the only named face and dismissing it leaves nobody, so answers too", async () => {
  const env = setup();
  addPhoto(env.DB.raw, 1, "[1]"); const a = addFace(env.DB.raw, 1, "named", 1);
  await rejectFaces(post({ faces: [a] }), env, me);
  assert.deepEqual(people(env), [NO_ONE]);
});

test("looking again that finds a new face takes it off; the first look leaves a person's answer alone", async () => {
  const env = setup();
  addPhoto(env.DB.raw, 1);
  await edit(env, { people: { add: [NO_ONE] } });
  const hex = new Uint8Array(new Float32Array(128).fill(0.1).buffer).reduce((s, x) => s + x.toString(16).padStart(2, "0"), "");
  const face = { x: 0.5, y: 0.5, w: 0.2, h: 0.2, score: 0.9, emb: hex, crop_key: `f/${"1".padStart(20, "0")}.jpg`, cluster: null };
  await saveFaces(post({ source: "a", orientation: 1, faces: [] }), env, me, 1);
  assert.deepEqual(people(env), [NO_ONE]);
  await saveFaces(post({ source: "b", orientation: 1, again: true, faces: [face] }), env, me, 1);
  assert.deepEqual(people(env), []);
});

test("it stays only while alone, and only a name answers a question", async () => {
  const env = setup();
  addPhoto(env.DB.raw, 1);
  await edit(env, { people: { add: [NO_ONE] } });
  await edit(env, { people: { add: [1] } });
  assert.deepEqual(people(env), [1]);
  await edit(env, { people: { add: [NO_ONE] } });
  assert.deepEqual(people(env), [1]);
  await edit(env, { people: { value: [] } });
  await edit(env, { people: { add: [NO_ONE] } });
  await ask(post({ fields: ["people"] }), env, me, 1);
  assert.deepEqual(people(env), []); // asking takes it off
  await edit(env, { people: { add: [NO_ONE] } });
  assert.deepEqual(people(env), []);
  await edit(env, { people: { add: [1] } });
  assert.equal(env.DB.raw.prepare("SELECT state FROM photo_questions").get().state, "answered");
});

test("it is nobody's name, no face's and no one to merge or rename", async () => {
  const env = setup();
  addPhoto(env.DB.raw, 1); const a = addFace(env.DB.raw, 1);
  assert.equal((await (await addPerson(post({ name: " no one  to NAME " }), env, me)).json()).id, NO_ONE);
  assert.equal(await status(nameFaces(post({ faces: [a], person: NO_ONE }), env, me)), 404);
  assert.equal(await status(nameFaces(post({ faces: [a], person: { name: NO_ONE_NAME } }), env, me)), 400);
  assert.equal(await status(mergePeople(post({ from: NO_ONE, into: 1 }), env, admin)), 400);
  assert.equal(await status(mergePeople(post({ from: 1, into: "-1" }), env, admin)), 400);
  assert.equal(await status(editPerson(post({ name: NO_ONE_NAME }), env, me, 1)), 400);
  assert.throws(() => cleanNewPeople([{ ref: -1, name: NO_ONE_NAME }]), /nobody to name/);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM people").get().n, 2);
});

test("the lists count it as nobody named, find it by its name, and count it for the People page", async () => {
  const env = setup();
  addPhoto(env.DB.raw, 1); addPhoto(env.DB.raw, 2); addPhoto(env.DB.raw, 3);
  await edit(env, { people: { add: [NO_ONE] } }, 1);
  await edit(env, { people: { add: [1] }, caption: { value: "one day, no name" } }, 2);
  assert.deepEqual(await list(env, "with=people"), [2]);
  assert.deepEqual(await list(env, "with=nobody"), [1, 3]);
  assert.deepEqual(await list(env, "needs=people"), [3]);
  assert.deepEqual(await list(env, `person=${NO_ONE}`), [1]);
  assert.deepEqual(await list(env, "q=no+one+to+name"), [1]);
  assert.deepEqual(await list(env, "q=no+one"), [1, 2]); // the entry, and words someone wrote
  assert.deepEqual(await list(env, "q=one"), [2]);
  assert.equal(JSON.parse(await computeFacets(env)).no_one, 1);
});

test("sorting by people counts it as nobody", async () => {
  const env = setup();
  addPhoto(env.DB.raw, 1); addPhoto(env.DB.raw, 2); addPhoto(env.DB.raw, 3);
  await edit(env, { people: { add: [NO_ONE] } }, 1);
  await edit(env, { people: { add: [1] } }, 2);
  const res = await listPhotos(new Request("https://x/"), env, me, new URL("https://x/api/photos"));
  const rows = (await res.json()).photos.sort(compareRows("people"));
  assert.deepEqual(rows.map((r) => r[R.id]), [2, 1, 3]); // the name first; the other two have nobody
  assert.deepEqual(rows.map((r) => sectionOf(r, "people").label), ["1 person", "Nobody named", "Nobody named"]);
  assert.equal(rowFacts(rows[1]).people > 0, true, "it still answers who, for the Needs info counts");
});

test("the button is offered only when nobody is named and there's no name to confirm", () => {
  const photo = { people: [], faces: [], questions: [] };
  assert.deepEqual(noOneOffer(photo), { faces: [] });
  assert.deepEqual(noOneOffer({ ...photo, faces: [{ id: 3, status: "detected" }, { id: 4, status: "detected" }] }), { faces: [3, 4] });
  for (const no of [
    { people: [{ id: 1, name: "Clover" }] }, { people: [{ id: NO_ONE, name: NO_ONE_NAME }] }, { deleted_at: "x" },
    { questions: [{ field: "people", state: "open" }] }, { faces: [{ id: 3, status: "detected", suggest_name: "Clover" }] },
    { faces: [{ id: 3, status: "named", person_id: 1 }] },
  ]) assert.equal(noOneOffer({ ...photo, ...no }), null, JSON.stringify(no));
  assert.ok(noOneOffer({ ...photo, questions: [{ field: "date", state: "open" }] }));
});

test("a change still waiting is shown the way it will be saved, and file names leave it out", () => {
  const photo = { people: [{ id: NO_ONE, name: NO_ONE_NAME }] };
  assert.deepEqual(applyPending(photo, { people: { add: [1] } }, () => "Clover").people, [{ id: 1, name: "Clover" }]);
  assert.equal(photoFilename({ id: 7, people: [NO_ONE_NAME] }), "undated_7.jpg");
});

const batch = async (env, body) => (await noOneBatch(post(body), env, me)).json();

test("several at once: says what it would do, leaves names, guesses and questions alone, and can be undone", async () => {
  const env = setup();
  const raw = env.DB.raw;
  addPhoto(raw, 1); // nothing on it
  addPhoto(raw, 2); const a = addFace(raw, 2), b = addFace(raw, 2); // two strangers
  addPhoto(raw, 3, "[1]"); // named
  addPhoto(raw, 4); // a face with a suggested name
  raw.prepare("INSERT INTO face_clusters (id, centroid, count, person_id) VALUES (7, x'00', 1, 1)").run();
  raw.prepare("UPDATE faces SET cluster_id = 7 WHERE id = ?").run(addFace(raw, 4));
  addPhoto(raw, 5, "[]", "people"); // someone is asking
  addPhoto(raw, 6); addFace(raw, 6, "rejected"); // already dismissed
  const ids = [1, 2, 3, 4, 5, 6];
  assert.deepEqual(await batch(env, { ids }), { bare: [1, 6], withFaces: [2], left: 3 });
  assert.deepEqual(people(env, 1), []); // only asked

  const skipped = await batch(env, { ids, apply: true });
  assert.equal(skipped.done, 2);
  assert.deepEqual(ids.map((id) => people(env, id)), [[NO_ONE], [], [1], [], [], [NO_ONE]]);

  const all = await batch(env, { ids, apply: true, dismiss: true });
  assert.equal(all.done, 1);
  assert.deepEqual(people(env, 2), [NO_ONE]);
  assert.equal(all.edits.length, 3); // two faces and the photo
  const status = () => [a, b].map((id) => raw.prepare("SELECT status FROM faces WHERE id = ?").get(id).status);
  assert.deepEqual(status(), ["rejected", "rejected"]);
  assert.equal((await (await undoOwnEdits(post({ ids: all.edits }), env, me)).json()).undone, 3);
  assert.deepEqual(status(), ["detected", "detected"]);
  assert.deepEqual(people(env, 2), []);
});

test("Needs info's “no faces found” is only those looked at, with no face at all and nothing else to settle", async () => {
  const env = setup();
  const raw = env.DB.raw;
  for (const id of [1, 2, 3, 4, 5]) addPhoto(raw, id, id === 4 ? "[1]" : "[]", id === 5 ? "people" : null);
  raw.prepare("UPDATE photos SET faces_scanned = 'x' WHERE id != 2").run(); // 2 was never looked at
  addFace(raw, 3, "rejected"); // something was found there
  assert.deepEqual(await list(env, "needs=1&with=noface"), [1]);
});
