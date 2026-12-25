// Reading GEDCOM, the plain-text family tree file every genealogy site exports (MyHeritage, Ancestry, FamilySearch
// through partner apps, RootsMagic, Gramps…). Versions 5.5.1 and 7.0. Only what the tree needs is read (people, names,
// sex, birth and death, couples and their children, adoption, associates); every other record and tag is passed over,
// so vendor extensions can't break it.
import { nameLikeness, foldName } from "./names.js";
//
import { plural } from "./words.js";
// A file is lines of "level [@id@] TAG [value]": level 0 starts a record, deeper levels belong to the line above.
// CONT continues a value on a new line, CONC continues it on the same line.

/** Bytes of a .ged file to text: UTF-8 (with or without BOM), UTF-16 with a BOM, else Windows-1252 (with a warning). */
export function decodeGedcom(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u[0] === 0xff && u[1] === 0xfe) return { text: new TextDecoder("utf-16le").decode(u.subarray(2)), encoding: "UTF-16" };
  if (u[0] === 0xfe && u[1] === 0xff) return { text: new TextDecoder("utf-16be").decode(u.subarray(2)), encoding: "UTF-16" };
  try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(u).replace(/^﻿/, ""), encoding: "UTF-8" }; }
  catch { return { text: new TextDecoder("windows-1252").decode(u), encoding: "Windows-1252" }; }
}

const LINE = /^\s*(\d{1,2})\s+(?:(@[^@\s]+@)\s+)?([A-Za-z0-9_]+)(?:\s(.*))?$/;

/** Lines to records: [{ tag, xref, value, children: [...] }] (level 0), with CONT/CONC folded into values. */
export function parseLines(text) {
  const roots = [], stack = [];
  let bad = 0;
  for (const raw of text.split(/\r\n|\r|\n/)) {
    if (!raw.trim()) continue;
    const m = LINE.exec(raw);
    if (!m) { bad++; continue; }
    const level = Number(m[1]), tag = m[3].toUpperCase();
    let value = m[4] ?? "";
    if (tag === "CONT" || tag === "CONC") {
      const parent = stack[level - 1];
      if (parent) parent.value = (parent.value || "") + (tag === "CONT" ? "\n" : "") + value.replace(/@@/g, "@");
      continue;
    }
    // "@@" in a value is an escaped "@".
    value = value.replace(/@@/g, "@");
    const node = { tag, xref: m[2] || null, value, children: [] };
    stack.length = level;
    if (level === 0) roots.push(node);
    else if (stack[level - 1]) stack[level - 1].children.push(node);
    else { bad++; continue; }
    stack[level] = node;
  }
  return { roots, bad };
}

const kids = (n, tag) => n.children.filter((c) => c.tag === tag);
const kid = (n, tag) => n.children.find((c) => c.tag === tag) || null;
const val = (n, tag) => kid(n, tag)?.value?.trim() || null;
const ptr = (v) => (/^@[^@\s]+@$/.test(String(v || "").trim()) && v.trim() !== "@VOID@" ? v.trim() : null);

const MONTHS = { JAN: "Jan", FEB: "Feb", MAR: "Mar", APR: "Apr", MAY: "May", JUN: "Jun", JUL: "Jul", AUG: "Aug", SEP: "Sep", OCT: "Oct", NOV: "Nov", DEC: "Dec" };

/** One GEDCOM date ("12 JAN 1890", "JAN 1890", "1890", "1699/00") as text: "12 Jan 1890". */
function plainDate(s) {
  const t = s.trim().replace(/^@#D[A-Z ]+@\s*/, "").split(/\s+/).filter(Boolean);
  const out = [];
  for (const w of t) {
    const up = w.toUpperCase();
    if (MONTHS[up]) out.push(MONTHS[up]);
    else if (/^\d{3,4}\/\d{1,2}$/.test(w)) out.push(w.split("/")[0]); // dual year (Julian/Gregorian change): the first
    else if (/^(B\.?C\.?|BCE)$/i.test(w)) return null;
    else out.push(w);
  }
  return out.join(" ") || null;
}

/**
 * A GEDCOM DATE value as text the site understands (see lifeDate in family.js): "ABT 1890" -> "about 1890",
 * "BEF 1950" -> "before 1950", "BET 1880 AND 1885" -> "1880–1885", "FROM 1940 TO 1945" -> "1940–1945",
 * "INT 1890 (family bible)" -> "1890", "(during the war)" -> "during the war". null if empty.
 */
export function gedcomDate(v) {
  let s = String(v ?? "").trim().replace(/\s+/g, " ");
  if (!s) return null;
  const phrase = /^\((.*)\)$/.exec(s);
  if (phrase) return phrase[1].trim() || null;
  s = s.replace(/\s*\(.*\)\s*$/, ""); // INT … (phrase)
  let m;
  if ((m = /^(?:BET|FROM)\s+(.+?)\s+(?:AND|TO)\s+(.+)$/i.exec(s))) { const a = plainDate(m[1]), b = plainDate(m[2]); return a && b ? `${a}–${b}` : a || b; }
  if ((m = /^(ABT|CAL|EST|INT)\s+(.+)$/i.exec(s))) { const d = plainDate(m[2]); return d && (m[1].toUpperCase() === "INT" ? d : `about ${d}`); }
  if ((m = /^(BEF|TO)\s+(.+)$/i.exec(s))) { const d = plainDate(m[2]); return d && `before ${d}`; }
  if ((m = /^(AFT|FROM)\s+(.+)$/i.exec(s))) { const d = plainDate(m[2]); return d && `after ${d}`; }
  return plainDate(s);
}

/** "John /Smith/ Jr." -> { given: "John", surname: "Smith", suffix: "Jr." } */
function splitName(v) {
  const m = /^(.*?)\/(.*?)\/(.*)$/.exec(String(v || ""));
  if (!m) return { given: String(v || "").trim(), surname: "", suffix: "" };
  return { given: m[1].trim(), surname: m[2].trim(), suffix: m[3].trim() };
}
const joinName = (...parts) => parts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();

/** The first event of these tags that has a date, as text, or "date unknown" when the event is only marked as happened. */
function eventDate(node, tags) {
  let happened = false;
  for (const tag of tags) for (const e of kids(node, tag)) {
    const d = gedcomDate(val(e, "DATE"));
    if (d) return d;
    if (/^y/i.test(e.value || "") || e.children.length) happened = true;
  }
  return happened ? "date unknown" : null;
}

const PEDI = { birth: "birth", natural: "birth", biological: "birth", adopted: "adopted", adoptive: "adopted", foster: "foster", step: "step", stepchild: "step", sealing: "birth" };
const pedi = (v) => PEDI[String(v || "").trim().toLowerCase()] || null;

/**
 * Parse a GEDCOM file's text: { source, version, charset, people, families, links, warnings }.
 * people: [{ ref, xref, name, aliases, given, surname, sex, born, died, famc, fams }] — ref is the stable id used to find
 *   the person again on a later import (MyHeritage/Ancestry _UID, else RIN, else the @id@).
 * links: what the site would store, by ref: [{ kind: 'parent', a, b, subtype } | { kind: 'partner', a, b, subtype, start, end } | { kind: 'friend', a, b, label }].
 */
export function parseGedcom(text) {
  const { roots, bad } = parseLines(text);
  const warnings = [];
  if (bad) warnings.push(`${plural(bad, "line")} didn't look like GEDCOM and were left out.`);
  const head = roots.find((r) => r.tag === "HEAD");
  const charset = head ? val(head, "CHAR") : null;
  if (/ansel/i.test(charset || "")) warnings.push("This file says it uses the old ANSEL character set: accented letters may come out wrong. Export it again as UTF-8 if you can.");
  const sour = head && kid(head, "SOUR");
  const source = sour ? val(sour, "NAME") || sour.value || null : null;
  const version = head && kid(head, "GEDC") ? val(kid(head, "GEDC"), "VERS") : null;

  const people = [], byXref = new Map();
  for (const r of roots) {
    if (r.tag !== "INDI" || !r.xref) continue;
    const names = kids(r, "NAME");
    const aliases = new Set();
    let given = "", surname = "", name = "";
    names.forEach((n, i) => {
      const parts = splitName(n.value);
      const g = val(n, "GIVN") || parts.given, s = val(n, "SURN") || parts.surname;
      const full = joinName(g, s, parts.suffix || val(n, "NSFX"));
      if (i === 0) { given = g; surname = s; name = full; } else if (full) aliases.add(full);
      const nick = val(n, "NICK");
      if (nick) aliases.add(nick);
      for (const tag of ["_MARNM", "_MARN", "_MARRIED"]) { const mn = val(n, tag); if (mn) aliases.add(joinName(g, splitName(mn).surname || mn.replace(/\//g, ""))); }
    });
    for (const a of kids(r, "ALIA")) if (a.value && !ptr(a.value)) aliases.add(a.value.replace(/\//g, "").trim());
    if (!name) name = "(no name)";
    aliases.delete(name);
    const sexV = (val(r, "SEX") || "").toUpperCase();
    const famc = kids(r, "FAMC").map((f) => ({ fam: ptr(f.value), pedi: pedi(val(f, "PEDI")) })).filter((f) => f.fam);
    const person = {
      xref: r.xref, ref: val(r, "_UID") || val(r, "UID") || val(r, "RIN") || r.xref.replace(/@/g, ""),
      name, aliases: [...aliases].filter(Boolean), given, surname,
      sex: sexV === "M" || sexV === "F" ? sexV : null,
      born: eventDate(r, ["BIRT", "CHR", "BAPM"]), died: eventDate(r, ["DEAT", "BURI", "CREM"]),
      famc, fams: kids(r, "FAMS").map((f) => ptr(f.value)).filter(Boolean),
      asso: kids(r, "ASSO").map((a) => ({ to: ptr(a.value), label: val(a, "RELA") || (kid(a, "ROLE") ? val(kid(a, "ROLE"), "PHRASE") || val(a, "ROLE") : null) })).filter((a) => a.to),
    };
    people.push(person);
    byXref.set(r.xref, person);
  }
  // Refs must be unique; a file that reuses one falls back to the @id@ for the later ones.
  const seenRef = new Set();
  for (const p of people) { if (seenRef.has(p.ref)) p.ref = p.xref.replace(/@/g, ""); seenRef.add(p.ref); }

  const families = [], links = [];
  const linkKey = new Set();
  const addLink = (l) => { const k = `${l.kind}:${l.a}:${l.b}`; if (l.a !== l.b && !linkKey.has(k)) { linkKey.add(k); links.push(l); } };
  for (const r of roots) {
    if (r.tag !== "FAM" || !r.xref) continue;
    const husb = byXref.get(ptr(val(r, "HUSB"))), wife = byXref.get(ptr(val(r, "WIFE")));
    const parents = [husb, wife].filter(Boolean);
    // 7.0 can list more than one HUSB/WIFE as alternatives; only the first of each counts.
    const marr = kid(r, "MARR"), div = kid(r, "DIV") || kid(r, "ANUL");
    const status = String(val(r, "_STAT") || val(r, "_MSTAT") || val(r, "_STATUS") || "").toLowerCase();
    let subtype = "married";
    if (div || /divorc|separat|annul|former|ended/.test(status)) subtype = "former";
    else if (!marr && /partner|unmarried|never|friend|engag|cohabit/.test(status)) subtype = "partner";
    else if (marr && /partner|civil|common/.test(String(val(marr, "TYPE") || "").toLowerCase())) subtype = "partner";
    else if (/widow/.test(status)) subtype = "widowed";
    const couple = !/not a couple|no relationship/.test(status); // two parents who never were (written by toGedcom)
    const ended = kids(r, "EVEN").find((e) => /^end/i.test(val(e, "TYPE") || "")); // toGedcom's end of a couple that wasn't a divorce
    const endDate = div ? gedcomDate(val(div, "DATE")) : ended ? gedcomDate(val(ended, "DATE")) : null;
    const fam = { xref: r.xref, parents: parents.map((p) => p.ref), children: [], subtype, start: marr ? gedcomDate(val(marr, "DATE")) : null, end: endDate };
    if (parents.length === 2 && couple) addLink({ kind: "partner", a: parents[0].ref, b: parents[1].ref, subtype, start: fam.start, end: fam.end });
    for (const c of kids(r, "CHIL")) {
      const child = byXref.get(ptr(c.value));
      if (!child) continue;
      fam.children.push(child.ref);
      // How the child belongs to each parent: Ancestry's _FREL/_MREL on CHIL, else the child's own FAMC PEDI.
      const own = child.famc.find((f) => f.fam === r.xref)?.pedi;
      // By who is HUSB and who is WIFE, not by position: a family with only a mother has her as the only parent.
      const rel = new Map([[husb?.ref, pedi(val(c, "_FREL"))], [wife?.ref, pedi(val(c, "_MREL"))]]);
      for (const p of parents) addLink({ kind: "parent", a: p.ref, b: child.ref, subtype: rel.get(p.ref) || own || "birth" });
    }
    families.push(fam);
  }
  // Children listed only on their own FAMC (no CHIL line in the family).
  const famByXref = new Map(families.map((f) => [f.xref, f]));
  for (const p of people) for (const f of p.famc) {
    const fam = famByXref.get(f.fam);
    if (!fam || fam.children.includes(p.ref)) continue;
    fam.children.push(p.ref);
    for (const par of fam.parents) addLink({ kind: "parent", a: par, b: p.ref, subtype: f.pedi || "birth" });
  }
  for (const p of people) for (const a of p.asso) {
    const other = byXref.get(a.to);
    if (other) addLink({ kind: "friend", a: p.ref, b: other.ref, label: a.label ? a.label.toLowerCase() === "friend" ? null : a.label : null });
  }
  // More than two parents for one child (step-parents listed as parents, or two families claiming the child): keep birth parents first.
  const parentCount = new Map();
  for (const l of links) if (l.kind === "parent") parentCount.set(l.b, (parentCount.get(l.b) || 0) + 1);
  const crowded = [...parentCount].filter(([, n]) => n > 2).length;
  if (crowded) warnings.push(`${crowded} ${crowded === 1 ? "person has" : "people have"} more than two parents in the file; only two are kept for each (birth parents first).`);
  // Couples first, then birth parents before adoptive and step ones (the site keeps two parents per child), then friends.
  const order = (l) => (l.kind === "partner" ? 0 : l.kind === "parent" ? (l.subtype === "birth" ? 1 : 2) : 3);
  links.sort((x, y) => order(x) - order(y));
  return { source, version, charset, people, families, links, warnings };
}

/** The import's tag: where these refs come from ("myheritage"), so the same file imported again finds its people. */
export const sourceTag = (source) => String(source || "ged").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "ged";

const STRENGTH = { "same name": 3, spelling: 2, "first name": 1 };
/**
 * Site people who may be this file person, best first: [{ id, why, score }]. `site`: [{ id, name, aliases, n }];
 * `byRef`: Map "<tag>:<ref>" -> site id from an earlier import. `pick` is the one to preselect, or null: an earlier
 * import's person, or the only one with the same full name. Failing those, on a site that names people by first name
 * alone, the only person here called just that first name is preselected as a guess (`guess: true`) for the admin to
 * check; any other first-name likeness ("Bill" for "William Example") is offered, never picked.
 */
export function suggestMatches(person, site, byRef, tag) {
  const earlier = byRef.get(`${tag}:${person.ref}`);
  const out = [];
  if (earlier) out.push({ id: earlier, why: "imported before", score: 10 });
  const me = { name: person.name, aliases: person.aliases.join(",") };
  // Full names (two words or more) in common are a strong match; a shared single name ("Art", "Bill") is only offered.
  const full = (names) => names.map(foldName).filter((n) => n.includes(" "));
  const mine = new Set(full([person.name, ...person.aliases]));
  const fullMine = full([person.name, ...person.aliases]).map((n) => n.split(" "));
  const contains = (long, short) => long.length > short.length && long[0] === short[0] && short.every((w) => long.includes(w));
  const within = (names) => full(names).map((n) => n.split(" ")).some((t) => fullMine.some((m) => contains(t, m) || contains(m, t)));
  const firsts = new Set([person.name, ...person.aliases].map((n) => foldName(n).split(" ")[0]).filter(Boolean));
  for (const s of site) {
    if (s.id === earlier) continue;
    let why = nameLikeness(me, s);
    if (!why && within([s.name, ...String(s.aliases || "").split(",")])) why = "first name";
    if (!why) continue;
    let score = STRENGTH[why];
    if (why === "same name") {
      if (full([s.name, ...String(s.aliases || "").split(",")]).some((n) => mine.has(n))) why = "same full name";
      else score = 1.5;
    }
    // "Clara Example" here as "Clara Example Second" (maiden and married names): same first name, every word of the shorter
    // full name in the longer one. As strong as the same full name.
    if (score < 3 && within([s.name, ...String(s.aliases || "").split(",")])) { why = "maiden or married name"; score = 3; }
    // Known here by just this first name ("Clara" for "Clara Example"): likely, on a site that tags first names only.
    const theirs = foldName(s.name);
    if (score < 3 && !theirs.includes(" ") && firsts.has(theirs)) { why = "first name only here"; score = 2.5; }
    out.push({ id: s.id, why, score: score + Math.min(0.9, (s.n || 0) / 1000) });
  }
  out.sort((a, b) => b.score - a.score);
  const strong = out.filter((c) => c.score >= 3 && c.score < 10);
  const likely = out.filter((c) => c.score >= 2.5 && c.score < 3);
  if (earlier) return { candidates: out.slice(0, 8), pick: earlier, guess: false };
  if (strong.length) return { candidates: out.slice(0, 8), pick: strong.length === 1 ? strong[0].id : null, guess: false };
  return { candidates: out.slice(0, 8), pick: likely.length === 1 ? likely[0].id : null, guess: likely.length === 1 };
}

/**
 * Everyone within `steps` links (parent, child or partner) of the `start` refs, including them. For "bring in the
 * people you matched and their close family" rather than a whole tree of distant ancestors.
 */
export function nearby(links, start, steps = 2) {
  const adj = new Map();
  const add = (a, b) => { if (!adj.has(a)) adj.set(a, []); adj.get(a).push(b); };
  for (const l of links) if (l.kind !== "friend") { add(l.a, l.b); add(l.b, l.a); }
  const dist = new Map([...start].map((r) => [r, 0]));
  const queue = [...start];
  for (let i = 0; i < queue.length; i++) {
    const x = queue[i], d = dist.get(x);
    if (d >= steps) continue;
    for (const y of adj.get(x) || []) if (!dist.has(y)) { dist.set(y, d + 1); queue.push(y); }
  }
  return new Set(dist.keys());
}

// ---------- writing ----------

const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
/** One plain date the site keeps ("12 Mar 1931", "March 1931", "1931") as GEDCOM ("12 MAR 1931"), or null. */
function toPlainGedcom(s) {
  const m = /^(?:(\d{1,2})\s+)?(?:([a-z]+)\.?\s+)?(\d{3,4})$/i.exec(s.trim());
  if (!m) return null;
  let mon = "";
  if (m[2]) {
    const i = MONTH_NAMES.findIndex((n) => n.startsWith(m[2].toLowerCase()) && m[2].length >= 3);
    if (i < 0) return null;
    mon = MONTH_NAMES[i].slice(0, 3).toUpperCase();
  } else if (m[1]) return null;
  return [m[1] && Number(m[1]), mon, m[3]].filter(Boolean).join(" ");
}

/**
 * A date as the site keeps it, as a GEDCOM DATE value: the inverse of gedcomDate. "about 1890" -> "ABT 1890",
 * "before 1950" -> "BEF 1950", "1892–1894" -> "BET 1892 AND 1894", "12 Mar 1931" -> "12 MAR 1931"; anything else
 * ("summer 1978", "during the war") as a date phrase, "(summer 1978)". null for no date or "date unknown".
 */
export function toGedcomDate(text) {
  const s = String(text ?? "").trim().replace(/\s+/g, " ");
  if (!s || /^date unknown$/i.test(s)) return null;
  let m, d;
  if ((m = /^(?:about|abt\.?|c\.|ca\.?|circa|around)\s*(.+)$/i.exec(s)) && (d = toPlainGedcom(m[1]))) return `ABT ${d}`;
  if ((m = /^before\s+(.+)$/i.exec(s)) && (d = toPlainGedcom(m[1]))) return `BEF ${d}`;
  if ((m = /^after\s+(.+)$/i.exec(s)) && (d = toPlainGedcom(m[1]))) return `AFT ${d}`;
  if ((m = /^(.+?)\s*(?:–|—|-|to)\s*(.+)$/i.exec(s))) { const a = toPlainGedcom(m[1]), b = toPlainGedcom(m[2]); if (a && b) return `BET ${a} AND ${b}`; }
  if ((d = toPlainGedcom(s))) return d;
  return `(${s.replace(/[()]/g, "")})`;
}

const SUFFIX = /^(jr|sr|ii|iii|iv|v)\.?$/i;
/** A site name as a GEDCOM NAME: the last word is taken as the surname ("Ann Lee Example" -> "Ann Lee /Example/"). */
function gedcomName(name) {
  const w = String(name || "").replace(/\//g, " ").trim().split(/\s+/).filter(Boolean);
  if (!w.length) return "";
  const suffix = w.length > 2 && SUFFIX.test(w[w.length - 1]) ? w.pop() : "";
  if (w.length === 1) return [w[0], suffix].filter(Boolean).join(" ");
  const surname = w.pop();
  return [w.join(" "), `/${surname}/`, suffix].filter(Boolean).join(" ");
}

/**
 * The site's family as a GEDCOM 5.5.1 file (UTF-8): people with their names, other names, sex, birth and death, and
 * how they're linked. Each couple and each pair of parents is a FAM, with the children they share; a child's
 * adopted, step or foster tie is on CHIL as Ancestry's _FREL/_MREL and, where both parents agree and GEDCOM has a
 * word for it, on the child's FAMC as PEDI. Partners who aren't married have a MARR of TYPE "Partners" (and _STAT "Partners"); a former couple has a
 * DIV; two parents who were never a couple have _STAT "Not a couple" (parseGedcom then makes no partner link). Friends
 * are ASSO with RELA. Photos, places, captions and notes aren't part of it.
 *
 * people: [{ id, name, aliases: [..], birth_name?, others?: [{ n, k }], born, died, sex, uid? }] (uid: a person's id from the tree they were imported
 * from, written as _UID so that tree's program can match them again). links: as GET /api/family's rows,
 * [id, kind, a, b, subtype, label, start, end]. Links to people not in `people` are left out.
 */
export function toGedcom({ people, links, source = "Family Photo Gallery", title = "", date = new Date() }) {
  const out = [];
  const line = (level, tag, value, xref) => {
    // Values longer than GEDCOM's line limit go on as CONC; "@" in a value is doubled.
    let v = value == null ? "" : String(value).replace(/[\r\n]+/g, " ").replace(/@/g, (m, i, all) => (/^@[^@\s]+@$/.test(all) ? m : "@@"));
    const first = v.slice(0, 200);
    out.push([level, xref, tag, first].filter((x) => x !== undefined && x !== "").join(" "));
    for (v = v.slice(200); v; v = v.slice(200)) out.push(`${level + 1} CONC ${v.slice(0, 200)}`);
  };
  const ids = new Set(people.map((p) => p.id));
  const I = (id) => `@I${id}@`;
  const byId = new Map(people.map((p) => [p.id, p]));
  const born = (id) => byId.get(id)?.born || "";
  const year = (t) => Number(/\d{4}/.exec(t || "")?.[0]) || 9999;

  // Families: every partner pair, then every child's pair (or single) of parents.
  const fams = new Map(); // key "a:b" (or "a") -> { parents: [a, b?], couple: link | null, kids: [{ id, rel: {parentId: subtype} }] }
  const famOf = (pa) => {
    const key = [...pa].sort((x, y) => x - y).join(":");
    if (!fams.has(key)) fams.set(key, { parents: pa, couple: null, kids: [] });
    return fams.get(key);
  };
  const parentsOf = new Map(), friends = new Map();
  for (const [, kind, a, b, subtype, label, start, end] of links) {
    if (!ids.has(a) || !ids.has(b)) continue;
    if (kind === "partner") famOf([a, b]).couple = { subtype, start, end };
    else if (kind === "parent") { if (!parentsOf.has(b)) parentsOf.set(b, []); parentsOf.get(b).push({ id: a, subtype: subtype || "birth" }); }
    else if (kind === "friend") { if (!friends.has(a)) friends.set(a, []); friends.get(a).push({ id: b, label }); }
  }
  for (const [child, ps] of parentsOf) {
    const two = ps.slice(0, 2);
    famOf(two.map((p) => p.id)).kids.push({ id: child, rel: Object.fromEntries(two.map((p) => [p.id, p.subtype])) });
  }
  // HUSB/WIFE by sex where known (GEDCOM 5.5.1 has only those two words), else in order.
  const list = [...fams.values()].map((f) => {
    let [h, w] = f.parents;
    if (w !== undefined && (byId.get(h)?.sex === "F" || byId.get(w)?.sex === "M") && byId.get(h)?.sex !== byId.get(w)?.sex) [h, w] = [w, h];
    f.kids.sort((x, y) => year(born(x.id)) - year(born(y.id)) || x.id - y.id);
    return { ...f, husb: h, wife: w };
  });
  list.sort((x, y) => Math.min(...x.parents) - Math.min(...y.parents) || Math.max(...x.parents) - Math.max(...y.parents));
  list.forEach((f, i) => { f.xref = `@F${i + 1}@`; });
  const famsOf = new Map(), famcOf = new Map();
  for (const f of list) {
    for (const p of f.parents) { if (!famsOf.has(p)) famsOf.set(p, []); famsOf.get(p).push(f); }
    for (const k of f.kids) famcOf.set(k.id, { f, rel: k.rel });
  }

  const d = date;
  line(0, "HEAD");
  line(1, "SOUR", "FAMILY_PHOTO_GALLERY");
  line(2, "NAME", source);
  line(1, "DATE", `${d.getDate()} ${MONTH_NAMES[d.getMonth()].slice(0, 3).toUpperCase()} ${d.getFullYear()}`);
  line(1, "GEDC");
  line(2, "VERS", "5.5.1");
  line(2, "FORM", "LINEAGE-LINKED");
  line(1, "CHAR", "UTF-8");
  if (title) line(1, "NOTE", `Exported from ${title}. Photos aren't included.`);

  const PEDI_OUT = { adopted: "adopted", foster: "foster", birth: "birth" };
  for (const p of people) {
    line(0, "INDI", undefined, I(p.id));
    // The full name at birth (when there is one) is the main NAME and the display name an extra one; nicknames are the main NAME's NICK;
    // a married name is an extra NAME of TYPE married, the other kinds TYPE aka. Older callers pass `aliases` (all "aka") only.
    const birth = p.birth_name && p.birth_name !== p.name ? p.birth_name : "";
    const others = p.others ? p.others : (p.aliases || []).map((n) => ({ n, k: "aka" }));
    line(1, "NAME", gedcomName(birth || p.name) || "(no name)");
    if (birth) line(2, "TYPE", "birth");
    for (const o of others) if (o.k === "nickname" && o.n) line(2, "NICK", o.n);
    const extra = [...(birth ? [{ n: p.name, k: "aka" }] : []), ...others.filter((o) => o.k !== "nickname")];
    for (const o of extra) if (o.n && o.n !== (birth || p.name)) { line(1, "NAME", o.k === "married" && !/\s/.test(o.n.trim()) ? `/${o.n.trim().replace(/\//g, " ")}/` : gedcomName(o.n)); line(2, "TYPE", o.k === "married" ? "married" : "aka"); }
    if (p.sex === "M" || p.sex === "F") line(1, "SEX", p.sex);
    for (const [tag, text] of [["BIRT", p.born], ["DEAT", p.died]]) {
      if (!text) continue;
      const v = toGedcomDate(text);
      if (v) { line(1, tag); line(2, "DATE", v); } else line(1, tag, "Y");
    }
    if (p.uid) line(1, "_UID", p.uid);
    const c = famcOf.get(p.id);
    if (c) {
      line(1, "FAMC", c.f.xref);
      const rels = [...new Set(Object.values(c.rel))];
      if (rels.length === 1 && rels[0] !== "birth" && PEDI_OUT[rels[0]]) line(2, "PEDI", PEDI_OUT[rels[0]]);
    }
    for (const f of famsOf.get(p.id) || []) line(1, "FAMS", f.xref);
    for (const fr of friends.get(p.id) || []) { line(1, "ASSO", I(fr.id)); line(2, "RELA", fr.label || "Friend"); }
  }
  const REL = { birth: "Natural", adopted: "Adopted", step: "Step", foster: "Foster" };
  for (const f of list) {
    line(0, "FAM", undefined, f.xref);
    if (f.husb !== undefined) line(1, "HUSB", I(f.husb));
    if (f.wife !== undefined) line(1, "WIFE", I(f.wife));
    const c = f.couple;
    if (!c && f.parents.length === 2) line(1, "_STAT", "Not a couple");
    else if (c) {
      line(1, "MARR", c.start ? undefined : "Y");
      if (c.start) line(2, "DATE", toGedcomDate(c.start));
      if (c.subtype === "partner") { line(2, "TYPE", "Partners"); line(1, "_STAT", "Partners"); }
      if (c.subtype === "former") { line(1, "DIV", c.end ? undefined : "Y"); if (c.end) line(2, "DATE", toGedcomDate(c.end)); }
      if (c.subtype === "widowed") line(1, "_STAT", "Widowed");
      // Any other couple that ended (widowed, partners who parted): GEDCOM has no tag, so a family event "Ended".
      if (c.subtype !== "former" && c.end && toGedcomDate(c.end)) { line(1, "EVEN"); line(2, "TYPE", "Ended"); line(2, "DATE", toGedcomDate(c.end)); }
    }
    for (const k of f.kids) {
      line(1, "CHIL", I(k.id));
      const fr = k.rel[f.husb], mr = k.rel[f.wife];
      if ((fr && fr !== "birth") || (mr && mr !== "birth")) {
        if (fr) line(2, "_FREL", REL[fr] || "Natural");
        if (mr) line(2, "_MREL", REL[mr] || "Natural");
      }
    }
  }
  line(0, "TRLR");
  return out.join("\r\n") + "\r\n";
}
