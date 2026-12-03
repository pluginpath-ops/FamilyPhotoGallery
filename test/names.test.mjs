import { test } from "node:test";
import assert from "node:assert/strict";
import { editDistance, closeSpelling, nameLikeness, possibleDuplicates } from "../public/js/lib/names.js";

const p = (name, aliases = "") => ({ name, aliases });

test("edit distance", () => {
  assert.equal(editDistance("steven", "stephen"), 2);
  assert.equal(editDistance("steven", "stveen"), 1); // swapped letters
  assert.equal(editDistance("abc", "abc"), 0);
  assert.equal(editDistance("a", "abcdefgh", 2), 3); // gives up past max
});

test("close spelling", () => {
  assert.ok(closeSpelling("margaret", "margret"));
  assert.ok(closeSpelling("jon", "john"));
  assert.ok(!closeSpelling("tom", "tim"));
  assert.ok(!closeSpelling("anna", "hannah"));
});

test("which names look like one person", () => {
  assert.equal(nameLikeness(p("Bob"), p("Bob Smith")), "first name");
  assert.equal(nameLikeness(p("Dan"), p("Daniel Smith")), "first name");
  assert.equal(nameLikeness(p("Steven Smith"), p("Stephen Smith")), "spelling");
  assert.equal(nameLikeness(p("Stveen"), p("Steven")), "spelling");
  assert.equal(nameLikeness(p("Grandpa Bob"), p("Robert", "Grandpa Bob, Bobby")), "same name");
  assert.equal(nameLikeness(p("Zoë"), p("zoe")), "same name");
  assert.equal(nameLikeness(p("Bob Smith"), p("Bob Brown")), null);
  assert.equal(nameLikeness(p("Tom"), p("Tim")), null);
  assert.equal(nameLikeness(p("Rex"), p("Daisy")), null);
});

test("pairs come out with the most photos first", () => {
  const people = [{ id: 1, n: 2, ...p("Jon") }, { id: 2, n: 50, ...p("John Smith") }, { id: 3, n: 9, ...p("Mary") }, { id: 4, n: 1, ...p("Marry") }];
  assert.deepEqual(possibleDuplicates(people).map((d) => [d.a.id, d.b.id]), [[1, 2], [3, 4]]);
});
