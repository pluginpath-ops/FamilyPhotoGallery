// Family suggestions (issue #20): people tagged in photos but in no tree yet, each with the person they are most likely
// related to, offered as a question ("Related to Ann Palmer?") and never applied. Pure and shared with the tests; the
// Family page feeds it what it already has (people, /api/family) plus /api/family/together. Plan:
// docs/plans/family-suggestions.md.
import { parentsOf, childrenOf, partnersOf, lifeDate, lifeYear } from "./family.js";

export const MIN_TOGETHER = 2; // photos together needed for that alone to make a suggestion
const MAX_GAP = 90; // born further apart than this: not worth asking

/** Surnames a person goes by: the last word of their name and of each other name, when it has two words or more. */
export function surnames(p) {
  const out = new Set();
  for (const n of [p?.name, ...String(p?.aliases || "").split(/\s*,\s*/)]) {
    const words = String(n || "").replace(/\(.*?\)/g, " ").toLowerCase().split(/[^\p{L}'-]+/u).filter(Boolean);
    if (words.length >= 2 && words.at(-1).length >= 2) out.add(words.at(-1));
  }
  return out;
}

/** Linked to anyone by a parent, partner or child link (a friend link alone doesn't put someone in a tree). */
const inATree = (ix, id) => parentsOf(ix, id).length > 0 || childrenOf(ix, id).length > 0 || partnersOf(ix, id).length > 0;
const friendsOf = (ix, id) => (ix.friends.get(id) || []).map((x) => x.id);
const pairKey = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/**
 * How the candidate might be related to `other`, from birth years (candidate's minus other's): "partner" (a partner,
 * or a brother or sister) within 12 years, "child" when born 16 to 55 years later, "parent" when that much earlier.
 */
export function guessFromGap(gap) {
  if (gap === null || gap === undefined) return null;
  if (Math.abs(gap) <= 12) return "partner";
  if (gap >= 16 && gap <= 55) return "child";
  if (gap <= -16 && gap >= -55) return "parent";
  return null;
}

/**
 * Suggestions, best first: [{ id, other, score, together, surname, friend, gap, guess }], one per person not in a tree.
 *  - people: [{ id, name, aliases }] (everyone visible: state.people)
 *  - info: Map id -> { born, inTree } (from /api/family's people)
 *  - ix: indexLinks(links)
 *  - together: [[a, b, n]] from /api/family/together
 *  - dismissed: [[a, b]] answered "Not related"
 * Candidates are in the tree (not pets or places) with no parent, partner or child link; the other person is anyone
 * else in the tree they aren't linked to. A pair needs MIN_TOGETHER photos together or a shared surname; birth years
 * and a friend in common only rank and word it. A pair shows once, under whichever of the two it scores best for.
 */
export function suggestions({ people, info = new Map(), ix, together = [], dismissed = [] }) {
  const byId = new Map(people.map((p) => [p.id, p]));
  const inTree = (id) => byId.has(id) && info.get(id)?.inTree !== false;
  const candidate = (id) => inTree(id) && !inATree(ix, id);
  const no = new Set(dismissed.map(([a, b]) => pairKey(a, b)));
  const linked = (a, b) => [...parentsOf(ix, a), ...childrenOf(ix, a), ...partnersOf(ix, a), ...friendsOf(ix, a)].includes(b);
  const year = (id) => lifeYear(lifeDate(info.get(id)?.born));
  const names = new Map(people.map((p) => [p.id, surnames(p)]));

  const seen = new Map(); // pair -> photos together
  for (const [a, b, n] of together) seen.set(pairKey(a, b), n);
  const bySurname = new Map();
  for (const p of people) if (inTree(p.id)) for (const s of names.get(p.id)) { if (!bySurname.has(s)) bySurname.set(s, []); bySurname.get(s).push(p.id); }

  // Everyone each candidate might be related to: those seen with them, and those sharing a surname.
  const others = new Map();
  const add = (c, o) => { if (candidate(c) && inTree(o) && c !== o) { if (!others.has(c)) others.set(c, new Set()); others.get(c).add(o); } };
  for (const [a, b, n] of together) if (n >= MIN_TOGETHER) { add(a, b); add(b, a); }
  for (const ids of bySurname.values()) if (ids.length > 1 && ids.length <= 400) for (const c of ids) for (const o of ids) add(c, o);

  const best = [];
  for (const [c, set] of others) {
    let top = null;
    const myFriends = new Set(friendsOf(ix, c));
    for (const o of set) {
      const key = pairKey(c, o);
      if (no.has(key) || linked(c, o)) continue;
      const n = seen.get(key) || 0;
      const surname = [...names.get(c)].some((s) => names.get(o).has(s));
      if (n < MIN_TOGETHER && !surname) continue;
      const yc = year(c), yo = year(o);
      const gap = yc !== null && yo !== null ? yc - yo : null;
      if (gap !== null && Math.abs(gap) > MAX_GAP) continue;
      const friend = myFriends.size > 0 && [...parentsOf(ix, o), ...childrenOf(ix, o), ...partnersOf(ix, o), ...friendsOf(ix, o)].some((x) => myFriends.has(x));
      const guess = guessFromGap(gap);
      const score = 3 * Math.log2(1 + n) + (surname ? 3 : 0) + (friend ? 2 : 0) + (guess ? 1 : 0) + (inATree(ix, o) ? 0.5 : 0);
      const s = { id: c, other: o, score, together: n, surname, friend, gap, guess };
      if (!top || s.score > top.score || (s.score === top.score && o < top.other)) top = s;
    }
    if (top) best.push(top);
  }
  best.sort((x, y) => y.score - x.score || x.id - y.id);
  const shown = new Set(), out = [];
  for (const s of best) {
    const key = pairKey(s.id, s.other);
    if (shown.has(key)) continue;
    shown.add(key);
    out.push(s);
  }
  return out;
}

/** Why it's suggested, in words: ["14 photos together", "same surname", "born 24 years later", "a friend in common"]. */
export function reasons(s) {
  const out = [];
  if (s.together) out.push(`${s.together} photo${s.together === 1 ? "" : "s"} together`);
  if (s.surname) out.push("same surname");
  if (s.gap !== null && s.gap !== undefined) out.push(s.gap === 0 ? "born the same year" : `born ${Math.abs(s.gap)} year${Math.abs(s.gap) === 1 ? "" : "s"} ${s.gap > 0 ? "later" : "earlier"}`);
  if (s.friend) out.push("a friend in common");
  return out;
}
