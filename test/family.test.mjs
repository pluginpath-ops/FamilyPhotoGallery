// Family tree: links and their rules, revert, GEDCOM import and its undo, merging people, and the tree helpers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { setLink, getFamily, importPeople, importLinks, undoImport, listImports } from "../src/family.js";
import { editPerson, mergePeople, deletePerson } from "../src/people.js";
import { revertEdit, deviceAction } from "../src/admin.js";
import { indexLinks, generations, siblingsOf, trees, descendantsOf, parentLinkProblem } from "../public/js/lib/family.js";

const admin = { id: "d1", name: "Admin", is_admin: true, can_upload: true, status: "trusted" };
const helper = { id: "d2", name: "Helper", is_admin: false, can_upload: false, status: "trusted" };
const req = (b) => new Request("https://x/api", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", "x-requested-with": "photos" } });

function site(names = ["Ann", "Bob", "Cat", "Dan", "Eve", "Fay"]) {
  const db = testDb();
  db.raw.prepare("INSERT INTO devices (id, name, is_admin, can_upload) VALUES ('d1', 'Admin', 1, 1), ('d2', 'Helper', 0, 0)").run();
  db.raw.prepare("INSERT INTO settings (key, value) VALUES ('rev', '0') ON CONFLICT(key) DO NOTHING").run();
  const id = {};
  for (const n of names) id[n] = db.raw.prepare("INSERT INTO people (name) VALUES (?) RETURNING id").get(n).id;
  const env = { DB: db };
  const family = async () => JSON.parse(await (await getFamily(null, env, { is_admin: 1 })).text());
  const link = (b, device = helper) => setLink(req(b), env, device).then((r) => r.json());
  return { db, env, id, family, link };
}
const links = (f) => f.links.map(([, kind, a, b, subtype, label]) => [kind, a, b, subtype, label]);

test("links are added, changed and removed, pairs stored once, and the tree is served", async () => {
  const { id, family, link } = site();
  await link({ kind: "parent", a: id.Ann, b: id.Cat });
  await link({ kind: "partner", a: id.Bob, b: id.Ann, subtype: "married", start: "June 1952" });
  await link({ kind: "friend", a: id.Fay, b: id.Ann, label: "  neighbor  " });
  let f = await family();
  assert.deepEqual(links(f), [["parent", id.Ann, id.Cat, "birth", null], ["partner", id.Ann, id.Bob, "married", null], ["friend", id.Ann, id.Fay, null, "neighbor"]]);
  assert.equal(f.links[1][6], "June 1952");
  await link({ kind: "partner", a: id.Ann, b: id.Bob, subtype: "former" });
  await link({ kind: "friend", a: id.Ann, b: id.Fay, remove: true });
  f = await family();
  assert.deepEqual(links(f), [["parent", id.Ann, id.Cat, "birth", null], ["partner", id.Ann, id.Bob, "former", null]]);
  const again = await link({ kind: "partner", a: id.Ann, b: id.Bob, subtype: "former" });
  assert.equal(again.changed, false);
});

test("a child has at most two parents, and nobody becomes their own ancestor", async () => {
  const { id, link } = site();
  await link({ kind: "parent", a: id.Ann, b: id.Cat });
  await link({ kind: "parent", a: id.Bob, b: id.Cat });
  await assert.rejects(link({ kind: "parent", a: id.Dan, b: id.Cat }), /two parents/);
  await link({ kind: "parent", a: id.Cat, b: id.Eve });
  await assert.rejects(link({ kind: "parent", a: id.Eve, b: id.Ann }), /own ancestor/);
  await assert.rejects(link({ kind: "parent", a: id.Ann, b: id.Ann }), /different people/);
  // Removing a parent makes room for another.
  await link({ kind: "parent", a: id.Bob, b: id.Cat, remove: true });
  await link({ kind: "parent", a: id.Dan, b: id.Cat });
});

test("the family editor's set is saved all or none, as one batch, and undone together", async () => {
  const { db, env, id, family, link } = site();
  await link({ kind: "parent", a: id.Ann, b: id.Cat });
  await link({ kind: "parent", a: id.Bob, b: id.Cat });
  // Swap one parent for another in the same set: the removal counts first.
  const r = await link({ links: [
    { kind: "parent", a: id.Dan, b: id.Cat, subtype: "adopted" },
    { kind: "parent", a: id.Bob, b: id.Cat, remove: true },
    { kind: "partner", a: id.Ann, b: id.Dan, subtype: "married" },
    { kind: "partner", a: id.Dan, b: id.Ann, subtype: "partner" }, // the last word on a pair wins
  ] });
  assert.equal(r.changed, 3);
  assert.match(r.batch, /^fam-/);
  assert.deepEqual(links(await family()).sort(), [["parent", id.Ann, id.Cat, "birth", null], ["parent", id.Dan, id.Cat, "adopted", null], ["partner", id.Ann, id.Dan, "partner", null]].sort());
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM edits WHERE batch = ?").get(r.batch).n, 3);
  // One bad link (a third parent) and nothing in the set is saved, with who it was about.
  const before = db.raw.prepare("SELECT COUNT(*) AS n FROM edits").get().n;
  await assert.rejects(link({ links: [{ kind: "friend", a: id.Eve, b: id.Fay }, { kind: "parent", a: id.Eve, b: id.Cat }] }), /Eve and Cat: .*two parents/);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM edits").get().n, before);
  assert.equal((await family()).links.length, 3);
  await assert.rejects(link({ links: Array.from({ length: 51 }, () => ({ kind: "friend", a: id.Eve, b: id.Fay })) }), /At most 50/);
  // The admin undoes the whole save at once; it isn't listed as an import.
  const undone = await (await undoImport(req({ batch: r.batch }), env, admin)).json();
  assert.equal(undone.remaining, 0);
  assert.deepEqual(links(await family()).sort(), [["parent", id.Ann, id.Cat, "birth", null], ["parent", id.Bob, id.Cat, "birth", null]].sort());
  assert.equal((await (await listImports(env, admin)).json()).length, 0);
});

test("link edits are in the log and revert like any other edit, one at a time or a whole browser", async () => {
  const { db, env, id, family, link } = site();
  await link({ kind: "partner", a: id.Ann, b: id.Bob });
  await link({ kind: "partner", a: id.Ann, b: id.Bob, subtype: "former" });
  const edits = db.raw.prepare("SELECT id, field FROM edits WHERE entity = 'relation' ORDER BY id").all();
  assert.equal(edits.length, 2);
  await revertEdit(env, admin, edits[1].id);
  assert.equal((await family()).links[0][4], "married");
  await revertEdit(env, admin, edits[0].id);
  assert.equal((await family()).links.length, 0, "back to no link");
  await link({ kind: "parent", a: id.Ann, b: id.Cat });
  await deviceAction(req({ action: "revert" }), env, admin, "d2");
  assert.equal((await family()).links.length, 0);
});

test("birth and death dates, sex and 'not in the tree' are person edits, and revert", async () => {
  const { db, env, id, family } = site();
  await editPerson(req({ born: "about 1890", died: "before 1950", sex: "female", in_tree: true }), env, helper, id.Ann);
  await editPerson(req({ in_tree: false }), env, helper, id.Fay);
  const ann = db.raw.prepare("SELECT * FROM people WHERE id = ?").get(id.Ann);
  assert.deepEqual([ann.born_text, ann.born_from, ann.born_to, ann.died_text, ann.died_from, ann.died_to, ann.sex], ["about 1890", "1887-01-01", "1893-12-31", "before 1950", null, "1950-12-31", "F"]);
  assert.deepEqual((await family()).people, [[id.Ann, "about 1890", "before 1950", "F", 1], [id.Fay, null, null, null, 0]]);
  const e = db.raw.prepare("SELECT id FROM edits WHERE entity = 'person' AND field = 'born'").get();
  await revertEdit(env, admin, e.id);
  assert.equal(db.raw.prepare("SELECT born_text, born_from FROM people WHERE id = ?").get(id.Ann).born_from, null);
});

test("an import matches, adds people without photos, links them, and undoes in one go", async () => {
  const { db, env, id, family } = site();
  await editPerson(req({ born: "1950" }), env, helper, id.Ann);
  const batch = "ged-test-1";
  const r1 = await (await importPeople(req({ batch, tag: "myheritage", people: [
    { ref: "U1", id: id.Ann, born: "1949", sex: "F" },
    { ref: "U2", name: "Otto New", aliases: "Ottie", born: "about 1948" },
    { ref: "U3", name: "Ann", born: "2001" },
  ] }), env, admin)).json();
  assert.equal(r1.ids.U1, id.Ann);
  assert.ok(r1.ids.U3 !== id.Ann, "an imported person who only shares a name is a new person");
  const ann = { ...db.raw.prepare("SELECT born_text, sex, ext_ref FROM people WHERE id = ?").get(id.Ann) };
  assert.deepEqual(ann, { born_text: "1950", sex: "F", ext_ref: "myheritage:U1" }, "the site's own date wins; empty ones are filled");
  const otto = { ...db.raw.prepare("SELECT name, aliases, born_text FROM people WHERE id = ?").get(r1.ids.U2) };
  assert.deepEqual(otto, { name: "Otto New", aliases: "Ottie", born_text: "about 1948" });
  const r2 = await (await importLinks(req({ batch, links: [
    { kind: "partner", a: r1.ids.U2, b: id.Ann, subtype: "married" },
    { kind: "parent", a: id.Ann, b: r1.ids.U3 }, { kind: "parent", a: r1.ids.U2, b: r1.ids.U3 },
    { kind: "parent", a: id.Bob, b: r1.ids.U3 }, // a third parent: skipped, not fatal
    { kind: "nonsense", a: 1, b: 2 },
  ] }), env, admin)).json();
  assert.equal(r2.changed, 3);
  assert.deepEqual(r2.skipped.map((s) => s.why), ["kind must be parent, partner or friend", "They already have two parents. Remove one first."]);
  assert.equal((await family()).links.length, 3);
  // Importing the same file again finds the same people by ref, and changes nothing.
  const again = await (await importPeople(req({ batch: "ged-test-2", tag: "myheritage", people: [{ ref: "U2", name: "Otto New" }] }), env, admin)).json();
  assert.equal(again.ids.U2, r1.ids.U2);
  assert.equal(again.created, 0);
  const [imp] = (await (await listImports(env, admin)).json()).filter((i) => i.batch === batch);
  assert.deepEqual([imp.people, imp.links], [2, 3]);
  // Undo: links gone, added people hidden, the matched person's filled-in sex and match cleared, her own date kept.
  let left;
  do left = (await (await undoImport(req({ batch }), env, admin)).json()).remaining; while (left > 0);
  assert.equal((await family()).links.length, 0);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM people WHERE hidden = 0").get().n, 6);
  assert.deepEqual({ ...db.raw.prepare("SELECT born_text, sex, ext_ref FROM people WHERE id = ?").get(id.Ann) }, { born_text: "1950", sex: null, ext_ref: null },
    "the match is forgotten too, so importing again asks afresh");
});

test("imports are for the admin", async () => {
  const { env } = site();
  await assert.rejects(importPeople(req({ batch: "ged-test-1", people: [] }), env, helper), /admin/i);
});

test("merging two people moves their links; deleting someone takes theirs out of the tree", async () => {
  const { env, id, family, link } = site();
  await link({ kind: "parent", a: id.Ann, b: id.Cat });
  await link({ kind: "partner", a: id.Fay, b: id.Bob });
  await link({ kind: "partner", a: id.Bob, b: id.Ann }); // becomes a link of Fay with herself: dropped
  await link({ kind: "friend", a: id.Eve, b: id.Fay });
  await editPerson(req({ born: "1930" }), env, helper, id.Fay);
  // Fay into Bob: her partner link with Bob would be Bob with himself, so it's dropped.
  await mergePeople(req({ from: id.Fay, into: id.Bob }), env, admin);
  let f = await family();
  assert.deepEqual(links(f).sort(), [["friend", id.Bob, id.Eve, null, null], ["parent", id.Ann, id.Cat, "birth", null], ["partner", id.Ann, id.Bob, "married", null]].sort());
  assert.equal(f.people.find((p) => p[0] === id.Bob)[1], "1930", "the kept person takes dates they didn't have");
  await deletePerson(env, admin, id.Cat);
  f = await family();
  assert.ok(!f.links.some((l) => l[3] === id.Cat));
});

test("merging: a removed link of the kept person doesn't block the move, and a child never gets a third parent", async () => {
  const { env, id, family, link } = site();
  // Bob once had Eve as partner (removed, so a dead row); Fay, merged into Bob, has Eve as a live partner.
  await link({ kind: "partner", a: id.Bob, b: id.Eve });
  await link({ kind: "partner", a: id.Bob, b: id.Eve, remove: true });
  await link({ kind: "partner", a: id.Fay, b: id.Eve, subtype: "widowed", start: "1950" });
  await link({ kind: "parent", a: id.Ann, b: id.Cat });
  await link({ kind: "parent", a: id.Bob, b: id.Cat });
  await link({ kind: "parent", a: id.Fay, b: id.Dan }); // moves to Bob
  await mergePeople(req({ from: id.Fay, into: id.Bob }), env, admin);
  let f = await family();
  assert.deepEqual(links(f).filter((l) => l[0] === "partner"), [["partner", id.Bob, id.Eve, "widowed", null]], "the dead row came back with Fay's details");
  assert.equal(f.links.find((l) => l[1] === "partner")[6], "1950");
  assert.deepEqual(links(f).filter((l) => l[0] === "parent" && l[2] === id.Dan), [["parent", id.Bob, id.Dan, "birth", null]]);

  // A third parent: Cat has Ann and Bob, and (bad data, as an old merge could leave) Gil too. Merging Gil into Eve
  // doesn't make Eve a third parent: that link is skipped and reported.
  const s2 = site(["Ann", "Bob", "Cat", "Eve", "Gil"]);
  await s2.link({ kind: "parent", a: s2.id.Ann, b: s2.id.Cat });
  await s2.link({ kind: "parent", a: s2.id.Bob, b: s2.id.Cat });
  s2.db.raw.prepare("INSERT INTO relations (kind, a, b, subtype) VALUES ('parent', ?, ?, 'birth')").run(s2.id.Gil, s2.id.Cat);
  const r = await (await mergePeople(req({ from: s2.id.Gil, into: s2.id.Eve }), s2.env, admin)).json();
  f = await s2.family();
  assert.deepEqual(f.links.filter((l) => l[1] === "parent" && l[3] === s2.id.Cat).map((l) => l[2]).sort(), [s2.id.Ann, s2.id.Bob].sort());
  assert.equal(r.skipped?.length, 1, "Eve as Cat's third parent is skipped and reported");
});

test("tree helpers: generations from a root, half-siblings, separate trees, cousins who marry", () => {
  // Ann+Bob -> Cat, Dan; Ann+Eve -> Fay (half-sibling); Cat -> Gil; Dan -> Hal; Gil marries Hal (cousins). Ivy, Jo apart.
  let n = 0;
  const row = (kind, a, b) => [++n, kind, a, b, null, null, null, null];
  const [Ann, Bob, Cat, Dan, Eve, Fay, Gil, Hal, Ivy, Jo] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const ix = indexLinks([row("partner", Ann, Bob), row("parent", Ann, Cat), row("parent", Bob, Cat), row("parent", Ann, Dan), row("parent", Bob, Dan),
    row("parent", Ann, Fay), row("parent", Eve, Fay), row("parent", Cat, Gil), row("parent", Dan, Hal), row("partner", Gil, Hal), row("partner", Ivy, Jo), row("friend", Jo, Ann)]);
  const { gen } = generations(ix, Ann);
  assert.deepEqual([gen.get(Ann), gen.get(Bob), gen.get(Cat), gen.get(Eve), gen.get(Gil), gen.get(Hal)], [0, 0, 1, 0, 2, 2]);
  assert.equal(gen.has(Jo), false, "friends aren't followed");
  // A grandchild who is also a partner (a wrong link, or a real oddity) sits at the first route's generation, and the other is reported.
  const odd = generations(indexLinks([row("parent", Ann, Cat), row("parent", Cat, Gil), row("partner", Ann, Gil)]), Ann);
  assert.equal(odd.gen.get(Gil), 0);
  assert.deepEqual([...odd.also.get(Gil)], [2]);
  assert.deepEqual(siblingsOf(ix, Cat), { full: [Dan], half: [Fay] });
  assert.deepEqual(trees(ix, [Ann, Bob, Cat, Dan, Eve, Fay, Gil, Hal, Ivy, Jo]).map((t) => t.length), [8, 2]);
  assert.deepEqual([...descendantsOf(ix, Ann)].sort(), [Cat, Dan, Fay, Gil, Hal]);
  assert.match(parentLinkProblem(ix, Gil, Ann), /own ancestor/);
});
