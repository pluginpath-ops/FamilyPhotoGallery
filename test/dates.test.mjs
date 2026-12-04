import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDate, dateSearchTerms, decadeOf, parseWhen } from "../public/js/lib/dates.js";

const cases = [
  ["1978", "1978-01-01", "1978-12-31", "year", "1978"],
  ["summer 1978", "1978-06-01", "1978-08-31", "season", "1978"],
  ["Summer '78", "1978-06-01", "1978-08-31", "season", "1978"],
  ["winter 1978", "1977-12-01", "1978-02-28", "season", "1978"],
  ["c. 1965", "1962-01-01", "1968-12-31", "circa", "1965"],
  ["circa 1965", "1962-01-01", "1968-12-31", "circa", "1965"],
  ["1965?", "1962-01-01", "1968-12-31", "circa", "1965"],
  ["1970s", "1970-01-01", "1979-12-31", "decade", null],
  ["the 70s", "1970-01-01", "1979-12-31", "decade", null],
  ["early 70s", "1970-01-01", "1973-12-31", "decade", null],
  ["late 1960s", "1966-01-01", "1969-12-31", "decade", null],
  ["July 1978", "1978-07-01", "1978-07-31", "month", "1978-07"],
  ["early July 1978", "1978-07-01", "1978-07-10", "month", "1978-07"],
  ["4 Jul 1978", "1978-07-04", "1978-07-04", "day", "1978-07-04"],
  ["July 4th, 1976", "1976-07-04", "1976-07-04", "day", "1976-07-04"],
  ["4th of July 1976", "1976-07-04", "1976-07-04", "day", "1976-07-04"],
  ["1978-07-04", "1978-07-04", "1978-07-04", "day", "1978-07-04"],
  ["7/4/1976", "1976-07-04", "1976-07-04", "day", "1976-07-04"],
  ["1978-07", "1978-07-01", "1978-07-31", "month", "1978-07"],
  ["Christmas 1980", "1980-12-20", "1980-12-31", "season", "1980-12"],
  ["Xmas 1980", "1980-12-20", "1980-12-31", "season", "1980-12"],
  ["Thanksgiving 1985", "1985-11-20", "1985-11-30", "season", "1985-11"],
  ["1975-1978", "1975-01-01", "1978-12-31", "range", null],
  ["1975–78", "1975-01-01", "1978-12-31", "range", null],
  ["between 1975 and 1978", "1975-01-01", "1978-12-31", "range", null],
  ["Jul-Aug 1978", "1978-07-01", "1978-08-31", "range", "1978"],
  ["late 1983", "1983-09-01", "1983-12-31", "year", "1983"],
  ["Feb 29 1980", "1980-02-29", "1980-02-29", "day", "1980-02-29"],
];

for (const [text, from, to, precision, iso] of cases) {
  test(`parses "${text}"`, () => {
    const d = parseDate(text);
    assert.ok(d, "parsed");
    assert.deepEqual({ from: d.from, to: d.to, precision: d.precision, iso: d.iso }, { from, to, precision, iso });
  });
}

for (const text of ["", "grandma's house", "Feb 30 1980", "July", "someday", "4th"]) {
  test(`rejects "${text}"`, () => assert.equal(parseDate(text), null));
}

test("labels", () => {
  assert.equal(parseDate("summer 1978").label, "Jun–Aug 1978");
  assert.equal(parseDate("c. 1965").label, "c. 1965");
  assert.equal(parseDate("4 Jul 1978").label, "4 Jul 1978");
});

test("search terms include years and decades", () => {
  const t = dateSearchTerms("1978-06-01", "1978-08-31").split(" ");
  for (const w of ["1978", "1970s", "70s"]) assert.ok(t.includes(w), w);
  assert.ok(dateSearchTerms("1962-01-01", "1968-12-31").split(" ").includes("1965"));
  assert.equal(decadeOf("1969-01-01", "1971-12-31"), 1970);
});

// The "When" filter: spans (photos dated inside them) and months of any year.
const WHEN = [
  ["June", { months: [6], label: "June, any year" }],
  ["summer", { months: [6, 7, 8], label: "Summer, any year" }],
  ["Christmas", { months: [12], label: "Christmas, any year" }],
  ["New Years Eve", { months: [1, 12], label: "New Year, any year" }],
  ["4th of July", { months: [7], label: "4th of July, any year" }],
  ["June or July", { months: [6, 7], label: "June or July, any year" }],
  ["August 1993", { from: "1993-08-01", to: "1993-08-31" }],
  ["1970s", { from: "1970-01-01", to: "1979-12-31", label: "1970s" }],
  ["Christmas in the 80s", { months: [12], from: "1980-01-01", to: "1989-12-31", label: "Christmas in the 1980s" }],
];
for (const [text, want] of WHEN) {
  test(`when "${text}"`, () => {
    const w = parseWhen(text);
    assert.ok(w, "parses");
    for (const [k, v] of Object.entries(want)) assert.deepEqual(w[k], v, k);
    if (!want.months) assert.equal(w.months, undefined);
  });
}
for (const text of ["", "beach", "june beach", "grandma"]) test(`when rejects "${text}"`, () => assert.equal(parseWhen(text), null));
