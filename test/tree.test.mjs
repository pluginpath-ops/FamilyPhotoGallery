// Family page layouts: the focus view's anchoring and indents, the tree's dots, the overview's trees and pool.
import { test } from "node:test";
import assert from "node:assert/strict";
import { indexLinks } from "../public/js/lib/family.js";
import { focusLayout, partnersInOrder, treeDots, overview, treeName, siteTreeName, orderMapBubbles, splitMapBubbles, placeMapColumn, mapTieRoutes, segmentOverlaps, segmentsThroughDots, TREE_SIZE, CW } from "../public/js/lib/tree.js";

// 1 Arthur + 2 Beatrice -> 3 Clara. Clara: former spouse 4 Dennis (1940) -> 5 Eli; spouse 6 Frank (1948) -> 7 Grace, 8 Hal.
// 9 Ivy is Clara's sister. 10 Jo is Eli's child with 11 Kim (never a couple). 12 Lou is Arthur's friend. 13 Max: no links.
// 14 Ned + 15 Ora: their own tree, tied to Arthur by Ned's friendship.
const rows = [
  [1, "partner", 1, 2, "married", null, "1915", null],
  [2, "parent", 1, 3, "birth"], [3, "parent", 2, 3, "birth"], [4, "parent", 1, 9, "birth"], [5, "parent", 2, 9, "birth"],
  [6, "partner", 3, 6, "married", null, "1948", null], [7, "partner", 3, 4, "former", null, "1940", "1946"],
  [8, "parent", 4, 5, "birth"], [9, "parent", 3, 5, "birth"],
  [10, "parent", 6, 7, "birth"], [11, "parent", 3, 7, "birth"], [12, "parent", 6, 8, "birth"], [13, "parent", 3, 8, "birth"],
  [14, "parent", 5, 10, "birth"], [15, "parent", 11, 10, "birth"],
  [16, "friend", 1, 12, null, "neighbor"],
  [17, "partner", 14, 15, "married"], [18, "friend", 1, 14, null, null],
];
const ix = indexLinks(rows);
const years = { 1: 1890, 2: 1893, 3: 1920, 4: 1918, 5: 1942, 6: 1915, 7: 1950, 8: 1952, 9: 1922, 10: 1970, 11: 1945 };
const year = (id) => years[id] ?? null;

test("partners in time order, and someone with a child but no couple link is a co-parent", () => {
  assert.deepEqual(partnersInOrder(ix, 3, year).map((p) => [p.id, p.word]), [[4, "former spouse"], [6, "spouse"]]);
  assert.deepEqual(partnersInOrder(ix, 5, year).map((p) => [p.id, p.word]), [[11, "co-parent"]]);
});

test("focus view: each later partner and their children step further in, children come from that partner's card", () => {
  const f = focusLayout(ix, 3, { year });
  const at = (id) => f.cards.find((c) => c.id === id);
  assert.equal(at(3).role, "focus");
  assert.deepEqual([at(1).role, at(2).role, at(9).role], ["parent", "parent", "sibling"]);
  assert.ok(at(4).x < at(6).x && at(4).y < at(6).y, "the first partner is above and less indented");
  assert.ok(at(5).x < at(7).x && at(7).x === at(8).x, "the first family's child is less indented than the second's");
  assert.ok(at(7).y < at(8).y, "children in birth order");
  assert.equal(at(10).role, "grandchild");
  // Eli's line starts at Dennis's card, Grace's at Frank's.
  const from = (id) => f.lines.find((l) => l.kind === "blood" && l.d.endsWith(`H${at(id).x}`) && l.d.includes(`V${at(id).y + 28}`)).d;
  assert.ok(from(5).startsWith(`M${at(4).x + CW},`));
  assert.ok(from(7).startsWith(`M${at(6).x + CW},`));
  assert.deepEqual(f.labels.filter((l) => l.kind === "partner").map((l) => l.text), ["former spouse", "spouse"]);
  // Partners with family of their own get "+ their family"; nobody's card overlaps another.
  assert.ok(!f.actions.some((a) => a.act.type === "focus"), "neither partner has parents here");
  for (const a of f.cards) for (const b of f.cards) if (a !== b) assert.ok(Math.abs(a.x - b.x) >= CW || Math.abs(a.y - b.y) >= 56, `${a.id} and ${b.id} overlap`);
});

test("focus view offers a parent when one is missing, and shows a partner's way into their own family", () => {
  const f = focusLayout(ix, 6, { year });
  assert.ok(f.actions.some((a) => a.act.type === "add" && a.act.kind === "parent"));
  const g = focusLayout(ix, 4, { year });
  assert.ok(g.actions.some((a) => a.act.type === "focus" && a.act.id === 3), "Clara has parents: + their family");
  assert.equal(focusLayout(ix, 1, { year }).cards.find((c) => c.id === 12).role, "friend");
});

test("tree dots: a row per generation, children under their parents, partners side by side, nobody overlapping", () => {
  const group = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const { dots, root } = treeDots(ix, group, { year, dx: 60 });
  assert.equal(root, 1);
  assert.deepEqual([1, 3, 5, 10].map((x) => dots.get(x).gen), [0, 1, 2, 3]);
  assert.equal(dots.get(2).gen, 0);
  const rowsOf = new Map();
  for (const [x, d] of dots) { if (!rowsOf.has(d.y)) rowsOf.set(d.y, []); rowsOf.get(d.y).push(d.x); }
  for (const xs of rowsOf.values()) { xs.sort((a, b) => a - b); for (let i = 1; i < xs.length; i++) assert.ok(xs[i] - xs[i - 1] >= 59.9); }
  const mid = (dots.get(1).x + dots.get(2).x) / 2;
  assert.ok(Math.abs(dots.get(3).x - mid) < 120, "Clara is under her parents");
});

test("focus view goes down every generation, each column headed", () => {
  const deep = indexLinks([...rows, [40, "parent", 10, 40, "birth"], [41, "parent", 40, 41, "birth"]]);
  const f = focusLayout(deep, 1, { year });
  const at = (id) => f.cards.find((c) => c.id === id);
  assert.deepEqual([3, 5, 10, 40, 41].map((x) => at(x).role), ["child", "grandchild", "great-grandchild", "great-great-grandchild", "3× great-grandchild"]);
  assert.ok(at(3).x < at(5).x && at(5).x < at(10).x && at(10).x < at(40).x && at(40).x < at(41).x);
  const heads = f.labels.map((l) => l.text);
  for (const t of ["Children", "Grandchildren", "Great-grandchildren", "Great-great-grandchildren", "3× great-grandchildren"]) assert.ok(heads.includes(t), t);
  for (const a of f.cards) for (const b of f.cards) if (a !== b) assert.ok(Math.abs(a.x - b.x) >= CW || Math.abs(a.y - b.y) >= 56, `${a.id} and ${b.id} overlap`);
});

test("tree dots: an in-law's parents sit over their child, not off at the edge; one family per set of parents", () => {
  // 20 + 21 are Frank's parents (no partner link between them): Frank married in, so they have nothing above them.
  const more = indexLinks([...rows, [30, "parent", 20, 6, "birth"], [31, "parent", 21, 6, "birth"]]);
  const group = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 20, 21];
  const { dots, families } = treeDots(more, group, { year, dx: 60 });
  for (const [x, d] of dots) assert.ok(Math.abs(d.x) < 2000, `${x} is at ${d.x}`);
  assert.equal(dots.get(20).gen, dots.get(6).gen - 1, "Frank's parents are a row above him");
  assert.ok(Math.abs((dots.get(20).x + dots.get(21).x) / 2 - dots.get(6).x) < 120, "over Frank");
  const clara = families.filter((f) => f.parents.includes(3)).map((f) => [f.parents, f.children.sort()]);
  assert.deepEqual(clara.sort(), [[[3, 4], [5]], [[3, 6], [7, 8]]]);
});

test("overview: trees biggest first, a smaller tree tied by friendship, everyone unlinked in the pool by photos", () => {
  const people = Array.from({ length: 15 }, (_, i) => ({ id: i + 1, photos: i, inTree: i + 1 !== 15 || true }));
  people.push({ id: 16, photos: 50, inTree: false }, { id: 17, photos: 2 });
  const o = overview(ix, people, { year, name: (id) => ({ 14: "Ned Other", 15: "Ora Other" })[id] || `P${id}` });
  assert.equal(o.trees[0].ids.length, 11);
  const ned = o.trees.find((t) => t.ids.includes(14));
  assert.equal(ned.name, "Other family");
  assert.deepEqual([ned.tie.from, ned.tie.to, ned.tie.label], [1, 14, "friend"]);
  const lou = o.trees.find((t) => t.ids.includes(12));
  assert.deepEqual([lou.ids, lou.tie.label], [[12], "neighbor"]);
  assert.deepEqual(o.pool, [13, 17], "16 isn't in the family tree");
  assert.equal(treeName([1, 2], (x) => ["", "Ann", "Bob"][x], 1), "Ann's family");
});

test("tree dots: a child always sits below every parent, even when the walk reaches them level or above", () => {
  // 70 is parent of 71; 71's partner 72 is 70's parent. The walk from either end puts someone level with a parent.
  const odd = indexLinks([[1, "parent", 70, 71, "birth"], [2, "partner", 71, 72, "married"], [3, "parent", 72, 70, "birth"]]);
  const { dots } = treeDots(odd, [70, 71, 72], { year: () => null, dx: 60 });
  for (const [p, c] of [[70, 71], [72, 70]]) assert.ok(dots.get(c).y > dots.get(p).y, `${c} below ${p}`);
});

test("tree dots: each couple's children are centred under them, and families pack without overlapping", () => {
  // 80+81 have 82, 83, 84; 82+85 have 86, 87, 88; 84 alone has 89.
  const t = indexLinks([[1, "partner", 80, 81, "married"], [2, "partner", 82, 85, "married"],
    ...[82, 83, 84].flatMap((c, i) => [[10 + i, "parent", 80, c, "birth"], [20 + i, "parent", 81, c, "birth"]]),
    ...[86, 87, 88].flatMap((c, i) => [[30 + i, "parent", 82, c, "birth"], [40 + i, "parent", 85, c, "birth"]]), [50, "parent", 84, 89, "birth"]]);
  const ids = [80, 81, 82, 83, 84, 85, 86, 87, 88, 89];
  const { dots } = treeDots(t, ids, { year: (x) => x, dx: 100 });
  const x = (id) => dots.get(id).x, mid = (...xs) => (Math.min(...xs) + Math.max(...xs)) / 2;
  assert.equal(mid(x(82), x(83), x(84)), (x(80) + x(81)) / 2, "the root couple over their children");
  assert.equal(mid(x(86), x(87), x(88)), (x(82) + x(85)) / 2, "a couple over theirs");
  assert.equal(x(89), x(84), "one parent's only child right under them");
  const rows = new Map();
  for (const id of ids) { const g = dots.get(id).gen; rows.set(g, [...(rows.get(g) || []), x(id)].sort((a, b) => a - b)); }
  for (const xs of rows.values()) for (let i = 1; i < xs.length; i++) assert.ok(xs[i] - xs[i - 1] >= 100, `row ${xs}`);
});

test("with no dates a former spouse comes first; each partner has a line of their own, nested so they never cross", () => {
  const t = indexLinks([[1, "partner", 90, 91, "married"], [2, "partner", 90, 92, "former"]]);
  assert.deepEqual(partnersInOrder(t, 90).map((p) => p.id), [92, 91]);
  const f = focusLayout(t, 90);
  const ps = f.lines.filter((l) => /partner/.test(l.kind));
  assert.deepEqual(ps.map((l) => l.kind), ["partner former", "partner"]);
  const at = (d) => /^M([-\d.]+),([-\d.]+)/.exec(d).slice(1).map(Number);
  assert.equal(at(ps[0].d)[1], at(ps[1].d)[1], "both start at the person");
  assert.ok(at(ps[1].d)[0] < at(ps[0].d)[0], "the later partner's line runs outside the earlier one's");
});

test("family view: lines from the person and partners to their children never cross, whichever family is bigger", () => {
  // 90's partners 91 and 92 (in that order). One of them has one child with 90; the other has two, who have three
  // children each, so that family is tall enough to reach past the other partner's line if it were centred badly.
  const fixture = (big, small) => indexLinks([[1, "partner", 90, 91, "married"], [2, "partner", 90, 92, "married"],
    [3, "parent", 90, 93, "birth"], [4, "parent", small, 93, "birth"], [5, "parent", 90, 94, "birth"], [6, "parent", big, 94, "birth"], [7, "parent", 90, 95, "birth"], [8, "parent", big, 95, "birth"],
    ...[100, 101, 102].map((c, i) => [20 + i, "parent", 94, c, "birth"]), ...[103, 104, 105].map((c, i) => [30 + i, "parent", 95, c, "birth"])]);
  for (const [big, small] of [[92, 91], [91, 92]]) {
    const t = fixture(big, small);
    assert.deepEqual(partnersInOrder(t, 90).map((p) => p.id), [91, 92]);
    const f = focusLayout(t, 90);
    // Only the lines out to the children ("M sx,sy H xm V y H x"), not the grandchildren's.
    const segs = f.lines.filter((l) => l.kind === "blood" && f.cards.some((c) => c.depth === 1 && l.d.endsWith(`H${c.x}`))).map((l) => l.d.match(/[-\d.]+/g).map(Number));
    assert.equal(segs.length, 3);
    const hs = [], vs = [];
    for (const [sx, sy, xm, y, x] of segs) { hs.push([Math.min(sx, xm), Math.max(sx, xm), sy]); vs.push([xm, Math.min(sy, y), Math.max(sy, y)]); hs.push([xm, x, y]); }
    for (const [vx, y1, y2] of vs) for (const [x1, x2, hy] of hs)
      assert.ok(!(vx > x1 + 0.5 && vx < x2 - 0.5 && hy > y1 + 0.5 && hy < y2 - 0.5), `big family with ${big}: vertical at ${vx} (${y1} to ${y2}) crosses ${x1}-${x2} at ${hy}`);
  }
});

test("focus view: groups of friends and neighbours sit in boxes under the friends, each with a line", async () => {
  const { focusLayout, GW, GH } = await import("../public/js/lib/tree.js");
  const ix2 = indexLinks([[1, "friend", 1, 2, null, "neighbor", null, null]]);
  const f = focusLayout(ix2, 1, { groups: [{ id: 7, title: "The Smiths · neighbours", sub: "3 people", faces: [3, 4, 5, 6, 8, 9] }, { id: 8, title: "Church", sub: "tied to them", faces: [] }] });
  assert.equal(f.groups.length, 2);
  const friend = f.cards.find((c) => c.role === "friend");
  const [a, b] = f.groups;
  assert.ok(a.y > friend.y + 56, "below the friend");
  assert.ok(b.y >= a.y + GH, "stacked");
  assert.equal(a.w, GW);
  assert.equal(a.faces.length, 5, "at most five faces");
  assert.equal(f.lines.filter((l) => l.kind === "friend").length, 3);
  assert.ok(f.box.y + f.box.h >= b.y + GH, "the view includes them");
  assert.deepEqual(focusLayout(ix2, 1).groups, []);
});

test("map overview: a group of friends and neighbours is a bubble of its own, tied into a tree, its people out of the pool", async () => {
  const { indexCircles } = await import("../public/js/lib/circles.js");
  // Ann+Bob (a couple, the main tree); Dan, Eve and Gus Smith in the group "neighbours", Gus Eve's child (their own
  // little tree); Cat in the group too but also Ann's child; Fay in nothing.
  const ix2 = indexLinks([[1, "partner", 1, 2], [2, "parent", 1, 3], [3, "parent", 5, 7]]);
  const cx = indexCircles({ circles: [[9, "The Smiths", "neighbours"]], members: [[1, 9, 4, null], [2, 9, 5, null], [3, 9, 7, null], [4, 9, 3, "babysat"]], ties: [[1, 9, null, 1, 1]] });
  const people = [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id, photos: 1 }));
  const o = overview(ix2, people, { circles: cx });
  assert.deepEqual(o.trees.map((t) => t.ids.slice().sort()), [[1, 2, 3]], "Eve and Gus's tree is drawn in the group, not as a tree");
  assert.deepEqual(o.pool, [6], "group members leave the pool");
  assert.equal(o.circles.length, 1);
  const c = o.circles[0];
  assert.deepEqual(c.own.slice().sort(), [4, 5, 7]);
  assert.deepEqual(c.elsewhere, [3], "Cat is drawn in the Palmer tree; the group names her");
  assert.deepEqual(c.tie, { from: 1, label: "neighbours", household: true, member: null });
  // Without groups, nothing changes.
  const plain = overview(ix2, people);
  assert.deepEqual(plain.circles, []);
  assert.equal(plain.trees.length, 2);
});

test("the Map's main tree is named from the site's title, with the surname rule as the fallback", () => {
  for (const [title, want] of [["Myers Family Photos", "Myers family"], ["Palmer Photo Gallery", "Palmer family"], ["Dog Photos (test site)", "Dog family"], ["Family Photos (test)", ""], ["The Joneses' Album", "Joneses' family"],
    ["Our Family Photos", ""], ["Family Photos", ""], ["Photos", ""], ["", ""], [undefined, ""]]) assert.equal(siteTreeName(title), want, String(title));
  // Focused and other trees keep the surname rule.
  assert.equal(treeName([1, 2, 3], (x) => ["", "Ann Lee", "Bob Lee", "Cy Fox"][x], 1), "Lee family");
});

test("map tie lines: bubbles order by anchor height, and lines take distinct gutter lanes around the tree without crossing", () => {
  const dots = new Map([
    [1, { x: 0, y: 0 }], [2, { x: 100, y: 0 }],
    [3, { x: 0, y: 112 }], [4, { x: 100, y: 112 }], [5, { x: 200, y: 112 }],
    [6, { x: 100, y: 224 }],
  ]);
  const items = [
    { key: "low", tie: { from: 6 } },
    { key: "none", tie: null },
    { key: "top-left-a", tie: { from: 1 } },
    { key: "mid", tie: { from: 5 } },
    { key: "top-left-b", tie: { from: 1 } },
    { key: "top-right", tie: { from: 2 } },
  ];
  const ordered = orderMapBubbles(items, dots);
  assert.deepEqual(ordered.map((x) => x.key), ["top-left-a", "top-left-b", "top-right", "mid", "low", "none"]);

  // Tie routes for the ordered tied bubbles (five bubbles stacked every 96px starting at y = 18).
  const ties = ordered.filter((x) => x.tie).map((x, i) => ({ key: x.key, from: x.tie.from, targetY: 18 + i * 96 }));
  const routes = mapTieRoutes(dots, ties, { bx: 420, treeRight: 244, R: TREE_SIZE.R });
  assert.equal(routes.length, 5);

  // Distinct start points for lines leaving the same dot (person 1) and distinct gutter lanes for all five.
  const p1Starts = routes.filter((r) => r.from === 1).map((r) => r.points[0].join(","));
  assert.equal(new Set(p1Starts).size, 2);
  assert.equal(new Set(routes.map((r) => r.laneX)).size, 5);

  // Build segments from each route's waypoints and check: no shared stretches, no hits on other dots, and no crossings.
  const segs = routes.flatMap((r) => r.points.slice(1).map((pt, i) => ({
    fam: String(r.key), kind: "friend", x1: r.points[i][0], y1: r.points[i][1], x2: pt[0], y2: pt[1],
  })));
  assert.deepEqual(segmentOverlaps(segs), []);
  assert.deepEqual(segmentsThroughDots(segs, dots, TREE_SIZE.R), []);

  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const a = segs[i], b = segs[j];
    if (a.fam === b.fam) continue;
    const ah = Math.abs(a.y1 - a.y2) < 0.5, bh = Math.abs(b.y1 - b.y2) < 0.5;
    if (ah === bh) continue;
    const [h, v] = ah ? [a, b] : [b, a];
    const hx1 = Math.min(h.x1, h.x2), hx2 = Math.max(h.x1, h.x2);
    const vy1 = Math.min(v.y1, v.y2), vy2 = Math.max(v.y1, v.y2);
    assert.ok(!(v.x1 > hx1 + 0.5 && v.x1 < hx2 - 0.5 && h.y1 > vy1 + 0.5 && h.y1 < vy2 - 0.5),
      `${a.fam} crosses ${b.fam} at (${v.x1}, ${h.y1})`);
  }
});

test("map tie lines: upward and multi-tie free-right routes stay separated and non-overlapping", () => {
  const dots = new Map([[1, { x: 0, y: 0 }], [2, { x: 100, y: 224 }]]);
  const ties = [
    { key: "a", from: 1, targetY: 18 },
    { key: "b", from: 1, targetY: 114 },
    { key: "c", from: 1, targetY: 210 },
    { key: "d", from: 2, targetY: 160 }, // upward from y=224 to y=160
  ];
  const routes = mapTieRoutes(dots, ties, { bx: 340, treeRight: 144 });
  assert.equal(new Set(routes.filter((r) => r.from === 1).map((r) => r.points[0].join(","))).size, 3);
  assert.equal(new Set(routes.map((r) => r.laneX)).size, 4);
  const segs = routes.flatMap((r) => r.points.slice(1).map((pt, i) => ({
    fam: String(r.key), kind: "friend", x1: r.points[i][0], y1: r.points[i][1], x2: pt[0], y2: pt[1],
  })));
  assert.deepEqual(segmentOverlaps(segs), []);
  assert.deepEqual(segmentsThroughDots(segs, dots, TREE_SIZE.R), []);
});

test("map left/right split: fewer-blocker side wins, same-person ties stay together, and left gutter routes never cross", () => {
  // Row 0: 1 (x=200) and 2 (x=300) -> 1 has 0 left / 1 right (left), 2 has 1 left / 0 right (right).
  // Row 112: 3 (x=0), 4 (x=100), 5 (x=200), 6 (x=300), 7 (x=400) -> 3 & 4 go left (0 & 1 left blockers), 6 & 7 go right,
  // 5 has 2 left / 2 right at midX=200 -> right.
  const dots = new Map([
    [1, { x: 200, y: 0 }], [2, { x: 300, y: 0 }],
    [3, { x: 0, y: 112 }], [4, { x: 100, y: 112 }], [5, { x: 200, y: 112 }], [6, { x: 300, y: 112 }], [7, { x: 400, y: 112 }],
  ]);
  const items = [
    { key: "p3", tie: { from: 3 } },
    { key: "p1-a", tie: { from: 1 } },
    { key: "p7", tie: { from: 7 } },
    { key: "p4-a", tie: { from: 4 } },
    { key: "p1-b", tie: { from: 1 } },
    { key: "p4-b", tie: { from: 4 } },
    { key: "p2", tie: { from: 2 } },
    { key: "p5", tie: { from: 5 } },
    { key: "untied-1", tie: null },
    { key: "untied-2", tie: null },
  ];
  const { left, right } = splitMapBubbles(items, dots);
  // Person 1's two ties both go left; on row 112 inner person 4 comes before outer person 3 so left-going stems don't cross.
  assert.deepEqual(left.map((x) => x.key), ["p1-a", "p1-b", "p4-a", "p4-b", "p3"]);
  // Right started with 3 tied items vs 5 on left, so both untied bubbles balance onto the shorter right column.
  assert.deepEqual(right.map((x) => x.key), ["p2", "p5", "p7", "untied-1", "untied-2"]);

  const ys = placeMapColumn(left.map(() => 72), left.map((x) => dots.get(x.tie.from).y), 560);
  assert.equal(ys[0], 0);
  assert.ok(ys.every((y, i) => i === 0 || y >= ys[i - 1] + 96), "non-overlapping");

  const leftTies = left.map((x, i) => ({ key: x.key, from: x.tie.from, targetY: ys[i] + 18 }));
  const leftRoutes = mapTieRoutes(dots, leftTies, { side: "left", bx: -180, treeEdge: -44, R: TREE_SIZE.R });
  assert.equal(leftRoutes.length, 5);
  assert.equal(new Set(leftRoutes.filter((r) => r.from === 1).map((r) => r.points[0].join(","))).size, 2);
  assert.equal(new Set(leftRoutes.filter((r) => r.from === 4).map((r) => r.points[0].join(","))).size, 2);
  assert.equal(new Set(leftRoutes.map((r) => r.laneX)).size, 5);
  assert.ok(leftRoutes.every((r) => r.laneX < -44 && r.laneX > -180));

  const segs = leftRoutes.flatMap((r) => r.points.slice(1).map((pt, i) => ({
    fam: String(r.key), kind: "friend", x1: r.points[i][0], y1: r.points[i][1], x2: pt[0], y2: pt[1],
  })));
  assert.deepEqual(segmentOverlaps(segs), []);
  assert.deepEqual(segmentsThroughDots(segs, dots, TREE_SIZE.R), []);
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const a = segs[i], b = segs[j];
    if (a.fam === b.fam) continue;
    const ah = Math.abs(a.y1 - a.y2) < 0.5, bh = Math.abs(b.y1 - b.y2) < 0.5;
    if (ah === bh) continue;
    const [h, v] = ah ? [a, b] : [b, a];
    const hx1 = Math.min(h.x1, h.x2), hx2 = Math.max(h.x1, h.x2);
    const vy1 = Math.min(v.y1, v.y2), vy2 = Math.max(v.y1, v.y2);
    assert.ok(!(v.x1 > hx1 + 0.5 && v.x1 < hx2 - 0.5 && h.y1 > vy1 + 0.5 && h.y1 < vy2 - 0.5),
      `left ${a.fam} crosses ${b.fam} at (${v.x1}, ${h.y1})`);
  }

  // placeMapColumn aligns bubbles directly beside lower anchors when room allows, and pulls up to stay within treeH.
  assert.deepEqual(placeMapColumn([72, 72], [224, 336], 560), [206, 318]);
  const pulled = placeMapColumn([72, 72, 72], [560, 560, 560], 560);
  assert.equal(pulled[2] + 72, 560);
});
