// Family suggestions (issue #20): who is offered as "related to …?", the photos-together list the Worker keeps, and
// "Not related" answers: stored per site, in the edit log, revertible, and never asked again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDb } from "./d1.mjs";
import { setLink, getFamily, getTogether, dismissSuggestion } from "../src/family.js";
import { revertEdit, deviceAction, listEdits } from "../src/admin.js";
import { applyPhotoEdits } from "../src/edits.js";
import { indexLinks } from "../public/js/lib/family.js";
import { suggestions, reasons, surnames, guessFromGap } from "../public/js/lib/suggest.js";

const admin = { id: "d1", name: "Admin", is_admin: true, can_upload: true, status: "trusted" };
const helper = { id: "d2", name: "Helper", is_admin: false, can_upload: false, status: "trusted" };
const req = (b) => new Request("https://x/api", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", "x-requested-with": "photos" } });

function site(names) {
  const db = testDb();
  db.raw.prepare("INSERT INTO devices (id, name, is_admin, can_upload) VALUES ('d1', 'Admin', 1, 1), ('d2', 'Helper', 0, 0)").run();
  db.raw.prepare("INSERT INTO settings (key, value) VALUES ('rev', '0') ON CONFLICT(key) DO NOTHING").run();
  const id = {};
  for (const n of names) id[n.split(" ")[0]] = db.raw.prepare("INSERT INTO people (name) VALUES (?) RETURNING id").get(n).id;
  const env = { DB: db };
  let sha = 0;
  /** A photo with these people tagged; returns its id. */
  const photo = (who, { deleted = false } = {}) => {
    const p = db.raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_at, uploaded_by, updated_at, deleted_at) VALUES (?, 'o', 'd', 't', 1, 1, 1, 1, 1, datetime('now'), 'd1', datetime('now'), ?) RETURNING id")
      .get(`s${sha++}`, deleted ? "2026-01-01" : null).id;
    who.forEach((x, i) => db.raw.prepare("INSERT INTO photo_people (photo_id, person_id, pos) VALUES (?, ?, ?)").run(p, x, i));
    return p;
  };
  const json = async (r) => (await r).json();
  const family = async () => json(getFamily(null, env, { is_admin: 1 }));
  const together = async () => json(getTogether(null, env, { is_admin: 1 }));
  const link = (b, device = helper) => json(setLink(req(b), env, device));
  const dismiss = (b, device = helper) => json(dismissSuggestion(req(b), env, device));
  return { db, env, id, photo, family, together, link, dismiss };
}

// ---------- the scorer (pure) ----------
const P = (id, name, aliases = "") => ({ id, name, aliases });

test("surnames: last word of each name with two words or more, other names included", () => {
  assert.deepEqual([...surnames(P(1, "Clara Example", "Clara Jones, Clara"))].sort(), ["example", "jones"]);
  assert.deepEqual([...surnames(P(2, "Ann"))], [], "a first name alone is no surname");
  assert.deepEqual([...surnames(P(3, "Big John Palmer (Sr.)"))], ["palmer"]);
});

test("birth years say how, not whether", () => {
  assert.equal(guessFromGap(null), null);
  assert.equal(guessFromGap(3), "partner");
  assert.equal(guessFromGap(-12), "partner");
  assert.equal(guessFromGap(25), "child");
  assert.equal(guessFromGap(-30), "parent");
  assert.equal(guessFromGap(14), null);
  assert.equal(guessFromGap(70), null);
});

test("only people in no tree are suggested, to someone they aren't linked to, and dismissed pairs never come back", () => {
  const people = [P(1, "Ann Palmer"), P(2, "Bob Palmer"), P(3, "Clara Example"), P(4, "Dan Smith"), P(5, "Rex"), P(6, "Eve Palmer"), P(7, "Fay Other")];
  const links = [[1, "parent", 1, 2], [2, "friend", 7, 1]];
  const info = new Map([[5, { inTree: false }], [1, { born: "1950" }], [3, { born: "1976" }]]);
  const ix = indexLinks(links);
  const together = [[1, 3, 14], [3, 4, 2], [1, 5, 30], [4, 7, 1], [1, 2, 9], [1, 7, 6]];
  const all = suggestions({ people, info, ix, together });
  const pairs = all.map((s) => [s.id, s.other]);
  // Clara (in no tree) with Ann: 14 photos, born 26 years later: a child, most likely.
  assert.deepEqual(all[0], { id: 3, other: 1, score: all[0].score, together: 14, surname: false, gap: 26, guess: "child" });
  assert.deepEqual(reasons(all[0]), ["14 photos together", "born 26 years later"]);
  // Rex is not in the tree (a pet): never a candidate, never the other person.
  assert.ok(!pairs.some((p) => p.includes(5)));
  // Ann and Bob are linked already; Fay is Ann's friend, so placed: no suggestion for Fay.
  assert.ok(!pairs.some(([a, b]) => (a === 1 && b === 2) || (a === 7 && b === 1) || (a === 1 && b === 7)));
  assert.ok(!pairs.some(([a]) => a === 7));
  // Eve has no photos with anyone but shares the Palmer surname: suggested with a Palmer.
  const eve = all.find((s) => s.id === 6);
  assert.ok(eve && [1, 2].includes(eve.other) && eve.surname && eve.together === 0);
  // Dan: 2 photos with Clara (both in no tree): one question, shown once.
  assert.equal(all.filter((s) => (s.id === 3 && s.other === 4) || (s.id === 4 && s.other === 3)).length, 1);
  // "Not related" (either order) and it's gone; Clara gets her next best match instead.
  const after = suggestions({ people, info, ix, together, dismissed: [[1, 3]] });
  assert.ok(!after.some((s) => (s.id === 3 && s.other === 1) || (s.id === 1 && s.other === 3)));
  assert.deepEqual(after.find((s) => s.id === 3)?.other, 4);
  const reversed = suggestions({ people, info, ix, together, dismissed: [[3, 1]] });
  assert.ok(!reversed.some((s) => s.id === 3 && s.other === 1));
});

test("someone with a friend link is placed: no more questions about them; a huge age gap drops a pair", () => {
  const people = [P(1, "Ann Palmer"), P(2, "Bob Palmer"), P(3, "Fay Neighbour"), P(4, "Old Jones"), P(5, "Cat Jones")];
  const ix = indexLinks([[1, "partner", 1, 2], [2, "friend", 3, 1]]); // Fay is Ann's friend (the answer "Friend")
  const info = new Map([[5, { born: "1990" }], [4, { born: "1880" }]]);
  const together = [[1, 3, 20], [2, 3, 12], [3, 5, 4], [4, 5, 3]];
  const all = suggestions({ people, info, ix, together });
  assert.ok(!all.some((s) => s.id === 3), "Fay isn't asked about Ann, Bob or anyone else");
  // Cat (no links) can still be asked about Fay; not about Old Jones, born 110 years before her.
  const cat = all.find((s) => s.id === 5);
  assert.equal(cat?.other, 3);
  assert.ok(!all.some((s) => (s.id === 5 && s.other === 4) || (s.id === 4 && s.other === 5)));
});

// ---------- the Worker ----------
const db0 = (env) => env.DB.raw;
test("together: pairs seen in two or more photos, not deleted ones or crowds, only where someone is in no tree", async () => {
  const { id, photo, together, link } = site(["Ann Palmer", "Bob Palmer", "Cat Jones", "Dan Smith", "Eve X", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9"]);
  await link({ kind: "parent", a: id.Ann, b: id.Bob });
  photo([id.Ann, id.Cat]); photo([id.Ann, id.Cat]); photo([id.Ann, id.Cat], { deleted: true });
  photo([id.Ann, id.Bob]); photo([id.Ann, id.Bob]); // both in a tree: not listed
  photo([id.Dan, id.Eve]); // once only
  // A crowd of 11 tagged, twice: says nothing about any pair.
  const crowd = [id.Dan, id.Eve, id.F1, id.F2, id.F3, id.F4, id.F5, id.F6, id.F7, id.F8, id.F9];
  photo(crowd); photo(crowd);
  assert.deepEqual(await together(), [[Math.min(id.Ann, id.Cat), Math.max(id.Ann, id.Cat), 2]]);
});

test("a list worked out before people were tagged together doesn't hide their suggestion (dog site: Barley and Marzen)", async () => {
  // Barley: a partner and children, in a tree; Marzen: no links. Four photos of the two of them with two of the pups.
  const { env, id, photo, together, link, family } = site(["Barley", "Maple", "Pup1", "Pup2", "Pup3", "Marzen"]);
  await link({ kind: "partner", a: id.Barley, b: id.Maple });
  for (const c of [id.Pup1, id.Pup2, id.Pup3]) await link({ kind: "parent", a: id.Barley, b: c });
  db0(env).prepare("UPDATE people SET born_text = '1988' WHERE id = ?").run(id.Barley);
  const shots = [photo([id.Pup1, id.Pup2]), photo([id.Pup1, id.Pup2]), photo([id.Pup1, id.Pup3]), photo([id.Pup2, id.Pup3])];
  photo([id.Marzen]); // a photo of Marzen alone
  // The Map is opened before anyone tags them together: the list is empty, and kept.
  assert.deepEqual(await together(), []);
  // Then Barley and Marzen are tagged in the four photos (as the editing pane does).
  await applyPhotoEdits(env, helper, shots, { people: { add: [id.Barley, id.Marzen] } });
  const t = await together();
  assert.deepEqual(t, [[id.Barley, id.Marzen, 4]], "tagging clears the kept list");
  const f = await family();
  const people = ["Barley", "Maple", "Pup1", "Pup2", "Pup3", "Marzen"].map((n) => ({ id: id[n], name: n, aliases: "" }));
  const info = new Map(f.people.map(([pid, born, died, sex, inTree]) => [pid, { born, inTree: inTree !== 0 }]));
  const all = suggestions({ people, info, ix: indexLinks(f.links), together: t, dismissed: f.dismissed });
  const marzen = all.find((s) => s.id === id.Marzen);
  assert.ok(marzen, "Marzen gets a suggestion");
  assert.equal(marzen.other, id.Barley, "with Barley, who is in a tree (anyone in the tree counts, not only unlinked people)");
  assert.equal(marzen.together, 4);
  // Linking someone also clears it (the list only keeps pairs where one of the two is in no tree).
  await together();
  await link({ kind: "friend", a: id.Marzen, b: id.Maple });
  assert.equal(db0(env).prepare("SELECT COUNT(*) AS n FROM cached WHERE key = 'together'").get().n, 0);
});

test("Not related: stored per site, in /api/family, in the edit log, undoable, revertible, and checked", async () => {
  const { db, env, id, family, dismiss } = site(["Ann Palmer", "Bob Palmer", "Cat Jones"]);
  let r = await dismiss({ a: id.Cat, b: id.Ann });
  assert.equal(r.changed, true);
  const pair = [Math.min(id.Ann, id.Cat), Math.max(id.Ann, id.Cat)];
  assert.deepEqual((await family()).dismissed, [pair]);
  r = await dismiss({ a: id.Ann, b: id.Cat }); // the same pair, the other way round: nothing new
  assert.equal(r.changed, false);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM family_dismissals").get().n, 1);
  // The Edit log names both people.
  const log = await (await listEdits(env, admin, new URL("https://x/api/admin/edits"))).json();
  const e = log.find((x) => x.entity === "dismissal");
  assert.deepEqual([e.rel_a, e.rel_b].sort(), ["Ann Palmer", "Cat Jones"]);
  assert.equal(e.new_value, "true");
  // The toast's Undo takes it back (a new edit); answering again works.
  await dismiss({ a: id.Ann, b: id.Cat, undo: true });
  assert.deepEqual((await family()).dismissed, []);
  await dismiss({ a: id.Ann, b: id.Cat });
  assert.deepEqual((await family()).dismissed, [pair]);
  // The admin reverts the latest answer: the pair is offered again.
  const last = db.raw.prepare("SELECT id FROM edits WHERE entity = 'dismissal' ORDER BY id DESC").get();
  await revertEdit(env, admin, last.id);
  assert.deepEqual((await family()).dismissed, []);
  // Reverting everything a browser did brings back what it dismissed.
  await dismiss({ a: id.Bob, b: id.Cat });
  assert.equal((await family()).dismissed.length, 1);
  await deviceAction(req({ action: "revert" }), env, admin, "d2");
  assert.deepEqual((await family()).dismissed, []);
  // Checks: two different, existing, visible people.
  await assert.rejects(dismiss({ a: id.Ann, b: id.Ann }), /different people/);
  await assert.rejects(dismiss({ a: id.Ann, b: 9999 }), /No such person/);
  db.raw.prepare("UPDATE people SET hidden = 1 WHERE id = ?").run(id.Bob);
  await assert.rejects(dismiss({ a: id.Ann, b: id.Bob }), /No such person/);
});

test("suggestions are for editors only: the routes need the password, and the page hides them from viewers", () => {
  const routes = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  for (const path of ["together", "dismiss"]) {
    const line = routes.split("\n").find((l) => l.includes(`family\\/${path}$`));
    assert.ok(line, path);
    assert.ok(!/VIEW\]/.test(line), `${path} is not open to view-only visitors`);
  }
  const page = readFileSync(new URL("../public/js/family-page.js", import.meta.url), "utf8");
  assert.match(page, /const canEdit = !state\.me\.viewer/);
  assert.match(page, /sugg = canEdit \?/);
});

test("someone in a group of friends or neighbours is asked only about the others in their group", () => {
  const people = [
    { id: 1, name: "Ann Palmer" }, { id: 2, name: "Bob Palmer" },
    { id: 3, name: "Dan Smith" }, { id: 4, name: "Eve Smith" }, { id: 5, name: "Fay Palmer" }, { id: 6, name: "Gus Smith" },
  ];
  const ix = indexLinks([[1, "partner", 1, 2]]);
  // Dan and Eve are both in group 9 (the Smiths, neighbours); Gus is in no group and has no link; Fay neither.
  const circles = new Map([[3, [9]], [4, [9]]]);
  const together = [[3, 1, 6], [3, 4, 3], [6, 3, 2]];
  const got = suggestions({ people, ix, together, circles }).map((s) => [s.id, s.other].sort((a, b) => a - b).join(":"));
  assert.ok(!got.includes("1:3"), "Dan isn't asked about Ann, however many photos they share");
  assert.ok(got.includes("3:4"), "Dan and Eve are asked about each other (same surname, photos together)");
  assert.ok(got.some((k) => k === "3:6" || k === "4:6"), "Gus (in no group) may still be asked about a Smith");
  assert.ok(got.includes("1:5") || got.includes("2:5"), "Fay is still asked about the Palmers");
  // A friend link still places someone completely, group or not (55cdc68).
  const ix2 = indexLinks([[1, "partner", 1, 2], [2, "friend", 3, 1]]);
  assert.deepEqual(suggestions({ people, ix: ix2, together, circles }).filter((s) => s.id === 3), []);
});
