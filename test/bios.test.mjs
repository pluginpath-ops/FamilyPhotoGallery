// Biographies (#74): a person's markdown field, saved through the edit log (entity person, field bio), with its links in text_links
// (src_kind person) and its own search. Undo, revert, provisional edits, two people editing at once, who may read and write, the
// person's page, and what a merge does with a biography.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { saveBio, editBio, getAbout, searchBios } from "../src/bios.js";
import { createStory } from "../src/stories.js";
import { listStories, getStory } from "../src/stories.js";
import { mergePeople } from "../src/people.js";
import { undoOwnEdits, revertEdit } from "../src/admin.js";

const dev = (id, name, o = {}) => ({ id, name, is_admin: false, can_upload: false, status: "trusted", ...o });
const admin = dev("d1", "Admin", { is_admin: true, can_upload: true });
const ann = dev("d2", "Ann", { can_upload: true });
const joe = dev("d3", "Joe", { can_upload: true, status: "untrusted" });
const lurker = dev("d4", "Lurker", { status: "untrusted" });
const reader = dev("d5", "Reader");
const viewer = { id: null, viewer: true, status: "viewer", can_upload: 0, is_admin: 0 };
const post = (b) => new Request("https://x/api", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", "x-requested-with": "photos" } });

function site() {
  const db = testDb();
  for (const d of [admin, ann, joe, lurker, reader]) db.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)").run(d.id, d.name, d.status, d.can_upload ? 1 : 0, d.is_admin ? 1 : 0);
  for (const k of ["rev", "faces_n"]) db.raw.prepare("INSERT INTO settings (key, value) VALUES (?, '0') ON CONFLICT(key) DO NOTHING").run(k);
  const env = { DB: db, BUCKET: { head: async () => null } };
  const person = (name, extra = {}) => db.raw.prepare("INSERT INTO people (name) VALUES (?) RETURNING id").get(name).id;
  const photo = (n) => db.raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes) VALUES (?, ?, ?, ?, 10, 10, 5, 5, 1) RETURNING id")
    .get(`sha${n}`, `o/${n}.jpg`, `d/${n}.jpg`, `t/${String(n).padStart(20, "0")}.jpg`).id;
  const write = async (id, b, d = ann) => saveBio(env, d, id, b);
  const about = async (id, d = ann) => (await getAbout(env, d, id)).json();
  const row = (id) => db.raw.prepare("SELECT bio, bio_ver, hidden, merged_into FROM people WHERE id = ?").get(id);
  const links = (id) => db.raw.prepare("SELECT target_kind, target_id, inline, live FROM text_links WHERE src_kind = 'person' AND src_id = ? ORDER BY id").all(id);
  const found = async (q, d = ann) => (await (await searchBios(env, d, new URL(`https://x/api/bios?q=${encodeURIComponent(q)}`))).json()).people.map((p) => p.name);
  return { db, env, person, photo, write, about, row, links, found };
}

test("writing a biography: an edit on the person, the text on their page, the version moves, an empty one clears it", async () => {
  const { db, person, write, about, row } = site();
  const a = person("Grandma Rose");
  const r = await write(a, { body: "Rose was born on a farm.\n\nShe **loved** gardens." });
  assert.equal(r.changed, 1);
  assert.equal(r.moved, true);
  assert.equal(row(a).bio, "Rose was born on a farm.\n\nShe **loved** gardens.");
  const e = db.raw.prepare("SELECT entity, field, old_value, new_value, status FROM edits WHERE entity = 'person' AND entity_id = ? AND field = 'bio'").get(a);
  assert.deepEqual([e.entity, e.field, e.old_value, e.status], ["person", "bio", '""', "accepted"]);
  const page = await about(a);
  assert.equal(page.bio.body, row(a).bio);
  assert.equal(page.bio.ver, r.ver);
  assert.equal(page.bio.updated_by, "Ann");
  assert.equal(page.can_write, true);
  assert.equal((await write(a, { body: row(a).bio })).changed, 0, "saving the same text changes nothing");
  await write(a, { body: "   " });
  assert.equal(row(a).bio, null, "an empty biography is none");
  assert.equal((await about(a)).bio.body, "");
});

test("who may read and write: members read, contributors and trusted browsers write, viewers do neither", async () => {
  const { env, person, write, about } = site();
  const a = person("Rose");
  await write(a, { body: "Hello." });
  assert.equal((await about(a, reader)).bio.body, "Hello.");
  assert.equal((await about(a, reader)).can_write, true, "a trusted member may write");
  assert.equal((await about(a, lurker)).can_write, false);
  await assert.rejects(write(a, { body: "x" }, lurker), /Only contributors and trusted browsers/);
  await assert.rejects(write(a, { body: "x" }, viewer), /View only/);
  await assert.rejects(getAbout(env, viewer, a), /No such person/, "view-only visitors read nothing the admin has not marked");
  await assert.rejects(write(9999, { body: "x" }), /No such person/);
  await assert.rejects(write(a, { body: "x".repeat(100001) }), /up to 100,000/);
});

test("members see the dates as written (\"1950 –\" for someone living); a view-only visitor sees them only for someone who has died (share-visibility.test.mjs)", async () => {
  const { db, person, about } = site();
  const living = person("Liv"), gone = person("Gone");
  db.raw.prepare("UPDATE people SET born_text = '1950', born_from = 1950, born_to = 1950 WHERE id = ?").run(living);
  db.raw.prepare("UPDATE people SET born_text = '1901', born_from = 1901, born_to = 1901, died_text = '1980', died_from = 1980, died_to = 1980 WHERE id = ?").run(gone);
  assert.equal((await about(living)).person.life, "1950 –");
  assert.equal((await about(gone)).person.life, "1901 – 1980");
});

test("an untrusted uploader's biography shows, marked as waiting for the admin; the admin can revert it", async () => {
  const { db, env, person, write, about, row } = site();
  const a = person("Rose");
  await write(a, { body: "Original." }, ann);
  const r = await write(a, { body: "Joe's version." }, joe);
  assert.equal(row(a).bio, "Joe's version.");
  assert.equal((await about(a)).bio.provisional, "Joe");
  assert.equal(db.raw.prepare("SELECT status FROM edits WHERE id = ?").get(r.edits[0]).status, "provisional");
  await revertEdit(env, admin, r.edits[0]);
  assert.equal(row(a).bio, "Original.");
  assert.equal((await about(a)).bio.provisional, null);
});

test("Undo takes the biography back, in the same few minutes the save pill allows", async () => {
  const { env, person, write, row } = site();
  const a = person("Rose");
  await write(a, { body: "One." });
  const r = await write(a, { body: "Two." });
  await undoOwnEdits(post({ ids: r.edits }), env, ann);
  assert.equal(row(a).bio, "One.");
  await assert.rejects(undoOwnEdits(post({ ids: r.edits }), env, joe), /Only the browser that made a change/);
});

test("two people editing at once: the second save is refused, nothing is overwritten", async () => {
  const { person, write, row } = site();
  const a = person("Rose");
  const first = await write(a, { body: "Start." });
  await write(a, { body: "Joe added this.", ver: first.ver }, joe);
  await assert.rejects(write(a, { body: "Ann's edit.", ver: first.ver }), (e) => e.status === 409 && /changed by someone else/.test(e.message));
  assert.equal(row(a).bio, "Joe added this.");
  const ok = await write(a, { body: "Ann's edit.", ver: row(a).bio_ver });
  assert.equal(ok.changed, 1);
});

test("the text's mentions make the links, and they follow the text; links can also be added and taken off", async () => {
  const { person, photo, write, links, row } = site();
  const a = person("Rose"), b = person("Harold"), p1 = photo(1), p2 = photo(2);
  await write(a, { body: `Married [Harold](person:${b}) in [this photo](photo:${p1}).` });
  assert.deepEqual(links(a).map((l) => [l.target_kind, l.target_id, l.inline, l.live]), [["person", b, 1, 1], ["photo", p1, 1, 1]]);
  await write(a, { body: `Married [Harold](person:${b}).` });
  assert.deepEqual(links(a).map((l) => [l.target_kind, l.live]), [["person", 1], ["photo", 0]], "the photo's mention went with the text");
  await write(a, { add: [{ kind: "photo", id: p2 }] });
  assert.equal(links(a).find((l) => l.target_kind === "photo" && l.target_id === p2).inline, 0);
  await write(a, { body: "No mentions now." });
  assert.deepEqual(links(a).filter((l) => l.live).map((l) => [l.target_kind, l.target_id]), [["photo", p2]], "a link added by hand stays; mentions go");
  await write(a, { remove: [{ kind: "photo", id: p2 }] });
  assert.equal(links(a).filter((l) => l.live).length, 0);
  await assert.rejects(write(a, { add: [{ kind: "person", id: a }] }), /own person/);
  await assert.rejects(write(a, { add: [{ kind: "photo", id: 9999 }] }), /isn't there any more/);
  assert.equal(row(a).bio, "No mentions now.");
});

test("the person's page lists what the biography links to; a story it links to is shown only if this browser may read it", async () => {
  const { env, person, photo, write, about } = site();
  const a = person("Rose"), b = person("Harold"), p1 = photo(1);
  const open = (await (await createStory(post({ title: "The farm", draft: false }), env, ann)).json()).id;
  const secret = (await (await createStory(post({ title: "Secret draft" }), env, ann)).json()).id;
  await write(a, { body: "Hi.", add: [{ kind: "person", id: b }, { kind: "photo", id: p1 }, { kind: "story", id: open }, { kind: "story", id: secret }] });
  const mine = await about(a, ann);
  assert.deepEqual(mine.links.people.map((x) => x.name), ["Harold"]);
  assert.deepEqual(mine.links.photos.map((x) => x.id), [p1]);
  assert.deepEqual(mine.links.stories.map((x) => x.title).sort(), ["Secret draft", "The farm"]);
  assert.deepEqual((await about(a, joe)).links.stories.map((x) => x.title), ["The farm"], "someone else's draft isn't theirs to see");
});

test("search: people whose biography has the words, or links to a person with the name", async () => {
  const { person, write, found, db } = site();
  const a = person("Rose"), b = person("Harold"), c = person("Cat");
  await write(a, { body: `Rose kept bees in Vermont. She married [Harold](person:${b}).` });
  await write(c, { body: "Cat lived in Ohio." });
  assert.deepEqual(await found("bees"), ["Rose"]);
  assert.deepEqual(await found("VERMONT bee"), ["Rose"]);
  assert.deepEqual(await found("harold"), ["Rose"], "the names it links to count");
  assert.deepEqual(await found("ohio"), ["Cat"]);
  assert.deepEqual(await found("nothing here"), []);
  await write(a, { body: "" });
  assert.deepEqual(await found("bees"), [], "a cleared biography leaves the index");
  db.raw.prepare("UPDATE people SET hidden = 1 WHERE id = ?").run(c);
  await (await import("../src/edits.js")).refreshBioIndex({ DB: db }, [c]);
  assert.deepEqual(await found("ohio"), [], "a hidden person's biography isn't searched");
  assert.deepEqual((await (await searchBios({ DB: db }, viewer, new URL("https://x/api/bios?q=a"))).json()).people, [], "…and find nothing in search");
});

test("merging two people: the biography moves to the kept person, or is added to theirs under a heading; reverting the merge takes it back", async () => {
  const { env, db, person, write, row } = site();
  const bob = person("Bob"), robert = person("Robert"), cat = person("Cat");
  await write(bob, { body: "Bob's life." });
  const merge = async (from, into, d = admin) => { for (let i = 0; i < 5; i++) { const r = await (await mergePeople(post({ from, into }), env, d)).json(); if (!r.remaining) return r; } };
  // only the merged person has one: it becomes the kept person's
  await merge(bob, cat);
  assert.equal(row(cat).bio, "Bob's life.");
  // both have one: appended under a heading
  await write(robert, { body: "Robert's life." });
  await merge(robert, cat);
  assert.equal(row(cat).bio, "Bob's life.\n\n## From Robert\n\nRobert's life.");
  // reverting the second merge restores the kept person's own text, and gives Robert his back
  const merged = db.raw.prepare("SELECT id FROM edits WHERE entity = 'person' AND entity_id = ? AND field = 'merged'").get(robert).id;
  await revertEdit(env, admin, merged);
  assert.equal(row(cat).bio, "Bob's life.");
  assert.equal(row(robert).bio, "Robert's life.");
  assert.equal(row(robert).merged_into, null);
});

test("after a merge, stories that linked to the merged person are found under the kept person", async () => {
  const { env, person, write } = site();
  const bob = person("Bob"), robert = person("Robert");
  const s = (await (await createStory(post({ title: "Fishing", draft: false, add: [{ kind: "person", id: bob }] }), env, ann)).json()).id;
  const list = async (pid) => (await (await listStories(env, ann, new URL(`https://x/api/stories?person=${pid}`))).json()).stories.map((x) => x.title);
  assert.deepEqual(await list(bob), ["Fishing"]);
  for (let i = 0; i < 5; i++) { const r = await (await mergePeople(post({ from: bob, into: robert }), env, admin)).json(); if (!r.remaining) break; }
  assert.deepEqual(await list(robert), ["Fishing"]);
  const page = await (await getStory(env, ann, s)).json();
  assert.deepEqual(page.links.people.map((x) => x.name), ["Robert"], "the story shows the person it now means");
  void write;
});

test("the POST route reads its body", async () => {
  const { env, person, row } = site();
  const a = person("Rose");
  const r = await (await editBio(post({ body: "Via the route." }), env, ann, a)).json();
  assert.equal(r.changed, 1);
  assert.equal(row(a).bio, "Via the route.");
});

test("the biography editor builds its people box once and updates it in place, like the story editor", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("../public/js/bio-page.js", import.meta.url), "utf8");
  assert.equal((page.match(/chipInput\(/g) || []).length, 1, "one chipInput, built once");
  const draw = page.slice(page.indexOf("function drawLinks()"), page.indexOf("const filesBox = h(\"div.field\")"));
  assert.ok(!/chipInput\(/.test(draw) && /peopleBox\.refresh\(\)/.test(draw) && /typeof peopleBox\.refresh === "function"/.test(draw));
  assert.ok(/body: \{ body, ver \}/.test(page) && /latest: async/.test(page), "it sends the version it loaded and handles a refusal (text-editor.js)");
});

test("the Edit log names the biography a link belongs to, not a story", async () => {
  const { env, person, photo, write } = site();
  const { listEdits } = await import("../src/admin.js");
  const a = person("Rose"), p1 = photo(1);
  await write(a, { add: [{ kind: "photo", id: p1 }] });
  const log = await (await listEdits(env, admin, new URL("https://x/api/admin/edits"))).json();
  const e = log.find((x) => x.entity === "text_link");
  assert.equal(e.bio_person, "Rose");
  assert.equal(e.story_title, null);
  assert.equal(e.photo_id, p1);
  assert.ok(e.thumb_key);
});
