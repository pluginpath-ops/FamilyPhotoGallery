// Groups of friends and neighbours ("circles"): saving, the edit log and revert, merging people, and the browser helpers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { getFamily, setLink, undoImport } from "../src/family.js";
import { saveCircle } from "../src/circles.js";
import { mergePeople, deletePerson } from "../src/people.js";
import { revertEdit, deviceAction, listEdits } from "../src/admin.js";
import { indexLinks } from "../public/js/lib/family.js";
import { indexCircles, householdOf, circlesFor, circleFriendRows, circleTitle } from "../public/js/lib/circles.js";
import { toGedcom } from "../public/js/lib/gedcom.js";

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
  const save = (b, device = helper) => saveCircle(req(b), env, device).then((r) => r.json());
  const link = (b) => setLink(req(b), env, helper).then((r) => r.json());
  const edits = () => db.raw.prepare("SELECT * FROM edits WHERE entity LIKE 'circle%' ORDER BY id").all();
  return { db, env, id, family, save, link, edits };
}
const groups = (f) => [...indexCircles(f).circles.values()].map((g) => ({ name: g.name, label: g.label, members: g.members.map((m) => [m.id, m.role]), ties: g.ties.map((t) => [t.member, t.person, t.household]) }));

test("a group is made with members and a tie in one save, served by /api/family, all edits in one batch", async () => {
  const { id, family, save, edits } = site();
  const r = await save({ circle: { name: " The  Smiths ", label: "neighbours" }, members: [{ person: id.Dan }, { person: id.Eve, role: "babysitter" }], ties: [{ person: id.Ann, household: true }, { member: id.Eve, person: id.Cat }] });
  assert.equal(r.changed, 5);
  assert.match(r.batch, /^fam-/);
  assert.deepEqual(groups(await family()), [{ name: "The Smiths", label: "neighbours", members: [[id.Dan, null], [id.Eve, "babysitter"]], ties: [[null, id.Ann, true], [id.Eve, id.Cat, false]] }]);
  const e = edits();
  assert.equal(e.length, 5);
  assert.ok(e.every((x) => x.batch === r.batch && x.author_name === "Helper"));
  // Saving the same again changes nothing.
  const again = await save({ circle: { id: r.id, name: "The Smiths", label: "neighbours" }, members: [{ person: id.Dan }], ties: [{ person: id.Ann, household: true }] });
  assert.equal(again.changed, 0);
  assert.equal(again.batch, null);
});

test("a save is all or none, and the rules hold", async () => {
  const { id, family, save, edits } = site();
  await assert.rejects(save({ circle: { name: "" }, members: [{ person: id.Dan }] }), /name/);
  await assert.rejects(save({ circle: { label: "friends" }, members: [] }), /at least one person/);
  await assert.rejects(save({ circle: { label: "friends" }, members: [{ person: id.Dan }, { person: 9999 }] }), /No such person/);
  // A member's own tie needs them in the group: nothing of this save is kept.
  await assert.rejects(save({ circle: { label: "friends" }, members: [{ person: id.Dan }], ties: [{ member: id.Eve, person: id.Ann }] }), /Eve isn't in the connection/);
  await assert.rejects(save({ circle: { label: "friends" }, members: [{ person: id.Dan }], ties: [{ member: id.Ann, person: id.Ann }] }), /different people/);
  assert.equal(edits().length, 0);
  assert.deepEqual(groups(await family()), []);
  const { id: g } = await save({ circle: { label: "friends" }, members: [{ person: id.Dan }] });
  // Taking out the last person isn't how a group ends.
  await assert.rejects(save({ circle: { id: g }, members: [{ person: id.Dan, remove: true }] }), /Remove connection/);
  await assert.rejects(save({ circle: { id: 9999 }, members: [{ person: id.Dan }] }), /No such connection/);
});

test("removing a group or a membership keeps every row and the people; the edit log brings them back", async () => {
  const { db, env, id, family, save, edits } = site();
  const { id: g } = await save({ circle: { name: "The Smiths", label: "neighbours" }, members: [{ person: id.Dan }, { person: id.Eve }], ties: [{ person: id.Ann }] });
  await save({ circle: { id: g }, members: [{ person: id.Eve, remove: true }] });
  assert.deepEqual(groups(await family())[0].members, [[id.Dan, null]]);
  await save({ circle: { id: g, remove: true } });
  assert.deepEqual(groups(await family()), []);
  // Nothing was deleted: the rows are there, not live, and the people are untouched.
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM circle_members").get().n, 2);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM people WHERE hidden = 0").get().n, 6);
  // Changing an ended group is refused; reverting its end brings it back whole.
  await assert.rejects(save({ circle: { id: g }, members: [{ person: id.Fay }] }), /removed/);
  const end = edits().at(-1);
  assert.equal(end.entity, "circle");
  await revertEdit(env, admin, end.id);
  let f = groups(await family());
  assert.equal(f.length, 1);
  assert.deepEqual(f[0].members, [[id.Dan, null]]);
  // Reverting Eve's removal puts her back.
  const out = edits().find((e) => e.entity === "circle_member" && e.new_value === "null");
  await revertEdit(env, admin, out.id);
  f = groups(await family());
  assert.deepEqual(f[0].members.map((m) => m[0]).sort(), [id.Dan, id.Eve].sort());
});

test("the edit log describes group changes, and a whole save or a whole browser reverts", async () => {
  const { env, id, family, save } = site();
  const r = await save({ circle: { name: "The Smiths", label: "neighbours" }, members: [{ person: id.Dan }], ties: [{ person: id.Ann, household: true }] });
  const log = await (await listEdits(env, admin, new URL("https://x/api/admin/edits"))).json();
  const member = log.find((e) => e.entity === "circle_member"), tie = log.find((e) => e.entity === "circle_tie");
  assert.equal(member.circle_name, "The Smiths");
  assert.equal(member.circle_member, "Dan");
  assert.equal(tie.circle_person, "Ann");
  // The family editor's "Undo this save".
  await undoImport(req({ batch: r.batch }), env, admin);
  assert.deepEqual(groups(await family()), []);
  // A browser's edits, reverted from Browsers & devices.
  await save({ circle: { label: "church" }, members: [{ person: id.Fay }] });
  assert.equal(groups(await family()).length, 1);
  await deviceAction(req({ action: "revert" }), env, admin, "d2");
  assert.deepEqual(groups(await family()), []);
});

test("merging people moves their memberships and ties; deleting someone takes them out of every group", async () => {
  const { env, id, family, save } = site();
  const { id: g } = await save({ circle: { name: "The Smiths" }, members: [{ person: id.Dan, role: "neighbour" }, { person: id.Eve }], ties: [{ person: id.Ann }, { member: id.Dan, person: id.Bob }] });
  await mergePeople(req({ from: id.Dan, into: id.Fay }), env, admin);
  let f = groups(await family())[0];
  assert.deepEqual(f.members.map((m) => m[0]).sort(), [id.Eve, id.Fay].sort());
  assert.deepEqual(f.members.find((m) => m[0] === id.Fay)[1], "neighbour");
  assert.deepEqual(f.ties.map((t) => t.join()), [[null, id.Ann, false].join(), [id.Fay, id.Bob, false].join()]);
  // Ann (tied to) merged into Bob: the tie follows.
  await mergePeople(req({ from: id.Ann, into: id.Cat }), env, admin);
  f = groups(await family())[0];
  assert.ok(f.ties.some((t) => t[0] === null && t[1] === id.Cat));
  await deletePerson(env, admin, id.Eve);
  f = groups(await family())[0];
  assert.deepEqual(f.members.map((m) => m[0]), [id.Fay]);
  assert.ok(g);
});

test("households, the groups someone belongs with, and the GEDCOM export of ties", async () => {
  const { id, family, save, link } = site();
  await link({ kind: "partner", a: id.Ann, b: id.Bob, subtype: "married" });
  await link({ kind: "partner", a: id.Ann, b: id.Fay, subtype: "former" });
  await link({ kind: "parent", a: id.Ann, b: id.Cat });
  await save({ circle: { name: "The Smiths", label: "neighbours" }, members: [{ person: id.Dan }, { person: id.Eve }], ties: [{ person: id.Ann, household: true }] });
  const f = await family();
  const ix = indexLinks(f.links), cx = indexCircles(f);
  assert.deepEqual(householdOf(ix, id.Ann), [id.Ann, id.Bob, id.Cat].sort((a, b) => a - b));
  const g = [...cx.circles.keys()][0];
  assert.equal(circleTitle(cx.circles.get(g)), "The Smiths · neighbours");
  assert.deepEqual(circlesFor(ix, cx, id.Dan), [{ circle: g, why: "member", via: id.Dan }]);
  assert.deepEqual(circlesFor(ix, cx, id.Ann), [{ circle: g, why: "tied", via: id.Ann }]);
  assert.deepEqual(circlesFor(ix, cx, id.Bob), [{ circle: g, why: "household", via: id.Ann }]);
  assert.deepEqual(circlesFor(ix, cx, id.Cat), [{ circle: g, why: "household", via: id.Ann }]);
  assert.deepEqual(circlesFor(ix, cx, id.Fay), []); // a former partner isn't in the household
  // Export: each member gets an ASSO to Ann, labelled with the group's label.
  const rows = circleFriendRows(f);
  assert.deepEqual(rows.map((r) => [r[2], r[3], r[5]]), [[id.Dan, id.Ann, "neighbours"], [id.Eve, id.Ann, "neighbours"]]);
  const people = ["Ann", "Bob", "Cat", "Dan", "Eve", "Fay"].map((n) => ({ id: id[n], name: n }));
  const ged = toGedcom({ people, links: [...f.links, ...rows], date: new Date("2026-12-15") });
  assert.equal((ged.match(/2 RELA neighbours/g) || []).length, 2);
});

test("viewers can't change groups: the route is not marked view-ok, so the router refuses them", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  const line = src.split("\n").find((l) => l.includes("/api\\/family\\/circle"));
  assert.ok(line);
  assert.doesNotMatch(line, /VIEW\]/);
});

test("“Make a group…” replaces friend links in the same save, and one undo brings them back", async () => {
  const { env, id, family, save, link } = site();
  await link({ kind: "friend", a: id.Ann, b: id.Dan, label: "neighbor" });
  await link({ kind: "friend", a: id.Ann, b: id.Eve, label: "neighbor" });
  const r = await save({ circle: { label: "neighbours" }, members: [{ person: id.Dan }, { person: id.Eve }], ties: [{ person: id.Ann }], unfriend: [[id.Ann, id.Dan], [id.Eve, id.Ann]] });
  assert.equal(r.changed, 6);
  let f = await family();
  assert.deepEqual(f.links.filter((l) => l[1] === "friend"), []);
  assert.equal(groups(f).length, 1);
  await undoImport(req({ batch: r.batch }), env, admin);
  f = await family();
  assert.equal(f.links.filter((l) => l[1] === "friend").length, 2);
  assert.deepEqual(groups(f), []);
  // A group that's refused touches no link.
  await assert.rejects(save({ circle: { label: "x" }, members: [], unfriend: [[id.Ann, id.Dan]] }), /at least one person/);
  assert.equal((await family()).links.filter((l) => l[1] === "friend").length, 2);
});
