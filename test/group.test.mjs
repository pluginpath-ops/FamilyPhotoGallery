// Groups as rules (issue #20): the pure resolver the Family page and the Worker share, and the Worker's filters, saved
// groups and photo count. Names are invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { indexLinks } from "../public/js/lib/family.js";
import { resolveRule, ruleClauses, branchPeople, familyOf, ruleFromParams, ruleToParams, ruleQuery, cleanRule, branchLabel } from "../public/js/lib/group.js";
import { listPhotos, countPhotos } from "../src/photos.js";
import { createGroup, editGroup, computeCollections } from "../src/collections.js";
import { peopleInGroup } from "../src/family.js";

// Ann + Bob (partners) have Cat and Dan; Cat has Eve with Fay (Fay's own parents: Gus, Hal); Zed is a half-sibling of Cat (Ann + Ivy).
const names = ["Ann", "Bob", "Cat", "Dan", "Eve", "Fay", "Gus", "Hal", "Ivy", "Zed", "Lone"];
const P = Object.fromEntries(names.map((n, i) => [n, i + 1]));
const rows = [
  ["parent", "Ann", "Cat"], ["parent", "Bob", "Cat"], ["parent", "Ann", "Dan"], ["parent", "Bob", "Dan"],
  ["parent", "Cat", "Eve"], ["parent", "Fay", "Eve"], ["parent", "Gus", "Fay"], ["parent", "Hal", "Fay"],
  ["parent", "Ann", "Zed"], ["parent", "Ivy", "Zed"],
  ["partner", "Ann", "Bob"], ["partner", "Cat", "Fay"], ["friend", "Dan", "Lone"],
].map(([kind, a, b], i) => [i + 1, kind, P[a], P[b]]);
const ix = indexLinks(rows);
const ids = (set) => [...set].map((id) => names[id - 1]).sort();

test("branches: descendants, ancestors, siblings and the blood family, themselves included, partners left out", () => {
  assert.deepEqual(ids(branchPeople(ix, { k: "descendants", of: P.Ann })), ["Ann", "Cat", "Dan", "Eve", "Zed"]);
  assert.deepEqual(ids(branchPeople(ix, { k: "ancestors", of: P.Eve })), ["Ann", "Bob", "Cat", "Eve", "Fay", "Gus", "Hal"]);
  assert.deepEqual(ids(branchPeople(ix, { k: "siblings", of: P.Cat })), ["Cat", "Dan", "Zed"]);
  // Cat's blood family: Ann, Bob, their descendants (Dan, Eve, Zed); not Fay (a partner), Ivy or Fay's parents.
  assert.deepEqual(ids(familyOf(ix, P.Cat)), ["Ann", "Bob", "Cat", "Dan", "Eve", "Zed"]);
  // Eve's blood family takes in both her parents' sides: Ann, Bob and everyone from them, and Fay, Gus and Hal.
  assert.deepEqual(ids(branchPeople(ix, { k: "tree", of: P.Eve })), ["Ann", "Bob", "Cat", "Dan", "Eve", "Fay", "Gus", "Hal", "Zed"]);
  assert.deepEqual(ids(branchPeople(ix, { k: "descendants", of: P.Lone })), ["Lone"]);
});

test("a rule is the hand-picked people and the branches together, with partners added only when asked", () => {
  const rule = { people: [P.Lone], branches: [{ k: "descendants", of: P.Cat }], partners: false };
  assert.deepEqual(ids(resolveRule(ix, rule)), ["Cat", "Eve", "Lone"]);
  assert.deepEqual(ids(resolveRule(ix, { ...rule, partners: true })), ["Cat", "Eve", "Fay", "Lone"]);
  assert.deepEqual(ids(resolveRule(ix, { people: [P.Ann], partners: true })), ["Ann", "Bob"]);
  assert.deepEqual(ids(resolveRule(ix, rule, (id) => id !== P.Cat)), ["Eve", "Lone"]); // someone who's gone
  assert.equal(resolveRule(ix, null).size, 0);
});

test("a rule round-trips through gallery parameters, and bad input is dropped", () => {
  const rule = { people: [3, 4], branches: [{ k: "descendants", of: 1 }, { k: "tree", of: 2 }], partners: true };
  const q = ruleQuery({ ...rule, any: true });
  assert.equal(q, "person=3&person=4&descendants_of=1&tree_of=2&partners=1&pmode=any");
  assert.deepEqual(ruleFromParams(new URLSearchParams(q)), { ...rule, any: true });
  assert.equal(ruleQuery({ ...rule, any: false }), "person=3&person=4&descendants_of=1&tree_of=2&partners=1"); // all together is the default
  assert.equal(ruleQuery({ people: [], branches: [{ k: "tree", of: 2 }], any: true }), "tree_of=2"); // one part: no mode
  assert.deepEqual(ruleToParams({ people: [5], branches: [], partners: false }), [["person", 5]]); // one person: a plain filter
  assert.deepEqual(ruleClauses(ix, { people: [P.Lone], branches: [{ k: "siblings", of: P.Dan }], partners: true }).map(ids), [["Lone"], ["Cat", "Dan", "Fay", "Zed"]]); // one set per part
  assert.deepEqual(ruleFromParams(new URLSearchParams("descendants_of=abc&descendants_of=7&person=0&person=x&partners=0")), { people: [], branches: [{ k: "descendants", of: 7 }], partners: false, any: false });
  assert.equal(cleanRule({ branches: [{ k: "bogus", of: 1 }, { k: "tree", of: "x" }] }), null);
  assert.deepEqual(cleanRule({ people: ["2", 2, 3.5], branches: [{ k: "siblings", of: "4" }], partners: 1 }), { people: [2], branches: [{ k: "siblings", of: 4 }], partners: true });
  assert.equal(branchLabel({ k: "tree", of: 1 }, () => "Ann"), "Ann's family");
});

// ---------- the Worker ----------
function site() {
  const db = testDb();
  db.raw.prepare("INSERT INTO devices (id, name, is_admin, can_upload) VALUES ('d1', 'Admin', 1, 1)").run();
  db.raw.prepare("INSERT INTO settings (key, value) VALUES ('rev', '0') ON CONFLICT(key) DO NOTHING").run();
  for (const n of names) db.raw.prepare("INSERT INTO people (name) VALUES (?)").run(n);
  for (const [, kind, a, b] of rows) db.raw.prepare("INSERT INTO relations (kind, a, b) VALUES (?, ?, ?)").run(kind, a, b);
  const env = { DB: db };
  let n = 0;
  const photoOf = (...who) => {
    n++;
    const id = db.raw.prepare(`INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, people_json)
      VALUES (?, 'o', 'd', 't/aaaaaaaaaaaaaaaaaaaa.jpg', 1, 1, 1, 1, 1, ?) RETURNING id`).get(`sha${n}`, JSON.stringify(who.map((w) => P[w]))).id;
    for (const w of who) db.raw.prepare("INSERT INTO photo_people (photo_id, person_id) VALUES (?, ?)").run(id, P[w]);
    return id;
  };
  const device = { id: "d1", name: "Admin", is_admin: true, can_upload: true, status: "trusted" };
  const list = async (qs) => (await (await listPhotos(new Request("https://x/api/photos"), env, device, new URL(`https://x/api/photos?${qs}`))).json()).photos.map((r) => r[0]);
  const count = async (qs) => (await countPhotos(env, device, new URL(`https://x/api/photos/count?${qs}`))).json();
  const post = (fn, b, ...a) => fn(new Request("https://x/api", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", "x-requested-with": "photos" } }), env, device, ...a).then((r) => r.json());
  return { db, env, photoOf, list, count, post, device };
}

test("the gallery filters by descendants, ancestors, siblings and tree, and counts them", async () => {
  const { photoOf, list, count } = site();
  const a = photoOf("Ann"), cat = photoOf("Cat", "Bob"), eve = photoOf("Eve"), fay = photoOf("Fay"), zed = photoOf("Zed"), lone = photoOf("Lone"), none = photoOf("Ivy");
  assert.deepEqual((await list(`descendants_of=${P.Cat}`)).sort(), [cat, eve].sort());
  assert.deepEqual((await list(`ancestors_of=${P.Eve}&pmode=any`)).sort(), [a, cat, eve, fay].sort()); // Eve's parents are Cat and Fay; Fay's parents have no photos
  assert.deepEqual((await list(`siblings_of=${P.Dan}`)).sort(), [cat, zed].sort());
  assert.deepEqual((await list(`tree_of=${P.Cat}`)).sort(), [a, cat, eve, zed].sort()); // blood family: Fay is a partner, so not yet
  assert.deepEqual((await list(`tree_of=${P.Cat}&partners=1`)).sort(), [a, cat, eve, fay, zed].sort());
  assert.deepEqual((await list(`descendants_of=${P.Cat}&person=${P.Lone}&pmode=any`)).sort(), [cat, eve, lone].sort()); // beside a hand-picked person
  assert.deepEqual(await list(`descendants_of=999`), []);
  assert.deepEqual(await count(`descendants_of=${P.Cat}`), { n: 2, people: 2 });
  assert.deepEqual(await count(`tree_of=${P.Ann}&partners=1`), { n: 5, people: 7 });
  assert.deepEqual(await count(`person=${P.Ivy}`), { n: 1, people: null });
  // All together (the default with several parts): someone from every part, in one photo or across them.
  const both = photoOf("Eve", "Dan"), ann2 = photoOf("Ann", "Zed");
  assert.deepEqual((await list(`descendants_of=${P.Cat}&siblings_of=${P.Dan}`)).sort(), [cat, both].sort()); // Cat is in both sets; Eve and Dan are one from each
  assert.deepEqual((await list(`descendants_of=${P.Cat}&siblings_of=${P.Dan}&pmode=any`)).sort(), [cat, eve, zed, both, ann2].sort());
  assert.deepEqual(await list(`person=${P.Eve}&person=${P.Dan}`), [both]);
  assert.deepEqual((await list(`descendants_of=${P.Ann}&person=${P.Zed}`)).sort(), [zed, ann2].sort()); // Zed is both a person and one of Ann's descendants
  assert.deepEqual(await list(`descendants_of=${P.Cat}&person=${P.Lone}`), []); // nobody is in a photo with both a Cat-descendant and Lone
  assert.ok(none);
});

test("a big branch is not held to the 50-person limit, and people added later are included", async () => {
  const { db, photoOf, list } = site();
  const kids = [];
  for (let i = 0; i < 80; i++) {
    const id = db.raw.prepare("INSERT INTO people (name) VALUES (?) RETURNING id").get(`Kid ${i}`).id;
    db.raw.prepare("INSERT INTO relations (kind, a, b) VALUES ('parent', ?, ?)").run(P.Dan, id);
    db.raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes) VALUES (?, 'o', 'd', 't/aaaaaaaaaaaaaaaaaaaa.jpg', 1, 1, 1, 1, 1)").run(`k${i}`);
    const ph = db.raw.prepare("SELECT MAX(id) AS m FROM photos").get().m;
    db.raw.prepare("INSERT INTO photo_people (photo_id, person_id) VALUES (?, ?)").run(ph, id);
    kids.push(ph);
  }
  assert.equal((await list(`descendants_of=${P.Dan}`)).length, 80);
  const late = db.raw.prepare("INSERT INTO people (name) VALUES ('Late') RETURNING id").get().id;
  db.raw.prepare("INSERT INTO relations (kind, a, b) VALUES ('parent', ?, ?)").run(P.Dan, late);
  const ph = photoOf("Ann");
  db.raw.prepare("INSERT INTO photo_people (photo_id, person_id) VALUES (?, ?)").run(ph, late);
  assert.equal((await list(`descendants_of=${P.Dan}`)).length, 81);
});

test("a hidden person and a removed link are left out", async () => {
  const { db, photoOf, list } = site();
  const eve = photoOf("Eve"), cat = photoOf("Cat");
  db.raw.prepare("UPDATE relations SET live = 0 WHERE kind = 'parent' AND a = ? AND b = ?").run(P.Cat, P.Eve);
  assert.deepEqual(await list(`descendants_of=${P.Cat}`), [cat]);
  assert.ok(eve);
});

test("saved groups keep a rule, the hand-picked people and partners, and are resolved when used", async () => {
  const { env, post, photoOf, list, db } = site();
  const cat = photoOf("Cat"), eve = photoOf("Eve"), lone = photoOf("Lone"), fay = photoOf("Fay");
  const made = await post(createGroup, { name: "Branch", members: [P.Lone], rule: { branches: [{ k: "descendants", of: P.Cat }], partners: false } });
  const plain = await post(createGroup, { name: "Plain", members: [P.Lone, P.Dan] });
  assert.deepEqual((await list(`group=${made.id}`)).sort(), [cat, eve, lone].sort());
  assert.deepEqual((await list(`group=${plain.id}`)), [lone]); // a group with no rule works as before
  assert.deepEqual([...(await peopleInGroup(env, made.id))].sort(), [P.Cat, P.Eve, P.Lone].sort());
  assert.equal(await peopleInGroup(env, 999), null);
  await post(editGroup, { name: "Branch", members: [P.Lone], rule: { branches: [{ k: "descendants", of: P.Cat }], partners: true } }, made.id);
  assert.deepEqual((await list(`group=${made.id}`)).sort(), [cat, eve, fay, lone].sort());
  const c = JSON.parse(await computeCollections(env));
  assert.deepEqual(c.groups.find((g) => g.id === made.id).rule, { branches: [{ k: "descendants", of: P.Cat }], partners: true });
  assert.equal(c.groups.find((g) => g.id === plain.id).rule, null);
  await assert.rejects(post(createGroup, { name: "Empty", members: [], rule: null }), /at least one person/);
  assert.ok(db);
});
