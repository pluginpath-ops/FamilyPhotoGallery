// Connections: friends and neighbours ("circles" in the code, "connections" on screen), shared by the browser and the tests:
// an index of what GET /api/family sends, households worked out from the links, and the rows the GEDCOM export writes.
// docs/plans/non-tree-relations.md; the Worker side is src/circles.js.
import { partnersOf, childrenOf } from "./family.js";

/** Common labels offered as chips; anything else can be typed. */
export const CIRCLE_LABELS = ["friends", "neighbours", "church", "school", "work", "babysitter"];

/**
 * Index the groups in /api/family ({ circles, members, ties }):
 *  - circles: Map id -> { id, name, label, members: [{ id: person, role }], ties: [{ member | null, person, household }] }
 *  - of: Map person -> [circle ids] they are in
 *  - tied: Map person -> [{ circle, member, household }] ties that point at them
 */
export function indexCircles(fam = {}) {
  const circles = new Map(), of = new Map(), tied = new Map();
  const push = (map, k, v) => { if (!map.has(k)) map.set(k, []); map.get(k).push(v); };
  for (const [id, name, label] of fam.circles || []) circles.set(id, { id, name: name || null, label: label || null, members: [], ties: [] });
  for (const [, c, person, role] of fam.members || []) {
    const g = circles.get(c);
    if (!g) continue;
    g.members.push({ id: person, role: role || null });
    push(of, person, c);
  }
  for (const [, c, member, person, household] of fam.ties || []) {
    const g = circles.get(c);
    if (!g) continue;
    const t = { member: member ?? null, person, household: !!household };
    g.ties.push(t);
    push(tied, person, { circle: c, ...t });
  }
  for (const [id, g] of circles) if (!g.members.length) circles.delete(id);
  return { circles, of, tied };
}

/** How a group reads: "The Smiths · neighbours", or whichever of the two it has. */
export const circleTitle = (g) => [g?.name, g?.label].filter(Boolean).join(" · ") || "Connection";

/** Whether someone is in any group (the suggestions and the Map treat them as placed). */
export const inACircle = (cx, id) => (cx?.of.get(id) || []).length > 0;

/**
 * A person's household, worked out from the links (never stored): them, their partners who aren't former ones, and
 * their children. Sorted ids.
 */
export function householdOf(ix, id) {
  const out = new Set([id]);
  for (const { id: p, link } of ix.partners.get(id) || []) if (link?.subtype !== "former") out.add(p);
  for (const c of childrenOf(ix, id)) out.add(c);
  return [...out].sort((a, b) => a - b);
}

/**
 * The groups someone belongs with in the family: those they are in, and those tied to them, or to a household they are
 * part of. [{ circle, why: 'member' | 'tied' | 'household', via }], each group once (being in it wins).
 */
export function circlesFor(ix, cx, id) {
  const out = new Map();
  for (const c of cx.of.get(id) || []) out.set(c, { circle: c, why: "member", via: id });
  for (const t of cx.tied.get(id) || []) if (!out.has(t.circle)) out.set(t.circle, { circle: t.circle, why: "tied", via: id });
  // A household tie to a partner or parent of theirs takes them in too.
  for (const other of [...partnersOf(ix, id), ...(ix.parents.get(id) || []).map((x) => x.id)]) {
    for (const t of cx.tied.get(other) || []) if (t.household && !out.has(t.circle) && householdOf(ix, other).includes(id)) out.set(t.circle, { circle: t.circle, why: "household", via: other });
  }
  return [...out.values()];
}

/**
 * Link-shaped friend rows for the GEDCOM export ([id, 'friend', a, b, null, label]): each tie as an ASSO from each
 * member it covers to the person it's tied to, labelled with the group's label (or name). Pairs already joined by a
 * friend link are left out. That is all the export does with groups (decision 5): nothing is imported back.
 */
export function circleFriendRows(fam = {}) {
  const cx = indexCircles(fam);
  const have = new Set((fam.links || []).filter((l) => l[1] === "friend").map((l) => `${Math.min(l[2], l[3])}:${Math.max(l[2], l[3])}`));
  const rows = [];
  for (const g of cx.circles.values()) {
    for (const t of g.ties) {
      for (const m of t.member !== null ? [t.member] : g.members.map((x) => x.id)) {
        const key = `${Math.min(m, t.person)}:${Math.max(m, t.person)}`;
        if (m === t.person || have.has(key)) continue;
        have.add(key);
        rows.push([`c${g.id}-${rows.length}`, "friend", m, t.person, null, g.label || g.name || null]);
      }
    }
  }
  return rows;
}
