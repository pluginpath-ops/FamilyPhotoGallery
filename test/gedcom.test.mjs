// GEDCOM import: reading the file, its dates, and matching its people to the site's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeGedcom, parseLines, parseGedcom, gedcomDate, toGedcomDate, toGedcom, nearby, suggestMatches, sourceTag } from "../public/js/lib/gedcom.js";
import { lifeDate } from "../public/js/lib/family.js";

const file = () => parseGedcom(readFileSync(new URL("./fixtures/family.ged", import.meta.url), "utf8"));
const byName = (g, n) => g.people.find((p) => p.name === n);

test("GEDCOM dates become text the site reads, with the right span", () => {
  const cases = [
    ["12 MAR 1961", "12 Mar 1961"], ["JUN 1915", "Jun 1915"], ["1940", "1940"], ["ABT 1890", "about 1890"], ["EST 1890", "about 1890"],
    ["CAL 1890", "about 1890"], ["BEF 1950", "before 1950"], ["AFT 1890", "after 1890"], ["BET 1892 AND 1894", "1892–1894"],
    ["FROM 1940 TO 1945", "1940–1945"], ["FROM 1940", "after 1940"], ["TO 1945", "before 1945"], ["INT 1890 (family bible)", "1890"],
    ["(during the war)", "during the war"], ["1699/00", "1699"], ["@#DJULIAN@ 1 JAN 1700", "1 Jan 1700"], ["", null], ["44 B.C.", null],
  ];
  for (const [g, want] of cases) assert.equal(gedcomDate(g), want, g);
  assert.deepEqual(lifeDate(gedcomDate("BET 1892 AND 1894")), { text: "1892–1894", from: "1892-01-01", to: "1894-12-31" });
  assert.deepEqual(lifeDate("before 1950"), { text: "before 1950", from: null, to: "1950-12-31" });
  assert.deepEqual(lifeDate("after 1890"), { text: "after 1890", from: "1890-01-01", to: null });
  assert.equal(lifeDate("about 1890").from, "1887-01-01");
  assert.deepEqual(lifeDate("during the war"), { text: "during the war", from: null, to: null });
  assert.equal(lifeDate("  "), null);
});

test("lines fold CONT and CONC into their value, and odd lines are counted, not fatal", () => {
  const { roots, bad } = parseLines("0 @N1@ NOTE First\r\n1 CONC  half\r\n1 CONT second line\nnot gedcom at all\n0 TRLR");
  assert.equal(roots[0].value, "First half\nsecond line");
  assert.equal(bad, 1);
});

test("a MyHeritage file gives people, names, dates and stable refs", () => {
  const g = file();
  assert.equal(g.source, "MyHeritage Family Tree Builder");
  assert.equal(sourceTag(g.source), "myheritage-family-tree-builder");
  assert.equal(g.people.length, 8);
  const art = byName(g, "Arthur Example");
  assert.equal(art.ref, "1A2B3C", "_UID is the ref");
  assert.deepEqual(art.aliases, ["Art"]);
  assert.equal(art.born, "about 1890");
  assert.equal(art.died, "12 Mar 1961");
  assert.equal(art.sex, "M");
  const bea = byName(g, "Beatrice Sample");
  assert.deepEqual(bea.aliases, ["Beatrice Example"], "married name");
  assert.equal(bea.died, "date unknown", "DEAT Y");
  assert.equal(byName(g, "Clara Example").ref, "I3", "no _UID: the @id@");
  assert.equal(byName(g, "Grace Second").born, "during the war");
  assert.deepEqual(g.warnings, []);
});

test("couples and children become partner and parent links, each marriage keeping its own children", () => {
  const g = file();
  const ref = (n) => byName(g, n).ref;
  const has = (kind, a, b) => g.links.find((l) => l.kind === kind && l.a === ref(a) && l.b === ref(b));
  assert.equal(has("partner", "Arthur Example", "Beatrice Sample").subtype, "married");
  assert.equal(has("partner", "Arthur Example", "Beatrice Sample").start, "Jun 1915");
  const first = has("partner", "Dennis Former", "Clara Example");
  assert.equal(first.subtype, "former");
  assert.equal(first.end, "about 1946");
  assert.equal(has("partner", "Frank Second", "Clara Example").subtype, "married");
  assert.ok(has("parent", "Arthur Example", "Clara Example") && has("parent", "Beatrice Sample", "Clara Example"));
  assert.ok(has("parent", "Dennis Former", "Eli Former") && has("parent", "Clara Example", "Eli Former"));
  assert.ok(!has("parent", "Frank Second", "Eli Former"), "Eli is from the first marriage only");
  assert.equal(has("parent", "Frank Second", "Grace Second").subtype, "adopted", "PEDI");
  assert.ok(has("parent", "Clara Example", "Hal Second"), "a child listed only by its own FAMC");
  assert.equal(has("friend", "Frank Second", "Arthur Example").label, "Neighbor");
  // Couples first, birth parents before adopted ones.
  const kinds = g.links.map((l) => (l.kind === "parent" ? `parent-${l.subtype}` : l.kind));
  assert.ok(kinds.indexOf("parent-adopted") > kinds.lastIndexOf("parent-birth") && kinds.lastIndexOf("partner") < kinds.indexOf("parent-birth"));
});

test("close family of the matched people, two links out", () => {
  const g = file();
  const ref = (n) => byName(g, n).ref;
  const near = nearby(g.links, [ref("Eli Former")], 2);
  assert.ok(near.has(ref("Clara Example")) && near.has(ref("Frank Second")) && near.has(ref("Arthur Example")) && near.has(ref("Grace Second")));
  const one = nearby(g.links, [ref("Eli Former")], 1);
  assert.deepEqual([...one].sort(), [ref("Clara Example"), ref("Dennis Former"), ref("Eli Former")].sort());
  assert.ok(!nearby(g.links, [ref("Eli Former")], 0).has(ref("Clara Example")));
});

test("matches: an earlier import or one full-name match is picked; a nickname is only offered", () => {
  const g = file();
  const site = [{ id: 1, name: "Arthur Example", aliases: "", n: 40 }, { id: 2, name: "Art", aliases: "", n: 3 }, { id: 3, name: "Clara", aliases: "", n: 90 }, { id: 4, name: "Frank Second", aliases: "", n: 1 }, { id: 5, name: "Frank Second", aliases: "", n: 2 }];
  const m = (n, byRef = new Map()) => suggestMatches(byName(g, n), site, byRef, "t");
  assert.equal(m("Arthur Example").pick, 1);
  assert.deepEqual([m("Clara Example").pick, m("Clara Example").guess], [3, true], "first name only here: a guess");
  assert.equal(m("Clara Example").candidates[0].id, 3);
  assert.equal(m("Frank Second").pick, null, "two people with that name: the admin chooses");
  assert.equal(m("Clara Example", new Map([["t:I3", 3]])).pick, 3);
  assert.equal(m("Hal Second").candidates.length, 0);
});

test("on a first-name site, the only person called just that first name is a guess; two such people are not", () => {
  const g = file();
  const site = [{ id: 1, name: "Clara", aliases: "", n: 90 }, { id: 2, name: "Clarabel", aliases: "", n: 5 }, { id: 3, name: "Grace", aliases: "", n: 1 }, { id: 4, name: "Grace", aliases: "", n: 2 }, { id: 5, name: "Arthur Example", aliases: "", n: 1 }, { id: 6, name: "Arthur", aliases: "", n: 50 }];
  const m = (n) => suggestMatches(byName(g, n), site, new Map(), "t");
  assert.deepEqual([m("Clara Example").pick, m("Clara Example").guess], [1, true]);
  assert.equal(m("Clara Example").candidates[0].why, "first name only here");
  assert.equal(m("Grace Second").pick, null, "two Graces here");
  assert.deepEqual([m("Arthur Example").pick, m("Arthur Example").guess], [5, false], "a full name beats a first-name guess");
  const site2 = [{ id: 7, name: "Clara Example Second", aliases: "", n: 4 }, { id: 8, name: "Clara", aliases: "", n: 90 }, { id: 9, name: "Beatrice Example", aliases: "", n: 2 }];
  const m2 = (n) => suggestMatches(byName(g, n), site2, new Map(), "t");
  assert.deepEqual([m2("Clara Example").pick, m2("Clara Example").candidates[0].why], [7, "maiden or married name"], "maiden name + married name here");
  assert.equal(m2("Beatrice Sample").pick, 9, "her married name (an alias in the file) is the name here");
});

test("files in other encodings still read", () => {
  const latin = new Uint8Array([...new TextEncoder().encode("0 @I1@ INDI\n1 NAME Ren"), 0xe9, ...new TextEncoder().encode(" /Example/\n")]);
  const d = decodeGedcom(latin);
  assert.equal(d.encoding, "Windows-1252");
  assert.equal(parseGedcom(d.text).people[0].name, "René Example");
  const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("0 @I1@ INDI\n1 NAME Zoë /Example/\n")]);
  assert.equal(parseGedcom(decodeGedcom(bom).text).people[0].name, "Zoë Example");
});

test("site dates go back to GEDCOM dates, and come back unchanged", () => {
  const cases = [["about 1890", "ABT 1890"], ["c. 1965", "ABT 1965"], ["before 1950", "BEF 1950"], ["after Jun 1900", "AFT JUN 1900"],
    ["1892–1894", "BET 1892 AND 1894"], ["12 Mar 1931", "12 MAR 1931"], ["March 1931", "MAR 1931"], ["1931", "1931"],
    ["summer 1978", "(summer 1978)"], ["date unknown", null], ["", null]];
  for (const [site, ged] of cases) assert.equal(toGedcomDate(site), ged, site);
  for (const t of ["about 1890", "before 1950", "1892–1894", "12 Mar 1931", "Mar 1931", "summer 1978"]) assert.equal(gedcomDate(toGedcomDate(t)), t);
});

test("an export reads back as the same people and links", () => {
  const people = [
    { id: 1, name: "Arthur Example", aliases: ["Art"], born: "about 1890", died: "12 Mar 1961", sex: "M", uid: "1A2B3C4D5E6F7A8B" },
    { id: 2, name: "Beatrice Sample Example", aliases: [], born: "1892–1894", died: "date unknown", sex: "F" },
    { id: 3, name: "Clara", aliases: [], born: "summer 1920", sex: "F" },
    { id: 4, name: "Dennis Former Jr.", aliases: [], sex: "M" },
    { id: 5, name: "Eli Former", aliases: [] },
    { id: 6, name: "Frank Second", aliases: [], sex: "M" },
    { id: 7, name: "Grace Second", aliases: [] },
    { id: 8, name: "Hal Second", aliases: [] },
    { id: 9, name: "Ivy @ Home", aliases: [] },
    { id: 10, name: "Jo Single", aliases: [] },
    { id: 11, name: "Kim Partner", aliases: [] },
    { id: 12, name: "Lou Never", aliases: [] },
    { id: 13, name: "Max Child", aliases: [] },
  ];
  const links = [
    [1, "partner", 1, 2, "married", null, "Jun 1915", null],
    [2, "parent", 1, 3, "birth"], [3, "parent", 2, 3, "birth"],
    [4, "partner", 3, 4, "former", null, "1940", "about 1946"],
    [5, "parent", 4, 5, "birth"], [6, "parent", 3, 5, "birth"],
    [7, "partner", 3, 6, "widowed", null, "1948", null],
    [8, "parent", 6, 7, "adopted"], [9, "parent", 3, 7, "adopted"],
    [10, "parent", 6, 8, "step"], [11, "parent", 3, 8, "birth"],
    [12, "friend", 1, 6, null, "Neighbor"], [13, "friend", 2, 9, null, null],
    [14, "partner", 10, 11, "partner", null, "2001", null],
    [15, "parent", 10, 13, "birth"], [16, "parent", 12, 13, "birth"],
    [17, "parent", 12, 9, "foster"],
    [18, "parent", 99, 9, "birth"], // someone not exported
  ];
  const text = toGedcom({ people, links, title: "Example family", date: new Date(2026, 11, 7) });
  assert.match(text, /^0 HEAD\r\n1 SOUR FAMILY_PHOTO_GALLERY\r\n/);
  assert.match(text, /1 DATE 7 DEC 2026/);
  assert.match(text, /1 NAME Dennis \/Former\/ Jr\./);
  assert.match(text, /1 NAME Ivy @@ \/Home\//, "@ doubled");
  assert.match(text, /1 _UID 1A2B3C4D5E6F7A8B/);
  assert.ok(!/@I99@/.test(text), "nobody outside the export");
  const g = parseGedcom(text);
  assert.deepEqual(g.warnings, []);
  const id = (ref) => (/^I\d+$/.test(ref) ? Number(ref.slice(1)) : ref === "1A2B3C4D5E6F7A8B" ? 1 : ref);
  const p = (n) => g.people.find((x) => id(x.ref) === n);
  assert.equal(p(1).name, "Arthur Example");
  assert.deepEqual(p(1).aliases, ["Art"]);
  assert.deepEqual([p(1).born, p(1).died, p(1).sex], ["about 1890", "12 Mar 1961", "M"]);
  assert.deepEqual([p(2).name, p(2).born, p(2).died], ["Beatrice Sample Example", "1892–1894", "date unknown"]);
  assert.deepEqual([p(3).name, p(3).born, p(5).sex], ["Clara", "summer 1920", null]);
  assert.equal(p(9).name, "Ivy @ Home");
  const back = g.links.map((l) => [l.kind, id(l.a), id(l.b), l.subtype ?? null, l.label ?? null, l.start ?? null, l.end ?? null].join("|")).sort();
  const pair = (k, a, b) => (k === "parent" || a < b ? [a, b] : [b, a]);
  const want = links.filter((l) => l[2] !== 99).map(([, k, a, b, st, label, start, end]) => {
    const [x, y] = pair(k, a, b);
    return [k, x, y, k === "friend" ? null : st, label ?? null, start ?? null, end ?? null].join("|");
  });
  // Pairs come back in file order (HUSB first, the ASSO's owner first): compare as unordered pairs.
  const norm = (row) => { const [k, a, b, ...rest] = row.split("|"); const [x, y] = k === "parent" ? [a, b] : [a, b].sort(); return [k, x, y, ...rest].join("|"); };
  assert.deepEqual(back.map(norm).sort(), want.map(norm).sort());
});

test("a family with only a mother keeps her adopted tie (_MREL), and an @ on a continuation line reads once", () => {
  const g = parseGedcom([
    "0 HEAD", "1 GEDC", "2 VERS 5.5.1",
    "0 @I1@ INDI", "1 NAME Ann /Lee/", "1 NOTE first part", "2 CONC a@@b",
    "0 @I2@ INDI", "1 NAME Cat /Lee/",
    "0 @F1@ FAM", "1 WIFE @I1@", "1 CHIL @I2@", "2 _MREL Adopted",
    "0 TRLR"].join("\n"));
  assert.deepEqual(g.links.map((l) => [l.kind, l.a, l.b, l.subtype]), [["parent", "I1", "I2", "adopted"]]);
  const { roots } = parseLines("0 @I1@ INDI\n1 NOTE x\n2 CONC a@@b\n2 CONT c@@d");
  assert.equal(roots[0].children[0].value, "xa@b\nc@d");
});

test("the end of every couple goes out and comes back: a divorce, a widowing, partners who parted", () => {
  const people = [1, 2, 3, 4, 5, 6].map((id) => ({ id, name: `P${id} Test`, aliases: [] }));
  const text = toGedcom({ people, links: [
    [1, "partner", 1, 2, "former", null, "1950", "1960"],
    [2, "partner", 3, 4, "widowed", null, "1952", "about 2016"],
    [3, "partner", 5, 6, "partner", null, "1990", "1995"],
  ] });
  const back = parseGedcom(text).links.filter((l) => l.kind === "partner").map((l) => [l.subtype, l.start, l.end]);
  assert.deepEqual(back, [["former", "1950", "1960"], ["widowed", "1952", "about 2016"], ["partner", "1990", "1995"]]);
});
