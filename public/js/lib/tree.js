// Layouts for the Family page, as plain shapes (cards, dots, lines, labels) in page units; family-page.js draws them.
// Pure, so they're tested without a browser. The rules come from the design review for issue #20:
// - Parent lines reach the blood relative only; partners hang off them with a labelled link.
// - Partners go in time order, each later one indented a step further, and that couple's children branch from the
//   partner's card with the same indent, so first and second families read apart.
// - The view stays anchored on the person in focus: a partner is selected in place, and "+ their family" is the
//   explicit way into a partner's own family.
import { parentsOf, childrenOf, partnersOf, siblingsOf, generations, descendantsOf, trees } from "./family.js";
import { cap } from "./words.js";

export const CW = 184, CH = 56; // card size
const GAP = 92; // between columns
const IN = 18; // indent per later partner
const PV = 46; // vertical gap above each partner card

/** How a partner link reads on the partner's card. */
export function partnerWord(subtype) {
  return { married: "spouse", former: "former spouse", widowed: "spouse, widowed", partner: "partner" }[subtype] || "partner";
}

/**
 * Partners of id in time order, then anyone id has a child with who isn't a partner ("co-parent"):
 * [{ id, link | null, word }]. `year(id)` gives a birth year or null; a couple's year is its start, else its first child's.
 */
export function partnersInOrder(ix, id, year = () => null) {
  const kids = childrenOf(ix, id);
  const firstKid = (other) => Math.min(...kids.filter((c) => parentsOf(ix, c).includes(other)).map((c) => year(c) ?? 9999), 9999);
  const startYear = (l) => Number(/\d{4}/.exec(l?.start || "")?.[0]) || null;
  const list = (ix.partners.get(id) || []).map(({ id: other, link }) => ({ id: other, link, word: partnerWord(link.subtype), y: startYear(link) ?? firstKid(other) }));
  const known = new Set(list.map((p) => p.id));
  for (const c of kids) for (const p of parentsOf(ix, c)) if (p !== id && !known.has(p)) { known.add(p); list.push({ id: p, link: null, word: "co-parent", y: firstKid(p) }); }
  // With no dates to go on, a couple that ended (divorced or separated) comes before one that didn't: it most likely
  // came first, and in the Family view a lower partner's line runs past the ones above, so the dotted line stays short.
  const ended = (p) => (p.link?.subtype === "former" ? 0 : 1);
  return list.sort((a, b) => (a.link ? 0 : 1) - (b.link ? 0 : 1) || a.y - b.y || ended(a) - ended(b) || a.id - b.id).map(({ y, ...p }) => p);
}

const MAX_DEPTH = 12;
/** child, grandchild, great-grandchild, great-great-grandchild, 3× great-grandchild… */
export function descendantWord(depth) {
  if (depth <= 1) return "child";
  if (depth === 2) return "grandchild";
  return depth <= 4 ? `${"great-".repeat(depth - 2)}grandchild` : `${depth - 2}× great-grandchild`;
}
function descendantHeading(depth) {
  const w = descendantWord(depth).replace(/child$/, "children");
  return cap(w);
}

const byYear = (year) => (a, b) => (year(a) ?? 9999) - (year(b) ?? 9999) || a - b;

/**
 * The focus view around one person: grandparents and parents to the left, the person in the middle with their
 * siblings above and their partners stacked below (each later one indented), children to the right grouped by the
 * partner they're with, grandchildren beyond, friends below the partners.
 * Returns { cards: [{ id, x, y, role, dim?, sub? }], lines: [{ d, kind: 'blood'|'partner'|'friend' }],
 *   labels: [{ x, y, text, kind, anchor }], actions: [{ x, y, w, h, text, act: { type, id, kind? } }],
 *   groups: [{ id, x, y, w, h, title, sub, faces }], box }.
 * x, y are a card's top-left corner. `year(id)` is a birth year or null, for ordering. `groups` are the groups of
 * friends and neighbours they belong with ([{ id, title, sub, faces: [person ids] }]), each a box under the friends.
 */
export const GW = CW + 56, GH = 92; // a group's box
export function focusLayout(ix, id, { year = () => null, groups: circles = [] } = {}) {
  const boxes = [];
  const cards = [], lines = [], labels = [], actions = [];
  const colX = (k) => k * (CW + GAP);
  const card = (cid, x, y, role, extra = {}) => cards.push({ id: cid, x, y, role, ...extra });
  const line = (d, kind = "blood") => lines.push({ d, kind });
  const label = (x, y, text, kind = "muted", anchor = "middle") => labels.push({ x, y, text, kind, anchor });

  // Parents and grandparents, to the left.
  const ps = parentsOf(ix, id).sort(byYear(year));
  const yP = ps.length === 1 ? [0] : [-112, 112];
  ps.forEach((p, i) => {
    const gps = parentsOf(ix, p).sort(byYear(year));
    gps.forEach((q, j) => {
      const y = gps.length === 1 ? yP[i] - CH / 2 : j ? yP[i] + 4 : yP[i] - CH - 4;
      line(`M${colX(-2) + CW},${y + CH / 2}H${colX(-1) - 30}V${yP[i]}H${colX(-1)}`);
      card(q, colX(-2), y, "grandparent");
    });
    line(`M${colX(-1) + CW},${yP[i]}H${colX(0) - 32}V0H${colX(0)}`);
    card(p, colX(-1), yP[i] - CH / 2, "parent");
  });
  if (ps.length < 2) {
    const y = ps.length ? yP[0] + CH / 2 + 24 : -CH / 2;
    actions.push({ x: colX(-1), y, w: CW, h: ps.length ? 34 : CH, text: "+ Add a parent", act: { type: "add", id, kind: "parent" } });
  }

  // The person, siblings above.
  card(id, colX(0), -CH / 2, "focus");
  const { full, half } = siblingsOf(ix, id);
  const sibs = [...full.map((s) => [s, null]), ...half.map((s) => [s, "half-sibling"])].sort((a, b) => byYear(year)(a[0], b[0]));
  sibs.forEach(([s, sub], i) => card(s, colX(0), -CH / 2 - 30 - (sibs.length - i) * (CH + 10), "sibling", { dim: true, sub }));
  if (sibs.length) label(colX(0) + CW / 2, -CH / 2 - 30 - sibs.length * (CH + 10) - 10, "Brothers and sisters");

  // Partners below, in time order, each indented a step further.
  const prt = partnersInOrder(ix, id, year);
  const px = (i) => colX(0) + IN * (i + 1);
  const py = (i) => CH / 2 + PV + i * (CH + PV);
  prt.forEach((p, i) => {
    const y = py(i);
    // A line of its own from the person to each partner, side by side: a later partner's further out, so they nest and
    // never cross, and nobody seems to hang off an earlier partner.
    const lx = colX(0) + 10 - i * Math.min(6, 9 / Math.max(1, prt.length - 1));
    line(`M${lx},${CH / 2}V${y + CH / 2}H${px(i)}`, p.link?.subtype === "former" ? "partner former" : "partner");
    label(px(i) + 8, y - 8, p.word, "partner", "start");
    card(p.id, px(i), y, "partner");
    if (parentsOf(ix, p.id).length || siblingsOf(ix, p.id).full.length)
      actions.push({ x: px(i), y: y + CH + 4, w: CW, h: 20, text: "+ their family", act: { type: "focus", id: p.id }, link: true });
  });
  const belowPartners = prt.length ? py(prt.length - 1) + CH + (prt.some((p, i) => actions.some((a) => a.act.id === p.id && a.y === py(i) + CH + 4)) ? 26 : 0) : CH / 2;

  // Children, grouped by the partner they're with (from that partner's card), then those with no other parent here.
  const kids = childrenOf(ix, id);
  const groups = prt.map((p, i) => ({ k: IN * (i + 1), src: [px(i) + CW, py(i) + CH / 2], kids: kids.filter((c) => parentsOf(ix, c).includes(p.id)) }));
  groups.unshift({ k: 0, src: [colX(0) + CW, 0], kids: kids.filter((c) => !parentsOf(ix, c).some((q) => q !== id)) });
  for (const g of groups) g.kids.sort(byYear(year));
  const used = groups.filter((g) => g.kids.length);
  // Descendants to full depth: each person gets the height of everyone below them, and sits in the middle of it.
  // (seen guards against a loop in bad data; MAX_DEPTH keeps a runaway tree on the page.)
  const seen = new Set([id]);
  const below = (c, depth) => (depth < MAX_DEPTH ? childrenOf(ix, c).filter((k) => !seen.has(k)).sort(byYear(year)) : []);
  const heights = new Map(), under = new Map(); // under: the children counted in each person's height
  const hOf = (c, depth) => {
    if (heights.has(c)) return heights.get(c);
    seen.add(c);
    const ks = below(c, depth);
    under.set(c, ks);
    const h = ks.length ? ks.reduce((n, k) => n + hOf(k, depth + 1), 0) : CH + 12;
    heights.set(c, h);
    return h;
  };
  for (const g of used) g.kids = g.kids.filter((c) => !seen.has(c) && (hOf(c, 1), true));
  used.splice(0, used.length, ...used.filter((g) => g.kids.length));
  // Each family is centred on the card it comes from, as far as the one above allows: stacked in order, none reaches
  // past a lower partner's line, so with the upper families' verticals further right no two lines cross.
  let y0 = -Infinity;
  const lay = (c, depth, top, k, from) => {
    const h = heights.get(c), cy = top + h / 2 - CH / 2, x = colX(depth) + k;
    line(from(x, cy + CH / 2));
    card(c, x, cy, descendantWord(depth), { depth });
    let t = top;
    for (const kid of under.get(c)) {
      lay(kid, depth + 1, t, k, (kx, ky) => `M${x + CW},${cy + CH / 2}H${kx - 28}V${ky}H${kx}`);
      t += heights.get(kid);
    }
  };
  used.forEach((g, gi) => {
    const xm = colX(1) - 20 - gi * 12;
    const hg = g.kids.reduce((m, c) => m + heights.get(c), 0);
    y0 = Math.max(y0, g.src[1] - hg / 2);
    for (const c of g.kids) {
      lay(c, 1, y0, g.k, (x, y) => `M${g.src[0]},${g.src[1]}H${xm}V${y}H${x}`);
      y0 += heights.get(c);
    }
    y0 += 22;
  });

  // Friends, below the partners, in their own colour.
  const fr = ix.friends.get(id) || [];
  const fy0 = belowPartners + 46;
  fr.forEach(({ id: f, link }, i) => {
    const y = fy0 + i * (CH + 32);
    line(`M${colX(0)},${16}H${colX(0) - 14}V${y + CH / 2}H${colX(0)}`, "friend");
    label(colX(0) + 8, y - 8, link.label || "friend", "friend", "start");
    card(f, colX(0), y, "friend");
  });

  // Groups of friends and neighbours, below the friends: a box each, in the friends' colour.
  const gy0 = fy0 + fr.length * (CH + 32) + (fr.length ? 8 : 0);
  if (circles.length) label(colX(0) + 8, gy0 - 8, circles.length === 1 ? "connection" : "connections", "friend", "start");
  circles.forEach((g, i) => {
    const y = gy0 + i * (GH + 16);
    line(`M${colX(0)},${16}H${colX(0) - 22}V${y + GH / 2}H${colX(0)}`, "friend");
    boxes.push({ id: g.id, x: colX(0), y, w: GW, h: GH, title: g.title, sub: g.sub || "", faces: (g.faces || []).slice(0, 5) });
  });

  const top = Math.min(...cards.map((c) => c.y), ...actions.map((a) => a.y)) - 30;
  for (const [t, k, role] of [["Grandparents", -2, "grandparent"], ["Parents", -1, "parent"]])
    if (cards.some((c) => c.role === role)) label(colX(k) + CW / 2, top, t);
  for (let d = 1; cards.some((c) => c.depth === d); d++) label(colX(d) + CW / 2, top, descendantHeading(d));
  return { cards, lines, labels, actions, groups: boxes, box: bounds(cards, [...actions, ...boxes], labels) };
}

function bounds(cards, actions = [], labels = []) {
  const xs = [...cards.flatMap((c) => [c.x, c.x + CW]), ...actions.flatMap((a) => [a.x, a.x + a.w]), ...labels.map((l) => l.x)];
  const ys = [...cards.flatMap((c) => [c.y, c.y + CH]), ...actions.flatMap((a) => [a.y, a.y + a.h]), ...labels.map((l) => l.y - 14)];
  if (!xs.length) return { x: -100, y: -100, w: 200, h: 200 };
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** The person a tree starts from: no parents in it, the most descendants, then the earliest born, then the most photos. */
export function treeRoot(ix, group, { year = () => null, photos = () => 0 } = {}) {
  const tops = group.filter((x) => !parentsOf(ix, x).length);
  const score = (x) => descendantsOf(ix, x).size;
  return (tops.length ? tops : group).slice().sort((a, b) => score(b) - score(a) || (year(a) ?? 9999) - (year(b) ?? 9999) || photos(b) - photos(a) || a - b)[0];
}

/**
 * The name for the Map's main tree, from the site's own title ("Myers Family Photos" -> "Myers family", "Palmer Gallery" ->
 * "Palmer family"): the Map isn't filtered, so its one big tree is the site's family. "" when the title says nothing
 * ("Family Photos", "Photos"), and the caller falls back to treeName.
 */
export function siteTreeName(title) {
  let w = String(title || "").replace(/\s*\([^)]*\)\s*$/, "").trim().split(/\s+/).filter(Boolean); // "Dog Photos (test site)" -> "Dog Photos"
  while (w.length && /^(photos?|pictures?|pics|gallery|galleries|albums?|archive|site|the|our|my)$/i.test(w[w.length - 1])) w.pop();
  while (w.length && /^(the|our|my)$/i.test(w[0])) w.shift();
  if (w.length && /^family$/i.test(w[w.length - 1])) w.pop();
  const rest = w.join(" ");
  return rest && !/^(family|families)$/i.test(rest) ? `${rest} family` : "";
}

/** A tree's name: the surname most of its people share ("Example family"), else its root's name. */
export function treeName(group, name, root) {
  const counts = new Map();
  for (const x of group) {
    const w = String(name(x) || "").trim().split(/\s+/);
    if (w.length > 1) counts.set(w[w.length - 1], (counts.get(w[w.length - 1]) || 0) + 1);
  }
  const best = [...counts].sort((a, b) => b[1] - a[1])[0];
  return best && best[1] >= 2 ? `${best[0]} family` : `${name(root)}'s family`;
}

/** A person and their partners left to right: with two or more, the person goes between the first and the rest, so each of
 * the first two couples is side by side (a plain line, a drop from its middle) and no link has to arc over another person. */
export const arrange = (x, prt) => (prt.length >= 2 ? [prt[0], x, ...prt.slice(1)] : [x, ...prt]);

/**
 * Dots for one tree, a row per generation: each person under their parents, partners side by side.
 * Returns { dots: Map id -> { x, y, gen }, lines: [{ a, b, kind: 'blood'|'partner' }], root }.
 */
export function treeDots(ix, group, { year = () => null, photos = () => 0, dx = 64, dy = 84 } = {}) {
  const inGroup = new Set(group);
  const root = treeRoot(ix, group, { year, photos });
  const { gen } = generations(ix, root);
  // The walk can put a child level with or above a parent (say, a partner of someone a generation off). Push each
  // such child below its lowest parent, so no parent line runs sideways or up. Bounded, in case the links loop.
  for (let pass = 0, moved = true; moved && pass < group.length; pass++) {
    moved = false;
    for (const c of group) for (const p of parentsOf(ix, c)) {
      if (inGroup.has(p) && gen.has(p) && (gen.get(c) ?? -Infinity) <= gen.get(p)) { gen.set(c, gen.get(p) + 1); moved = true; }
    }
  }
  // Order: a walk from the root, partners straight after their person, children in birth order.
  const seq = new Map();
  const visit = (x) => {
    if (seq.has(x) || !inGroup.has(x)) return;
    seq.set(x, seq.size);
    const prt = partnersInOrder(ix, x, year).map((p) => p.id).filter((p) => inGroup.has(p));
    for (const p of prt) if (!seq.has(p)) seq.set(p, seq.size);
    for (const c of childrenOf(ix, x).sort(byYear(year))) visit(c);
    for (const p of prt) for (const c of childrenOf(ix, p).sort(byYear(year))) visit(c);
  };
  visit(root);
  // Anyone the walk didn't reach (an in-law's parents), from the top generation down.
  for (const x of group.slice().sort((a, b) => (gen.get(a) ?? 0) - (gen.get(b) ?? 0) || a - b)) visit(x);

  const rows = new Map();
  for (const x of group) { const g = gen.get(x) ?? 0; if (!rows.has(g)) rows.set(g, []); rows.get(g).push(x); }
  const order = [...rows.keys()].sort((a, b) => a - b);
  const min = order[0] ?? 0;
  const X = new Map();
  // A row is laid out in blocks: someone with family above, then their partners who have none here (in time order).
  // Blocks are ordered by where they'd like to be (under their parents), then pushed apart to at least dx.
  const place = (row, target, anchored, recentre = true) => {
    const inRow = new Set(row), taken = new Set(), blocks = [];
    const order = row.slice().sort((a, b) => (anchored(a) ? 0 : 1) - (anchored(b) ? 0 : 1) || target(a) - target(b) || (seq.get(a) ?? 1e9) - (seq.get(b) ?? 1e9));
    for (const x of order) {
      if (taken.has(x)) continue;
      const others = partnersInOrder(ix, x, year).map((p) => p.id).filter((p) => inRow.has(p) && !taken.has(p) && !anchored(p));
      const members = arrange(x, others);
      members.forEach((m) => taken.add(m));
      blocks.push({ members, lead: x, t: target(x), s: seq.get(x) ?? 1e9 });
    }
    blocks.sort((a, b) => a.t - b.t || a.s - b.s);
    let next = -Infinity;
    const pos = [];
    for (const b of blocks) {
      const start = Math.max(b.t - ((b.members.length - 1) * dx) / 2, next);
      b.start = start;
      b.members.forEach((m, i) => pos.push([m, start + i * dx]));
      next = start + b.members.length * dx;
    }
    // Centre the row on where it wanted to be.
    const want = blocks.reduce((n, b) => n + b.t, 0) / blocks.length;
    const got = blocks.reduce((n, b) => n + b.start + (b.members.length - 1) * dx / 2, 0) / blocks.length;
    for (const [m, x] of pos) X.set(m, x + (recentre ? want - got : 0));
  };
  const rootRow = gen.get(root) ?? 0;
  const mean = (xs) => xs.reduce((n, v) => n + v, 0) / xs.length;
  // Downwards from the root, a tidy tree: each person with their partners beside them (in time order) is a unit; the
  // units below are packed side by side as tightly as every row allows, and each family's children are centred under
  // where their line drops from (between the couple, or the one parent). Anyone it doesn't reach is placed later.
  const claimed = new Set();
  const lay = (x) => {
    const prt = partnersInOrder(ix, x, year).map((p) => p.id).filter((p) => inGroup.has(p) && !claimed.has(p) && p !== x);
    const members = [x, ...prt];
    members.forEach((m) => claimed.add(m));
    const slot = arrange(x, prt);
    const pos = new Map(members.map((m) => [m, slot.indexOf(m) * dx]));
    const left = new Map(), right = new Map();
    const ext = (g, lo, hi) => { left.set(g, Math.min(left.get(g) ?? Infinity, lo)); right.set(g, Math.max(right.get(g) ?? -Infinity, hi)); };
    members.forEach((m) => ext(gen.get(m) ?? 0, pos.get(m), pos.get(m)));
    // Families, left to right as the people are: a partner left of x first, then x's own, then the later partners'.
    // Side by side, the line drops between the two; a later partner's (an elbow over the ones between) from the partner.
    const joint = (p) => ({ drop: Math.abs(pos.get(p) - pos.get(x)) === dx ? (pos.get(p) + pos.get(x)) / 2 : pos.get(p), kids: childrenOf(ix, x).filter((c) => parentsOf(ix, c).includes(p)) });
    const own = (p) => ({ drop: pos.get(p), kids: childrenOf(ix, p).filter((c) => !parentsOf(ix, c).includes(x)) });
    const fams = [];
    if (prt.length >= 2) fams.push(own(prt[0]), joint(prt[0]));
    fams.push({ drop: pos.get(x), kids: childrenOf(ix, x).filter((c) => !parentsOf(ix, c).some((p) => p !== x && members.includes(p))) });
    for (const p of prt.slice(prt.length >= 2 ? 1 : 0)) fams.push(joint(p), own(p));
    const subs = [], drops = [];
    for (const f of fams) {
      const kids = f.kids.filter((c) => inGroup.has(c) && !claimed.has(c)).sort(byYear(year));
      if (kids.length) drops.push(f.drop);
      for (const c of kids) if (!claimed.has(c)) subs.push(lay(c));
    }
    if (!subs.length) return { pos, left, right };
    // Pack: each subtree as far left as every row it shares with those before it allows.
    const R = new Map(), shifts = [];
    for (const t of subs) {
      let sh = shifts.length ? -Infinity : 0;
      for (const [g, lo] of t.left) if (R.has(g)) sh = Math.max(sh, R.get(g) + dx - lo);
      if (sh === -Infinity) sh = 0;
      shifts.push(sh);
      for (const [g, hi] of t.right) R.set(g, Math.max(R.get(g) ?? -Infinity, hi + sh));
    }
    // Centre the children (their own dots, not their descendants) under the drops.
    const tops = subs.map((t, i) => [...t.pos.values()][0] + shifts[i]);
    const by = mean(drops) - (Math.min(...tops) + Math.max(...tops)) / 2;
    subs.forEach((t, i) => {
      const sh = shifts[i] + by;
      for (const [m, v] of t.pos) pos.set(m, v + sh);
      for (const [g, lo] of t.left) ext(g, lo + sh, t.right.get(g) + sh);
    });
    return { pos, left, right };
  };
  for (const [m, v] of lay(root).pos) X.set(m, v);
  // Upwards: over the children already placed.
  for (const g of order.filter((g) => g < rootRow).reverse()) {
    const row = rows.get(g);
    const want = new Map();
    for (const x of row) { const cs = childrenOf(ix, x).filter((c) => X.has(c)); if (cs.length) want.set(x, mean(cs.map((c) => X.get(c)))); }
    const anchored = (x) => childrenOf(ix, x).some((c) => X.has(c)) && !partnersOf(ix, x).some((p) => row.includes(p) && p < x && childrenOf(ix, p).some((c) => X.has(c)));
    for (const x of row) if (!want.has(x)) { const p = partnersOf(ix, x).find((q) => want.has(q)); if (p !== undefined) want.set(x, want.get(p) + 0.5); }
    if (want.size) place(row.filter((x) => want.has(x)), (x) => want.get(x), anchored);
  }
  // Whoever is left, bottom row up: over their children, else beside their partner or under their parents, else at
  // the row's end. Everyone already in the row keeps their place (it only moves to make room).
  for (let pass = 0; pass < 3 && group.some((x) => !X.has(x)); pass++) {
    for (const g of order.slice().reverse()) {
      const row = rows.get(g);
      if (row.every((x) => X.has(x))) continue;
      const want = new Map(row.filter((x) => X.has(x)).map((x) => [x, X.get(x)]));
      const end = () => Math.max(...[...want.values()], -dx) + dx;
      for (const x of row.filter((x) => !X.has(x))) {
        const cs = childrenOf(ix, x).filter((c) => X.has(c));
        const ps = parentsOf(ix, x).filter((p) => X.has(p));
        const pt = partnersOf(ix, x).find((q) => want.has(q));
        if (cs.length) want.set(x, mean(cs.map((c) => X.get(c))));
        else if (pt !== undefined) want.set(x, want.get(pt) + 0.5);
        else if (ps.length) want.set(x, mean(ps.map((p) => X.get(p))));
        else if (pass === 2) want.set(x, end());
      }
      // A partner placed after their person (both new) sits beside them.
      for (const x of row) if (!want.has(x)) { const pt = partnersOf(ix, x).find((q) => want.has(q)); if (pt !== undefined) want.set(x, want.get(pt) + 0.5); }
      const placed = row.filter((x) => want.has(x));
      place(placed, (x) => want.get(x), (x) => X.has(x) || childrenOf(ix, x).some((c) => X.has(c)), false);
    }
  }
  const dots = new Map(group.map((x) => [x, { x: X.get(x) ?? 0, y: ((gen.get(x) ?? 0) - min) * dy, gen: (gen.get(x) ?? 0) - min }]));
  const lines = [];
  // A couple who divorced or separated is a dotted line.
  for (const x of group) for (const { id: p, link } of ix.partners.get(x) || []) if (inGroup.has(p) && x < p) lines.push({ a: x, b: p, kind: link.subtype === "former" ? "partner former" : "partner" });
  // One family per set of parents: drawn as a single drop to a bar over their children.
  const fams = new Map();
  for (const c of group) {
    const ps = parentsOf(ix, c).filter((p) => inGroup.has(p)).sort((a, b) => a - b);
    if (!ps.length) continue;
    const k = ps.join(",");
    if (!fams.has(k)) fams.set(k, { parents: ps, children: [] });
    fams.get(k).children.push(c);
  }
  return { dots, lines, families: [...fams.values()], root };
}

/**
 * The overview map's pieces: every tree (people joined by parent or partner links, two or more), biggest first; for
 * each smaller tree, the friend link that ties it to a bigger one (to hang it from); and the unplaced pool: people in
 * the tree with no links at all, most photos first.
 * people: [{ id, photos, inTree }]. Returns { trees: [{ ids, root, name, tie: { from, to, label } | null }], pool: [ids],
 * circles: [...] }.
 * With `circles` (lib/circles.js indexCircles), each group of friends and neighbours is a bubble of its own:
 * { id, members, own: [members in no tree outside the group], elsewhere: [members in a tree], tie: { from, label,
 * household } | null (its first tie to someone in a tree) }. Its members aren't in the pool, and a tree made only of one
 * group's members (the start of a friend family tree) is drawn in the group's bubble, not as a tree of its own.
 */
export function overview(ix, people, { year = () => null, name = (id) => String(id), circles = null } = {}) {
  const photos = new Map(people.map((p) => [p.id, p.photos || 0]));
  const ids = people.filter((p) => p.inTree !== false).map((p) => p.id);
  const linked = (x) => parentsOf(ix, x).length || childrenOf(ix, x).length || partnersOf(ix, x).length || (ix.friends.get(x) || []).length;
  const groups = trees(ix, ids.filter(linked));
  const list = groups.map((g) => {
    const root = treeRoot(ix, g, { year, photos: (x) => photos.get(x) || 0 });
    return { ids: g, root, name: g.length === 1 ? name(g[0]) : treeName(g, name, root), tie: null };
  });
  // Tie each smaller tree to an earlier (bigger) one through a friend link, if it has one.
  const where = new Map();
  list.forEach((t, i) => t.ids.forEach((x) => where.set(x, i)));
  list.forEach((t, i) => {
    for (const x of t.ids) for (const { id: f, link } of ix.friends.get(x) || []) {
      const j = where.get(f);
      if (j !== undefined && j < i && !t.tie) t.tie = { from: f, to: x, label: link.label || "friend", tree: j };
    }
  });
  const inGroup = (x) => (circles?.of.get(x) || []).length > 0;
  const pool = ids.filter((x) => !linked(x) && !inGroup(x)).sort((a, b) => (photos.get(b) || 0) - (photos.get(a) || 0) || a - b);
  const bubbles = [];
  if (circles) {
    const visible = new Set(ids);
    // A tree whose people are all in one group belongs to that group's bubble.
    const inside = new Map(); // tree index -> group id
    list.forEach((t, i) => {
      const shared = (circles.of.get(t.ids[0]) || []).filter((g) => t.ids.every((x) => (circles.of.get(x) || []).includes(g)));
      if (shared.length) inside.set(i, shared[0]);
    });
    const treeOf = new Map();
    list.forEach((t, i) => { if (!inside.has(i)) t.ids.forEach((x) => treeOf.set(x, i)); });
    for (const g of circles.circles.values()) {
      const members = g.members.map((m) => m.id).filter((x) => visible.has(x));
      if (!members.length) continue;
      const t = g.ties.find((x) => treeOf.has(x.person));
      bubbles.push({ id: g.id, members, own: members.filter((x) => !treeOf.has(x)), elsewhere: members.filter((x) => treeOf.has(x)),
        tie: t ? { from: t.person, label: g.label || "friends", household: t.household, member: t.member } : null });
    }
    const keep = list.filter((t, i) => !inside.has(i));
    // Ties between trees point at indexes; recount them over the trees kept.
    const at = new Map(keep.map((t, i) => [t, i]));
    for (const t of keep) if (t.tie && !at.has(list[t.tie.tree])) t.tie = null; else if (t.tie) t.tie.tree = at.get(list[t.tie.tree]);
    return { trees: keep, pool, circles: bubbles };
  }
  return { trees: list, pool, circles: bubbles };
}

// ---- the lines of a tree drawing, as straight segments ----
// Everything in a tree is horizontal or vertical, so the lines are a list of segments { fam, kind, x1, y1, x2, y2 }
// ('fam' says which couple or family a segment belongs to). Pure, so a test can check that two families never share a stretch of line.
/** The Map's tree sizes: a dot's radius, the column spacing (roomy for a tree whose people are all named, tight for a big one) and the row spacing. */
export const TREE_SIZE = { R: 22, dx: 84, dxLarge: 62, dy: 112 };
const BAR_STEP = 6; // the gap between stacked bars (the first is just under the dot's name)
const ELBOW0 = 6, ELBOW_STEP = 6; // first partner elbow's height over a dot's top, and the gap between stacked ones

/**
 * The segments for `treeDots` output `d`. Partners side by side get a plain line; a partner who isn't next to their person
 * (a third partner, a co-parent) gets an elbow over the dots between, entering the dot slightly off-centre, each at its own
 * height. Each family drops from its couple's line (or from under the parent nearest the children) to a bar of its own, at
 * a level no other family in that gap shares or crosses, and from the bar a drop to each child.
 * Returns { segments, levels } (levels: the deepest bar level used, for the room it needs).
 */
export function treeSegments(ix, d, { step = TREE_SIZE.dx, R = TREE_SIZE.R } = {}) {
  const LABEL = R + 28, BAR0 = R + 31; // from a dot's centre to under its (up to two line) name; to the first bar
  const segments = [];
  const seg = (fam, kind, x1, y1, x2, y2) => segments.push({ fam, kind, x1, y1, x2, y2 });
  const near = step * 1.2;
  const links = d.lines.map((l) => ({ a: l.a, b: l.b, kind: l.kind }));
  for (const f of d.families) {
    if (f.parents.length !== 2 || partnersOf(ix, f.parents[0]).includes(f.parents[1])) continue;
    const [p, q] = f.parents.map((x) => d.dots.get(x));
    if (p.y === q.y) links.push({ a: f.parents[0], b: f.parents[1], kind: "coparent" });
  }
  // Partner links: plain when side by side, else an elbow (inner ones lower, so outer legs never cross inner lines).
  const elbows = [];
  for (const l of links) {
    const A = d.dots.get(l.a), B = d.dots.get(l.b), fam = `link:${Math.min(l.a, l.b)}-${Math.max(l.a, l.b)}`;
    const [L, Rt] = A.x <= B.x ? [A, B] : [B, A];
    if (L.y === Rt.y && Rt.x - L.x <= near) seg(fam, l.kind, L.x + R, L.y, Rt.x - R, Rt.y);
    else elbows.push({ fam, kind: l.kind, L, R: Rt, top: Math.min(L.y, Rt.y) });
  }
  const placedElbows = [];
  for (const e of elbows.sort((a, b) => (a.R.x - a.L.x) - (b.R.x - b.L.x))) {
    let k = 0;
    while (placedElbows.some((o) => o.top === e.top && o.k === k && o.L.x - 6 < e.R.x && e.L.x - 6 < o.R.x)) k++;
    e.k = k;
    placedElbows.push(e);
    const off = Math.min(12, 5 + 3 * k), h = e.top - R - ELBOW0 - k * ELBOW_STEP;
    const lx = e.L.x + off, rx = e.R.x - off;
    seg(e.fam, e.kind, lx, e.L.y - 10, lx, h);
    seg(e.fam, e.kind, lx, h, rx, h);
    seg(e.fam, e.kind, rx, h, rx, e.R.y - 10);
  }
  // Families.
  let levels = 0;
  const fams = d.families.map((f) => {
    const ps = f.parents.map((p) => d.dots.get(p)), cs = f.children.map((c) => d.dots.get(c));
    const cx = cs.reduce((n, c) => n + c.x, 0) / cs.length;
    const ay = Math.max(...ps.map((p) => p.y)), cy = Math.min(...cs.map((c) => c.y));
    const side = ps.length === 2 && ps[0].y === ps[1].y && Math.abs(ps[0].x - ps[1].x) <= near;
    const low = ps.filter((p) => p.y === ay).sort((a, b) => Math.abs(a.x - cx) - Math.abs(b.x - cx))[0];
    const ax = side ? (ps[0].x + ps[1].x) / 2 : low.x;
    const sy = side ? ay : ay + LABEL; // from the line between a couple, else from under the parent's name
    const xs = cs.map((c) => c.x);
    return { fam: `fam:${f.parents.join(",")}`, ax, ay, sy, cy, cs, kids: xs, lo: Math.min(ax, ...xs), hi: Math.max(ax, ...xs) };
  }).sort((a, b) => a.ay - b.ay || a.lo - b.lo);
  const crosses = (u, l) => (l.ax > u.lo + 1 && l.ax < u.hi - 1 && u.lo < u.hi) || (l.lo < l.hi && u.kids.some((x) => x > l.lo + 1 && x < l.hi - 1));
  const gaps = new Map();
  for (const f of fams) {
    const done = gaps.get(f.ay) || [];
    const room = Math.max(0, Math.floor((f.cy - R - 12 - ELBOW0 - 2 * ELBOW_STEP - (f.ay + BAR0)) / BAR_STEP));
    const clear = (lv, strict) => done.every((o) => (o.lv === lv ? !(o.f.lo - 6 < f.hi && f.lo - 6 < o.f.hi) : !strict || !(o.lv < lv ? crosses(o.f, f) : crosses(f, o.f))));
    let lv = 0;
    while (!clear(lv, true) && lv < 12) lv++;
    if (lv >= 12) for (lv = 0; !clear(lv, false); lv++);
    done.push({ f, lv });
    gaps.set(f.ay, done);
    levels = Math.max(levels, lv + 1);
    const by = f.ay + BAR0 + lv * BAR_STEP;
    if (lv >= room && room > 0) f.tight = true;
    seg(f.fam, "blood", f.ax, f.sy, f.ax, by);
    if (f.lo < f.hi) seg(f.fam, "blood", f.lo, by, f.hi, by);
    for (const c of f.cs) seg(f.fam, "blood", c.x, by, c.x, c.y - R);
  }
  return { segments, levels };
}

/** Pairs of segments from different families (or links) that lie on the same line and share a stretch of it. */
export function segmentOverlaps(segments) {
  const out = [];
  const norm = (s) => ({ ...s, x1: Math.min(s.x1, s.x2), x2: Math.max(s.x1, s.x2), y1: Math.min(s.y1, s.y2), y2: Math.max(s.y1, s.y2) });
  const n = segments.map(norm);
  for (let i = 0; i < n.length; i++) for (let j = i + 1; j < n.length; j++) {
    const a = n[i], b = n[j];
    if (a.fam === b.fam) continue;
    const horiz = a.y1 === a.y2 && b.y1 === b.y2 && Math.abs(a.y1 - b.y1) < 0.5 && Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1) > 0.5;
    const vert = a.x1 === a.x2 && b.x1 === b.x2 && Math.abs(a.x1 - b.x1) < 0.5 && Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1) > 0.5;
    if (horiz || vert) out.push([segments[i], segments[j]]);
  }
  return out;
}

/** Segments that run through a dot other than the ones they start or end in: [{ seg, id }]. */
export function segmentsThroughDots(segments, dots, R = TREE_SIZE.R) {
  const out = [];
  for (const s of segments) {
    const x1 = Math.min(s.x1, s.x2), x2 = Math.max(s.x1, s.x2), y1 = Math.min(s.y1, s.y2), y2 = Math.max(s.y1, s.y2);
    for (const [id, p] of dots) {
      const inside = (x, y) => (x - p.x) ** 2 + (y - p.y) ** 2 <= R * R + 1;
      if (inside(s.x1, s.y1) || inside(s.x2, s.y2)) continue;
      if (x2 > p.x - R + 3 && x1 < p.x + R - 3 && y2 > p.y - R + 3 && y1 < p.y + R - 3) out.push({ seg: s, id });
    }
  }
  return out;
}

/**
 * Soft bands behind each group of siblings (the children of one couple), for the shading experiment: [{ fam, x1, x2, y, tint }]
 * with y the dots' row and tint 0..n-1, cycling along each row so neighbours differ. Spans are clipped to not overlap in a row.
 */
export function siblingBands(d, { R = TREE_SIZE.R, tints = 3 } = {}) {
  const rows = new Map();
  for (const f of d.families) {
    const cs = f.children.map((c) => d.dots.get(c));
    if (cs.length < 2) continue;
    const y = cs[0].y;
    if (!cs.every((c) => c.y === y)) continue;
    if (!rows.has(y)) rows.set(y, []);
    rows.get(y).push({ fam: `fam:${f.parents.join(",")}`, x1: Math.min(...cs.map((c) => c.x)) - R - 5, x2: Math.max(...cs.map((c) => c.x)) + R + 5, y });
  }
  const out = [];
  for (const list of rows.values()) {
    list.sort((a, b) => a.x1 - b.x1).forEach((b, i) => {
      const prev = list[i - 1];
      if (prev && b.x1 < prev.x2) { const mid = (b.x1 + prev.x2) / 2; prev.x2 = mid - 1; b.x1 = mid + 1; }
    });
    list.forEach((b, i) => out.push({ ...b, tint: i % tints }));
  }
  return out;
}

/** A name as one or two lines that fit `max` letters each: words kept together, the rest cut with … if even two lines aren't enough. */
export function nameLines(name, max) {
  const n = String(name || "").trim();
  if (n.length <= max) return [n];
  const cut = (w) => (w.length > max ? `${w.slice(0, max - 1)}…` : w);
  const words = n.split(/\s+/);
  let first = words[0], i = 1;
  while (i < words.length && `${first} ${words[i]}`.length <= max) first += ` ${words[i++]}`;
  const rest = words.slice(i).join(" ");
  return [cut(first), ...(rest ? [cut(rest)] : [])];
}

const dotXY = (v) => (Array.isArray(v) ? { x: v[0], y: v[1] } : v);

/**
 * Order Map bubbles top to bottom by the height (then inner-to-outer x) of the person each is tied to, so tie lines
 * don't cross; untied bubbles follow in their existing order.
 */
export function orderMapBubbles(items, dots, { side = "right" } = {}) {
  const dir = side === "left" ? -1 : 1;
  const anchor = (x) => (x.tie && dots.has(x.tie.from) ? dotXY(dots.get(x.tie.from)) : null);
  return items.map((item, i) => ({ item, i, a: anchor(item) })).sort((u, v) => {
    if (u.a && !v.a) return -1;
    if (!u.a && v.a) return 1;
    if (u.a && v.a && (u.a.y !== v.a.y || u.a.x !== v.a.x)) return u.a.y - v.a.y || dir * (u.a.x - v.a.x);
    return u.i - v.i;
  }).map((x) => x.item);
}

/**
 * Split Map bubbles into `{ left, right }` columns around the main tree: each tied bubble picks whichever side of its
 * anchor person's row has fewer blocking dots (ties broken by `x < midX`), so multiple ties from one person always run
 * the same direction; untied bubbles go onto whichever column has fewer bubbles (preferring right when even).
 */
export function splitMapBubbles(items, dots, { midX, R = TREE_SIZE.R } = {}) {
  const pts = new Map();
  for (const [id, v] of dots) pts.set(id, dotXY(v));
  if (!pts.size) return { left: [], right: items.slice() };
  const xs = [...pts.values()].map((p) => p.x);
  const mid = midX ?? (Math.min(...xs) + Math.max(...xs)) / 2;
  const sideCache = new Map();
  const sideOf = (id) => {
    if (sideCache.has(id)) return sideCache.get(id);
    const p = pts.get(id);
    let leftBlockers = 0, rightBlockers = 0;
    for (const [other, q] of pts) {
      if (other === id || Math.abs(q.y - p.y) >= R + 16) continue;
      if (q.x < p.x + 1) leftBlockers++;
      if (q.x > p.x - 1) rightBlockers++;
    }
    const s = leftBlockers !== rightBlockers ? (leftBlockers < rightBlockers ? "left" : "right") : (p.x < mid ? "left" : "right");
    sideCache.set(id, s);
    return s;
  };
  let left = [], right = [];
  const untied = [];
  for (const item of items) {
    if (item.tie && pts.has(item.tie.from)) (sideOf(item.tie.from) === "left" ? left : right).push(item);
    else untied.push(item);
  }
  left = orderMapBubbles(left, pts, { side: "left" });
  right = orderMapBubbles(right, pts, { side: "right" });
  for (const item of untied) (left.length < right.length ? left : right).push(item);
  return { left, right };
}

/**
 * Place a bubble column's top `y` coordinates so each tied bubble sits level with its anchor (`anchorY - 18`) when room
 * allows, without overlapping or overhanging `treeH` unless the column itself is taller than `treeH`.
 */
export function placeMapColumn(heights, anchorYs, treeH = 0, gap = 24) {
  const ys = [];
  let next = 0;
  for (let i = 0; i < heights.length; i++) {
    const ideal = anchorYs[i] == null ? next : Math.max(0, anchorYs[i] - 18);
    const y = Math.max(next, ideal);
    ys.push(y);
    next = y + heights[i] + gap;
  }
  let cap = Math.max(treeH, 0);
  for (let i = heights.length - 1; i >= 0; i--) {
    if (ys[i] + heights[i] > cap) ys[i] = Math.max(0, cap - heights[i]);
    cap = ys[i] - gap;
  }
  next = 0;
  for (let i = 0; i < heights.length; i++) {
    if (ys[i] < next) ys[i] = next;
    next = ys[i] + heights[i] + gap;
  }
  return ys;
}

/**
 * Route Map tie lines around the tree and down a left or right gutter between the tree and the bubbles, one lane per
 * line so they never cross or stack on top of each other.
 * `dots`: Map<id, {x, y} | [x, y]>; `ties`: [{ key, from, targetY }].
 * Returns [{ key, from, targetY, corridorY, laneX, blocked, points, d }].
 */
export function mapTieRoutes(dots, ties, { side = "right", bx, treeEdge, treeRight, R = TREE_SIZE.R, laneStep } = {}) {
  const pts = new Map();
  for (const [id, v] of dots) pts.set(id, dotXY(v));
  const list = ties.filter((t) => pts.has(t.from)).slice().sort((a, b) => a.targetY - b.targetY);
  if (!list.length) return [];

  const dir = side === "left" ? -1 : 1;
  const xs = [...pts.values()].map((p) => p.x);
  const edge = treeEdge ?? (dir === 1 ? (treeRight ?? Math.max(...xs) + R + 22) : Math.min(...xs) - R - 22);
  const step = laneStep ?? (list.length > 12 ? 8 : 10);
  const span = (list.length - 1) * step;
  const innerBound = edge + dir * 16;
  const targetX = bx ?? innerBound + dir * (span + 32);
  const outerBound = targetX - dir * 16;
  const innerLaneX = innerBound + dir * Math.max(0, (dir * (outerBound - innerBound) - span) / 2);

  const blocked = (id) => {
    const p = pts.get(id);
    for (const [other, q] of pts) if (other !== id && dir * (q.x - p.x) > -1 && Math.abs(q.y - p.y) < R + 16) return true;
    return false;
  };

  // Group free-side dots by person (spread starts vertically down the outer arc), and blocked-side dots by row (step up
  // clear of the row's dots and names, innermost dot highest so horizontal runs pass above stems closer to the gutter).
  const byDot = new Map(), byRow = new Map();
  for (const t of list) {
    const p = pts.get(t.from), blk = blocked(t.from);
    if (blk) {
      const rk = Math.round(p.y);
      if (!byRow.has(rk)) byRow.set(rk, []);
      byRow.get(rk).push({ t, p });
    } else {
      if (!byDot.has(t.from)) byDot.set(t.from, []);
      byDot.get(t.from).push({ t, p });
    }
  }

  const starts = new Map();
  for (const group of byDot.values()) {
    const k = group.length, spread = k <= 1 ? 0 : Math.min(7, 18 / (k - 1));
    group.forEach(({ t, p }, i) => {
      const dy = (i - (k - 1) / 2) * spread;
      const sx = p.x + dir * Math.sqrt(Math.max(1, R * R - dy * dy));
      starts.set(t, { sx, sy: p.y + dy, corridorY: p.y + dy, blocked: false });
    });
  }
  for (const group of byRow.values()) {
    // Same-dot ties also put the highest corridorY furthest from the target gutter so their short vertical stems never cross.
    group.sort((a, b) => dir * (a.p.x - b.p.x) || a.t.targetY - b.t.targetY);
    const countOnDot = new Map();
    for (const g of group) countOnDot.set(g.t.from, (countOnDot.get(g.t.from) || 0) + 1);
    const seenOnDot = new Map();
    const rowStep = group.length > 4 ? 3 : 4;
    group.forEach(({ t, p }, rowIdx) => {
      const k = countOnDot.get(t.from), di = seenOnDot.get(t.from) || 0;
      seenOnDot.set(t.from, di + 1);
      const dx0 = k <= 1 ? 6 : 2 + di * Math.min(5, 12 / (k - 1));
      const sx = p.x + dir * dx0, sy = p.y - Math.sqrt(Math.max(1, R * R - dx0 * dx0));
      const corridorY = p.y - R - 4 - (group.length - 1 - rowIdx) * rowStep;
      starts.set(t, { sx, sy, corridorY, blocked: true });
    });
  }

  // Indexing lanes outward from the tree (0 = tree side, M-1 = bubble side): upward ties take inner lanes in top-to-bottom
  // order; downward ties take outer lanes in reverse order so same-direction lines nest without crossing on either side.
  const upIdx = [], downIdx = [];
  list.forEach((t, i) => (t.targetY < starts.get(t).corridorY ? upIdx : downIdx).push(i));
  const laneOf = new Array(list.length);
  [...upIdx, ...downIdx.reverse()].forEach((tieIdx, lane) => { laneOf[tieIdx] = lane; });

  return list.map((t, i) => {
    const s = starts.get(t);
    const laneX = innerLaneX + dir * laneOf[i] * step;
    const points = s.blocked
      ? [[s.sx, s.sy], [s.sx, s.corridorY], [laneX, s.corridorY], [laneX, t.targetY], [targetX, t.targetY]]
      : [[s.sx, s.sy], [laneX, s.corridorY], [laneX, t.targetY], [targetX, t.targetY]];
    const d = s.blocked
      ? `M${r1(s.sx)},${r1(s.sy)}V${r1(s.corridorY)}H${r1(laneX)}V${r1(t.targetY)}H${r1(targetX)}`
      : `M${r1(s.sx)},${r1(s.sy)}H${r1(laneX)}V${r1(t.targetY)}H${r1(targetX)}`;
    return { key: t.key, from: t.from, targetY: t.targetY, corridorY: s.corridorY, laneX, blocked: s.blocked, points, d };
  });
}

const r1 = (n) => Math.round(n * 10) / 10;
