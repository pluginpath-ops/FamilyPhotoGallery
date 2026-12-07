// Family tree helpers shared by the browser and the Worker: life dates, an index of links, generations from a root,
// and the checks a new link must pass. Links come from GET /api/family as rows
// [id, kind, a, b, subtype, label, start_text, end_text]; kind 'parent' means a is b's parent.
import { parseDate } from "./dates.js";

export const KINDS = ["parent", "partner", "friend"];
export const SUBTYPES = { parent: ["birth", "adopted", "step", "foster"], partner: ["married", "partner", "former", "widowed"], friend: [] };

/**
 * A birth or death date as typed: { text, from, to } (from/to are YYYY-MM-DD, either may be null), or null when empty.
 * Anything parseDate understands ("about 1890", "June 1952", "1880-1885"), plus "before 1950" and "after 1890".
 * Text that isn't a date ("young", "during the war") is kept, with no span.
 */
export function lifeDate(text) {
  const t = String(text ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
  if (!t) return null;
  const m = /^(before|bef\.?|after|aft\.?)\s+(.+)$/i.exec(t);
  if (m) {
    const p = parseDate(m[2]);
    if (!p) return { text: t, from: null, to: null };
    return /^b/i.test(m[1]) ? { text: t, from: null, to: p.to } : { text: t, from: p.from, to: null };
  }
  const p = parseDate(t);
  return { text: t, from: p?.from ?? null, to: p?.to ?? null };
}

/** The year a life date most likely means, for sorting and display: the middle of its span, or null. */
export function lifeYear(d) {
  if (!d) return null;
  const y1 = d.from ? Number(d.from.slice(0, 4)) : null, y2 = d.to ? Number(d.to.slice(0, 4)) : null;
  if (y1 && y2) return Math.round((y1 + y2) / 2);
  return y1 || y2;
}

/** Index link rows by person: { parents, children, partners, friends }: Map id -> [{ id, link }]. */
export function indexLinks(rows) {
  const ix = { parents: new Map(), children: new Map(), partners: new Map(), friends: new Map() };
  const add = (map, k, v) => { if (!map.has(k)) map.set(k, []); map.get(k).push(v); };
  for (const r of rows) {
    const [id, kind, a, b, subtype, label, start, end] = r;
    const link = { id, kind, a, b, subtype, label, start, end };
    if (kind === "parent") { add(ix.parents, b, { id: a, link }); add(ix.children, a, { id: b, link }); }
    else if (kind === "partner") { add(ix.partners, a, { id: b, link }); add(ix.partners, b, { id: a, link }); }
    else if (kind === "friend") { add(ix.friends, a, { id: b, link }); add(ix.friends, b, { id: a, link }); }
  }
  return ix;
}

const ids = (map, id) => (map.get(id) || []).map((x) => x.id);
export const parentsOf = (ix, id) => ids(ix.parents, id);
export const childrenOf = (ix, id) => ids(ix.children, id);
export const partnersOf = (ix, id) => ids(ix.partners, id);

/** Brothers and sisters: { full: [...], half: [...] } from shared parents (never stored). */
export function siblingsOf(ix, id) {
  const mine = parentsOf(ix, id);
  const seen = new Map();
  for (const p of mine) for (const c of childrenOf(ix, p)) if (c !== id) seen.set(c, (seen.get(c) || 0) + 1);
  const full = [], half = [];
  for (const [c, n] of seen) {
    const theirs = parentsOf(ix, c);
    (n === mine.length && theirs.length === mine.length && mine.length > 0 ? full : half).push(c);
  }
  return { full, half };
}

/**
 * Generation of everyone reachable from `root` over parent and partner links (friends are not followed): up a parent
 * link is -1, down is +1, across a partner link 0. Breadth first, so the shortest route wins. Someone a second route
 * would place differently (cousins who marry) is listed in `also` with that other generation.
 * Returns { gen: Map id -> n, also: Map id -> Set of other n }.
 */
export function generations(ix, root) {
  const gen = new Map([[root, 0]]), also = new Map();
  const queue = [root];
  for (let i = 0; i < queue.length; i++) {
    const x = queue[i], g = gen.get(x);
    const next = [...parentsOf(ix, x).map((y) => [y, g - 1]), ...childrenOf(ix, x).map((y) => [y, g + 1]), ...partnersOf(ix, x).map((y) => [y, g])];
    for (const [y, n] of next) {
      if (!gen.has(y)) { gen.set(y, n); queue.push(y); }
      else if (gen.get(y) !== n) { if (!also.has(y)) also.set(y, new Set()); also.get(y).add(n); }
    }
  }
  return { gen, also };
}

/** Everyone descended from id (not id), through any parent link. */
export function descendantsOf(ix, id) {
  const out = new Set(), queue = [id];
  for (let i = 0; i < queue.length; i++) for (const c of childrenOf(ix, queue[i])) if (!out.has(c) && c !== id) { out.add(c); queue.push(c); }
  return out;
}

/** Everyone id descends from. */
export function ancestorsOf(ix, id) {
  const out = new Set(), queue = [id];
  for (let i = 0; i < queue.length; i++) for (const p of parentsOf(ix, queue[i])) if (!out.has(p) && p !== id) { out.add(p); queue.push(p); }
  return out;
}

/** Groups of people joined by parent or partner links: the separate trees. Arrays of ids, biggest first. */
export function trees(ix, people) {
  const seen = new Set(), out = [];
  for (const start of people) {
    if (seen.has(start)) continue;
    const group = [start];
    seen.add(start);
    for (let i = 0; i < group.length; i++) {
      const x = group[i];
      for (const y of [...parentsOf(ix, x), ...childrenOf(ix, x), ...partnersOf(ix, x)]) if (!seen.has(y)) { seen.add(y); group.push(y); }
    }
    out.push(group);
  }
  return out.sort((a, b) => b.length - a.length);
}

/**
 * Why a new parent link (parent -> child) can't be made, or null: someone can't be their own parent, a child has at
 * most two parents, and nobody can be their own ancestor.
 */
export function parentLinkProblem(ix, parent, child) {
  if (parent === child) return "Someone can't be their own parent";
  const now = parentsOf(ix, child);
  if (now.includes(parent)) return null;
  if (now.length >= 2) return "They already have two parents. Remove one first.";
  if (parent === child || ancestorsOf(ix, parent).has(child)) return "That would make them their own ancestor";
  return null;
}

/** Store a pair link (partner, friend) with the lower id first, so a pair has one row. */
export const orderPair = (kind, a, b) => (kind === "parent" || a < b ? [a, b] : [b, a]);
