// Structured person names (issue #112): a display name, a full name at birth, and other names with a kind.
// Pure rules (pnames.js), migration, search, suggestions' surname signal, edits (provisional, undo, revert), merge and its revert,
// and privacy: only a trusted browser or the admin is ever sent the birth name or the married/nickname/spelled/legal names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDb } from "./d1.mjs";
import worker from "../src/index.js";
import { forgetSetting, sign } from "../src/auth.js";
import { buildFtsQuery } from "../src/edits.js";
import { mergePeople } from "../src/people.js";
import { revertEdit } from "../src/admin.js";
import { matchedName, cleanOthers, nameLine, allNames, akaText, surnameOf, nameWords, nameHaystack } from "../public/js/lib/pnames.js";
import { surnames, suggestions } from "../public/js/lib/suggest.js";
import { nameLikeness } from "../public/js/lib/names.js";
import { toGedcom } from "../public/js/lib/gedcom.js";
import { indexLinks } from "../public/js/lib/family.js";

const leaks = (t) => ["Palmer", "Johnson", "Richard Preston", "Frank\""].some((x) => t.includes(x));

test("cleanOthers: free text with a kind; empty and repeated dropped, unknown kind becomes Also known as", () => {
  assert.deepEqual(cleanOthers([{ n: " Johnson ", k: "married" }, { n: "johnson", k: "married" }, { n: "", k: "aka" }, { n: "Dick", k: "wat" }, { n: "A, B", k: "nickname" }]),
    [{ n: "Johnson", k: "married" }, { n: "Dick", k: "aka" }, { n: "A B", k: "nickname" }]);
  assert.deepEqual(cleanOthers("not json"), []);
  assert.deepEqual(cleanOthers(JSON.stringify([{ n: "X", k: "legal" }])), [{ n: "X", k: "legal" }]);
  assert.equal(akaText([{ n: "Johnson", k: "married" }, { n: "Bob", k: "aka" }, { n: "Rob", k: "aka" }]), "Bob, Rob", "only Also known as feeds people.aliases");
  assert.equal(surnameOf("Susan B. Palmer"), "Palmer");
  assert.equal(surnameOf("Cher"), "Cher");
});

test("nameLine: Born only when it differs from the display name", () => {
  const sue = { name: "Sue Smith", birth_name: "Susan B. Palmer", others: [{ n: "Johnson", k: "married" }, { n: "Dick", k: "nickname" }] };
  assert.equal(nameLine(sue), "Born Susan B. Palmer · also Johnson (married), Dick");
  assert.equal(nameLine({ name: "Dick Myers", birth_name: "dick  myers" }), "");
  assert.equal(nameLine({ name: "Dick Myers", birth_name: "Richard Preston Myers" }), "Born Richard Preston Myers");
  assert.equal(nameLine({ name: "Ann" }), "");
  assert.equal(nameLine({ name: "Ann", others: [{ n: "Ann", k: "aka" }] }), "", "an entry equal to the display name says nothing");
});

test("every name matches, accents and case ignored", () => {
  const sue = { id: 1, name: "Sue Smith", aliases: "", birth_name: "Susan B. Pálmer", other_names: JSON.stringify([{ n: "Johnson", k: "married" }]) };
  assert.deepEqual(allNames(sue), ["Sue Smith", "Susan B. Pálmer", "Johnson"]);
  assert.ok(nameWords(sue).includes("palmer"));
  assert.ok(nameHaystack(sue).includes("johnson"));
  for (const t of ["palm", "PÁLMER", "john", "smi", "susan"]) assert.match(buildFtsQuery(t, [sue]), /OR/, t); // the person's id token is in the query
  assert.doesNotMatch(buildFtsQuery("zzz", [sue]), /OR/);
  // …but with only the public columns (what an untrusted caller's search is given), the birth and married names find nobody
  assert.doesNotMatch(buildFtsQuery("palmer", [{ id: 1, name: "Sue Smith", aliases: "" }]), /OR/);
  assert.match(buildFtsQuery("smith", [{ id: 1, name: "Sue Smith", aliases: "" }]), /OR/);
});

test("duplicate finder sees the other names too", () => {
  assert.equal(nameLikeness({ name: "Sue Smith", others: [{ n: "Susan Palmer", k: "aka" }] }, { name: "Susan Palmer" }), "same name");
});

test("suggestions: birth, married and display surnames are all a same-surname signal", () => {
  assert.deepEqual([...surnames({ name: "Sue Smith", birth_name: "Susan B. Palmer", others: [{ n: "Johnson", k: "married" }, { n: "Dick", k: "nickname" }] })].sort(), ["johnson", "palmer", "smith"]);
  assert.deepEqual([...surnames({ name: "Liz", others: [{ n: "Frank", k: "married" }] })], ["frank"]);
  assert.deepEqual([...surnames({ name: "Dick", others: [{ n: "Rich", k: "nickname" }] })], [], "a lone nickname is not a surname");
  // Sue (display "Sue Smith", born Palmer) is not in any tree; Ann Palmer is: Sue is asked about Ann through the birth name alone.
  const people = [{ id: 1, name: "Ann Palmer" }, { id: 2, name: "Sue Smith", birth_name: "Susan B. Palmer" }, { id: 3, name: "Zed Other" }];
  const ix = indexLinks([[1, "parent", 1, 4]]);
  const out = suggestions({ people: [...people, { id: 4, name: "Kid" }], ix });
  assert.ok(out.some((s) => s.id === 2 && s.other === 1), JSON.stringify(out));
  assert.ok(!out.some((s) => s.id === 3));
});

test("GEDCOM: birth name is the main NAME, married an extra NAME, nickname a NICK", () => {
  const text = toGedcom({ people: [{ id: 1, name: "Sue Smith", aliases: [], birth_name: "Susan B. Palmer", others: [{ n: "Johnson", k: "married" }, { n: "Susie", k: "nickname" }, { n: "Suzy", k: "spelled" }] }], links: [] });
  const lines = text.split(/\r?\n/);
  const i = lines.findIndex((l) => l.startsWith("1 NAME"));
  assert.equal(lines[i], "1 NAME Susan B. /Palmer/");
  assert.equal(lines[i + 1], "2 TYPE birth");
  assert.ok(lines.includes("2 NICK Susie"));
  assert.ok(lines.includes("1 NAME /Johnson/") && lines[lines.indexOf("1 NAME /Johnson/") + 1] === "2 TYPE married");
  assert.ok(lines.includes("1 NAME Sue /Smith/") && lines.includes("1 NAME Suzy"));
  // Older callers (aliases only) get what they always did
  assert.match(toGedcom({ people: [{ id: 1, name: "Art", aliases: ["Arthur"] }], links: [] }), /1 NAME Art\r?\n1 NAME Arthur\r?\n2 TYPE aka/);
});

// ---------- the Worker ----------
async function site() {
  for (const k of ["view_mode", "warmup", "bios_viewers"]) forgetSetting(k);
  const db = testDb(), raw = db.raw;
  const env = { DB: db, FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), SITE_TITLE: "T", BUCKET: { head: async () => null, get: async () => null }, ASSETS: { fetch: async () => new Response("") } };
  const dev = raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)");
  dev.run("adm", "Adm", "trusted", 1, 1); dev.run("tru", "Tru", "trusted", 1, 0); dev.run("unt", "Unt", "untrusted", 0, 0); dev.run("upl", "Upl", "untrusted", 1, 0);
  raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('view_mode', 'public')").run();
  raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('bios_viewers', 'on')").run();
  const P = raw.prepare("INSERT INTO people (id, name, aliases, birth_name, other_names, died_text, died_from, bio) VALUES (?, ?, ?, ?, ?, '1999', '1999', 'Hello') RETURNING id");
  P.run(1, "Dick Myers", "", "Richard Preston Myers", "[]");
  P.run(2, "Sue Smith", "Susie", "Susan B. Palmer", JSON.stringify([{ n: "Johnson", k: "married" }, { n: "Susie", k: "aka" }]));
  P.run(3, "Liz Jones", "", "Elizabeth F. Jones", JSON.stringify([{ n: "Frank", k: "married" }]));
  const cookies = { viewer: await sign(env, { v: 1, t: 1 }) };
  for (const d of ["adm", "tru", "unt", "upl"]) cookies[d] = await sign(env, { d, t: 1 });
  return { env, raw, cookies, db };
}
const call = (s, who, path, body) => worker.fetch(new Request(`https://x${path}`, { method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
  headers: { cookie: `ph=${s.cookies[who]}`, "x-requested-with": "photos", ...(body ? { "content-type": "application/json" } : {}) } }), s.env, { waitUntil() {} });
const text = async (s, who, path, body) => (await call(s, who, path, body)).text();

test("migration: existing aliases become Also known as entries, nothing else changes", () => {
  const db = testDb(), raw = db.raw;
  raw.prepare("INSERT INTO people (name, aliases, other_names) VALUES ('Bob Smith', 'Robert, Bobby Jo', '[]'), ('Ann', '', '[]')").run();
  const sql = readFileSync(new URL("../migrations/0045_person_names.sql", import.meta.url), "utf8").split(";\n").filter((q) => q.trim().startsWith("UPDATE") || q.includes("UPDATE people SET other_names")).join(";");
  raw.exec(sql.slice(sql.indexOf("UPDATE")));
  const bob = raw.prepare("SELECT * FROM people WHERE name = 'Bob Smith'").get();
  assert.deepEqual(JSON.parse(bob.other_names), [{ n: "Robert", k: "aka" }, { n: "Bobby Jo", k: "aka" }]);
  assert.equal(bob.aliases, "Robert, Bobby Jo", "aliases itself is untouched");
  assert.equal(bob.name, "Bob Smith");
  assert.equal(bob.birth_name, null);
  assert.equal(raw.prepare("SELECT other_names FROM people WHERE name = 'Ann'").get().other_names, "[]");
});

test("privacy: the birth name and the married, nickname, spelled and legal names reach only trusted browsers and the admin", async () => {
  const s = await site();
  const paths = ["/api/people", "/api/people/2/life", "/api/people/2/about", "/api/people/names", "/api/photos?q=palmer", "/api/photos?q=johnson", "/api/export", "/api/family"];
  for (const who of ["viewer", "unt", "upl"]) for (const path of paths) {
    const t = await text(s, who, path);
    assert.ok(!leaks(t), `${who} ${path}: ${t.slice(0, 300)}`);
  }
  assert.equal((await call(s, "unt", "/api/people/names")).status, 403);
  assert.equal((await call(s, "viewer", "/api/people/names")).status, 403);
  // what they are sent is the display name and the Also known as names, as before
  const list = JSON.parse(await text(s, "viewer", "/api/people"));
  assert.equal(list.find((p) => p.id === 2).aliases, "Susie");
  assert.equal(JSON.parse(await text(s, "viewer", "/api/people/2/about")).person.aliases, "Susie");
  for (const who of ["adm", "tru"]) {
    const names = JSON.parse(await text(s, who, "/api/people/names"));
    assert.equal(names[2].birth_name, "Susan B. Palmer");
    assert.deepEqual(names[2].others[0], { n: "Johnson", k: "married" });
    assert.equal(names[3].others[0].n, "Frank");
    const life = JSON.parse(await text(s, who, "/api/people/2/life"));
    assert.equal(life.birth_name, "Susan B. Palmer");
    assert.equal(JSON.parse(await text(s, who, "/api/people/2/about")).person.others.length, 2);
  }
  assert.ok(!(await text(s, "unt", "/api/people/2/life")).includes("birth_name"));
});

test("an untrusted browser can't blank or replace names it is never shown, and its change is provisional and revertible", async () => {
  const s = await site();
  const r = await call(s, "unt", "/api/people/2", { birth_name: "Somebody Else", other_names: [{ n: "Sooz", k: "nickname" }] });
  assert.equal(r.status, 200);
  const row = s.raw.prepare("SELECT * FROM people WHERE id = 2").get();
  assert.equal(row.birth_name, "Susan B. Palmer", "an existing birth name is not replaced");
  assert.deepEqual(JSON.parse(row.other_names).map((o) => o.n), ["Johnson", "Susie", "Sooz"], "it only adds");
  const e = s.raw.prepare("SELECT * FROM edits WHERE entity = 'person' AND field = 'other_names'").get();
  assert.equal(e.status, "provisional");
  await call(s, "unt", "/api/people/1", { birth_name: "Dick M." }); // nothing there yet: it may set one
  assert.equal(s.raw.prepare("SELECT birth_name FROM people WHERE id = 1").get().birth_name, "Richard Preston Myers");
  // the admin reverts it
  await revertEdit(s.env, { id: "adm", is_admin: 1, can_upload: 1, status: "trusted" }, e.id);
  const back = s.raw.prepare("SELECT * FROM people WHERE id = 2").get();
  assert.deepEqual(JSON.parse(back.other_names).map((o) => o.n), ["Johnson", "Susie"]);
  assert.equal(back.aliases, "Susie");
});

test("a trusted browser sets the names through the edit log; a revert puts them back; aliases follow the aka entries", async () => {
  const s = await site();
  const r = await call(s, "tru", "/api/people/1", { birth_name: "  Richard   P. Myers ", other_names: [{ n: "Dickie", k: "aka" }, { n: "Rich", k: "nickname" }, { n: "", k: "aka" }] });
  assert.equal(r.status, 200);
  const row = () => s.raw.prepare("SELECT * FROM people WHERE id = 1").get();
  assert.equal(row().birth_name, "Richard P. Myers");
  assert.equal(row().aliases, "Dickie", "only Also known as feeds aliases (everyone's search and chips)");
  assert.deepEqual(JSON.parse(row().other_names), [{ n: "Dickie", k: "aka" }, { n: "Rich", k: "nickname" }]);
  const edits = s.raw.prepare("SELECT field, status, old_value FROM edits WHERE entity = 'person' ORDER BY id").all();
  assert.deepEqual(edits.map((e) => e.field), ["birth_name", "other_names"]);
  assert.equal(edits[0].status, "accepted");
  assert.equal(JSON.parse(edits[0].old_value), "Richard Preston Myers");
  // The admin's Edit log Revert (a person's name fields are not in the My edits list today, like born, died and the old aliases)
  for (const e of s.raw.prepare("SELECT id FROM edits WHERE entity = 'person' ORDER BY id DESC").all()) await revertEdit(s.env, { id: "adm", is_admin: 1, can_upload: 1, status: "trusted" }, e.id);
  assert.equal(row().birth_name, "Richard Preston Myers");
  assert.deepEqual(JSON.parse(row().other_names), []);
  assert.equal(row().aliases, "");
  // old clients that still post `aliases` set the aka entries and leave the other kinds
  await call(s, "tru", "/api/people/3", { aliases: "Lizzie" });
  assert.deepEqual(JSON.parse(s.raw.prepare("SELECT other_names FROM people WHERE id = 3").get().other_names), [{ n: "Frank", k: "married" }, { n: "Lizzie", k: "aka" }]);
});

test("merge: their names move into the kept person's Other names, and reverting the merge takes them back", async () => {
  const s = await site();
  const admin = { id: "adm", name: "Adm", is_admin: 1, can_upload: 1, status: "trusted" };
  const req = (b) => new Request("https://x/api", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", "x-requested-with": "photos" } });
  const r = await (await mergePeople(req({ from: 2, into: 1 }), s.env, admin)).json();
  assert.equal(r.remaining, 0);
  const kept = s.raw.prepare("SELECT * FROM people WHERE id = 1").get();
  const o = JSON.parse(kept.other_names);
  assert.deepEqual(o.map((x) => [x.n, x.k]), [["Sue Smith", "aka"], ["Susan B. Palmer", "aka"], ["Johnson", "married"], ["Susie", "aka"]]);
  assert.equal(kept.birth_name, "Richard Preston Myers", "the kept person's own birth name stays");
  assert.equal(kept.aliases, "Sue Smith, Susan B. Palmer, Susie");
  const m = s.raw.prepare("SELECT * FROM edits WHERE field = 'merged'").get();
  assert.ok(JSON.parse(m.new_value).edits.length >= 1, "the name change is one of the merge's own edits");
  await revertEdit(s.env, admin, m.id);
  const back = s.raw.prepare("SELECT * FROM people WHERE id = 1").get();
  assert.equal(back.other_names, "[]");
  assert.equal(back.aliases, "");
  assert.equal(s.raw.prepare("SELECT hidden FROM people WHERE id = 2").get().hidden, 0);
  assert.equal(s.raw.prepare("SELECT other_names FROM people WHERE id = 2").get().other_names.includes("Johnson"), true, "the merged person kept their names");
});

test("search: a trusted browser finds Sue's photos by her birth or married name; an untrusted one does not", async () => {
  const s = await site();
  s.raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_by) VALUES (?, 'o', 'd', 't', 10, 10, 1, 1, 1, 'adm')").run("a".repeat(64));
  const { applyPhotoEdits } = await import("../src/edits.js");
  await applyPhotoEdits(s.env, { id: "adm", name: "Adm", is_admin: 1, can_upload: 1, status: "trusted" }, [1], { people: { add: [2] } }, { rateLimit: false, alerts: false });
  const ids = async (who, q) => JSON.parse(await text(s, who, `/api/photos?q=${q}`)).photos?.length ?? JSON.parse(await text(s, who, `/api/photos?q=${q}`)).length;
  for (const q of ["palmer", "Pálmer", "johnson", "smith"]) assert.equal(await ids("tru", q), 1, `trusted ${q}`);
  assert.equal(await ids("unt", "smith"), 1);
  for (const q of ["palmer", "johnson"]) assert.equal(await ids("unt", q), 0, `untrusted ${q}`);
});

test("hint: pickers and search results show the non-display name the query matched, after the display name", () => {
  const sue = { name: "Sue Smith", aliases: "Susie", birth_name: "Susan B. Palmer", others: [{ n: "Johnson", k: "married" }, { n: "Suzy", k: "spelled" }, { n: "Susie", k: "aka" }] };
  assert.equal(matchedName(sue, "palm"), "Susan B. Palmer");
  assert.equal(matchedName(sue, "PÁLMER"), "Susan B. Palmer");
  assert.equal(matchedName(sue, "john"), "Johnson (married)");
  assert.equal(matchedName(sue, "suz"), "Suzy (spelling)");
  assert.equal(matchedName(sue, "susie"), "Susie");
  assert.equal(matchedName(sue, "smi"), null, "the display name matched: no hint");
  assert.equal(matchedName(sue, "susan pal"), "Susan B. Palmer", "every typed word must start a word of that one name");
  assert.equal(matchedName(sue, "zzz"), null);
  assert.equal(matchedName(sue, ""), null);
  // a browser that was never sent the names (viewer, untrusted) has only the display name and aliases: nothing new to show
  assert.equal(matchedName({ name: "Sue Smith", aliases: "" }, "palmer"), null);
  assert.equal(matchedName({ name: "Sue Smith", aliases: "Susie" }, "susie"), "Susie");
});

test("the Map and Family view panel shows the names line from the trusted people list only", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../public/js/family-page.js", import.meta.url), "utf8");
  assert.match(src, /nameLine\(p\)\s*\?\s*h\("p\.muted\.name-line"/, "the panel's own element");
  const s = await site();
  // The panel reads state.people, which only gets birth_name and others from /api/people/names (trusted only, tested above): no one else has a line to show.
  assert.equal(nameLine({ id: 2, name: "Sue Smith", aliases: "" }), "");
  assert.equal(nameLine({ id: 2, name: "Sue Smith", birth_name: "Susan B. Palmer", others: [{ n: "Johnson", k: "married" }] }), "Born Susan B. Palmer · also Johnson (married)");
  for (const who of ["viewer", "unt", "upl"]) assert.ok(!leaks(await text(s, who, "/api/people")) && !leaks(await text(s, who, "/api/family")), who);
});
