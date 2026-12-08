// A group of people is a RULE, not a list: "Ann and her descendants", "Bob's family". The Worker works out who is in it
// each time (so people added later are included, and a big family isn't held to the 50-person limit of person=), and the
// Family page uses this same file to highlight and count them, so what you see selected is what the gallery shows.
//
// A rule: { people: [ids picked by hand], branches: [{ k, of }], partners: bool }
//   k 'descendants' | 'ancestors' | 'siblings' | 'tree': that person and their descendants, or ancestors, or brothers and
//   sisters (full and half), or the whole blood family (see familyOf). `partners` adds each person's partners, one step.
// As gallery parameters: person=<id> (repeated), descendants_of=<id>, ancestors_of=<id>, siblings_of=<id>, tree_of=<id>
// and partners=1. Anyone matching any part of the rule counts. Pure: no browser and no database.
import { parentsOf, childrenOf, partnersOf, siblingsOf, descendantsOf, ancestorsOf } from "./family.js";

export const BRANCHES = ["descendants", "ancestors", "siblings", "tree"];
export const PARAM = { descendants: "descendants_of", ancestors: "ancestors_of", siblings: "siblings_of", tree: "tree_of" };
const MAX_PARTS = 50;

/** Blood relatives of id: their ancestors and everyone descended from any of them (cousins, aunts, nieces...), not partners. */
export function familyOf(ix, id) {
  const out = new Set([id, ...ancestorsOf(ix, id)]);
  for (const a of [...out]) for (const d of descendantsOf(ix, a)) out.add(d);
  return out;
}

/** The people one branch stands for, the person themselves included. */
export function branchPeople(ix, { k, of }) {
  if (k === "descendants") return new Set([of, ...descendantsOf(ix, of)]);
  if (k === "ancestors") return new Set([of, ...ancestorsOf(ix, of)]);
  if (k === "siblings") { const s = siblingsOf(ix, of); return new Set([of, ...s.full, ...s.half]); }
  if (k === "tree") return familyOf(ix, of);
  return new Set();
}

/** Everyone a rule stands for, as a Set of person ids. `exists(id)` can drop people who aren't there (hidden, merged). */
export function resolveRule(ix, rule, exists = () => true) {
  const out = new Set(rule?.people || []);
  for (const b of rule?.branches || []) for (const x of branchPeople(ix, b)) out.add(x);
  if (rule?.partners) for (const x of [...out]) for (const p of partnersOf(ix, x)) out.add(p);
  for (const x of out) if (!exists(x)) out.delete(x);
  return out;
}

/**
 * The rule as separate parts: each hand-picked person and each branch is one Set (partners added to each when asked).
 * "Any of them" is the union of the parts (resolveRule); "all together" needs someone from every part in the photo.
 */
export function ruleClauses(ix, rule, exists = () => true) {
  const parts = [...(rule?.people || []).map((id) => new Set([id])), ...(rule?.branches || []).map((b) => branchPeople(ix, b))];
  return parts.map((set) => {
    if (rule?.partners) for (const x of [...set]) for (const p of partnersOf(ix, x)) set.add(p);
    for (const x of set) if (!exists(x)) set.delete(x);
    return set;
  });
}

/** True when a rule has a branch (so it can't be sent as a plain person list). */
export const hasBranches = (rule) => !!rule?.branches?.length;
export const isEmptyRule = (rule) => !rule || (!rule.people?.length && !rule.branches?.length);

const ints = (a) => [...new Set((a || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];

/** A rule from gallery parameters (URLSearchParams). `any` is pmode=any: photos with any part, not every part. */
export function ruleFromParams(sp) {
  const branches = [];
  for (const k of BRANCHES) for (const v of ints(sp.getAll(PARAM[k])).slice(0, MAX_PARTS)) branches.push({ k, of: v });
  return { people: ints(sp.getAll("person")), branches, partners: sp.get("partners") === "1", any: sp.get("pmode") === "any" };
}

/** A rule as [key, value] gallery parameters, for building a link. pmode=any when the rule says `any` (all together is the default). */
export function ruleToParams(rule) {
  const out = (rule.people || []).map((id) => ["person", id]);
  for (const b of rule.branches || []) out.push([PARAM[b.k], b.of]);
  if (rule.partners && !isEmptyRule(rule)) out.push(["partners", 1]);
  if (rule.any && (rule.people?.length || 0) + (rule.branches?.length || 0) > 1) out.push(["pmode", "any"]);
  return out;
}
export const ruleQuery = (rule) => ruleToParams(rule).map(([k, v]) => `${k}=${v}`).join("&");

/** A rule read back from what was stored or sent: only known shapes, capped, or null. */
export function cleanRule(r) {
  if (!r || typeof r !== "object") return null;
  const branches = (Array.isArray(r.branches) ? r.branches : []).filter((b) => BRANCHES.includes(b?.k) && Number.isInteger(Number(b.of)) && Number(b.of) > 0)
    .map((b) => ({ k: b.k, of: Number(b.of) })).slice(0, MAX_PARTS);
  const rule = { people: ints(r.people).slice(0, 500), branches, partners: !!r.partners };
  return isEmptyRule(rule) ? null : rule;
}

/** Wording for a branch, given a name lookup: "Ann and her descendants" is name-neutral here: "Ann + descendants". */
export function branchLabel({ k, of }, name) {
  const n = name(of);
  return { descendants: `${n} and descendants`, ancestors: `${n} and ancestors`, siblings: `${n} and brothers and sisters`, tree: `${n}'s family` }[k] || n;
}
