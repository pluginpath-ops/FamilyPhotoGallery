// People named for the first time in the family editor or a group (src/newpeople.js): made by the save, in its batch, or not at all.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDb } from "./d1.mjs";
import { setLink, getFamily, undoImport } from "../src/family.js";
import { saveCircle } from "../src/circles.js";

const admin = { id: "d1", name: "Admin", is_admin: true, can_upload: true, status: "trusted" };
const helper = { id: "d2", name: "Helper", is_admin: false, can_upload: false, status: "trusted" };
const req = (b) => new Request("https://x/api", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", "x-requested-with": "photos" } });

function site() {
  const db = testDb();
  db.raw.prepare("INSERT INTO devices (id, name, is_admin, can_upload) VALUES ('d1', 'Admin', 1, 1), ('d2', 'Helper', 0, 0)").run();
  db.raw.prepare("INSERT INTO settings (key, value) VALUES ('rev', '0') ON CONFLICT(key) DO NOTHING").run();
  const id = {};
  for (const n of ["Ann", "Bob", "Cat"]) id[n] = db.raw.prepare("INSERT INTO people (name) VALUES (?) RETURNING id").get(n).id;
  const env = { DB: db };
  return { db, env, id,
    link: (b, d = helper) => setLink(req(b), env, d).then((r) => r.json()), circle: (b, d = helper) => saveCircle(req(b), env, d).then((r) => r.json()),
    family: async () => JSON.parse(await (await getFamily(null, env, { is_admin: 1 })).text()),
    people: () => db.raw.prepare("SELECT name FROM people WHERE hidden = 0 ORDER BY id").all().map((r) => r.name),
    of: (name) => db.raw.prepare("SELECT id FROM people WHERE name = ? AND hidden = 0").get(name)?.id };
}

test("a save makes the people it names, links them, and is one batch in the edit log", async () => {
  const s = site();
  const r = await s.link({ people: [{ ref: -1, name: " Zoe  Test " }, { ref: -2, name: "Yan" }], links: [
    { kind: "parent", a: s.id.Ann, b: -1 }, { kind: "partner", a: -1, b: -2, subtype: "married" }, { kind: "friend", a: s.id.Bob, b: -2 }] });
  assert.equal(r.changed, 3);
  assert.deepEqual(s.people(), ["Ann", "Bob", "Cat", "Zoe Test", "Yan"]);
  const zoe = s.of("Zoe Test"), yan = s.of("Yan");
  assert.deepEqual((await s.family()).links.map(([, k, a, b]) => [k, a, b]), [["parent", s.id.Ann, zoe], ["partner", zoe, yan], ["friend", s.id.Bob, yan]]);
  const edits = s.db.raw.prepare("SELECT entity, field, batch, author_name FROM edits ORDER BY id").all();
  assert.equal(edits.length, 5);
  assert.ok(edits.every((e) => e.batch === r.batch && e.author_name === "Helper"));
});

test("undoing that save takes the new people back too", async () => {
  const s = site();
  const r = await s.link({ people: [{ ref: -1, name: "Zoe" }], links: [{ kind: "parent", a: s.id.Ann, b: -1 }] });
  await undoImport(req({ batch: r.batch }), s.env, admin);
  assert.deepEqual(s.people(), ["Ann", "Bob", "Cat"]);
  assert.deepEqual((await s.family()).links, []);
});

test("a refused save leaves nobody behind, and says who it was about", async () => {
  const s = site();
  await s.link({ links: [{ kind: "parent", a: s.id.Ann, b: s.id.Cat }, { kind: "parent", a: s.id.Bob, b: s.id.Cat }] });
  await assert.rejects(s.link({ people: [{ ref: -1, name: "Zoe" }], links: [{ kind: "friend", a: s.id.Ann, b: -1 }, { kind: "parent", a: -1, b: s.id.Cat }] }), /Zoe and Cat: /);
  assert.deepEqual(s.people(), ["Ann", "Bob", "Cat"]);
  assert.equal(s.db.raw.prepare("SELECT COUNT(*) AS n FROM edits WHERE entity = 'person'").get().n, 0);
});

test("only the people a link uses are made; one added under that name meanwhile is used instead", async () => {
  const s = site();
  await s.link({ people: [{ ref: -1, name: "cat" }, { ref: -2, name: "Nobody" }], links: [{ kind: "friend", a: s.id.Ann, b: -1 }] });
  assert.deepEqual(s.people(), ["Ann", "Bob", "Cat"]);
  assert.deepEqual((await s.family()).links.map(([, k, a, b]) => [k, a, b]), [["friend", s.id.Ann, s.id.Cat]]);
});

test("bad stand-ins are refused", async () => {
  const s = site(), links = [{ kind: "friend", a: s.id.Ann, b: -1 }];
  await assert.rejects(s.link({ links }), /No such person/);
  await assert.rejects(s.link({ people: [{ ref: 5, name: "X" }], links }), /Bad new person/);
  await assert.rejects(s.link({ people: [{ ref: -1, name: "  " }], links }), /Name required/);
  await assert.rejects(s.link({ people: Array.from({ length: 21 }, (_, i) => ({ ref: -1 - i, name: `P${i}` })), links }), /At most 20/);
});

test("a group does the same, for its members and whom they are tied to", async () => {
  const s = site();
  const r = await s.circle({ people: [{ ref: -1, name: "Zoe" }, { ref: -2, name: "Yan" }], circle: { name: "The Smiths" }, members: [{ person: -1, role: "babysitter" }], ties: [{ member: -1, person: -2 }] });
  assert.equal(r.changed, 3);
  const zoe = s.of("Zoe"), f = await s.family();
  assert.deepEqual(f.members.map((m) => m.slice(2)), [[zoe, "babysitter"]]);
  assert.deepEqual(f.ties.map((t) => t.slice(2, 4)), [[zoe, s.of("Yan")]]);
  await assert.rejects(s.circle({ people: [{ ref: -3, name: "Xavi" }], circle: { name: "Others" }, members: [], ties: [{ person: -3 }] }), /at least one person/);
  assert.equal(s.of("Xavi"), undefined);
  await undoImport(req({ batch: r.batch }), s.env, admin);
  assert.deepEqual(s.people(), ["Ann", "Bob", "Cat"]);
});

test("the editors make nobody themselves", () => {
  for (const f of ["family-edit.js", "circle-edit.js"]) assert.doesNotMatch(readFileSync(new URL(`../public/js/${f}`, import.meta.url), "utf8"), /"\/api\/people"/, f);
});
