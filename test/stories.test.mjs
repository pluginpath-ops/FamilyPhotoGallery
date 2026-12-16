// Stories: writing through the edit log, links (chosen and mentioned), drafts, search, roles, Undo, revert and accept.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { listStories, getStory, createStory, editStory } from "../src/stories.js";
import { revertEdit, deviceAction, undoOwnEdits, listOwnEdits, listEdits } from "../src/admin.js";

const dev = (id, name, o = {}) => ({ id, name, is_admin: false, can_upload: false, status: "trusted", ...o });
const admin = dev("d1", "Admin", { is_admin: true, can_upload: true });
const trusted = dev("d2", "Trusted", { can_upload: true });
const untrusted = dev("d3", "Untrusted", { can_upload: true, status: "untrusted" });
const member = dev("d4", "Member"); // trusted, can't upload
const lurker = dev("d5", "Lurker", { status: "untrusted" }); // untrusted, can't upload: read only
const viewer = { id: null, viewer: true, status: "viewer", can_upload: 0, is_admin: 0 };
const req = (b) => new Request("https://x/api", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", "x-requested-with": "photos" } });
const get = (q = "") => new URL(`https://x/api/stories${q}`);

function site() {
  const db = testDb();
  for (const d of [admin, trusted, untrusted, member, lurker]) db.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)").run(d.id, d.name, d.status, d.can_upload ? 1 : 0, d.is_admin ? 1 : 0);
  db.raw.prepare("INSERT INTO settings (key, value) VALUES ('rev', '0') ON CONFLICT(key) DO NOTHING").run();
  const env = { DB: db };
  const photo = (n) => db.raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes) VALUES (?, ?, ?, ?, 10, 10, 5, 5, 1) RETURNING id")
    .get(`sha${n}`, `o/${n}.jpg`, `d/${n}.jpg`, `t/${String(n).padStart(20, "0")}.jpg`).id;
  const person = (name, aliases = "") => db.raw.prepare("INSERT INTO people (name, aliases) VALUES (?, ?) RETURNING id").get(name, aliases).id;
  const make = async (b, d = trusted) => (await createStory(req(b), env, d)).json();
  const edit = async (id, b, d = trusted) => (await editStory(req(b), env, d, id)).json();
  const list = async (d = trusted, q = "") => (await (await listStories(env, d, get(q))).json()).stories;
  const one = async (id, d = trusted) => (await getStory(env, d, id)).json();
  const row = (id) => db.raw.prepare("SELECT * FROM stories WHERE id = ?").get(id);
  return { db, env, photo, person, make, edit, list, one, row };
}

test("a story with no photos, links added later; it starts as a draft", async () => {
  const { make, edit, one, row } = site();
  const r = await make({ title: "  The  bear   at the cabin ", body: "We **never** saw it again." });
  assert.ok(r.id);
  assert.equal(r.edits.length, 4); // created, title, body, draft
  const s = (await one(r.id)).story;
  assert.equal(s.title, "The bear at the cabin");
  assert.equal(s.draft, true);
  assert.deepEqual((await one(r.id)).links, { photos: [], people: [], albums: [], stories: [] });
  const { photo } = site(); void photo;
  assert.equal(row(r.id).hidden, 0);
  await edit(r.id, { draft: false });
  assert.equal(row(r.id).draft, 0);
});

test("a headline is needed, and limits hold", async () => {
  const { make, edit } = site();
  await assert.rejects(make({ title: "  " }), /headline/);
  await assert.rejects(make({ body: "no title" }), /headline/);
  await assert.rejects(make({ title: "x".repeat(121) }), /120/);
  const r = await make({ title: "ok" });
  await assert.rejects(edit(r.id, { title: "" }), /headline/);
  await assert.rejects(edit(r.id, { body: "x".repeat(100_001) }), /100,000/);
});

test("drafts are seen by their author only (not even the admin); published ones by every member", async () => {
  const { make, edit, list, one } = site();
  const { id } = await make({ title: "Secret draft" }, trusted);
  assert.deepEqual((await list(trusted)).map((s) => s.title), ["Secret draft"]);
  assert.equal((await list(admin)).length, 0);
  await assert.rejects(one(id, admin), /No such story/);
  assert.equal((await list(member)).length, 0);
  assert.equal((await list(lurker)).length, 0);
  await assert.rejects(one(id, member), /No such story/);
  await edit(id, { draft: false }, trusted);
  assert.equal((await list(member)).length, 1);
  assert.equal((await list(lurker)).length, 1); // read-only members read
  assert.equal((await one(id, lurker)).can_write, false);
});

test("who may write: contributors, trusted browsers and the admin; not read-only members or viewers", async () => {
  const { make, edit, list } = site();
  assert.ok((await make({ title: "by admin" }, admin)).id);
  assert.ok((await make({ title: "by trusted member" }, member)).id);
  assert.ok((await make({ title: "by untrusted uploader" }, untrusted)).id);
  await assert.rejects(make({ title: "no" }, lurker), /contributors and trusted/i);
  await assert.rejects(make({ title: "no" }, viewer), /View only/);
  assert.deepEqual(await list(viewer), [], "view-only visitors see only what the admin marked for them");
  const { id } = await make({ title: "mine", draft: false }, trusted);
  await assert.rejects(edit(id, { title: "x" }, lurker), /contributors and trusted/i);
});

test("links chosen in the editor, and links mentioned in the text, kept in step", async () => {
  const { make, edit, one, photo, person } = site();
  const p1 = photo(1), p2 = photo(2), ann = person("Ann"), bob = person("Bob");
  const { id } = await make({ title: "Summer", body: `With [Ann](person:${ann}) at [the lake](photo:${p1}).`, add: [{ kind: "photo", id: p2 }] });
  let l = (await one(id)).links;
  assert.deepEqual(l.photos.map((x) => [x.id, x.inline]).sort(), [[p1, 1], [p2, 0]]);
  assert.deepEqual(l.people.map((x) => x.name), ["Ann"]);
  assert.equal(l.photos[0].thumb.length, 20);
  // The mention goes: its link goes too. The chosen photo stays.
  await edit(id, { body: `Now with [Bob](person:${bob}).` });
  l = (await one(id)).links;
  assert.deepEqual(l.photos.map((x) => x.id), [p2]);
  assert.deepEqual(l.people.map((x) => x.name), ["Bob"]);
  // A chosen link is removed by choice.
  await edit(id, { remove: [{ kind: "photo", id: p2 }] });
  assert.deepEqual((await one(id)).links.photos, []);
  // Links to things that aren't there are refused; a story can't link to itself.
  await assert.rejects(edit(id, { add: [{ kind: "photo", id: 999 }] }), /isn't there/);
  await assert.rejects(edit(id, { add: [{ kind: "story", id }] }), /itself/);
  await assert.rejects(edit(id, { add: [{ kind: "file", id: 1 }] }), /can link to/);
  // Mentions of things that aren't there are plain text, not links.
  await edit(id, { body: "[ghost](photo:12345)" });
  assert.deepEqual((await one(id)).links.photos, []);
});

test("a photo in the Trash drops out of a story's links; a story can link to another story and an album", async () => {
  const { make, edit, one, photo, db } = site();
  const p = photo(1);
  const a = make({ title: "Other", draft: false });
  const album = db.raw.prepare("INSERT INTO albums (name) VALUES ('Tahoe') RETURNING id").get().id;
  const { id } = await make({ title: "Main", add: [{ kind: "photo", id: p }, { kind: "album", id: album }, { kind: "story", id: (await a).id }] });
  let l = (await one(id)).links;
  assert.equal(l.photos.length, 1);
  assert.deepEqual(l.albums.map((x) => x.name), ["Tahoe"]);
  assert.deepEqual(l.stories.map((x) => x.title), ["Other"]);
  db.raw.prepare("UPDATE photos SET deleted_at = datetime('now') WHERE id = ?").run(p);
  l = (await one(id)).links;
  assert.equal(l.photos.length, 0);
  void edit;
});

test("search finds titles, text and the names of linked people", async () => {
  const { make, list, person } = site();
  const ann = person("Annabel Müller", "Annie");
  await make({ title: "The bear at the cabin", body: "We **never** saw it again.", draft: false });
  await make({ title: "Grandma's soup", body: `Made by [Ann](person:${ann}).`, draft: false });
  assert.deepEqual((await list(trusted, "?q=bear")).map((s) => s.title), ["The bear at the cabin"]);
  assert.deepEqual((await list(trusted, "?q=never saw")).map((s) => s.title), ["The bear at the cabin"]);
  assert.deepEqual((await list(trusted, "?q=muller")).map((s) => s.title), ["Grandma's soup"]); // a linked person's name, without the accent
  assert.deepEqual((await list(trusted, "?q=annie")).map((s) => s.title), ["Grandma's soup"]); // and aliases
  assert.deepEqual((await list(trusted, `?person=${ann}`)).map((s) => s.title), ["Grandma's soup"]);
  assert.equal((await list(trusted, "?q=zebra")).length, 0);
  assert.equal((await list(trusted, "?q=%22%20OR%20x")).length, 0); // odd characters are only separators
});

test("deleting: a trusted browser deletes, an untrusted uploader only flags; Undo and revert bring it back", async () => {
  const { make, edit, list, row, db } = site();
  const a = await make({ title: "A", draft: false });
  await edit(a.id, { delete: true }, trusted);
  assert.equal((await list(admin)).length, 0);
  assert.ok(row(a.id).deleted_at);
  const e = db.raw.prepare("SELECT id FROM edits WHERE entity = 'story' AND field = 'deleted' ORDER BY id DESC").get();
  await revertEdit({ DB: db }, admin, e.id);
  assert.equal(row(a.id).deleted_at, null);
  assert.equal((await list(admin)).length, 1);
  // An untrusted uploader's delete is a flag: still there, marked.
  const b = await make({ title: "B", draft: false });
  await edit(b.id, { delete: true }, untrusted);
  const s = (await list(admin)).find((x) => x.title === "B");
  assert.equal(s.flagged, true);
  assert.equal(row(b.id).deleted_at, null);
  // The admin accepting that browser's edits makes it a deletion.
  await deviceAction(req({ action: "accept" }), { DB: db }, admin, untrusted.id);
  assert.ok(row(b.id).deleted_at);
  assert.equal(row(b.id).delete_flagged_by, null);
});

test("an untrusted uploader's story is provisional until accepted; reverting their browser hides it", async () => {
  const { make, edit, list, one, row, db } = site();
  const r = await make({ title: "Maybe", body: "hello", draft: false }, untrusted);
  assert.deepEqual(Object.keys((await one(r.id, untrusted)).story.provisional).sort(), ["body", "created", "draft", "title"]);
  assert.equal((await list(admin))[0].provisional, true);
  await edit(r.id, { body: "hello again" }, untrusted);
  await deviceAction(req({ action: "accept" }), { DB: db }, admin, untrusted.id);
  assert.deepEqual((await one(r.id, admin)).story.provisional, {});
  // Another one, rejected as a whole.
  const r2 = await make({ title: "Nope", draft: false }, untrusted);
  await deviceAction(req({ action: "revert" }), { DB: db }, admin, untrusted.id);
  assert.equal(row(r2.id).hidden, 1);
  assert.equal(row(r.id).hidden, 1); // the whole browser is reverted, the accepted one too
  assert.equal((await list(admin)).length, 0);
  void edit;
});

test("Undo from the browser's own pill takes back a whole save: text, links and creation", async () => {
  const { make, edit, one, row, photo, db, env } = site();
  const p = photo(1);
  const { id } = await make({ title: "Undo me", draft: false });
  const r = await edit(id, { title: "Changed", body: `see [it](photo:${p})` });
  assert.ok(r.edits.length >= 3);
  assert.equal((await one(id)).links.photos.length, 1);
  const res = await undoOwnEdits(req({ ids: r.edits }), env, trusted);
  assert.equal((await res.json()).undone, r.edits.length);
  assert.equal(row(id).title, "Undo me");
  assert.equal(row(id).body, "");
  assert.equal((await one(id)).links.photos.length, 0);
  // Not someone else's, and not after somebody changed the same thing.
  const r2 = await edit(id, { title: "Second" });
  await assert.rejects(undoOwnEdits(req({ ids: r2.edits }), env, admin), /Only the browser/);
  await edit(id, { title: "Third" }, admin);
  await assert.rejects(undoOwnEdits(req({ ids: r2.edits }), env, trusted), /changed again/);
  void db;
});

test("My edits lists a browser's story edits with the story's title, and the admin Edit log too", async () => {
  const { make, edit, env } = site();
  const { id } = await make({ title: "Listed", draft: false });
  await edit(id, { body: "x" });
  const mine = await (await listOwnEdits(env, trusted)).json();
  assert.ok(mine.edits.length >= 4);
  assert.ok(mine.edits.every((e) => e.story_title === "Listed"));
  assert.ok(mine.edits.find((e) => e.field === "body").undo);
  const log = await (await listEdits(env, admin, new URL("https://x/api/admin/edits"))).json();
  assert.ok(log.filter((e) => e.entity === "story").every((e) => e.story_title === "Listed"));
});

test("revert of one body edit puts the earlier text back", async () => {
  const { make, edit, row, db } = site();
  const { id } = await make({ title: "T", body: "one", draft: false });
  await edit(id, { body: "two" });
  const e = db.raw.prepare("SELECT id FROM edits WHERE entity = 'story' AND field = 'body' ORDER BY id DESC").get();
  await revertEdit({ DB: db }, admin, e.id);
  assert.equal(row(id).body, "one");
});

test("a story with nothing changed saves nothing", async () => {
  const { make, edit } = site();
  const { id } = await make({ title: "Same", body: "b", draft: false });
  const r = await edit(id, { title: "Same", body: "b" });
  assert.equal(r.changed, 0);
  assert.deepEqual(r.edits, []);
});

test("the story's when is parsed like a photo's date, and is optional", async () => {
  const { make, edit, row, one } = site();
  const { id } = await make({ title: "Dated", when: "summer 1978", draft: false });
  assert.equal(row(id).date_text, "summer 1978");
  assert.match(row(id).date_from, /^1978-0[56]/);
  assert.equal((await one(id)).story.when, "summer 1978");
  await edit(id, { when: "" });
  assert.equal(row(id).date_text, null);
  assert.equal(row(id).date_from, null);
});

test("a save from an older copy is refused instead of overwriting a newer one", async () => {
  const { make, edit, one, row } = site();
  const { id, ver } = await make({ title: "Shared", body: "start", draft: false });
  assert.equal(ver, (await one(id)).story.ver);
  // Two browsers open the story at the same version; the first saves.
  const a = await edit(id, { body: "from A", ver }, trusted);
  assert.ok(a.ver > ver);
  // The second still holds the old version: refused, nothing changes.
  await assert.rejects(edit(id, { body: "from B", ver }, admin), /changed by someone else/);
  assert.equal(row(id).body, "from A");
  // With the newer version (they reloaded, or chose to overwrite) it goes through.
  const b = await edit(id, { body: "from B", ver: a.ver }, admin);
  assert.equal(row(id).body, "from B");
  assert.ok(b.ver > a.ver);
  // The same browser saving again with the version it got back is fine, any number of times.
  const c = await edit(id, { title: "Shared 2", ver: b.ver }, admin);
  const d = await edit(id, { body: "again", ver: c.ver }, admin);
  assert.ok(d.ver > c.ver);
});

test("links don't move the version, and a save with no real change never conflicts", async () => {
  const { make, edit, photo } = site();
  const p = photo(1);
  const { id, ver } = await make({ title: "Linked", body: "x", draft: false });
  const l = await edit(id, { add: [{ kind: "photo", id: p }], ver }, admin);
  assert.equal(l.ver, ver);
  await edit(id, { body: "y", ver }, trusted); // text saved on the same version still works: only text moves it
  const same = await edit(id, { body: "y", ver }, admin); // nothing differs from what's there: no conflict, nothing saved
  assert.equal(same.changed, 0);
});

test("a story shows its author, when it was first published and when it was last edited", async () => {
  const { make, edit, one, row } = site();
  const { id, ver } = await make({ title: "Dates", body: "x" });
  let s = (await one(id)).story;
  assert.equal(s.published, null, "a draft has no first-published date");
  assert.ok(s.author && s.updated);
  const r = await edit(id, { draft: false, ver }, trusted);
  s = (await one(id)).story;
  assert.ok(s.published, "set when it is first published");
  const first = row(id).published_at;
  // Back to a draft and published again: the first date stays.
  const back = await edit(id, { draft: true, ver: r.ver }, trusted);
  await edit(id, { draft: false, ver: back.ver }, trusted);
  assert.equal(row(id).published_at, first);
  assert.ok(s.edited_by, "who last changed it");
});
