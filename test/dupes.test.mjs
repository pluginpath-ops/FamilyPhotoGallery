import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanMatches } from "../src/dupes.js";

test("cleanMatches keeps a 'name' source and drops anything else", () => {
  assert.deepEqual(cleanMatches([{ id: 3, dist: 128, source: "name" }, { id: 4, dist: 7, source: "evil" }, { id: 5, dist: 9 }], 1), [
    { id: 3, dist: 128, source: "name" }, { id: 4, dist: 7, source: undefined }, { id: 5, dist: 9, source: undefined },
  ]);
  assert.deepEqual(cleanMatches([{ id: 1, dist: 0 }, { id: 2, dist: 200 }], 1), []); // itself; distance out of range
});
