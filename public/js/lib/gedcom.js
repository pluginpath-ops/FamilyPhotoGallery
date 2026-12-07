// Reading GEDCOM, the plain-text family tree file every genealogy site exports (MyHeritage, Ancestry, FamilySearch
// through partner apps, RootsMagic, Gramps…). Versions 5.5.1 and 7.0. Only what the tree needs is read (people, names,
// sex, birth and death, couples and their children, adoption, associates); every other record and tag is passed over,
// so vendor extensions can't break it.
import { nameLikeness, foldName } from "./names.js";
//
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
      if (parent) parent.value = (parent.value || "") + (tag === "CONT" ? "\n" : "") + value;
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
  if (bad) warnings.push(`${bad} line${bad === 1 ? "" : "s"} didn't look like GEDCOM and were left out.`);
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
    const parents = [ptr(val(r, "HUSB")), ptr(val(r, "WIFE"))].map((x) => x && byXref.get(x)).filter(Boolean);
    // 7.0 can list more than one HUSB/WIFE as alternatives; only the first of each counts.
    const marr = kid(r, "MARR"), div = kid(r, "DIV") || kid(r, "ANUL");
    const status = String(val(r, "_STAT") || val(r, "_MSTAT") || val(r, "_STATUS") || "").toLowerCase();
    let subtype = "married";
    if (div || /divorc|separat|annul|former|ended/.test(status)) subtype = "former";
    else if (!marr && /partner|unmarried|never|friend|engag|cohabit/.test(status)) subtype = "partner";
    else if (marr && /partner|civil|common/.test(String(val(marr, "TYPE") || "").toLowerCase())) subtype = "partner";
    const fam = { xref: r.xref, parents: parents.map((p) => p.ref), children: [], subtype, start: marr ? gedcomDate(val(marr, "DATE")) : null, end: div ? gedcomDate(val(div, "DATE")) : null };
    if (parents.length === 2) addLink({ kind: "partner", a: parents[0].ref, b: parents[1].ref, subtype, start: fam.start, end: fam.end });
    for (const c of kids(r, "CHIL")) {
      const child = byXref.get(ptr(c.value));
      if (!child) continue;
      fam.children.push(child.ref);
      // How the child belongs to each parent: Ancestry's _FREL/_MREL on CHIL, else the child's own FAMC PEDI.
      const own = child.famc.find((f) => f.fam === r.xref)?.pedi;
      const rel = { [parents[0]?.ref]: pedi(val(c, "_FREL")), [parents[1]?.ref]: pedi(val(c, "_MREL")) };
      for (const p of parents) addLink({ kind: "parent", a: p.ref, b: child.ref, subtype: rel[p.ref] || own || "birth" });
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
