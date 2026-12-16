// An album's About story (stack PR 7): made with "Write about this album", an ordinary story that links to the album, shown above its photos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { getAlbumAbout, startAlbumAbout } from "../src/album-about.js";
import { saveStory, listStories } from "../src/stories.js";

const dev = (id, name, o = {}) => ({ id, name, is_admin: false, can_upload: false, status: "trusted", ...o });
const admin = dev("d1", "Admin", { is_admin: true, can_upload: true });
const ann = dev("d2", "Ann", { can_upload: true });
const reader = dev("d3", "Reader", { status: "untrusted" });
const viewer = { id: null, viewer: true, status: "viewer", can_upload: 0, is_admin: 0 };

function site() {
  const db = testDb();
  for (const d of [admin, ann, reader]) db.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)").run(d.id, d.name, d.status, d.can_upload ? 1 : 0, d.is_admin ? 1 : 0);
  for (const k of ["rev", "faces_n"]) db.raw.prepare("INSERT INTO settings (key, value) VALUES (?, '0') ON CONFLICT(key) DO NOTHING").run(k);
  const env = { DB: db, BUCKET: { head: async () => null } };
  const album = (name) => db.raw.prepare("INSERT INTO albums (name) VALUES (?) RETURNING id").get(name).id;
  const get = async (id, d = ann) => (await getAlbumAbout(env, d, id)).json();
  const start = async (id, d = ann) => (await startAlbumAbout(env, d, id)).json();
  return { db, env, album, get, start };
}

test("an album with no About: writers are offered one, readers see nothing to write", async () => {
  const { album, get } = site();
  const a = album("Tahoe 1978");
  assert.deepEqual(await get(a), { album: { id: a, name: "Tahoe 1978" }, about: null, stories: [], can_write: true });
  assert.equal((await get(a, reader)).can_write, false, "an untrusted browser that can't upload can't write");
  const s2 = site(); const b = s2.album("X");
  assert.deepEqual(await (await getAlbumAbout(s2.env, viewer, b)).json(), { album: { id: b, name: "X" }, about: null, stories: [], can_write: false }, "a view-only visitor sees nothing until something is marked for them");
});

test("Write about this album: a draft story linked to the album, remembered on the album; asking again returns it", async () => {
  const { db, album, get, start } = site();
  const a = album("Tahoe 1978");
  const r = await start(a);
  assert.equal(r.existing, false);
  const s = db.raw.prepare("SELECT title, draft, created_by FROM stories WHERE id = ?").get(r.id);
  assert.deepEqual([s.title, s.draft, s.created_by], ["About Tahoe 1978", 1, "d2"]);
  assert.equal(db.raw.prepare("SELECT story_id FROM albums WHERE id = ?").get(a).story_id, r.id);
  const link = db.raw.prepare("SELECT target_kind, target_id, live FROM text_links WHERE src_kind = 'story' AND src_id = ?").get(r.id);
  assert.deepEqual([link.target_kind, link.target_id, link.live], ["album", a, 1]);
  assert.equal((await start(a)).id, r.id);
  assert.equal((await start(a)).existing, true);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM stories").get().n, 1);
  // a draft is its author's alone, and not among "stories that mention this album" for others (the About one isn't listed twice for the author)
  const mine = await get(a);
  assert.deepEqual([mine.about.id, mine.about.draft, mine.stories.length], [r.id, true, 0]);
  assert.equal((await get(a, admin)).about, null, "someone else's draft is not shown");
});

test("once published it shows for everyone with its text; other stories that link to the album are listed beside it", async () => {
  const { env, album, get, start } = site();
  const a = album("Tahoe 1978");
  const { id } = await start(a);
  await saveStory(env, ann, id, { body: "Every August we drove up.\n\n## The bear", draft: false });
  const other = (await saveStory(env, ann, null, { title: "The leaky roof", draft: false, add: [{ kind: "album", id: a }] })).id;
  const seen = await get(a, reader);
  assert.equal(seen.about.title, "About Tahoe 1978");
  assert.match(seen.about.body, /Every August/);
  assert.equal(seen.about.draft, false);
  assert.deepEqual(seen.stories.map((s) => s.id), [other]);
  // the gallery's story list can be asked for the album's stories too
  const list = await (await listStories(env, reader, new URL(`https://x/api/stories?album=${a}`))).json();
  assert.deepEqual(list.stories.map((s) => s.id).sort(), [id, other].sort());
});

test("a deleted About story lets the album start a new one; an unknown album is a 404", async () => {
  const { db, env, album, get, start } = site();
  const a = album("Tahoe 1978");
  const first = (await start(a)).id;
  await saveStory(env, ann, first, { delete: true });
  assert.equal((await get(a)).about, null);
  const second = await start(a);
  assert.notEqual(second.id, first);
  assert.equal(db.raw.prepare("SELECT story_id FROM albums WHERE id = ?").get(a).story_id, second.id);
  await assert.rejects(startAlbumAbout(env, ann, 999), (e) => e.status === 404);
});

test("people who can't write stories can't start one", async () => {
  const { album, start } = site();
  const a = album("Tahoe 1978");
  await assert.rejects(start(a, reader), (e) => e.status === 403);
  await assert.rejects(startAlbumAbout({ DB: site().db }, viewer, 1), (e) => e.status === 403);
});
