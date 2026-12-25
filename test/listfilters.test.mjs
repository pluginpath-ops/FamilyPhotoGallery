// Performance PR C: the gallery filters look photos up through their own index instead of reading every photo, with
// exactly the same answers as before; and the cached people / search-chip / album lists are cleared by the edits that
// change them (so they can be kept for hours) and stay right after each kind of edit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { listPhotos, countPhotos, facets, computeFacets, changes } from "../src/photos.js";
import { canCatchUp, rowsFor, applyChanges } from "../public/js/lib/photocache.js";
import { listPeople, computePeople } from "../src/people.js";
import { collections, vote } from "../src/collections.js";
import { applyPhotoEdits, recomputePhotos, bumpRev, createPerson, FIELDS } from "../src/edits.js";
import { computeCached, cachedRow } from "../src/util.js";

const admin = { id: "d1", name: "Admin", is_admin: 1, can_upload: 1, status: "trusted" };
const NOREQ = { headers: new Headers() };
const H = (i) => String(i).padStart(64, "0");

function site(n = 60) {
  const db = testDb();
  const raw = db.raw;
  raw.prepare("INSERT INTO devices (id, name, is_admin, can_upload, status) VALUES ('d1', 'Admin', 1, 1, 'trusted')").run();
  for (let i = 1; i <= 12; i++) raw.prepare("INSERT INTO people (name) VALUES (?)").run(`Person ${i}`);
  const ins = raw.prepare(`INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_by, people_json, tags_json, stars, downs, requests, asked, place, date_from, date_to)
    VALUES (?, ?, ?, ?, 10, 10, 1, 1, 1, 'd1', ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const pp = raw.prepare("INSERT INTO photo_people (photo_id, person_id, pos) VALUES (?, ?, ?)"), pt = raw.prepare("INSERT INTO photo_tags (photo_id, tag) VALUES (?, ?)");
  for (let i = 1; i <= n; i++) {
    const people = [...new Set([1 + (i % 12), 1 + ((i * 5) % 12)])].filter(() => i % 7 !== 0), tags = i % 3 === 0 ? ["dog"] : i % 5 === 0 ? ["dog", "party"] : [];
    ins.run(H(i), `o/${H(i)}.jpg`, `d/${"a".repeat(19)}${i % 10}.jpg`, `t/${"b".repeat(18)}${String(i).padStart(2, "0")}.jpg`, JSON.stringify(people), JSON.stringify(tags),
      i % 4 === 0 ? 1 : 0, i % 9 === 0 ? 1 : 0, i % 11 === 0 ? 1 : 0, i % 13 === 0 ? "date" : null, i % 2 ? "Beach" : null, `19${50 + (i % 40)}-01-01`, `19${50 + (i % 40)}-01-28`);
    people.forEach((p, k) => pp.run(i, p, k)); tags.forEach((t) => pt.run(i, t));
  }
  raw.prepare("INSERT INTO stars (photo_id, who, device_id) SELECT id, 'd:d1', 'd1' FROM photos WHERE id % 4 = 0").run();
  raw.prepare("INSERT INTO downs (photo_id, who, device_id) SELECT id, 'd:d1', 'd1' FROM photos WHERE id % 9 = 0").run();
  raw.prepare("INSERT INTO albums (name) VALUES ('Trip')").run();
  raw.prepare("INSERT INTO album_photos (album_id, photo_id) SELECT 1, id FROM photos WHERE id % 6 = 0").run();
  raw.prepare("INSERT INTO person_groups (name) VALUES ('Some')").run();
  raw.prepare("INSERT INTO person_group_members (group_id, person_id) VALUES (1, 2), (1, 3)").run();
  return { env: { DB: db }, raw };
}

// The same filters in the form they had before (a correlated EXISTS per photo): the answers must not change.
const OLD = {
  "person=3": ["EXISTS (SELECT 1 FROM photo_people pp WHERE pp.photo_id = p.id AND pp.person_id = 3)", "person=3"],
  "two people": ["EXISTS (SELECT 1 FROM photo_people pp WHERE pp.photo_id = p.id AND pp.person_id = 2) AND EXISTS (SELECT 1 FROM photo_people pp WHERE pp.photo_id = p.id AND pp.person_id = 6)", "person=2&person=6"],
  "any of": ["EXISTS (SELECT 1 FROM photo_people pp WHERE pp.photo_id = p.id AND pp.person_id IN (3, 4, 5))", "person=3&person=4&person=5&pmode=any"],
  "tag": ["EXISTS (SELECT 1 FROM photo_tags pt WHERE pt.photo_id = p.id AND pt.tag = 'dog')", "tag=dog"],
  "two tags": ["EXISTS (SELECT 1 FROM photo_tags pt WHERE pt.photo_id = p.id AND pt.tag = 'dog') AND EXISTS (SELECT 1 FROM photo_tags pt WHERE pt.photo_id = p.id AND pt.tag = 'party')", "tag=dog&tag=party"],
  "album": ["EXISTS (SELECT 1 FROM album_photos ap WHERE ap.photo_id = p.id AND ap.album_id = 1)", "album=1"],
  "group": ["EXISTS (SELECT 1 FROM photo_people pp JOIN person_group_members gm ON gm.person_id = pp.person_id WHERE pp.photo_id = p.id AND gm.group_id = 1)", "group=1"],
  "starred=me": ["EXISTS (SELECT 1 FROM stars s WHERE s.photo_id = p.id AND s.who = 'd:d1')", "starred=me"],
  "down=me": ["EXISTS (SELECT 1 FROM downs d WHERE d.photo_id = p.id AND d.who = 'd:d1')", "down=me"],
  "starred=any": ["p.stars > 0", "starred=any"],
  "down=any": ["p.downs > 0", "down=any"],
  "requests": ["p.requests > 0", "requests=open"],
  "asked": ["p.asked IS NOT NULL", "asked=open"],
  "tag and person": ["EXISTS (SELECT 1 FROM photo_tags pt WHERE pt.photo_id = p.id AND pt.tag = 'dog') AND EXISTS (SELECT 1 FROM photo_people pp WHERE pp.photo_id = p.id AND pp.person_id = 2)", "tag=dog&person=2"],
};

test("every filter gives the same photos as the earlier form of the query", async () => {
  const { env, raw } = site();
  for (const [name, [oldWhere, query]] of Object.entries(OLD)) {
    const url = new URL("https://x/api/photos?" + query);
    const want = raw.prepare(`SELECT p.id FROM photos p WHERE p.deleted_at IS NULL AND ${oldWhere} ORDER BY p.id`).all().map((r) => r.id);
    assert.ok(want.length > 0, `${name}: the test data should match something`);
    const got = (await (await listPhotos(NOREQ, env, admin, url)).json()).photos.map((r) => r[0]).sort((a, b) => a - b);
    assert.deepEqual(got, want, name);
    assert.equal((await (await countPhotos(env, admin, url)).json()).n, want.length, `${name} (count)`);
  }
});

test("a rule's people (a branch of the family) still pick the right photos", async () => {
  const { env, raw } = site();
  raw.prepare("INSERT INTO relations (kind, a, b) VALUES ('parent', 1, 2), ('parent', 2, 3), ('parent', 1, 4)").run();
  const url = new URL("https://x/api/photos?descendants_of=1");
  const want = raw.prepare("SELECT p.id FROM photos p WHERE p.deleted_at IS NULL AND EXISTS (SELECT 1 FROM photo_people pp WHERE pp.photo_id = p.id AND pp.person_id IN (1, 2, 3, 4)) ORDER BY p.id").all().map((r) => r.id);
  assert.ok(want.length);
  assert.deepEqual((await (await listPhotos(NOREQ, env, admin, url)).json()).photos.map((r) => r[0]).sort((a, b) => a - b), want);
  assert.equal((await (await countPhotos(env, admin, url)).json()).n, want.length);
});

test("uploaded=others is everything that isn't yours, photos with no known uploader included", async () => {
  const { env, raw } = site(12);
  for (const id of ["d2", "d3"]) raw.prepare("INSERT INTO devices (id, name, can_upload, status) VALUES (?, 'B', 1, 'trusted')").run(id);
  raw.prepare("UPDATE photos SET uploaded_by = 'd2' WHERE id IN (3, 4)").run();
  raw.prepare("UPDATE photos SET uploaded_by = 'd3' WHERE id = 5").run();
  raw.prepare("UPDATE photos SET uploaded_by = NULL WHERE id = 6").run();
  const ids = async (q, device) => { const r = await (await listPhotos(new Request(`https://x/api/photos?${q}`), env, device, new URL(`https://x/api/photos?${q}`))).json(); return { ids: r.photos.map((p) => p[0]).sort((a, b) => a - b), newest: r.newest }; };
  assert.deepEqual((await ids("uploaded=others", { id: "d1" })).ids, [3, 4, 5, 6]);
  assert.deepEqual(await ids("newer=4&uploaded=others", { id: "d1" }), { ids: [5, 6], newest: 12 }, "and says how far it goes");
  raw.prepare("INSERT INTO device_syncs (id) VALUES ('g')").run();
  for (const id of ["d1", "d2"]) raw.prepare("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES (?, 'g', 'code')").run(id);
  assert.deepEqual((await ids("uploaded=others", { id: "d1", sync_id: "g" })).ids, [5, 6], "a joined browser's uploads are yours");
  assert.equal((await ids("newer=4&uploaded=others", { viewer: true })).ids.length, 8, "a view-only visitor has uploaded nothing");
});

test("the filter queries use an index and never scan the photos table", () => {
  const { raw } = site();
  const where = {
    person: "p.id IN (SELECT photo_id FROM photo_people WHERE person_id = 3)",
    people_json_rule: "p.id IN (SELECT photo_id FROM photo_people WHERE person_id IN (SELECT value FROM json_each('[2,3]')))",
    tag: "p.id IN (SELECT photo_id FROM photo_tags WHERE tag = 'dog')",
    album: "p.id IN (SELECT photo_id FROM album_photos WHERE album_id = 1)",
    group: "p.id IN (SELECT pp.photo_id FROM person_group_members gm JOIN photo_people pp ON pp.person_id = gm.person_id WHERE gm.group_id = 1)",
    starred_me: "p.id IN (SELECT photo_id FROM stars WHERE who = 'd:a')",
    down_me: "p.id IN (SELECT photo_id FROM downs WHERE who = 'd:a')",
    starred: "p.stars > 0", down: "p.downs > 0", requests: "p.requests > 0", asked: "p.asked IS NOT NULL", provisional: "p.provisional_json != '{}'",
  };
  for (const [name, w] of Object.entries(where)) {
    const plan = raw.prepare(`EXPLAIN QUERY PLAN SELECT COUNT(*) FROM photos p WHERE p.deleted_at IS NULL AND ${w}`).all().map((r) => r.detail);
    assert.ok(!plan.some((d) => /^SCAN p\b(?! USING INDEX)/.test(d)), `${name}: ${plan.join(" | ")}`);
  }
});

test("the source's own filters are written that way (no per-photo EXISTS lookups left)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/photos.js", import.meta.url), "utf8");
  assert.ok(!/EXISTS \(SELECT 1 FROM (photo_people|photo_tags|album_photos|stars|downs)\b[^)]*\.photo_id = p\.id/.test(src));
});

// ---------- the cached lists ----------
const peopleCounts = async (env) => Object.fromEntries((await (await listPeople(NOREQ, env)).json()).map((r) => [r.name, r.n]));
const chips = async (env) => (await (await facets(NOREQ, env)).json());
const albumCount = async (env) => (await (await collections(NOREQ, env, { is_admin: 1 })).json()).albums[0].n;
const fresh = (env) => computeFacets(env).then(JSON.parse);

test("the lists are kept (not rebuilt) while nothing changes, and a photo edit clears them", async () => {
  const { env, raw } = site();
  await peopleCounts(env); await chips(env); await albumCount(env);
  const before = raw.prepare("SELECT key, at FROM cached ORDER BY key").all();
  assert.deepEqual(before.map((r) => r.key), ["collections", "facets", "people"]);
  await new Promise((r) => setTimeout(r, 5));
  await peopleCounts(env); await chips(env); await albumCount(env);
  assert.deepEqual(raw.prepare("SELECT key, at FROM cached ORDER BY key").all(), before, "served from the kept copy");
  await applyPhotoEdits(env, admin, [1], { tags: { add: ["fresh"] } });
  assert.deepEqual(raw.prepare("SELECT key FROM cached ORDER BY key").all().map((r) => r.key), ["collections", "people"], "the chips are cleared by the edit");
});

test("a filtered list caught up from the changed photos is the list a full reload gives", async () => {
  const { env, raw } = site();
  const read = async (query) => (await listPhotos(NOREQ, env, admin, new URL(`https://x/api/photos?${query}`))).json();
  const sorted = (rows) => [...rows].sort((a, b) => a[0] - b[0]);
  const queries = ["person=1", "person=1&person=6", "person=1&person=6&pmode=any", "tag=dog", "place=beach", "decade=1950", "when=1955", "starred=any", "starred=me", "down=any", "down=me", "down=hide",
    "needs=1", "needs=people", "needs=date", "needs=place", "needs=caption", "with=people", "with=nobody", "with=people&needs=date&tag=dog"];
  const before = {};
  for (const q of queries) before[q] = (await read(q)).photos;
  const { rev } = await read("");
  await applyPhotoEdits(env, admin, [1, 2, 3], { people: { value: [6, 1] }, tags: { value: ["dog"] }, place: { value: "Beach" }, date_text: { value: "1955" } });
  await applyPhotoEdits(env, admin, [12, 13, 15], { people: { value: [] }, tags: { value: [] }, place: { value: "" }, date_text: { value: "" }, caption: { value: "Something" } });
  await applyPhotoEdits(env, admin, [18], { date_text: { value: "no idea" }, tags: { add: ["dog"] }, people: { add: [6] } });
  await applyPhotoEdits(env, admin, [24, 25], { deleted: { value: true } });
  const vote1 = (kind, ids, on = true) => vote(new Request("https://x/", { method: "POST", body: JSON.stringify({ ids, on }) }), env, admin, kind);
  await vote1("star", [5, 7]); await vote1("down", [9, 10]); await vote1("star", [5], false);
  raw.exec("UPDATE photos SET asked = 'people', rev = (SELECT value + 1 FROM settings WHERE key = 'rev') WHERE id = 30; UPDATE settings SET value = value + 1 WHERE key = 'rev'");
  const ids = (await (await changes(env, admin, new URL(`https://x/api/changes?since=${rev}`))).json()).photos.map((r) => r[0]);
  assert.ok(ids.length >= 12);
  const still = [];
  for (const q of queries) {
    assert.ok(canCatchUp(q, ids), q);
    const part = await read(`${q}&ids=${ids}`), full = await read(q);
    const caught = applyChanges(before[q], rowsFor(ids, part.photos));
    assert.deepEqual(sorted(caught), sorted(full.photos), q);
    assert.deepEqual([part.counts, part.newest_question], [full.counts, full.newest_question], `${q}: the counts are of every photo`);
    if (JSON.stringify(sorted(before[q])) === JSON.stringify(sorted(full.photos))) still.push(q);
  }
  assert.deepEqual(still, [], "each list did change");
});

test("a list that can change without its photos changing is asked for whole", () => {
  for (const q of ["album=1", "story=1", "group=1", "descendants_of=1", "partners=1&person=1", "near=5", "dnear=5", "q=beach", "asked=open", "requests=open", "has=raw", "trash=1", "with=noface", "needs=1&with=noface", "newer=5", "uploaded=me", "added=30d", "tag=dog&album=1", "something_new=1"]) assert.ok(!canCatchUp(q, [1]), q);
  assert.ok(canCatchUp("tag=dog&sort=added", [1]) && canCatchUp("tag=dog&album=", []));
  assert.ok(!canCatchUp("tag=dog", Array.from({ length: 101 }, (_, i) => i)), "more than the server takes at once");
});

test("the photo list needs no sorting unless an order is asked for", async () => {
  const { env } = site();
  const ids = async (q) => (await (await listPhotos(NOREQ, env, admin, new URL(`https://x/api/photos?${q}`))).json()).photos.map((r) => r[0]);
  const plain = (await ids("")).sort((a, b) => a - b);
  assert.deepEqual(await ids("sort=added"), [...plain].reverse());
  assert.deepEqual(await ids("sort=upload"), plain);
  assert.notDeepEqual(await ids("sort=date"), plain);
  assert.deepEqual([...await ids("sort=date")].sort((a, b) => a - b), plain);
});

test("an edit clears only the lists its field is part of, and the ones it keeps are still right", async () => {
  const { env, raw } = site();
  const { computeCollections } = await import("../src/collections.js");
  const { computeTogether } = await import("../src/family.js");
  const flagged = async () => String(raw.prepare("SELECT COUNT(*) AS n FROM photos WHERE delete_flagged_by IS NOT NULL AND deleted_at IS NULL").get().n);
  const compute = { facets: () => computeFacets(env), people: () => computePeople(env), collections: () => computeCollections(env), together: () => computeTogether(env), flagged };
  const all = Object.keys(compute).sort();
  const edits = [
    ["caption", { value: "By the lake" }, []],
    ["city", { value: "Springfield" }, []], ["state", { value: "Ohio" }, []], ["country", { value: "USA" }, []], ["geo", { value: { lat: 1, lng: 2 } }, []],
    ["place", { value: "The new porch" }, ["facets"]],
    ["tags", { add: ["porch"] }, ["facets"]],
    ["date_text", { value: "1931" }, ["facets", "people"]],
    ["people", { add: [12] }, ["facets", "people", "together"]],
    ["rotation", { value: { o: 6, t: `t/${"c".repeat(20)}.jpg`, d: `d/${"c".repeat(20)}.jpg`, tw: 3, th: 4 } }, ["collections", "people"]],
    ["deleted", { value: true }, all],
  ];
  assert.deepEqual(edits.map(([f]) => f).sort(), Object.keys(FIELDS).sort(), "every field is here");
  const without = raw.prepare("SELECT id FROM photos WHERE deleted_at IS NULL AND id NOT IN (SELECT photo_id FROM photo_people WHERE person_id = 12) ORDER BY id LIMIT 1").get().id;
  const check = async (what, clears) => {
    const kept = Object.fromEntries(raw.prepare("SELECT key, value FROM cached").all().map((r) => [r.key, r.value]));
    assert.deepEqual(all.filter((k) => !(k in kept)), clears, what);
    for (const [k, v] of Object.entries(kept)) assert.equal(v, await compute[k](), `${what}: ${k} is still right`);
  };
  for (const [field, change, clears] of edits) {
    for (const k of all) await computeCached(env, k, compute[k]);
    await applyPhotoEdits(env, admin, [without], { [field]: change });
    await check(field, clears);
  }
  // Taking an edit back clears the lists of every field the photo has edits in.
  raw.prepare("UPDATE edits SET status = 'reverted' WHERE entity = 'photo' AND entity_id = 2").run();
  await applyPhotoEdits(env, admin, [2], { caption: { value: "Only a caption" } });
  for (const k of all) await computeCached(env, k, compute[k]);
  raw.prepare("UPDATE edits SET status = 'reverted' WHERE entity = 'photo' AND entity_id = 2").run();
  await recomputePhotos(env, [2]);
  await check("reverting a caption", []);
});

test("the lists are cleared in the same transaction as the last change, so the new rev never comes with an old list", async () => {
  const { env, raw } = site();
  const seen = [], batch = env.DB.batch.bind(env.DB);
  const look = () => [raw.prepare("SELECT value FROM settings WHERE key = 'rev'").get().value, raw.prepare("SELECT COUNT(*) AS n FROM cached WHERE key = 'facets'").get().n].map(Number);
  const spied = { ...env, DB: Object.assign(Object.create(env.DB), { prepare: (q) => env.DB.prepare(q), batch: async (l) => { const r = await batch(l); seen.push(look()); return r; } }) };
  const ids = Array.from({ length: 40 }, (_, i) => i + 1); // more than fits in one batch
  for (const run of [() => applyPhotoEdits(spied, admin, ids, { tags: { add: ["many"] } }), () => recomputePhotos(spied, ids)]) {
    await chips(env);
    seen.length = 0;
    await run();
    const last = look()[0], changes = seen.filter(([, kept], i) => i && seen[i - 1][1] !== kept);
    assert.ok(seen.length > 1);
    assert.equal(seen.find(([rev]) => rev === last)[1], 0, "the final rev and the cleared list arrive together");
    assert.ok(changes.length <= 1);
  }
});

test("answering a question by filling in a detail clears the chips, whatever the field", async () => {
  const { env, raw } = site();
  raw.prepare("UPDATE photos SET asked = 'caption' WHERE id = 1").run();
  await chips(env);
  await applyPhotoEdits(env, admin, [1], { caption: { value: "Answered" } });
  assert.deepEqual(await chips(env), await fresh(env));
});

test("the people list and chips: pictures, ties, the trash, and an empty site", async () => {
  const { env, raw } = site();
  const cover = async (id) => { const p = JSON.parse(await computePeople(env)).find((r) => r.id === id); return [p.n, p.cover, p.thumb]; };
  raw.exec("DELETE FROM faces; DELETE FROM photo_people WHERE person_id = 5");
  const [a, b, c] = raw.prepare("SELECT id FROM photos WHERE deleted_at IS NULL ORDER BY id LIMIT 3").all().map((r) => r.id);
  raw.exec(`UPDATE photos SET thumb_key = 't/' || id, date_from = '1950-01-01' WHERE id IN (${a}, ${b}, ${c})`);
  raw.exec(`INSERT INTO photo_people (photo_id, person_id, pos) VALUES (${c}, 5, 0), (${b}, 5, 0), (${a}, 5, 10), (${a}, 6, 9) ON CONFLICT DO NOTHING`);
  assert.deepEqual(await cover(5), [3, `t/${b}`, `t/${b}`], "where they come first, then the earliest, then the lowest number");
  raw.exec(`UPDATE photos SET date_from = '1940-01-01' WHERE id = ${c}`);
  assert.equal((await cover(5))[1], `t/${c}`);
  raw.exec(`INSERT INTO faces (id, photo_id, person_id, status, x, y, w, h, score, crop_key) VALUES (901, ${a}, 5, 'named', 0, 0, 1, 1, 0.5, 'f/low'), (902, ${b}, 5, 'named', 0, 0, 1, 1, 0.9, 'f/high'), (903, ${c}, 5, 'named', 0, 0, 1, 1, NULL, 'f/none')`);
  assert.deepEqual(await cover(5), [3, "f/high", `t/${c}`], "their best face");
  raw.exec("UPDATE people SET cover_face_id = 901 WHERE id = 5");
  assert.equal((await cover(5))[1], "f/low", "the one chosen");
  raw.exec(`UPDATE photos SET deleted_at = 'x' WHERE id = ${a}`);
  assert.deepEqual(await cover(5), [2, "f/high", `t/${c}`], "a chosen face in the trash is passed over");
  const tag = raw.prepare("SELECT tag, COUNT(*) AS n FROM photo_tags GROUP BY tag ORDER BY n LIMIT 1").get();
  raw.prepare("UPDATE photos SET deleted_at = 'x' WHERE id IN (SELECT photo_id FROM photo_tags WHERE tag = ?)").run(tag.tag);
  assert.ok(!(await fresh(env)).tags.some((t) => t.v === tag.tag), "a tag only on photos in the trash isn't offered");
  raw.exec("UPDATE photos SET deleted_at = 'x'");
  const none = await fresh(env);
  assert.deepEqual([none.total, none.latest_id, none.tags, none.decades], [0, null, [], []]);
});

test("person counts stay right after adding and removing a person on photos", async () => {
  const { env, raw } = site();
  const total = (name) => raw.prepare("SELECT COUNT(*) n FROM photo_people pp JOIN photos p ON p.id = pp.photo_id AND p.deleted_at IS NULL JOIN people pe ON pe.id = pp.person_id WHERE pe.name = ?").get(name).n;
  let c = await peopleCounts(env);
  const was = c["Person 12"];
  const without = raw.prepare("SELECT id FROM photos WHERE id NOT IN (SELECT photo_id FROM photo_people WHERE person_id = 12) LIMIT 3").all().map((r) => r.id);
  await applyPhotoEdits(env, admin, without, { people: { add: [12] } });
  c = await peopleCounts(env);
  assert.equal(c["Person 12"], was + 3);
  assert.equal(c["Person 12"], total("Person 12"));
  await applyPhotoEdits(env, admin, without.slice(0, 2), { people: { remove: [12] } });
  assert.equal((await peopleCounts(env))["Person 12"], was + 1);
  // a person made on the spot by tagging, and one made by hand
  await applyPhotoEdits(env, admin, [1], { people: { add: [{ name: "New Cousin" }] } });
  assert.equal((await peopleCounts(env))["New Cousin"], 1);
  await createPerson(env, admin, "Nobody Yet");
  assert.equal((await peopleCounts(env))["Nobody Yet"], 0);
});

test("tag chips stay right after tag edits", async () => {
  const { env } = site();
  const dogs = async () => (await chips(env)).tags.find((t) => t.v === "dog")?.n || 0;
  const was = await dogs();
  assert.equal(was, (await fresh(env)).tags.find((t) => t.v === "dog").n);
  await applyPhotoEdits(env, admin, [1, 2], { tags: { add: ["dog"] } });
  assert.equal(await dogs(), was + 2);
  await applyPhotoEdits(env, admin, [1], { tags: { remove: ["dog"] } });
  assert.equal(await dogs(), was + 1);
  assert.deepEqual(await chips(env), await fresh(env));
});

test("moving a photo to the trash and back is reflected in people, chips and albums", async () => {
  const { env, raw } = site();
  const id = 6; // in the album, has people and tags
  const [p0, c0, a0] = [await peopleCounts(env), await chips(env), await albumCount(env)];
  const mine = raw.prepare("SELECT person_id FROM photo_people WHERE photo_id = ?").all(id).map((r) => r.person_id);
  assert.ok(mine.length);
  await applyPhotoEdits(env, admin, [id], { deleted: { value: true } });
  const [p1, c1, a1] = [await peopleCounts(env), await chips(env), await albumCount(env)];
  assert.equal(c1.total, c0.total - 1);
  assert.equal(a1, a0 - 1);
  for (const pid of mine) assert.equal(p1[`Person ${pid}`], p0[`Person ${pid}`] - 1);
  assert.deepEqual(c1, await fresh(env));
  await applyPhotoEdits(env, admin, [id], { deleted: { value: false } });
  assert.deepEqual(await peopleCounts(env), p0);
  assert.equal(await albumCount(env), a0);
  assert.deepEqual(await chips(env), c0);
});

test("reverting an edit (recompute) clears the lists too", async () => {
  const { env, raw } = site();
  await applyPhotoEdits(env, admin, [3], { people: { add: [12] } });
  const added = (await peopleCounts(env))["Person 12"];
  raw.prepare("UPDATE edits SET status = 'reverted' WHERE entity = 'photo' AND entity_id = 3 AND field = 'people'").run();
  await recomputePhotos(env, [3]);
  assert.equal((await peopleCounts(env))["Person 12"], added - 1);
});

test("a person being renamed, and an album or group changing, clear their lists", async () => {
  const { env, raw } = site();
  await peopleCounts(env); await albumCount(env);
  const { applyPersonEdit } = await import("../src/edits.js");
  await applyPersonEdit(env, admin, 1, "name", "Renamed");
  assert.ok("Renamed" in (await peopleCounts(env)));
  const { albumPhotos, saveGroup } = await import("../src/collections.js").then((m) => ({ albumPhotos: m.albumPhotos, saveGroup: m.createGroup }));
  const a0 = await albumCount(env);
  await albumPhotos(new Request("https://x/", { method: "POST", body: JSON.stringify({ add: [1] }) }), env, admin, 1);
  assert.equal(await albumCount(env), a0 + 1);
  await saveGroup(new Request("https://x/", { method: "POST", body: JSON.stringify({ name: "Fresh", members: [1, 2] }) }), env, admin);
  assert.ok((await (await collections(NOREQ, env, { is_admin: 1 })).json()).groups.some((g) => g.name === "Fresh"));
  assert.ok(raw.prepare("SELECT 1 FROM cached WHERE key = 'collections'").get());
});

test("an answer worked out while an edit landed is not kept", async () => {
  const { env, raw } = site();
  const stale = await computeCached(env, "people", async () => {
    await env.DB.batch([bumpRev(env.DB)]); // an edit commits while this is being worked out
    return "[]";
  });
  assert.equal(stale.value, "[]", "the caller still gets its answer");
  assert.equal(raw.prepare("SELECT 1 FROM cached WHERE key = 'people'").get(), undefined, "but it isn't kept");
  const kept = await computeCached(env, "people", async () => "[1]");
  assert.equal(raw.prepare("SELECT value FROM cached WHERE key = 'people'").get().value, "[1]");
  assert.equal((await cachedRow(env, "people", 1000, async () => "never")).value, kept.value);
});
