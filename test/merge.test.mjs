// Merging people (issue #90): a trusted uploader may merge, nothing is lost, and the admin can take the whole merge back,
// either by reverting its one "merged" row in the Edit log or with "Revert all" on the browser that did it.
// Who may call the route at all is pinned in roles.test.mjs; this file is about what a merge does to the data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { mergePeople } from "../src/people.js";
import { setLink, getFamily } from "../src/family.js";
import { revertEdit, deviceAction, listOwnEdits, undoOwnEdits } from "../src/admin.js";
import { applyPhotoEdits } from "../src/edits.js";

const admin = { id: "adm", name: "Admin", is_admin: 1, can_upload: 1, status: "trusted" };
const contrib = { id: "tu1", name: "Tess", is_admin: 0, can_upload: 1, status: "trusted" };
const untrusted = { id: "uu1", name: "Uma", is_admin: 0, can_upload: 1, status: "untrusted" };
const member = { id: "tm1", name: "Mo", is_admin: 0, can_upload: 0, status: "trusted" };
const req = (b) => new Request("https://x/api", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", "x-requested-with": "photos" } });
const H = (c) => c.repeat(64);

/** A site where Bob (2) is on photos 1 and 2, named on a face, followed, in a saved group, linked to Cat, and has a birth year. */
async function site() {
  const db = testDb();
  const raw = db.raw;
  for (const d of [admin, contrib, untrusted, member]) raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)").run(d.id, d.name, d.status, d.can_upload, d.is_admin);
  raw.prepare("INSERT INTO settings (key, value) VALUES ('rev', '0') ON CONFLICT(key) DO NOTHING").run();
  raw.prepare("INSERT INTO settings (key, value) VALUES ('faces_n', '0') ON CONFLICT(key) DO NOTHING").run();
  for (const n of [1, 2, 3]) raw.prepare(`INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_by)
    VALUES (?, ?, ?, ?, 10, 10, 1, 1, 1, 'adm')`).run(H(String(n)), `o/${n}.jpg`, `d/${n}.jpg`, `t/${n}.jpg`);
  const id = {};
  for (const n of ["Ann", "Bob", "Cat"]) id[n] = raw.prepare("INSERT INTO people (name) VALUES (?) RETURNING id").get(n).id;
  raw.prepare("UPDATE people SET born_text = '1931', born_from = 1931, born_to = 1931, aliases = 'Robert' WHERE id = ?").run(id.Bob);
  const env = { DB: db, BUCKET: { head: async () => ({}), put: async () => {}, get: async () => null, delete: async () => {} } };
  // Tags, as ordinary edits by someone else: Ann on photo 1; Bob on 1 and 2; Cat on 3.
  await applyPhotoEdits(env, admin, [1], { people: { add: [id.Ann, id.Bob] } }, { rateLimit: false, alerts: false });
  await applyPhotoEdits(env, admin, [2], { people: { add: [id.Bob] } }, { rateLimit: false, alerts: false });
  await applyPhotoEdits(env, admin, [3], { people: { add: [id.Cat] } }, { rateLimit: false, alerts: false });
  const face = raw.prepare("INSERT INTO faces (photo_id, person_id, x, y, w, h, status) VALUES (2, ?, 0, 0, 1, 1, 'named') RETURNING id").get(id.Bob).id;
  const other = raw.prepare("INSERT INTO faces (photo_id, x, y, w, h) VALUES (3, 0, 0, 1, 1) RETURNING id").get().id;
  raw.prepare("INSERT INTO face_not (face_id, person_id) VALUES (?, ?)").run(other, id.Bob);
  raw.prepare("INSERT INTO photo_points (photo_id, person_id, x, y) VALUES (2, ?, 0.5, 0.5)").run(id.Bob);
  const group = raw.prepare("INSERT INTO person_groups (name) VALUES ('Cousins') RETURNING id").get().id;
  raw.prepare("INSERT INTO person_group_members (group_id, person_id) VALUES (?, ?)").run(group, id.Bob);
  raw.prepare("INSERT INTO device_syncs (id) VALUES ('g1')").run();
  raw.prepare("INSERT INTO alert_follows (sync_id, kind, ref) VALUES ('g1', 'person', ?)").run(String(id.Bob));
  raw.prepare("INSERT INTO alert_prefs (sync_id, me_person_id) VALUES ('g1', ?)").run(id.Bob);
  await setLink(req({ kind: "parent", a: id.Bob, b: id.Cat }), env, admin);
  return { db, raw, env, id, face, other, group };
}

/** Merge the way the page does: call again while `remaining` > 0. */
async function merge(env, device, from, into) {
  for (let i = 0; i < 20; i++) {
    const r = await (await mergePeople(req({ from, into }), env, device)).json();
    if (!r.remaining) return r;
  }
  throw new Error("merge never finished");
}

const tagged = (raw, person) => raw.prepare("SELECT photo_id FROM photo_people WHERE person_id = ? ORDER BY photo_id").all(person).map((r) => r.photo_id);
const person = (raw, pid) => raw.prepare("SELECT * FROM people WHERE id = ?").get(pid);
const parents = async (env, child) => JSON.parse(await (await getFamily(null, env, { is_admin: 1 })).text()).links.filter(([, k, , b]) => k === "parent" && b === child).map((l) => l[2]);

/** Everything about Bob is back where it was, and Ann has nothing of his left. */
async function assertUnmerged(s) {
  const { raw, env, id, face, other, group } = s;
  const bob = person(raw, id.Bob), ann = person(raw, id.Ann);
  assert.equal(bob.hidden, 0, "Bob is visible again");
  assert.equal(bob.merged_into, null);
  assert.deepEqual(tagged(raw, id.Bob), [1, 2], "Bob is back on his photos");
  assert.deepEqual(tagged(raw, id.Ann), [1], "Ann keeps only her own photo");
  assert.equal(raw.prepare("SELECT person_id FROM faces WHERE id = ?").get(face).person_id, id.Bob, "the face is Bob's again");
  assert.ok(raw.prepare("SELECT 1 FROM face_not WHERE face_id = ? AND person_id = ?").get(other, id.Bob), "\"not Bob\" is back");
  assert.equal(raw.prepare("SELECT 1 AS x FROM face_not WHERE face_id = ? AND person_id = ?").get(other, id.Ann), undefined, "and not copied to Ann");
  assert.equal(raw.prepare("SELECT person_id FROM photo_points WHERE photo_id = 2").get().person_id, id.Bob);
  assert.deepEqual(raw.prepare("SELECT person_id FROM person_group_members WHERE group_id = ?").all(group).map((r) => r.person_id), [id.Bob]);
  assert.equal(raw.prepare("SELECT ref FROM alert_follows").get().ref, String(id.Bob), "the follow is on Bob again");
  assert.equal(raw.prepare("SELECT me_person_id FROM alert_prefs").get().me_person_id, id.Bob);
  assert.equal(ann.born_text, null, "the birth year copied to Ann is gone");
  assert.equal(ann.aliases || "", "", "Ann's aliases are as they were");
  assert.deepEqual(await parents(env, id.Cat), [id.Bob], "Cat's parent is Bob again");
}

test("a trusted uploader merges: everything moves to the kept person, nothing is deleted, and it is one row in the Edit log", async () => {
  const s = await site();
  const { raw, env, id, face, other, group } = s;
  await merge(env, contrib, id.Bob, id.Ann);
  const bob = person(raw, id.Bob), ann = person(raw, id.Ann);
  assert.equal(bob.hidden, 1);
  assert.equal(bob.merged_into, id.Ann);
  assert.deepEqual(tagged(raw, id.Ann), [1, 2]);
  assert.deepEqual(tagged(raw, id.Bob), []);
  assert.equal(raw.prepare("SELECT person_id FROM faces WHERE id = ?").get(face).person_id, id.Ann);
  assert.ok(raw.prepare("SELECT 1 FROM face_not WHERE face_id = ? AND person_id = ?").get(other, id.Ann));
  assert.equal(raw.prepare("SELECT person_id FROM photo_points WHERE photo_id = 2").get().person_id, id.Ann);
  assert.deepEqual(raw.prepare("SELECT person_id FROM person_group_members WHERE group_id = ?").all(group).map((r) => r.person_id), [id.Ann]);
  assert.equal(raw.prepare("SELECT ref FROM alert_follows").get().ref, String(id.Ann), "whoever followed Bob now follows Ann");
  assert.equal(raw.prepare("SELECT me_person_id FROM alert_prefs").get().me_person_id, id.Ann);
  assert.equal(ann.born_text, "1931");
  assert.equal(ann.aliases, "Bob, Robert");
  assert.deepEqual(await parents(env, id.Cat), [id.Ann]);
  // Nothing is deleted: Bob's row is still there, and every change is an edit by the browser that merged.
  assert.ok(bob);
  const merged = raw.prepare("SELECT * FROM edits WHERE entity = 'person' AND field = 'merged'").all();
  assert.equal(merged.length, 1);
  assert.equal(merged[0].entity_id, id.Bob);
  assert.equal(merged[0].device_id, contrib.id);
  assert.equal(merged[0].status, "accepted");
  const rec = JSON.parse(merged[0].new_value);
  assert.equal(rec.into, id.Ann);
  assert.equal(rec.edits.length, raw.prepare("SELECT COUNT(*) AS n FROM edits WHERE device_id = ? AND id < ?").get(contrib.id, merged[0].id).n, "it lists every edit the merge made");
});

test("reverting the one merged row in the Edit log takes the whole merge back", async () => {
  const s = await site();
  await merge(s.env, contrib, s.id.Bob, s.id.Ann);
  const row = s.raw.prepare("SELECT id FROM edits WHERE field = 'merged'").get();
  await revertEdit(s.env, admin, row.id);
  await assertUnmerged(s);
  assert.equal(s.raw.prepare("SELECT COUNT(*) AS n FROM edits WHERE device_id = ? AND status != 'reverted'").get(contrib.id).n, 0, "all of the merge's edits are reverted");
});

test("Revert all on the browser that merged also takes the merge back", async () => {
  const s = await site();
  await merge(s.env, contrib, s.id.Bob, s.id.Ann);
  for (let i = 0; i < 20; i++) {
    const r = await (await deviceAction(req({ action: "revert" }), s.env, admin, contrib.id)).json();
    if (!r.remaining) break;
  }
  await assertUnmerged(s);
});

test("after a revert, what was added to the kept person since the merge stays with them", async () => {
  const s = await site();
  const { raw, env, id } = s;
  await merge(env, contrib, id.Bob, id.Ann);
  const later = raw.prepare("INSERT INTO faces (photo_id, person_id, x, y, w, h, status) VALUES (3, ?, 0, 0, 1, 1, 'named') RETURNING id").get(id.Ann).id;
  await revertEdit(env, admin, raw.prepare("SELECT id FROM edits WHERE field = 'merged'").get().id);
  assert.equal(raw.prepare("SELECT person_id FROM faces WHERE id = ?").get(later).person_id, id.Ann);
});

test("merge is refused for an untrusted uploader and a member, and changes nothing; a merged person can't be merged again", async () => {
  const s = await site();
  for (const d of [untrusted, member]) {
    await assert.rejects(mergePeople(req({ from: s.id.Bob, into: s.id.Ann }), s.env, d), (e) => e.status === 403, d.name);
    assert.equal(person(s.raw, s.id.Bob).hidden, 0);
    assert.deepEqual(tagged(s.raw, s.id.Bob), [1, 2]);
  }
  await merge(s.env, admin, s.id.Bob, s.id.Ann);
  await assert.rejects(mergePeople(req({ from: s.id.Bob, into: s.id.Cat }), s.env, admin), (e) => e.status === 409);
  await assert.rejects(mergePeople(req({ from: s.id.Cat, into: s.id.Bob }), s.env, admin), (e) => e.status === 409);
});

test("My edits lists only this browser's own edits, and marks which the pill's Undo could still take back", async () => {
  const s = await site();
  await applyPhotoEdits(s.env, contrib, [3], { caption: { value: "Beach" } }, { rateLimit: false });
  await merge(s.env, contrib, s.id.Bob, s.id.Ann);
  const r = await (await listOwnEdits(s.env, contrib)).json();
  assert.ok(r.edits.length > 1);
  assert.ok(r.edits.every((e) => e.id && s.raw.prepare("SELECT device_id FROM edits WHERE id = ?").get(e.id).device_id === contrib.id), "only its own");
  const caption = r.edits.find((e) => e.field === "caption");
  assert.equal(caption.undo, 1, "a caption from just now can be undone");
  assert.equal(r.edits.find((e) => e.field === "merged").undo, 0, "a merge is the admin's to revert");
  const moved = r.edits.filter((e) => e.field === "people");
  assert.ok(moved.length && moved.every((e) => e.undo === 0), "the merge's own tag moves can't be undone one by one");
  await assert.rejects(undoOwnEdits(req({ ids: [moved[0].id] }), s.env, contrib), (e) => e.status === 409 && /merging/.test(e.message));
  assert.equal(r.minutes, 10);
  await assert.rejects(listOwnEdits(s.env, { viewer: true, id: null }), (e) => e.status === 403);
  // once changed again by someone else, it can no longer be undone here
  await applyPhotoEdits(s.env, admin, [3], { caption: { value: "Lake" } }, { rateLimit: false });
  const again = await (await listOwnEdits(s.env, contrib)).json();
  assert.equal(again.edits.find((e) => e.field === "caption").undo, 0);
});
