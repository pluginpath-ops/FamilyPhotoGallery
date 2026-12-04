import { test } from "node:test";
import assert from "node:assert/strict";
import { questionFor, isAnswer, parseAsked, askedLabel } from "../public/js/lib/questions.js";

test("each saved field answers the right question", () => {
  assert.equal(questionFor("date_text"), "date");
  assert.equal(questionFor("people"), "people");
  for (const f of ["place", "city", "state", "country", "geo"]) assert.equal(questionFor(f), "place");
  assert.equal(questionFor("caption"), "caption");
  assert.equal(questionFor("tags"), "tags");
  assert.equal(questionFor("rotation"), null);
  assert.equal(questionFor("deleted"), null);
});

test("clearing a detail doesn't answer anything", () => {
  for (const v of [null, undefined, "", "   ", [], { lat: null, lng: null }]) assert.equal(isAnswer(v), false, JSON.stringify(v));
  for (const v of ["1978", ["Ann"], { lat: 1, lng: 2 }, 0]) assert.equal(isAnswer(v), true, JSON.stringify(v));
});

test("asked lists keep the usual order and drop anything unknown", () => {
  assert.deepEqual(parseAsked("people,date,bogus"), ["date", "people"]);
  assert.deepEqual(parseAsked(null), []);
  assert.equal(askedLabel("place,date"), "When + Where");
});
