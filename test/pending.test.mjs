import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeChange, combine, countChanges, isEmpty, applyPending, parseGeo, rowFacts, photoFacts, countsDelta } from "../public/js/lib/pending.js";

const merge = (...steps) => steps.reduce((c, [f, ch]) => mergeChange(c, f, ch), {});

test("a later value replaces an earlier one", () => {
  assert.deepEqual(merge(["caption", { value: "a" }], ["caption", { value: "ab" }], ["place", { value: "Lake" }]),
    { caption: { value: "ab" }, place: { value: "Lake" } });
  assert.deepEqual(merge(["caption", { value: "a" }], ["caption", { value: null }]), { caption: { value: null } });
});

test("people added one after another go in one change", () => {
  assert.deepEqual(merge(["people", { add: [1] }], ["people", { add: [2] }], ["people", { add: [{ name: "New Person" }] }], ["people", { add: [3] }]),
    { people: { add: [1, 2, { name: "New Person" }, 3] } });
});

test("adding and then taking off the same person cancels out, either way round", () => {
  assert.deepEqual(merge(["people", { add: [5] }], ["people", { remove: [5] }]), {});
  assert.deepEqual(merge(["people", { remove: [5] }], ["people", { add: [5] }]), {});
  assert.deepEqual(merge(["people", { add: [{ name: "Ann" }] }], ["people", { remove: [{ name: " ann " }] }]), {});
  assert.deepEqual(merge(["people", { add: [5] }], ["people", { add: [6] }], ["people", { remove: [5] }]), { people: { add: [6] } });
  assert.deepEqual(merge(["people", { remove: [5] }], ["people", { add: [5] }], ["people", { remove: [5] }]), { people: { remove: [5] } });
});

test("the same person twice is sent once", () => {
  assert.deepEqual(merge(["people", { add: [7] }], ["people", { add: ["7"] }]), { people: { add: [7] } });
  assert.deepEqual(merge(["people", { remove: [7] }], ["people", { remove: [7] }]), { people: { remove: [7] } });
});

test("tags compare without case or extra spaces", () => {
  assert.deepEqual(merge(["tags", { add: ["Beach"] }], ["tags", { remove: ["beach "] }]), {});
  assert.deepEqual(merge(["tags", { remove: ["Xmas"] }], ["tags", { add: ["wedding"] }], ["tags", { add: ["WEDDING"] }]),
    { tags: { add: ["wedding"], remove: ["Xmas"] } });
});

test("other fields are left alone when a list empties", () => {
  assert.deepEqual(merge(["caption", { value: "hi" }], ["tags", { add: ["a"] }], ["tags", { remove: ["a"] }]), { caption: { value: "hi" } });
});

test("combine puts newer changes on top of older ones", () => {
  const sent = { caption: { value: "old" }, people: { add: [1, 2] } };
  const later = { caption: { value: "new" }, people: { remove: [2] }, tags: { add: ["x"] } };
  assert.deepEqual(combine(sent, later), { caption: { value: "new" }, people: { add: [1] }, tags: { add: ["x"] } });
  assert.deepEqual(combine(null, later), later);
  assert.deepEqual(combine(sent, {}), sent);
});

test("counting changes", () => {
  assert.equal(countChanges({ caption: { value: "a" }, people: { add: [1, 2], remove: [3] }, tags: { add: ["x"] } }), 5);
  assert.equal(countChanges({}), 0);
  assert.ok(isEmpty({}) && isEmpty(null) && !isEmpty({ caption: { value: null } }));
});

test("coordinates", () => {
  assert.deepEqual(parseGeo("39.0968, -120.0324"), { lat: 39.0968, lng: -120.0324 });
  assert.deepEqual(parseGeo("39.0968 -120.0324"), { lat: 39.0968, lng: -120.0324 });
  assert.equal(parseGeo(""), null);
  assert.equal(parseGeo("somewhere"), undefined);
  assert.equal(parseGeo("91, 0"), undefined);
});

test("pending changes show on the photo at once", () => {
  const photo = { id: 1, date_text: null, date_from: null, place: "Old", caption: "c", people: [{ id: 1, name: "Ann" }, { id: 2, name: "Bob" }], tags: ["Beach"], lat: null, lng: null };
  const names = { 3: "Cy" };
  const p = applyPending(photo, {
    date_text: { value: "summer 1978" }, place: { value: null },
    people: { add: [3, { name: "Dee" }], remove: [1] }, tags: { add: ["xmas"], remove: ["beach"] }, geo: { value: "10, 20" },
  }, (id) => names[id]);
  assert.equal(p.date_text, "summer 1978");
  assert.ok(p.date_from?.startsWith("1978"));
  assert.equal(p.place, null);
  assert.deepEqual(p.people, [{ id: 2, name: "Bob" }, { id: 3, name: "Cy" }, { id: { name: "Dee" }, name: "Dee" }]);
  assert.deepEqual(p.tags, ["xmas"]);
  assert.deepEqual([p.lat, p.lng], [10, 20]);
  assert.equal(photo.place, "Old", "the photo itself is untouched");
  assert.equal(applyPending(photo, {}), photo);
});

test("the need-info and question counts move with a save", () => {
  // [id, hash, w, h, from, to, day, flags, key, place, people, asked]
  const row = (from, people, asked, flags = 0) => [1, "h", 1, 1, from, from, "d", flags, "k", null, people, asked];
  assert.deepEqual(countsDelta(rowFacts(row(null, 0, null)), rowFacts(row("1978-06-01", 2, null))), { needs: -1, questions: 0 });
  assert.deepEqual(countsDelta(rowFacts(row("1978", 0, "people")), rowFacts(row("1978", 1, null))), { needs: -1, questions: -1 });
  assert.deepEqual(countsDelta(rowFacts(row("1978", 1, "date")), rowFacts(row("1980", 1, "date"))), { needs: 0, questions: 0 });
  assert.deepEqual(countsDelta(rowFacts(row("1978", 1, null)), rowFacts(row(null, 1, null))), { needs: 1, questions: 0 });
  // Deleted photos aren't counted.
  assert.deepEqual(countsDelta(rowFacts(row(null, 0, "date")), rowFacts(row(null, 0, "date", 4))), { needs: -1, questions: -1 });
  // From a photo as the details panel has it.
  const before = photoFacts({ date_from: null, people: [], questions: [{ state: "open", field: "date" }] });
  assert.deepEqual(countsDelta(before, rowFacts(row("1978", 1, null))), { needs: -1, questions: -1 });
  assert.deepEqual(countsDelta(null, rowFacts(row(null, 0, null))), { needs: 0, questions: 0 });
});
