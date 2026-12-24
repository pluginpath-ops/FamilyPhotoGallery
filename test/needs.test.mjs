// Needs info's choices (src/photos.js): "All" (a missing date or name, or a question) and one missing detail at a time, with the
// counts that come with the list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { listPhotos, computeFacets } from "../src/photos.js";
import { NO_ONE } from "../public/js/lib/noone.js";

const me = { id: "me", name: "Me", is_admin: false, can_upload: true, status: "trusted" };
const viewer = { viewer: true };

/** A photo with everything filled in, except what `over` says. */
function addPhoto(raw, id, over = {}) {
  const p = { date_from: "1978-06-01", date_to: "1978-06-30", people_json: "[1]", place: "Lake House", city: null, state: null, country: null, lat: null, lng: null,
    caption: "On the dock", asked: null, faces_scanned: null, ...over };
  const keys = Object.keys(p);
  raw.prepare(`INSERT INTO photos (id, sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_by, ${keys.join(", ")})
    VALUES (?, ?, 'o', 'dk', 't', 10, 10, 10, 10, 1, 'me', ${keys.map(() => "?").join(", ")})`).run(id, `s${id}`, ...keys.map((k) => p[k]));
  if (p.people_json === "[1]") raw.prepare("INSERT INTO photo_people (photo_id, person_id, pos) VALUES (?, 1, 0)").run(id); // what person= looks in
}

function setup() {
  const db = testDb();
  db.raw.prepare("INSERT INTO devices (id, name, status) VALUES ('me', 'Me', 'trusted')").run();
  db.raw.prepare("INSERT INTO people (name) VALUES ('Clover')").run();
  addPhoto(db.raw, 1); // nothing missing
  addPhoto(db.raw, 2, { people_json: "[]", faces_scanned: "2026-12-01" }); // nobody named, no faces found
  addPhoto(db.raw, 3, { date_from: null, date_to: null }); // undated
  addPhoto(db.raw, 4, { place: null });
  addPhoto(db.raw, 5, { place: null, city: "Springfield" }); // a city is a place
  addPhoto(db.raw, 6, { place: null, lat: 44.05, lng: -123.09 }); // so is a map pin
  addPhoto(db.raw, 7, { place: "", caption: null });
  addPhoto(db.raw, 8, { people_json: `[${NO_ONE}]`, caption: "" }); // "No one to name" answers who
  addPhoto(db.raw, 9, { asked: "place" }); // has a place; someone asks where all the same
  addPhoto(db.raw, 10, { asked: "people,date" });
  addPhoto(db.raw, 11, { asked: "tags" });
  return { DB: db };
}

const read = async (env, query, device = me) => (await listPhotos(new Request("https://x/"), env, device, new URL(`https://x/?${query}`))).json();
const ids = (answer) => answer.photos.map((r) => r[0]).sort((a, b) => a - b);

test("each choice lists what is missing that detail, or has a question about it", async () => {
  const env = setup();
  assert.deepEqual(ids(await read(env, "needs=1")), [2, 3, 9, 10, 11]); // a missing place or caption doesn't count here
  assert.deepEqual(ids(await read(env, "needs=people")), [2, 10]);
  assert.deepEqual(ids(await read(env, "needs=date")), [3, 10]);
  assert.deepEqual(ids(await read(env, "needs=place")), [4, 7, 9]);
  assert.deepEqual(ids(await read(env, "needs=caption")), [7, 8]);
});

test("the counts come with the list, the same whichever choice is listed", async () => {
  const env = setup();
  const counts = { all: 5, people: 2, date: 2, place: 3, caption: 2, noface: 1 };
  for (const query of ["needs=1", "needs=caption", "needs=people&sort=date", "asked=open"]) assert.deepEqual((await read(env, query)).counts, counts, query);
  assert.equal(JSON.parse(await computeFacets(env)).needs, counts.all); // the "need info" number elsewhere is "All"
});

test("other filters narrow the counts as they narrow the list", async () => {
  const env = setup();
  const answer = await read(env, "needs=caption&person=1");
  assert.deepEqual(ids(answer), [7]);
  assert.deepEqual(answer.counts, { all: 4, people: 1, date: 2, place: 3, caption: 1, noface: 0 });
});

test("no counts where nothing shows them: other lists, the check of faces, and a view-only visitor", async () => {
  const env = setup();
  assert.equal((await read(env, "person=1")).counts, undefined);
  assert.equal((await read(env, "needs=people&with=noface")).counts, undefined);
  assert.equal((await read(env, "needs=1", viewer)).counts, undefined);
});
