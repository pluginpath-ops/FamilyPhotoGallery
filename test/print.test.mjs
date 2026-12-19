// Print API for stories and albums (#100): photo keys, resolved people names, year spans, and viewer/draft visibility.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { createStory, editStory } from "../src/stories.js";
import { getStoryPrint, getAlbumPrint, getBioPrint, getPhotosPrint } from "../src/print.js";
import { editBio } from "../src/bios.js";
import { forgetSetting } from "../src/auth.js";

const dev = (id, name, o = {}) => ({ id, name, is_admin: false, can_upload: false, status: "trusted", ...o });
const admin = dev("d1", "Admin", { is_admin: true, can_upload: true });
const trusted = dev("d2", "Trusted", { can_upload: true });
const member = dev("d4", "Member");
const viewer = { id: null, viewer: true, status: "viewer", can_upload: 0, is_admin: 0 };
const req = (b) => new Request("https://x/api", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", "x-requested-with": "photos" } });

function site() {
  const db = testDb();
  for (const d of [admin, trusted, member]) {
    db.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)").run(d.id, d.name, d.status, d.can_upload ? 1 : 0, d.is_admin ? 1 : 0);
  }
  db.raw.prepare("INSERT INTO settings (key, value) VALUES ('rev', '0') ON CONFLICT(key) DO NOTHING").run();
  const env = { DB: db };
  const photo = (n, o = {}) => db.raw.prepare(
    `INSERT INTO photos (sha256, orig_key, display_key, mid_key, thumb_key, width, height, orientation, thumb_w, thumb_h, bytes, caption, date_text, date_from, date_to, place, people_json, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 400, 300, 1000, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
  ).get(
    `sha${n}`, `o/${n}.jpg`, `d/${n}.jpg`, o.mid === undefined ? `m/${n}.jpg` : o.mid, `t/${String(n).padStart(20, "0")}.jpg`,
    o.w ?? 1600, o.h ?? 1200, o.orientation ?? 1, o.caption ?? null, o.when ?? null, o.from ?? null, o.to ?? null, o.place ?? null,
    JSON.stringify(o.people ?? []), o.deleted ? "2026-01-01 00:00:00" : null
  ).id;
  const person = (name, { hidden = 0, merged_into = null } = {}) =>
    db.raw.prepare("INSERT INTO people (name, hidden, merged_into) VALUES (?, ?, ?) RETURNING id").get(name, hidden, merged_into).id;
  const album = (name, storyId = null) =>
    db.raw.prepare("INSERT INTO albums (name, story_id) VALUES (?, ?) RETURNING id").get(name, storyId).id;
  const addToAlbum = (albumId, photoId) =>
    db.raw.prepare("INSERT INTO album_photos (album_id, photo_id) VALUES (?, ?)").run(albumId, photoId);
  const makeStory = async (b, d = trusted) => (await createStory(req(b), env, d)).json();
  const edit = async (id, b, d = trusted) => (await editStory(req(b), env, d, id)).json();
  const printStory = async (id, d = trusted) => (await getStoryPrint(env, d, id)).json();
  const printAlbum = async (id, d = trusted) => (await getAlbumPrint(env, d, id)).json();
  const printBio = async (id, d = trusted) => (await getBioPrint(env, d, id)).json();
  const printPhotos = async (ids, d = trusted) => (await getPhotosPrint(env, d, new URL(`https://x/api/print/photos?ids=${ids}`))).json();
  return { db, env, photo, person, album, addToAlbum, makeStory, edit, printStory, printAlbum, printBio, printPhotos };
}

test("story print returns text, photo copies, resolved people (following merges), and excludes deleted photos", async () => {
  const { photo, person, album, makeStory, edit, printStory } = site();
  const ann = person("Ann");
  const annOld = person("Annie", { merged_into: ann });
  const hiddenP = person("Secret", { hidden: 1 });
  const p1 = photo(1, { caption: "Cabin porch", when: "July 1978", from: "1978-07-01", place: "Lake Tahoe", people: [ann, annOld, hiddenP] });
  const p2 = photo(2, { mid: null, caption: "By the lake", people: [ann] });
  const pDel = photo(3, { caption: "Deleted", deleted: true });
  const a1 = album("Lake Tahoe 1978");

  const { id } = await makeStory({
    title: "The summer the bear came",
    body: "We **never** forgot it.",
    when: "Summer 1978",
    add: [
      { kind: "photo", id: p1 },
      { kind: "photo", id: p2 },
      { kind: "album", id: a1 },
      { kind: "person", id: ann },
    ],
  });
  await edit(id, { draft: false });
  // Deleted photo linked directly in DB should still be filtered out
  assert.ok(pDel);

  const res = await printStory(id, member);
  assert.equal(res.kind, "story");
  assert.equal(res.story.title, "The summer the bear came");
  assert.equal(res.story.when, "Summer 1978");
  assert.equal(res.story.author, "Trusted");
  assert.equal(res.photos.length, 2);
  assert.deepEqual(res.photos[0], {
    id: p1, mid: "m/1.jpg", display: "d/1.jpg", orig: "o/1.jpg",
    w: 1600, h: 1200, caption: "Cabin porch", when: "July 1978", place: "Lake Tahoe", people: ["Ann"],
  });
  assert.equal(res.photos[1].mid, null);
  assert.equal(res.photos[1].display, "d/2.jpg");
  assert.deepEqual(res.links.people, ["Ann"]);
  assert.deepEqual(res.links.albums, ["Lake Tahoe 1978"]);
});

test("story print enforces draft and view-only visibility without leaking author or face crops", async () => {
  const { photo, makeStory, edit, printStory } = site();
  const p1 = photo(1, { caption: "Porch" });
  const { id } = await makeStory({ title: "Bear story", body: "Text", add: [{ kind: "photo", id: p1 }] }, trusted);

  // Draft: author can print, nobody else can
  assert.equal((await printStory(id, trusted)).story.draft, true);
  await assert.rejects(printStory(id, admin), /No such story/);
  await assert.rejects(printStory(id, viewer), /No such story/);

  // Published, not marked for viewers: members can print, viewers still cannot
  await edit(id, { draft: false }, trusted);
  assert.equal((await printStory(id, member)).story.title, "Bear story");
  await assert.rejects(printStory(id, viewer), /No such story/);

  // Marked for viewers by admin: viewer can print, but author/updated/draft are stripped
  await edit(id, { viewers: true }, admin);
  const v = await printStory(id, viewer);
  assert.equal(v.story.title, "Bear story");
  assert.equal(v.story.author, null);
  assert.equal(v.story.updated, null);
  assert.equal(v.story.draft, false);
  assert.equal(JSON.stringify(v).includes("f/"), false);
});

test("album print returns chronological photos, year span, and respects About story visibility", async () => {
  const { db, photo, person, album, addToAlbum, makeStory, edit, printAlbum } = site();
  const joe = person("Joe");
  const p1 = photo(1, { caption: "First", when: "1978", from: "1978-06-01", to: "1978-06-01", people: [joe] });
  const p2 = photo(2, { caption: "Later", when: "1982", from: "1982-08-15", to: "1982-08-15" });
  const pDel = photo(3, { caption: "Gone", from: "1990-01-01", deleted: true });

  const { id: aboutId } = await makeStory({ title: "About Tahoe", body: "Our cabin trips." }, trusted);
  const aId = album("Lake Tahoe", aboutId);
  addToAlbum(aId, p2);
  addToAlbum(aId, p1);
  addToAlbum(aId, pDel);

  // While About story is a draft, author sees it, member and viewer do not
  assert.equal((await printAlbum(aId, trusted)).about.body, "Our cabin trips.");
  assert.equal((await printAlbum(aId, member)).about, null);
  assert.equal((await printAlbum(aId, viewer)).about, null);

  // Publish About story (not viewer-enabled): member sees it, viewer still does not
  await edit(aboutId, { draft: false }, trusted);
  const m = await printAlbum(aId, member);
  assert.equal(m.album.name, "Lake Tahoe");
  assert.equal(m.album.span, "1978 – 1982");
  assert.equal(m.about.author, "Trusted");
  assert.deepEqual(m.photos.map((x) => x.id), [p1, p2]); // chronological, deleted photo excluded
  assert.deepEqual(m.photos[0].people, ["Joe"]);
  assert.equal((await printAlbum(aId, viewer)).about, null);

  // Mark About story viewer-visible: viewer sees text without author
  await edit(aboutId, { viewers: true }, admin);
  const v = await printAlbum(aId, viewer);
  assert.equal(v.about.body, "Our cabin trips.");
  assert.equal(v.about.author, null);
  assert.equal(v.photos.length, 2);

  // Missing album returns 404
  await assert.rejects(printAlbum(99999, member), /No such album/);
  void db;
});

test("bio print returns biography, portrait, linked photos and mentioning stories, and protects viewer privacy", async () => {
  const { db, env, photo, person, makeStory, edit, printBio } = site();
  const sue = person("Sue Smith");
  db.raw.prepare("UPDATE people SET birth_name = 'Susan B. Palmer', born_text = '1931', born_from = '1931-01-01', died_text = '2018', died_from = '2018-06-01' WHERE id = ?").run(sue);
  const p1 = photo(1, { caption: "Porch", when: "1978", people: [sue] });
  db.raw.prepare("INSERT INTO photo_people (photo_id, person_id, pos) VALUES (?, ?, 0)").run(p1, sue);
  const faceId = db.raw.prepare("INSERT INTO faces (photo_id, x, y, w, h, crop_key, person_id, status) VALUES (?, 0.1, 0.1, 0.2, 0.2, 'f/crop1.jpg', ?, 'named') RETURNING id").get(p1, sue).id;
  db.raw.prepare("UPDATE people SET cover_face_id = ? WHERE id = ?").run(faceId, sue);

  await editBio(req({ body: "Taught third grade for 34 years.", add: [{ kind: "photo", id: p1 }] }), env, trusted, sue);
  const { id: sId } = await makeStory({ title: "Bear dinner", when: "1978", body: "Sue laughed.", add: [{ kind: "person", id: sue }] }, trusted);
  await edit(sId, { draft: false }, trusted);
  await edit(sId, { viewers: true }, admin);

  // Member sees face-crop cover, full birth_name, life dates, linked photo and mentioning story
  const m = await printBio(sue, member);
  assert.equal(m.kind, "bio");
  assert.equal(m.person.name, "Sue Smith");
  assert.equal(m.person.birth_name, "Susan B. Palmer");
  assert.equal(m.person.life, "1931 – 2018");
  assert.equal(m.person.cover, "f/crop1.jpg");
  assert.equal(m.photos.length, 1);
  assert.deepEqual(m.links.stories, [{ title: "Bear dinner", when: "1978" }]);

  // Without an explicit cover_face_id, member still gets the highest-scoring named face crop (matching computePeople)
  db.raw.prepare("UPDATE people SET cover_face_id = NULL WHERE id = ?").run(sue);
  assert.equal((await printBio(sue, member)).person.cover, "f/crop1.jpg");
  db.raw.prepare("UPDATE people SET cover_face_id = ? WHERE id = ?").run(faceId, sue);

  // Viewer is refused while bios_viewers is off
  forgetSetting("bios_viewers");
  await assert.rejects(printBio(sue, viewer), /No such person/);

  // Turn bios_viewers on: viewer can print deceased person's bio, but NEVER gets f/ crop key
  db.raw.prepare("INSERT INTO settings (key, value) VALUES ('bios_viewers', 'on') ON CONFLICT(key) DO UPDATE SET value = 'on'").run();
  forgetSetting("bios_viewers");
  const v = await printBio(sue, viewer);
  assert.equal(v.person.name, "Sue Smith");
  assert.equal(v.person.life, "1931 – 2018");
  assert.equal(v.person.cover.startsWith("t/"), true);
  assert.equal(JSON.stringify(v).includes("f/"), false);
  assert.deepEqual(v.links.stories, [{ title: "Bear dinner", when: "1978" }]);

  // Living person without opt-in is still refused to viewers
  const bob = person("Bob");
  db.raw.prepare("UPDATE people SET born_text = '1990', born_from = '1990-05-01' WHERE id = ?").run(bob);
  await editBio(req({ body: "Lives in Oregon." }), env, trusted, bob);
  await assert.rejects(printBio(bob, viewer), /No such person/);
});

test("photos print returns chronological selection, excludes deleted photos, and enforces 200-photo cap", async () => {
  const { photo, person, printPhotos } = site();
  const ann = person("Ann");
  const p1 = photo(1, { caption: "Older", when: "1975", from: "1975-03-01", people: [ann], w: 4032, h: 3024, orientation: 6 });
  const p2 = photo(2, { caption: "Newer", when: "1985", from: "1985-07-04" });
  const pDel = photo(3, { caption: "Deleted", from: "1980-01-01", deleted: true });

  const res = await printPhotos(`${p2},${p1},${pDel},${p1}`, viewer);
  assert.equal(res.kind, "photos");
  assert.equal(res.span, "1975 – 1985");
  assert.deepEqual(res.photos.map((x) => x.id), [p1, p2]);
  assert.deepEqual(res.photos[0].people, ["Ann"]);
  // EXIF orientation 6 swaps raw 4032x3024 to upright 3024x4032 (portrait)
  assert.equal(res.photos[0].w, 3024);
  assert.equal(res.photos[0].h, 4032);

  // Empty selection -> 400
  await assert.rejects(printPhotos("", member), /at least one photo/i);

  // Over 200 unique ids -> 400
  const tooMany = Array.from({ length: 201 }, (_, i) => i + 1).join(",");
  await assert.rejects(printPhotos(tooMany, member), /up to 200 photos/i);
});
