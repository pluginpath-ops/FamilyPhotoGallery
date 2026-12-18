// The lines of the main family tree: no two families share a stretch of line, and no line runs through someone's dot.
// The fixture has the shapes from a real tree: people with two partners and children by each, siblings who each have
// partners, and a couple whose child's spouse has parents of their own (two bars in one gap).
import { test } from "node:test";
import assert from "node:assert/strict";
import { indexLinks } from "../public/js/lib/family.js";
import { treeDots, treeSegments, segmentOverlaps, segmentsThroughDots, TREE_SIZE, nameLines } from "../public/js/lib/tree.js";

export const names = { 1: "Gram (Marieta)", 2: "Marieta", 3: "Leland", 4: "Eleanor", 5: "Pa", 6: "Ma", 7: "Cindy", 8: "Randy", 9: "Wes", 10: "Jill",
  11: "Bill Nelson", 12: "Third", 13: "Gus", 14: "Josh", 15: "Ex", 16: "Sandy", 17: "Hil", 18: "Delbert", 19: "Kristen", 20: "Wife", 21: "Drew", 22: "Kid",
  23: "Kathy", 24: "Son", 25: "Daughter", 26: "Son2", 27: "Mate", 28: "Mate2", 29: "Sarah", 30: "Richard", 31: "JoHanna Richard", 32: "Sawyer Richard", 33: "Liam", 34: "SonWife", 35: "DauHusb", 36: "Autumn", 37: "Auntie" };
const P = (a, b, sub = "married") => ["partner", a, b, sub];
const C = (a, b) => ["parent", a, b, "birth"];
const edges = [
  P(1, 2), C(1, 3), C(2, 3), P(5, 6), C(5, 4), C(6, 4), P(3, 4), C(3, 7), C(4, 7), C(3, 8), C(4, 8), C(3, 9), C(4, 9), C(3, 10), C(4, 10),
  P(7, 11, "former"), P(7, 12), C(7, 13), C(11, 13), C(7, 14), C(11, 14),
  P(8, 15, "former"), P(8, 16), C(8, 17), C(15, 17), C(8, 18), C(16, 18), P(17, 19), C(17, 21), C(19, 21), C(17, 22), C(19, 22), P(18, 20), C(18, 36), C(20, 36),
  P(9, 23), C(9, 24), C(23, 24), C(9, 25), C(23, 25), C(9, 26), C(23, 26), P(24, 34), P(25, 35),
  P(10, 27, "former"), P(10, 28), C(10, 29), C(27, 29), C(10, 33), C(28, 33), P(29, 30), C(29, 31), C(30, 31), C(29, 32), C(30, 32),
];
const rows = edges.map(([t, a, b, sub], i) => (t === "partner" ? [i + 1, "partner", a, b, sub, null, null, null] : [i + 1, "parent", a, b, "birth"]));
export const ix = indexLinks(rows);
export const ids = Object.keys(names).map(Number).filter((n) => n !== 37);

const { dy } = TREE_SIZE;
for (const dx of [TREE_SIZE.dx, TREE_SIZE.dxLarge]) {
  test(`main tree lines (spacing ${dx}): families never share a line, nothing runs through a dot`, () => {
    const d = treeDots(ix, ids, { dx, dy });
    const { segments } = treeSegments(ix, d, { step: dx });
    assert.ok(segments.length > 40);
    const over = segmentOverlaps(segments).map(([a, b]) => `${a.fam} & ${b.fam} at ${JSON.stringify(a)}`);
    assert.deepEqual(over, []);
    for (const f of d.families) { // every bar leaves room above its children
      const top = Math.min(...f.children.map((c) => d.dots.get(c).y)) - TREE_SIZE.R - 8;
      assert.deepEqual(segments.filter((s) => s.fam === `fam:${f.parents.join(",")}` && s.y1 === s.y2 && s.y1 > top), [], `bar of ${f.parents.map((x) => names[x])} too low`);
    }
    assert.deepEqual(segmentsThroughDots(segments, d.dots).map((h) => `${h.seg.fam} through ${names[h.id]}`), []);
  });
}

test("a person with two partners sits between them: both links are plain lines, each couple drops from its own middle", () => {
  const d = treeDots(ix, ids, { dx: TREE_SIZE.dx, dy });
  for (const [mid, a, b] of [[7, 11, 12], [8, 15, 16], [10, 27, 28]]) {
    const [m, l, r] = [mid, a, b].map((x) => d.dots.get(x));
    assert.ok(l.x < m.x && m.x < r.x && l.y === m.y && m.y === r.y, `${names[mid]} is between their partners`);
  }
  const { segments } = treeSegments(ix, d, { step: TREE_SIZE.dx });
  assert.ok(!segments.some((s) => s.fam.startsWith("link:") && s.x1 !== s.x2 && s.y1 !== s.y2), "only straight segments");
  const cindy = d.dots.get(7), bill = d.dots.get(11);
  const drop = segments.find((s) => s.fam === "fam:7,11" && s.x1 === s.x2 && s.y1 === bill.y);
  assert.equal(drop.x1, (cindy.x + bill.x) / 2, "Gus and Josh drop from the middle of Cindy and Bill's line");
});

test("a third partner is an elbow over the others, at its own height, not on the near links or any bar", () => {
  const more = indexLinks([...rows, [900, "partner", 7, 37, "married", null, null, null]]);
  const d = treeDots(more, [...ids, 37], { dx: TREE_SIZE.dx, dy });
  const { segments } = treeSegments(more, d, { step: TREE_SIZE.dx });
  assert.ok(segments.some((s) => s.fam === "link:7-37" && s.y1 === s.y2 && s.y1 < d.dots.get(7).y - 16));
  assert.deepEqual(segmentOverlaps(segments), []);
});

test("the checker finds shared stretches of line", () => {
  const a = { fam: "a", kind: "blood", x1: 0, y1: 5, x2: 10, y2: 5 }, b = { fam: "b", kind: "blood", x1: 8, y1: 5, x2: 20, y2: 5 };
  assert.equal(segmentOverlaps([a, b]).length, 1);
  assert.equal(segmentOverlaps([a, { ...b, x1: 10 }]).length, 0, "touching at a point is fine");
  assert.equal(segmentOverlaps([a, { ...b, fam: "a" }]).length, 0, "same family");
});

test("names wrap onto two lines to fit a column, and are cut only when even that isn't enough", () => {
  assert.deepEqual(nameLines("Cindy", 9), ["Cindy"]);
  assert.deepEqual(nameLines("JoHanna Richard", 9), ["JoHanna", "Richard"]);
  assert.deepEqual(nameLines("Mary Ann Smith", 9), ["Mary Ann", "Smith"]);
  assert.deepEqual(nameLines("Bartholomew Featherstonehaugh", 9), ["Bartholo…", "Feathers…"]);
});
