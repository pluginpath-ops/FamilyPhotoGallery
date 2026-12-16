// Stories in the gallery: the story= filter, a photo's Stories, who may see which story, and the list revision.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { createStory, editStory } from "../src/stories.js";
import { listPhotos, getPhoto } from "../src/photos.js";

const dev = (id, name, o = {}) => ({ id, name, is_admin: false, can_upload: false, status: "trusted", ...o });
const admin = dev("d1", "Admin", { is_admin: true, can_upload: true });
const ann = dev("d2", "Ann", { can_upload: true });
const joe = dev("d3", "Joe", { can_upload: true });
const viewer = { id: null, viewer: true, status: "viewer", can_upload: 0, is_admin: 0 };
const post = (b) => new Request("https://x/api", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", "x-requested-with": "photos" } });
const NOREQ = new Request("https://x/api/photos");

function site() {
  const db = testDb();
  for (const d of [admin, ann, joe]) db.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)").run(d.id, d.name, d.status, d.can_upload ? 1 : 0, d.is_admin ? 1 : 0);
  db.raw.prepare("INSERT INTO settings (key, value) VALUES ('rev', '0') ON CONFLICT(key) DO NOTHING").run();
  const env = { DB: db, BUCKET: { head: async () => null } };
  const photo = (n) => db.raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes) VALUES (?, ?, ?, ?, 10, 10, 5, 5, 1) RETURNING id")
    .get(`sha${n}`, `o/${n}.jpg`, `d/${n}.jpg`, `t/${String(n).padStart(20, "0")}.jpg`).id;
  const rev = () => Number(db.raw.prepare("SELECT value FROM settings WHERE key = 'rev'").get().value);
  const make = async (b, d = ann) => (await createStory(post(b), env, d)).json();
  const edit = async (id, b, d = ann) => (await editStory(post(b), env, d, id)).json();
  const inStory = async (id, d) => (await (await listPhotos(NOREQ, env, d, new URL(`https://x/api/photos?story=${id}`))).json()).photos.map((r) => r[0]).sort((a, b) => a - b);
  const stories = async (photoId, d) => (await (await getPhoto(env, d, photoId)).json()).stories;
  return { db, env, photo, rev, make, edit, inStory, stories };
}

test("story=<id> lists the photos a story links to, and a photo lists its stories", async () => {
  const { photo, make, edit, inStory, stories } = site();
  const [a, b, c] = [photo(1), photo(2), photo(3)];
  const s = await make({ title: "The cabin", draft: false, add: [{ kind: "photo", id: a }, { kind: "photo", id: b }] });
  assert.deepEqual(await inStory(s.id, ann), [a, b]);
  assert.deepEqual(await inStory(s.id, joe), [a, b], "a published story is everyone's");
  assert.deepEqual((await stories(a, joe)).map((x) => x.title), ["The cabin"]);
  assert.deepEqual(await stories(c, joe), []);
  await edit(s.id, { remove: [{ kind: "photo", id: a }] });
  assert.deepEqual(await inStory(s.id, ann), [b]);
  assert.deepEqual(await stories(a, ann), []);
});

test("a draft's photos and its place on a photo are its author's only", async () => {
  const { photo, make, edit, inStory, stories } = site();
  const a = photo(1);
  const s = await make({ title: "Secret", add: [{ kind: "photo", id: a }] }); // a draft
  assert.deepEqual(await inStory(s.id, ann), [a]);
  assert.deepEqual(await inStory(s.id, joe), [], "someone else asking for it gets nothing");
  assert.deepEqual(await inStory(s.id, admin), []);
  assert.deepEqual(await stories(a, joe), []);
  assert.equal((await stories(a, ann))[0].draft, true);
  await edit(s.id, { draft: false });
  assert.deepEqual(await inStory(s.id, joe), [a]);
  assert.equal((await stories(a, joe)).length, 1);
});

test("view-only visitors get no stories from the filter or a photo's details", async () => {
  const { photo, make, inStory, stories } = site();
  const a = photo(1);
  const s = await make({ title: "Family only", draft: false, add: [{ kind: "photo", id: a }] });
  assert.deepEqual(await inStory(s.id, viewer), []);
  assert.deepEqual(await stories(a, viewer), []);
});

test("a deleted story and a photo in the trash drop out", async () => {
  const { db, photo, make, edit, inStory, stories } = site();
  const [a, b] = [photo(1), photo(2)];
  const s = await make({ title: "Gone soon", draft: false, add: [{ kind: "photo", id: a }, { kind: "photo", id: b }] });
  db.raw.prepare("UPDATE photos SET deleted_at = datetime('now') WHERE id = ?").run(b);
  assert.deepEqual(await inStory(s.id, ann), [a], "the trash is kept out of lists as it always is");
  await edit(s.id, { delete: true });
  assert.deepEqual(await inStory(s.id, ann), []);
  assert.deepEqual(await stories(a, ann), []);
});

test("linking photos, publishing and deleting move the list revision so other browsers look again", async () => {
  const { photo, rev, make, edit } = site();
  const a = photo(1);
  const s = await make({ title: "Rev", draft: false });
  const r0 = rev();
  await edit(s.id, { add: [{ kind: "photo", id: a }] });
  assert.ok(rev() > r0, "a photo link");
  const r1 = rev();
  await edit(s.id, { draft: true });
  assert.ok(rev() > r1, "back to a draft");
});
