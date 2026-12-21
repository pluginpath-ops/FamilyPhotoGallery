import { test } from "node:test";
import assert from "node:assert/strict";
import { STORE_KEY, whoIs, readStored, writeStored, clearStored, bootQuery, listsFromBoot, shellOf } from "../public/js/lib/listcache.js";

const fake = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };
const me = { id: "abc", name: "A", is_admin: false, can_upload: true };
const lists = { people: { tag: '"people-1"', data: [{ id: 1 }] }, facets: { tag: '"facets-2"', data: { total: 3 } }, collections: { tag: '"collections-3"', data: { albums: [], groups: [] } } };

test("who a copy belongs to: a device (and its trust level), a view-only link, or nobody", () => {
  assert.equal(whoIs(me), "device:abc:u");
  assert.equal(whoIs({ ...me, status: "trusted" }), "device:abc:t");
  assert.equal(whoIs({ ...me, status: "trusted", is_admin: true }), "device:abc:a");
  assert.equal(whoIs({ viewer: true, via: "link", shared_by: "Sam" }), "viewer:link:Sam");
  assert.equal(whoIs({ viewer: true, via: "public" }), "viewer:public:");
  assert.equal(whoIs(null), null);
  assert.equal(whoIs({}), null);
});

test("stored lists come back as they went in, and clearing removes them", () => {
  const s = fake();
  assert.equal(readStored(s), null);
  writeStored(s, { who: "device:abc:u", site: { title: "T" }, me, lists });
  assert.deepEqual(readStored(s), { who: "device:abc:u", site: { title: "T" }, me, lists });
  writeStored(s, { who: "device:abc:u", site: { title: "T" }, me, lists, listFormat: 1 });
  assert.deepEqual(readStored(s), { who: "device:abc:u", site: { title: "T" }, me, lists, listFormat: 1 });
  clearStored(s);
  assert.equal(readStored(s), null);
  assert.equal(s.m.has(STORE_KEY), false);
});

test("a copy that doesn't match its owner, or is damaged, is ignored", () => {
  const s = fake();
  s.setItem(STORE_KEY, "{not json"); assert.equal(readStored(s), null);
  s.setItem(STORE_KEY, JSON.stringify({ who: "device:other:u", me, lists })); assert.equal(readStored(s), null);
  s.setItem(STORE_KEY, JSON.stringify({ who: "device:abc:t", me, lists })); assert.equal(readStored(s), null);
  s.setItem(STORE_KEY, JSON.stringify({ who: "device:abc:u", me, lists: { people: { tag: 5, data: [] }, facets: { tag: "x", data: null }, collections: lists.collections } }));
  assert.deepEqual(Object.keys(readStored(s).lists), ["collections"]);
  assert.equal(readStored({ getItem() { throw new Error("blocked"); } }), null);
  writeStored({ setItem() { throw new Error("full"); } }, { who: "device:abc:u", me, lists }); // doesn't throw
});

test("the boot request names the versions held", () => {
  assert.equal(bootQuery({}), "");
  assert.equal(bootQuery(lists), new URLSearchParams({ people: '"people-1"', facets: '"facets-2"', collections: '"collections-3"' }).toString());
  assert.equal(bootQuery({ facets: lists.facets }), new URLSearchParams({ facets: '"facets-2"' }).toString());
});

test("after boot, each list is the new one or the one held", () => {
  const answer = { tags: { people: '"people-9"', facets: '"facets-2"', collections: '"collections-3"' }, people: [{ id: 2 }], facets: null, collections: null };
  const r = listsFromBoot(lists, answer);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.lists.people, { tag: '"people-9"', data: [{ id: 2 }] });
  assert.deepEqual(r.lists.facets, lists.facets);
  // Told "you have it" for a version that isn't the one held: ask again.
  const bad = listsFromBoot(lists, { tags: { people: '"people-1"', facets: '"facets-7"', collections: '"collections-3"' }, people: null, facets: null, collections: null });
  assert.deepEqual(bad.missing, ["facets"]);
  assert.deepEqual(listsFromBoot({}, { tags: {}, people: null, facets: null, collections: null }).missing, ["people", "facets", "collections"]);
});

test("the shell only changes when what its menus show changes", () => {
  assert.equal(shellOf({ ...me, answered: 1 }), shellOf({ ...me, answered: 4 }));
  assert.notEqual(shellOf(me), shellOf({ ...me, is_admin: true }));
  assert.notEqual(shellOf(me), shellOf({ ...me, name: "B" }));
  assert.notEqual(shellOf(me), shellOf({ viewer: true }));
  assert.notEqual(shellOf(me), shellOf({ ...me, person_id: 7 }), "linked to a person: the circle and its menu change");
  assert.notEqual(shellOf({ ...me, person_id: 7 }), shellOf({ ...me, person_id: 7, show_face: 1 }), "said yes to the face");
});
