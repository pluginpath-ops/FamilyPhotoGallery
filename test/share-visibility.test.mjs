// What view-only visitors (share links, a public site, view-only approvals) see of stories, biographies, files and an album's About text:
// nothing, until the admin marks an item "Show on view-only links". Leaks: lists, pages, search, a photo's details, the story= filter,
// links to unmarked things, file lists and downloads. A living person's biography also needs their own agreement.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { testDb } from "./d1.mjs";
import { listStories, getStory, saveStory, createStory } from "../src/stories.js";
import { saveBio, getAbout, searchBios, setBioOptin, bioIds } from "../src/bios.js";
import { uploadFile, listFiles, downloadFile, editFile, linkFiles } from "../src/files.js";
import { getAlbumAbout, startAlbumAbout } from "../src/album-about.js";
import { listPhotos, getPhoto } from "../src/photos.js";
import { mergePeople } from "../src/people.js";
import { revertEdit } from "../src/admin.js";
import { forgetSetting } from "../src/auth.js";

const dev = (id, name, o = {}) => ({ id, name, is_admin: false, can_upload: false, status: "trusted", ...o });
const admin = dev("d1", "Admin", { is_admin: true, can_upload: true });
const ann = dev("d2", "Ann", { can_upload: true });
const joe = dev("d3", "Joe", { can_upload: true, status: "untrusted" });
const viewer = { id: null, viewer: true, status: "viewer", can_upload: 0, is_admin: 0 };
const post = (b) => new Request("https://x/api", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", "x-requested-with": "photos" } });
const bytes = (s) => new TextEncoder().encode(s);
const sha = (u8) => createHash("sha256").update(u8).digest("hex");

function site() {
  const db = testDb();
  for (const d of [admin, ann, joe]) db.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)").run(d.id, d.name, d.status, d.can_upload ? 1 : 0, d.is_admin ? 1 : 0);
  for (const k of ["rev", "faces_n"]) db.raw.prepare("INSERT INTO settings (key, value) VALUES (?, '0') ON CONFLICT(key) DO NOTHING").run();
  const store = new Map();
  const BUCKET = {
    async put(key, body) { store.set(key, new Uint8Array(await new Response(body).arrayBuffer())); },
    async head(key) { return store.has(key) ? { size: store.get(key).length } : null; },
    async get(key, o) { const d = store.get(key); if (!d) return null; return new Response(o?.range ? d.slice(o.range.offset, o.range.offset + o.range.length) : d); },
    async delete(key) { store.delete(key); },
  };
  const env = { DB: db, BUCKET };
  const photo = (n) => db.raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes) VALUES (?, ?, ?, ?, 10, 10, 5, 5, 1) RETURNING id")
    .get(`sha${n}`, `o/${n}.jpg`, `d/${n}.jpg`, `t/${String(n).padStart(20, "0")}.jpg`).id;
  const person = (name, extra = "") => { const id = db.raw.prepare("INSERT INTO people (name) VALUES (?) RETURNING id").get(name).id; if (extra) db.raw.prepare(`UPDATE people SET ${extra} WHERE id = ?`).run(id); return id; };
  const album = (name) => db.raw.prepare("INSERT INTO albums (name) VALUES (?) RETURNING id").get(name).id;
  const story = async (b, d = ann) => (await createStory(post({ draft: false, ...b }), env, d)).json().then((r) => r.id);
  const mark = (id, on = true) => saveStory(env, admin, id, { viewers: on });
  const stories = async (d = viewer, q = "") => (await (await listStories(env, d, new URL(`https://x/api/stories${q}`))).json()).stories.map((s) => s.title);
  const file = async (data, name, d = ann) => (await (await uploadFile(new Request(`https://x/api/files/${sha(data)}?ext=pdf&name=${name}`, { method: "PUT", body: data, headers: { "content-length": String(data.length) } }), env, d, sha(data))).json()).id;
  const attach = (target, id, d = ann) => linkFiles(post({ target, add: [id] }), env, d);
  const markFile = (id) => editFile(post({ viewers: true }), env, admin, id);
  const fetchable = async (id) => { try { await downloadFile(env, viewer, id); return true; } catch (e) { assert.equal(e.status, 404); return false; } };
  const files = async (target) => (await (await listFiles(env, viewer, new URL(`https://x/api/files?target=${target}`))).json()).files.map((f) => f.name);
  const about = async (id, d = viewer) => { try { return await (await getAbout(env, d, id)).json(); } catch (e) { assert.equal(e.status, 404); return null; } };
  const found = async (q) => (await (await searchBios(env, viewer, new URL(`https://x/api/bios?q=${q}`))).json()).people.map((p) => p.name);
  return { db, env, photo, person, album, story, mark, stories, file, attach, markFile, fetchable, files, about, found };
}

test("a story is invisible to view-only visitors until the admin marks it, and then shows without the author or history", async () => {
  const { env, story, mark, stories } = site();
  const a = await story({ title: "The cabin", body: "Every August." });
  assert.deepEqual(await stories(), []);
  await assert.rejects(getStory(env, viewer, a), (e) => e.status === 404);
  await mark(a);
  assert.deepEqual(await stories(), ["The cabin"]);
  const r = await (await getStory(env, viewer, a)).json();
  assert.equal(r.story.body, "Every August.");
  assert.deepEqual([r.story.author, r.story.edited_by, r.history, r.can_write, r.story.draft], [null, null, [], false, false]);
  const l = await (await listStories(env, viewer, new URL("https://x/api/stories"))).json();
  assert.equal(l.stories[0].author, null);
  assert.equal(l.can_write, false);
  await mark(a, false);
  assert.deepEqual(await stories(), []);
});

test("only the admin can mark; a draft or a change waiting for review is never shown", async () => {
  const { env, story, mark, stories } = site();
  const a = await story({ title: "Mine" });
  await assert.rejects(saveStory(env, ann, a, { viewers: true }), (e) => e.status === 403, "not even its author");
  await assert.rejects(saveStory(env, joe, a, { viewers: true }), (e) => e.status === 403);
  await mark(a);
  assert.deepEqual(await stories(), ["Mine"]);
  await saveStory(env, ann, a, { draft: true });
  assert.deepEqual(await stories(), [], "marked, but back to a draft: never shown");
  await saveStory(env, ann, a, { draft: false });
  assert.deepEqual(await stories(), ["Mine"]);
  // an untrusted uploader changes it: it is hidden until the admin accepts or reverts that
  await saveStory(env, joe, a, { title: "Mine, edited" });
  assert.deepEqual(await stories(), [], "provisional edits don't reach view-only visitors");
  const e = env.DB.raw.prepare("SELECT id FROM edits WHERE entity = 'story' AND entity_id = ? AND status = 'provisional'").get(a);
  await revertEdit(env, admin, e.id);
  assert.deepEqual(await stories(), ["Mine"]);
});

test("links to things that are not marked don't show, and the story= filter, a photo's details and search follow the same rule", async () => {
  const { env, db, photo, story, mark, stories } = site();
  const p1 = photo(1), p2 = photo(2);
  const secret = await story({ title: "Secret" });
  const shown = await story({ title: "Shown", add: [{ kind: "photo", id: p1 }, { kind: "story", id: secret }] });
  const hidden = await story({ title: "Hidden", add: [{ kind: "photo", id: p2 }] });
  await mark(shown);
  const r = await (await getStory(env, viewer, shown)).json();
  assert.deepEqual(r.links.stories, [], "a link to an unmarked story is not listed");
  assert.deepEqual(r.links.photos.map((x) => x.id), [p1]);
  const NOREQ = new Request("https://x/api/photos");
  const inStory = async (id) => (await (await listPhotos(NOREQ, env, viewer, new URL(`https://x/api/photos?story=${id}`))).json()).photos.map((x) => x[0]);
  assert.deepEqual(await inStory(shown), [p1]);
  assert.deepEqual(await inStory(hidden), [], "the photos of an unmarked story aren't revealed");
  assert.deepEqual((await (await getPhoto(env, viewer, p1)).json()).stories.map((s) => s.title), ["Shown"]);
  assert.deepEqual((await (await getPhoto(env, viewer, p2)).json()).stories, []);
  assert.deepEqual(await stories(viewer, "?q=secret"), []);
  assert.deepEqual(await stories(viewer, "?q=shown"), ["Shown"]);
  void db;
});

test("files: listed and fetched only when marked and attached to something the visitor can read", async () => {
  const { env, story, mark, file, attach, markFile, fetchable, files } = site();
  const s = await story({ title: "Deeds" });
  const f1 = await file(bytes("%PDF-1.4 one"), "One.pdf"), f2 = await file(bytes("%PDF-1.4 two"), "Two.pdf"), loose = await file(bytes("%PDF-1.4 loose"), "Loose.pdf");
  await attach({ kind: "story", id: s }, f1);
  await attach({ kind: "story", id: s }, f2);
  await markFile(f1);
  await markFile(loose);
  assert.equal(await fetchable(f1), false, "marked, but its story is not shown");
  assert.deepEqual(await files(`story:${s}`), []);
  await mark(s);
  assert.deepEqual(await files(`story:${s}`), ["One.pdf"], "the unmarked file isn't even listed");
  assert.equal(await fetchable(f1), true);
  assert.equal(await fetchable(f2), false);
  assert.equal(await fetchable(loose), false, "marked but attached to nothing");
  await assert.rejects(listFiles(env, viewer, new URL("https://x/api/files")), (e) => e.status === 403);
  await assert.rejects(listFiles(env, viewer, new URL("https://x/api/files?view=all")), (e) => e.status === 403);
  await assert.rejects(editFile(post({ viewers: true }), env, ann, f2), (e) => e.status === 403);
  const r = (await (await listFiles(env, viewer, new URL(`https://x/api/files?target=story:${s}`))).json()).files[0];
  assert.deepEqual([r.by, r.uploaded, r.viewers], [null, null, undefined]);
});

test("a biography: the admin's master switch, and a living person's also needs their own agreement; deceased only the switch", async () => {
  const { env, db, person, about, found } = site();
  const switchOn = (v) => { db.raw.prepare("INSERT INTO settings (key, value) VALUES ('bios_viewers', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(v); forgetSetting("bios_viewers"); };
  const living = person("Ann Lee"), gone = person("Old Joe", "died_text = '1990'");
  await saveBio(env, ann, living, { body: "Ann likes gardens." });
  await saveBio(env, ann, gone, { body: "Joe built the cabin." });
  assert.equal(await about(living), null);
  assert.equal(await about(gone), null, "the switch is off");
  assert.deepEqual(await found("cabin"), []);
  assert.equal((await (await getAbout(env, admin, gone)).json()).sharing.on, false);
  switchOn("on");
  assert.equal((await about(gone)).bio.body, "Joe built the cabin.", "deceased: no per-person step");
  assert.equal((await about(gone)).can_write, false);
  assert.equal(await about(living), null, "the switch is on, but a living person hasn't agreed");
  assert.deepEqual(await found("cabin"), ["Old Joe"]);
  assert.deepEqual(await found("gardens"), []);
  // "this is me" for Ann Lee in a sync group of Ann's browser, then she agrees
  db.raw.prepare("INSERT INTO device_syncs (id) VALUES ('g1')").run();
  db.raw.prepare("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES ('d2', 'g1', 'first')").run();
  db.raw.prepare("INSERT INTO alert_prefs (sync_id, me_person_id) VALUES ('g1', ?)").run(living);
  await assert.rejects(setBioOptin(post({ on: true }), env, joe, living), (e) => e.status === 403, "someone else can't agree for her");
  await setBioOptin(post({ on: true }), env, ann, living);
  assert.equal((await about(living)).bio.body, "Ann likes gardens.");
  assert.equal((await about(living)).person.life, null, "no dates for someone living");
  assert.deepEqual(await found("gardens"), ["Ann Lee"]);
  assert.deepEqual((await (await bioIds(env, viewer)).json()).ids.sort(), [gone, living].sort(), "People page: About only under people a visitor may read");
  assert.deepEqual((await (await bioIds(env, ann)).json()).ids.sort(), [gone, living].sort(), "members: everyone who has one");
  await setBioOptin(post({ on: false }), env, ann, living);
  assert.equal(await about(living), null);
  // a change waiting for review hides it
  await saveBio(env, joe, gone, { body: "Joe built the cabin and more." });
  assert.equal(await about(gone), null);
  switchOn("off");
  assert.deepEqual((await (await bioIds(env, viewer)).json()).ids, []);
  await saveBio(env, admin, gone, { body: "Joe built the cabin." }); // approved again
  assert.equal(await about(gone), null, "the admin turned the switch off");
  assert.deepEqual(await found("cabin"), []);
});

test("files on a biography follow the biography, which follows the master switch", async () => {
  const { env, db, person, about, file, attach, markFile, fetchable, files } = site();
  db.raw.prepare("INSERT INTO settings (key, value) VALUES ('bios_viewers', 'on')").run(); forgetSetting("bios_viewers");
  const gone = person("Old Joe", "died_text = '1990'"), other = person("Joseph");
  await saveBio(env, ann, gone, { body: "Joe built the cabin." });
  await saveBio(env, ann, other, { body: "Private notes." });
  const f = await file(bytes("%PDF-1.4 deed"), "Deed.pdf");
  await attach({ kind: "person", id: gone }, f);
  await markFile(f);
  assert.deepEqual(await files(`person:${gone}`), ["Deed.pdf"]);
  assert.equal(await fetchable(f), true);
  db.raw.prepare("UPDATE settings SET value = 'off' WHERE key = 'bios_viewers'").run(); forgetSetting("bios_viewers");
  assert.equal(await fetchable(f), false, "switch off: the file goes with the biography");
  db.raw.prepare("UPDATE settings SET value = 'on' WHERE key = 'bios_viewers'").run(); forgetSetting("bios_viewers");
  await mergePeople(post({ from: other, into: gone }), env, admin);
  assert.match((await about(gone)).bio.body, /Private notes/, "merged text follows the same rule");
});

test("an album's About story shows to view-only visitors once the story is marked", async () => {
  const { env, album, story, mark } = site();
  const a = album("Tahoe 1978");
  const s = (await (await startAlbumAbout(env, ann, a)).json()).id;
  await saveStory(env, ann, s, { body: "We drove up.", draft: false });
  const view = async () => (await (await getAlbumAbout(env, viewer, a)).json());
  assert.deepEqual([(await view()).about, (await view()).can_write], [null, false]);
  await mark(s);
  const v = await view();
  assert.equal(v.about.body, "We drove up.");
  assert.equal(v.about.author, null);
  const other = await story({ title: "The roof", add: [{ kind: "album", id: a }] });
  assert.deepEqual((await view()).stories, [], "an unmarked story that mentions the album isn't listed");
  await mark(other);
  assert.deepEqual((await view()).stories.map((x) => x.title), ["The roof"]);
});

test("through the router: a share-link visitor may read what is marked and nothing else, and can't write", async () => {
  const { sign } = await import("../src/auth.js");
  const worker = (await import("../src/index.js")).default;
  const { db, person, story, mark } = site();
  const env = { DB: db, FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), BUCKET: { head: async () => null, get: async () => null, put: async () => {}, delete: async () => {} } };
  db.raw.prepare("INSERT INTO share_links (id, token, device_id) VALUES (1, 'tok', 'd2')").run();
  const cookie = `ph=${await sign(env, { v: 1, t: 1 })}`;
  const call = async (method, path, body) => worker.fetch(new Request(`https://x${path}`, { method, headers: { cookie, "content-type": "application/json", "x-requested-with": "photos" }, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
  const s = await story({ title: "Shown" }), hidden = await story({ title: "Hidden" });
  await mark(s);
  const p = person("Old Joe", "died_text = '1990'");
  assert.equal((await call("GET", "/api/stories")).status, 200);
  assert.deepEqual((await (await call("GET", "/api/stories")).json()).stories.map((x) => x.title), ["Shown"]);
  assert.equal((await call("GET", `/api/stories/${s}`)).status, 200);
  assert.equal((await call("GET", `/api/stories/${hidden}`)).status, 404);
  assert.equal((await call("GET", `/api/people/${p}/about`)).status, 404);
  assert.equal((await call("GET", "/api/bios?q=joe")).status, 200);
  assert.equal((await call("GET", "/api/bios/ids")).status, 200, "the People page asks who has an About a visitor may open");
  assert.equal((await call("GET", "/api/files")).status, 403);
  assert.equal((await call("GET", `/api/files?target=story:${s}`)).status, 200);
  assert.equal((await call("GET", "/api/albums/1/about")).status, 404);
  for (const [m, path, b] of [["POST", "/api/stories", { title: "x" }], ["POST", `/api/stories/${s}`, { viewers: true }], ["POST", `/api/people/${p}/bio`, { body: "x" }],
    ["POST", `/api/people/${p}/bio-optin`, { on: true }], ["POST", "/api/files/1", { viewers: true }], ["POST", "/api/file-links", {}], ["POST", "/api/albums/1/about", {}]]) {
    assert.equal((await call(m, path, b)).status, 403, `${m} ${path}`);
  }
});
