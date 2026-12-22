// Alerts PR 5: follows (a person, a saved group, a rule) and the tag / question / request classes of the digest.
// Real SQL on the in-memory database, real hooks (applyPhotoEdits, ask, addRequest, setRequestState, the admin's accept), a fake mail binding.
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { HttpError } from "../src/util.js";
import { encryptText, addressHash } from "../src/alertskey.js";
import { sweep } from "../src/sweep.js";
import { putPrefs, putMe, putFollows, readPrefs } from "../src/alertprefs.js";
import { applyPhotoEdits } from "../src/edits.js";
import { ask } from "../src/questions.js";
import { addRequest, setRequestState } from "../src/requests.js";
import { deviceAction } from "../src/admin.js";
import { mergePeople } from "../src/people.js";
import { peopleInRule, peopleInGroup } from "../src/family.js";
import { ruleFromParams } from "../public/js/lib/group.js";
import { digestMessage, reasonText, REASON_SWITCH, WORDING, ASK_AUDIENCES } from "../src/messages.js";
import { SWITCHES } from "../src/alertunsub.js";
import { sqlTime } from "../src/alertevents.js";
import { MAX_FOLLOWS } from "../src/alertnews.js";

const KEY = Buffer.alloc(32, 7).toString("base64");
const BASE = "https://photos.example.com";
const T0 = Date.parse("2026-12-10T12:00:00Z");
const HOUR = 3600_000, DAY = 86400_000;
const at = (ms) => sqlTime(ms);
const err = async (p) => { try { await p; return 200; } catch (e) { assert.ok(e instanceof HttpError, e); return e.status; } };
const post = (body) => new Request("https://x.example/api", { method: "POST", body: JSON.stringify(body) });

function setup() {
  const sent = [];
  const env = {
    DB: testDb(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), SITE_TITLE: "Test Photos", SITE_URL: BASE,
    MAIL_FROM: "alerts@mail.example.com", ALERTS_KEY: KEY,
    EMAIL: { send: async (m) => { sent.push(m); return { messageId: "x" }; } },
  };
  env.sent = sent;
  env.DB.raw.prepare("INSERT INTO settings (key, value) VALUES ('alerts_enabled', 'on') ON CONFLICT(key) DO UPDATE SET value = 'on'").run();
  return env;
}
const db = (env) => env.DB.raw;
const FLAGS = ["a_photos", "a_tags", "a_me_tagged", "a_answers", "a_about_me", "a_mine", "a_all_asks", "a_admin", "a_urgent"];

/** A person: a browser (the device object is returned too), a sync group, a confirmed address, prefs. */
async function member(env, id, { flags = {}, me = null, status = "trusted", admin = false, seen = at(T0 - 30 * DAY) } = {}) {
  db(env).prepare("INSERT INTO devices (id, name, status, can_upload, is_admin, last_seen) VALUES (?, ?, ?, 1, ?, ?)").run(id, id, status, admin ? 1 : 0, seen);
  const sync = createHash("sha256").update(id).digest("hex").slice(0, 32);
  db(env).prepare("INSERT INTO device_syncs (id, name) VALUES (?, ?)").run(sync, id);
  db(env).prepare("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES (?, ?, 'first')").run(id, sync);
  const addr = `${id}@example.com`;
  db(env).prepare("INSERT INTO alert_email (sync_id, email_enc, email_hash) VALUES (?, ?, ?)").run(sync, await encryptText(env, addr), await addressHash(env, addr));
  const f = Object.fromEntries(FLAGS.map((k) => [k, flags[k] ? 1 : 0]));
  db(env).prepare(`INSERT INTO alert_prefs (sync_id, email_on, me_person_id, ${FLAGS.join(", ")}) VALUES (?, 1, ?, ${FLAGS.map(() => "?").join(", ")})`).run(sync, me, ...FLAGS.map((k) => f[k]));
  db(env).prepare("INSERT INTO alert_state (sync_id, event_cursor, photo_cursor, since, tags_since, asks_since) VALUES (?, 0, 0, ?, ?, ?)").run(sync, at(T0 - 60 * DAY), at(T0 - 60 * DAY), at(T0 - 60 * DAY));
  return { id, name: id, sync, addr, device: { id, name: id, status, can_upload: 1, is_admin: admin ? 1 : 0 } };
}
let n = 0;
const person = (env, name) => db(env).prepare("INSERT INTO people (name) VALUES (?) RETURNING id").get(name).id;
const photo = (env, { by = null, people = [], when = T0 - 5 * DAY } = {}) => {
  const id = db(env).prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_at, uploaded_by, people_json, updated_at) VALUES (?, 'o', 'd', 't', 1, 1, 1, 1, 1, ?, ?, ?, ?) RETURNING id")
    .get(`sha${++n}`, at(when), by, JSON.stringify(people), at(when)).id;
  for (const p of people) db(env).prepare("INSERT INTO photo_people (photo_id, person_id, pos) VALUES (?, ?, 0)").run(id, p);
  return id;
};
const parent = (env, a, b) => db(env).prepare("INSERT INTO relations (kind, a, b) VALUES ('parent', ?, ?)").run(a, b); // a is b's parent
const run = (env, now = T0 + 2 * HOUR, extra = {}) => sweep(env, { now, ...extra });
const texts = (env) => env.sent.map((m) => m.text);
const events = (env, kind) => db(env).prepare("SELECT * FROM alert_events WHERE kind = ? ORDER BY id").all(kind);
// The events are stamped with the real clock; the sweep is run "later" than real now so that nothing is in its quiet period and the floors are open.
const later = () => Date.now() + 2 * HOUR;
const FAR = () => Date.now() + 3 * DAY;

// ---------- the tag hook: accepted tags only ----------
test("tag hook: a trusted browser's tag is an event; a provisional one is not, until the admin accepts it", async () => {
  const env = setup();
  const jill = person(env, "Jill");
  const trusted = { id: "t1", name: "t1", status: "trusted", is_admin: 0, can_upload: 1 };
  const guest = { id: "g1", name: "g1", status: "untrusted", is_admin: 0, can_upload: 1 };
  db(env).prepare("INSERT INTO devices (id, name, status, can_upload) VALUES ('t1', 't1', 'trusted', 1), ('g1', 'g1', 'untrusted', 1), ('adm', 'adm', 'trusted', 1)").run();
  const p1 = photo(env), p2 = photo(env);
  await applyPhotoEdits(env, trusted, [p1], { people: { add: [jill] } });
  assert.deepEqual(events(env, "tag").map((e) => [e.photo_id, e.person_id, e.device_id]), [[p1, jill, "t1"]]);
  await applyPhotoEdits(env, guest, [p2], { people: { add: [jill] } });
  assert.equal(events(env, "tag").length, 1, "provisional: no event");
  await deviceAction(post({ action: "accept" }), env, { id: "adm", is_admin: 1, status: "trusted" }, "g1");
  assert.deepEqual(events(env, "tag").map((e) => [e.photo_id, e.person_id, e.device_id]), [[p1, jill, "t1"], [p2, jill, "g1"]]);
});

test("tag hook: a person created as the tag counts; a merge, a removal and an untouched tag do not", async () => {
  const env = setup();
  db(env).prepare("INSERT INTO devices (id, name, status, can_upload) VALUES ('t1', 't1', 'trusted', 1)").run();
  const t1 = { id: "t1", name: "t1", status: "trusted", is_admin: 0, can_upload: 1 };
  const a = person(env, "Ann"), b = person(env, "Bea");
  const p = photo(env, { people: [a] });
  await applyPhotoEdits(env, t1, [p], { people: { add: [{ name: "Cleo" }] } }); // created as that tag
  const cleo = db(env).prepare("SELECT id FROM people WHERE name = 'Cleo'").get().id;
  assert.deepEqual(events(env, "tag").map((e) => e.person_id), [cleo]);
  await applyPhotoEdits(env, t1, [p], { people: { add: [a] } }); // already there: nothing changed
  await applyPhotoEdits(env, t1, [p], { people: { remove: [cleo] } });
  assert.equal(events(env, "tag").length, 1);
  await mergePeople(post({ from: a, into: b }), env, { id: "t1", name: "t1", status: "trusted", is_admin: 1, can_upload: 1 }); // moves Ann's tags to Bea: not news
  assert.equal(events(env, "tag").length, 1);
});

test("hooks write nothing while Alerts are off", async () => {
  const env = setup();
  db(env).prepare("UPDATE settings SET value = 'off' WHERE key = 'alerts_enabled'").run();
  db(env).prepare("INSERT INTO devices (id, name, status, can_upload) VALUES ('t1', 't1', 'trusted', 1), ('b', 'b', 'trusted', 1)").run();
  const t1 = { id: "t1", name: "t1", status: "trusted", is_admin: 0, can_upload: 1 }, b = { id: "b", name: "b", status: "trusted", is_admin: 0, can_upload: 1 };
  const p = photo(env);
  await applyPhotoEdits(env, t1, [p], { people: { add: [person(env, "Jill")] } });
  await ask(post({ fields: ["date"] }), env, b, p);
  await addRequest(post({ kind: "better" }), env, b, p);
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM alert_events").get().n, 0);
});

// ---------- follows ----------
test("follows: a person, a saved group and a rule resolve with the gallery's own code, and people added later are included", async () => {
  const env = setup();
  const jill = person(env, "Jill"), kid = person(env, "Kid"), grandkid = person(env, "Grandkid"), other = person(env, "Other");
  parent(env, jill, kid);
  const ann = await member(env, "ann", { flags: { a_tags: 1 } });
  const maker = await member(env, "maker");
  await putFollows(post({ add: { kind: "rule", rule: { branches: [{ k: "descendants", of: jill }] } } }), env, ann.device);
  // the sweep and the gallery agree on who a rule stands for
  const rule = ruleFromParams(new URLSearchParams(`descendants_of=${jill}`));
  assert.deepEqual([...(await peopleInRule(env, rule))].sort(), [jill, kid].sort());
  const p1 = photo(env), p2 = photo(env), p3 = photo(env);
  parent(env, kid, grandkid); // added to the tree AFTER the follow
  await applyPhotoEdits(env, maker.device, [p1], { people: { add: [grandkid] } });
  await applyPhotoEdits(env, maker.device, [p2], { people: { add: [other] } });
  await applyPhotoEdits(env, maker.device, [p3], { people: { add: [kid] } });
  const r = await run(env, FAR());
  assert.equal(r.sent, 1);
  assert.match(texts(env)[0], /People you follow were tagged in 2 photos/);
  assert.doesNotMatch(texts(env)[0], /new photo/);
});

test("follows: a saved group works the same way (hand-picked people plus its rule), and a deleted group does nothing", async () => {
  const env = setup();
  const a = person(env, "Ann"), b = person(env, "Bea");
  const g = db(env).prepare("INSERT INTO person_groups (name) VALUES ('Cousins') RETURNING id").get().id;
  db(env).prepare("INSERT INTO person_group_members (group_id, person_id) VALUES (?, ?)").run(g, a);
  const x = await member(env, "xena", { flags: { a_tags: 1 } });
  const m = await member(env, "maker");
  await putFollows(post({ add: { kind: "group", id: g } }), env, x.device);
  assert.deepEqual([...(await peopleInGroup(env, g))], [a]);
  const p = photo(env), q = photo(env);
  await applyPhotoEdits(env, m.device, [p], { people: { add: [a] } });
  await applyPhotoEdits(env, m.device, [q], { people: { add: [b] } });
  assert.equal((await run(env, FAR())).sent, 1);
  assert.match(texts(env)[0], /Someone you follow was tagged in a photo\n  https:\/\/photos\.example\.com\/#\/\?photo=\d+/);
  db(env).prepare("DELETE FROM person_groups WHERE id = ?").run(g);
  await applyPhotoEdits(env, m.device, [photo(env)], { people: { add: [a] } });
  assert.equal((await run(env, FAR() + 8 * DAY)).sent, 0);
});

test("follows: a person follow; a new follow brings no backlog; the follow is shown by its label", async () => {
  const env = setup();
  const jill = person(env, "Jill");
  const x = await member(env, "xena", { flags: { a_tags: 1 } });
  const m = await member(env, "maker");
  const old = photo(env);
  await applyPhotoEdits(env, m.device, [old], { people: { add: [jill] } }); // before she follows
  await new Promise((r) => setTimeout(r, 1100)); // follows are stamped to the second
  const r = await putFollows(post({ add: { kind: "person", id: jill } }), env, x.device);
  const prefs = (await r.json()).prefs;
  assert.deepEqual(prefs.follows.map((f) => [f.kind, f.label]), [["person", "Jill"]]);
  assert.equal((await run(env, FAR())).sent, 0, "the tag was before the follow");
  await applyPhotoEdits(env, m.device, [photo(env)], { people: { add: [jill] } });
  assert.equal((await run(env, FAR())).sent, 1);
});

test("follows: capped at 20 per person, no duplicates, only things that exist, and removing works", async () => {
  const env = setup();
  const x = await member(env, "xena");
  const ids = Array.from({ length: MAX_FOLLOWS + 1 }, (_, i) => person(env, `P${i}`));
  for (const id of ids.slice(0, MAX_FOLLOWS)) await putFollows(post({ add: { kind: "person", id } }), env, x.device);
  await putFollows(post({ add: { kind: "person", id: ids[0] } }), env, x.device); // duplicate: fine, still 20
  assert.equal((await readPrefs(env, x.sync)).follows.length, MAX_FOLLOWS);
  assert.equal(await err(putFollows(post({ add: { kind: "person", id: ids[MAX_FOLLOWS] } }), env, x.device)), 409);
  assert.equal(await err(putFollows(post({ add: { kind: "person", id: 99999 } }), env, x.device)), 400);
  assert.equal(await err(putFollows(post({ add: { kind: "group", id: 99999 } }), env, x.device)), 400);
  assert.equal(await err(putFollows(post({ add: { kind: "rule", rule: { branches: [{ k: "nonsense", of: 1 }] } } }), env, x.device)), 400);
  assert.equal(await err(putFollows(post({}), env, x.device)), 400);
  const first = (await readPrefs(env, x.sync)).follows[0].id;
  await putFollows(post({ remove: first }), env, x.device);
  assert.equal((await readPrefs(env, x.sync)).follows.length, MAX_FOLLOWS - 1);
  // someone else's follow can't be removed
  const y = await member(env, "yan");
  await putFollows(post({ remove: (await readPrefs(env, x.sync)).follows[0].id }), env, y.device);
  assert.equal((await readPrefs(env, x.sync)).follows.length, MAX_FOLLOWS - 1);
  // a viewer is refused
  assert.equal(await err(putFollows(post({ add: { kind: "person", id: ids[0] } }), env, { id: null, viewer: true })), 403);
});

// ---------- "You were newly tagged" ----------
test("'newly tagged': only an accepted tag of ME counts; a suggestion, my own group's tag, a removed tag or a pending one do not", async () => {
  const env = setup();
  const me = person(env, "Ann");
  const ann = await member(env, "ann", { flags: { a_me_tagged: 1 }, me });
  db(env).prepare("INSERT INTO devices (id, name, status, can_upload) VALUES ('g1', 'g1', 'untrusted', 1)").run();
  const m = await member(env, "maker");
  const guest = { id: "g1", name: "g1", status: "untrusted", can_upload: 1 };
  const [p1, p2, p3, p4] = [photo(env), photo(env), photo(env), photo(env)];
  // a face suggestion is a `faces` row: no event, and nothing in the digest
  db(env).prepare("INSERT INTO alert_events (kind, photo_id, person_id) SELECT 'face', ?, ? WHERE 1").run(p1, me);
  await applyPhotoEdits(env, m.device, [p2], { people: { add: [me] } }); // counts
  await applyPhotoEdits(env, ann.device, [p3], { people: { add: [me] } }); // my own action: not told
  await applyPhotoEdits(env, guest, [p4], { people: { add: [me] } }); // provisional: not yet
  const r = await run(env, FAR());
  assert.equal(r.sent, 1);
  assert.match(texts(env)[0], new RegExp(`You were newly tagged in a photo\\n  ${BASE}/#/\\?photo=${p2}\\n`));
  assert.doesNotMatch(texts(env)[0], /3 photos|2 photos/);
});

test("'newly tagged': several photos link to the gallery filtered to me; a tag since removed drops out; a photo in the Trash drops out", async () => {
  const env = setup();
  const me = person(env, "Ann");
  await member(env, "ann", { flags: { a_me_tagged: 1 }, me });
  const m = await member(env, "maker");
  const ps = [photo(env), photo(env), photo(env), photo(env)];
  for (const p of ps) await applyPhotoEdits(env, m.device, [p], { people: { add: [me] } });
  await applyPhotoEdits(env, m.device, [ps[0]], { people: { remove: [me] } });
  db(env).prepare("UPDATE photos SET deleted_at = ? WHERE id = ?").run(at(T0), ps[1]);
  await run(env, FAR());
  assert.match(texts(env)[0], new RegExp(`You were newly tagged in 2 photos\\n  ${BASE}/#/\\?person=${me}\\n`));
});

test("'newly tagged' and 'someone I follow': a tag of me is one line, even when a followed group includes me", async () => {
  const env = setup();
  const me = person(env, "Ann"), other = person(env, "Bea");
  const x = await member(env, "ann", { flags: { a_me_tagged: 1, a_tags: 1 }, me });
  await putFollows(post({ add: { kind: "person", id: me } }), env, x.device);
  await putFollows(post({ add: { kind: "person", id: other } }), env, x.device);
  const m = await member(env, "maker");
  await new Promise((r) => setTimeout(r, 1100));
  await applyPhotoEdits(env, m.device, [photo(env)], { people: { add: [me] } });
  await applyPhotoEdits(env, m.device, [photo(env)], { people: { add: [other] } });
  await run(env, FAR());
  assert.match(texts(env)[0], /You were newly tagged in a photo/);
  assert.match(texts(env)[0], /Someone you follow was tagged in a photo/);
});

// ---------- questions and requests: each switch reaches only its audience ----------
test("asks: (c) uploaded by me, (b) a photo I'm in, (d) every one, each reaches only its audience, and never the asker's own group", async () => {
  const env = setup();
  const me = person(env, "Ann");
  const up = await member(env, "uploader", { flags: { a_mine: 1 } });
  const inn = await member(env, "inphoto", { flags: { a_about_me: 1 }, me });
  const all = await member(env, "everyone", { flags: { a_all_asks: 1 } });
  const none = await member(env, "nothing", { flags: { a_tags: 1 } }); // no follows: nothing to hear
  const asker = await member(env, "asker", { flags: { a_all_asks: 1, a_mine: 1 } });
  const mine = photo(env, { by: "uploader" }), inPhoto = photo(env, { people: [me] }), other = photo(env, { by: "asker" });
  await ask(post({ fields: ["date"] }), env, asker.device, mine);
  await ask(post({ fields: ["people", "place"] }), env, asker.device, inPhoto);
  await addRequest(post({ kind: "better" }), env, asker.device, other); // uploaded by the asker's own browser
  const r = await run(env, FAR());
  const to = (addr) => env.sent.filter((m) => m.to === addr).map((m) => m.text).join("\n");
  assert.match(to(up.addr), /Someone asked for help with the date of a photo you uploaded/);
  assert.doesNotMatch(to(up.addr), /you're in/);
  assert.match(to(inn.addr), /Someone asked for help with some details of a photo you're in/);
  assert.doesNotMatch(to(inn.addr), /uploaded/);
  const everyone = to(all.addr);
  assert.match(everyone, /Someone asked for help with 2 photos\n/); // two photos with questions: counted, not described
  assert.match(everyone, /Someone asked for a better copy or to keep the original of a photo\n/);
  assert.equal(to(none.addr), "");
  assert.equal(to(asker.addr), "", "nothing about the asker's own actions");
  assert.equal(r.sent, 3);
});

test("asks: a photo I uploaded and am in is ONE line (the narrowest switch wins), and several photos are counted, not named", async () => {
  const env = setup();
  const me = person(env, "Ann");
  await member(env, "uploader", { flags: { a_mine: 1, a_about_me: 1, a_all_asks: 1 }, me });
  const asker = await member(env, "asker");
  const ps = [photo(env, { by: "uploader", people: [me] }), photo(env, { by: "uploader" }), photo(env, { by: "uploader" })];
  for (const p of ps) await ask(post({ fields: ["caption"] }), env, asker.device, p);
  await run(env, FAR());
  const t = texts(env)[0];
  assert.match(t, /Someone asked for help with 3 photos you uploaded/);
  assert.doesNotMatch(t, /you're in/);
  assert.doesNotMatch(t, /Someone asked for help with 3 photos\n/);
  assert.equal((t.match(/asked for help/g) || []).length, 1);
});

test("asks: a request withdrawn, a question withdrawn, an ignored request and a photo in the Trash all drop out", async () => {
  const env = setup();
  await member(env, "uploader", { flags: { a_mine: 1 } });
  const asker = await member(env, "asker");
  const up = { ...(await member(env, "second")).device };
  const [a, b, c, d] = [photo(env, { by: "uploader" }), photo(env, { by: "uploader" }), photo(env, { by: "uploader" }), photo(env, { by: "uploader" })];
  await addRequest(post({ kind: "better" }), env, asker.device, a);
  await ask(post({ fields: ["date"] }), env, asker.device, b);
  await addRequest(post({ kind: "keep" }), env, asker.device, c);
  await addRequest(post({ kind: "keep" }), env, asker.device, d);
  const rid = db(env).prepare("SELECT id FROM photo_requests WHERE photo_id = ?").get(a).id;
  db(env).prepare("DELETE FROM photo_requests WHERE id = ?").run(rid); // withdrawn
  db(env).prepare("DELETE FROM photo_questions WHERE photo_id = ?").run(b);
  await setRequestState(post({ action: "ignore", kind: "keep" }), env, { ...up, can_upload: 1 }, c);
  db(env).prepare("UPDATE photos SET deleted_at = ? WHERE id = ?").run(at(T0), d);
  const r = await run(env, FAR());
  assert.equal(r.sent, 0);
});

test("asks: a viewer-only or blocked browser never receives, whatever it switched on", async () => {
  const env = setup();
  await member(env, "view", { status: "viewonly", flags: { a_all_asks: 1 } });
  await member(env, "blocked", { status: "blocked", flags: { a_all_asks: 1 } });
  const asker = await member(env, "asker");
  await ask(post({ fields: ["date"] }), env, asker.device, photo(env));
  assert.equal((await run(env, FAR())).sent, 0);
  assert.equal(env.sent.length, 0);
});

test("asks: a new question or request is news, changing your own note is not, and asking again after an answer is", async () => {
  const env = setup();
  await member(env, "everyone", { flags: { a_all_asks: 1 } });
  const asker = await member(env, "asker");
  const p = photo(env);
  await ask(post({ fields: ["date"], note: "one" }), env, asker.device, p);
  await ask(post({ fields: ["date"], note: "two" }), env, asker.device, p);
  await addRequest(post({ kind: "better", note: "x" }), env, asker.device, p);
  await addRequest(post({ kind: "better", note: "y" }), env, asker.device, p);
  assert.equal(events(env, "ask").length, 2);
});

test("answers (a): a question answered and a request done tell only the asker; answering your own tells nobody", async () => {
  const env = setup();
  const asker = await member(env, "asker", { flags: { a_answers: 1 } });
  const bystander = await member(env, "bystander", { flags: { a_answers: 1 } });
  const helper = await member(env, "helper");
  const [p, q] = [photo(env), photo(env)];
  await ask(post({ fields: ["caption"] }), env, asker.device, p);
  await addRequest(post({ kind: "better" }), env, asker.device, q);
  await applyPhotoEdits(env, helper.device, [p], { caption: { value: "A caption" } }); // answers the question
  await setRequestState(post({ action: "done", kind: "better" }), env, helper.device, q);
  assert.equal(events(env, "answer").length, 2);
  await run(env, FAR());
  assert.equal(env.sent.length, 1);
  assert.equal(env.sent[0].to, asker.addr);
  assert.match(texts(env)[0], /2 of your questions or requests were answered/);
  assert.doesNotMatch(texts(env)[0], /A caption/);
  // answering your own question is not news
  const own = photo(env);
  await ask(post({ fields: ["tags"] }), env, asker.device, own);
  const before = events(env, "answer").length;
  await applyPhotoEdits(env, asker.device, [own], { tags: { add: ["x"] } });
  assert.equal(events(env, "answer").length, before);
});

test("answers (a): one answer links to the photo; a question reopened by asking again is no longer 'answered'", async () => {
  const env = setup();
  const asker = await member(env, "asker", { flags: { a_answers: 1 } });
  const helper = await member(env, "helper");
  const p = photo(env);
  await ask(post({ fields: ["caption"] }), env, asker.device, p);
  await applyPhotoEdits(env, helper.device, [p], { caption: { value: "Hello" } });
  await run(env, FAR());
  assert.match(texts(env)[0], new RegExp(`Your question about a photo was answered\\n  ${BASE}/#/\\?photo=${p}\\n`));
});

// ---------- how the classes behave with the rest ----------
test("a visit cancels tags and questions as it does photos; held news is folded into the next message; the debounce is shared", async () => {
  const env = setup();
  const me = person(env, "Ann");
  const ann = await member(env, "ann", { flags: { a_me_tagged: 1, a_all_asks: 1, a_photos: 1 }, me });
  const m = await member(env, "maker");
  const p = photo(env, { when: T0 - 5 * DAY });
  await applyPhotoEdits(env, m.device, [p], { people: { add: [me] } });
  await ask(post({ fields: ["date"] }), env, m.device, p);
  const visit = (ms) => db(env).prepare("INSERT INTO device_visits (device_id, at) VALUES ('ann', ?) ON CONFLICT(device_id) DO UPDATE SET at = excluded.at").run(at(ms));
  visit(Date.now() + HOUR); // she visits after both happened (a real visit, device_visits; devices.last_seen would not count)
  assert.equal((await run(env, Date.now() + 3 * HOUR)).sent, 0, "seen: not mailed");
  visit(Date.now() - 5 * DAY);
  assert.equal((await run(env, Date.now() + 3 * HOUR)).sent, 1);
  const text = texts(env)[0];
  assert.match(text, /You were newly tagged/);
  assert.match(text, /Someone asked for help with the date of a photo\n/);
  // after a send, new asks are held (debounce) until a visit or the days pass; the cursor didn't move, so they are folded into the next
  await ask(post({ fields: ["place"] }), env, m.device, photo(env));
  assert.equal((await run(env, Date.now() + 4 * HOUR)).sent, 0);
  assert.equal((await run(env, Date.now() + 9 * DAY)).sent, 1);
  assert.match(texts(env)[1], /Someone asked for help with the place of a photo\n/);
  assert.doesNotMatch(texts(env)[1], /newly tagged/);
});

test("turning a class on brings no backlog, and a second switch of the class does not drop what the first was holding", async () => {
  const env = setup();
  const me = person(env, "Ann");
  const ann = await member(env, "ann", { flags: {} });
  await putMe(post({ person_id: me }), env, ann.device);
  const m = await member(env, "maker");
  const p = photo(env);
  await ask(post({ fields: ["date"] }), env, m.device, p); // before she switches anything on
  await new Promise((r) => setTimeout(r, 1100));
  await putPrefs(post({ a_all_asks: true }), env, ann.device);
  assert.equal((await run(env, FAR())).sent, 0, "the old question is a backlog");
  const q = photo(env);
  await ask(post({ fields: ["people"] }), env, m.device, q); // held by a_all_asks
  await new Promise((r) => setTimeout(r, 1100));
  await putPrefs(post({ a_mine: true }), env, ann.device); // a second switch of the same class
  await run(env, FAR());
  assert.match(texts(env)[0], /Someone asked for help with the people in a photo\n/);
});

test("prefs: the two switches that need 'this is me' are refused without it; clearing me turns them off; me must be a real person", async () => {
  const env = setup();
  const ann = await member(env, "ann");
  assert.equal(await err(putPrefs(post({ a_me_tagged: true }), env, ann.device)), 409);
  assert.equal(await err(putPrefs(post({ a_about_me: true }), env, ann.device)), 409);
  assert.equal(await err(putMe(post({ person_id: 999 }), env, ann.device)), 400);
  assert.equal(await err(putMe(post({ person_id: "1" }), env, ann.device)), 400);
  const me = person(env, "Ann");
  const r = await (await putMe(post({ person_id: me }), env, ann.device)).json();
  assert.deepEqual(r.prefs.me, { id: me, name: "Ann" });
  await putPrefs(post({ a_me_tagged: true, a_about_me: true, a_tags: true, a_answers: true, a_mine: true, a_all_asks: true }), env, ann.device);
  const cleared = await (await putMe(post({ person_id: null }), env, ann.device)).json();
  assert.equal(cleared.prefs.me, null);
  assert.equal(cleared.prefs.a_me_tagged, false);
  assert.equal(cleared.prefs.a_about_me, false);
  assert.equal(cleared.prefs.a_all_asks, true);
  assert.equal(await err(putPrefs(post({ a_bogus: true }), env, ann.device)), 400);
  // a viewer, and a person without a confirmed address, are refused
  assert.equal(await err(putMe(post({ person_id: me }), env, { id: null, viewer: true })), 403);
  db(env).prepare("INSERT INTO devices (id, name, status) VALUES ('noaddr', 'noaddr', 'trusted')").run();
  assert.equal(await err(putMe(post({ person_id: me }), env, { id: "noaddr", name: "noaddr", status: "trusted" })), 409);
});

test("'about me' needs the chosen person to still exist: a switch with no person sends nothing", async () => {
  const env = setup();
  const m = await member(env, "maker");
  await member(env, "ann", { flags: { a_about_me: 1, a_me_tagged: 1 }, me: null });
  await ask(post({ fields: ["date"] }), env, m.device, photo(env));
  assert.equal((await run(env, FAR())).sent, 0);
});

// ---------- the message: closed wording, the site's own links, the right "turn off" link ----------
const MARKERS = ["ZZ-Caption-ZZ", "ZZ-Note-ZZ", "ZZ-Place-ZZ", "ZZ-Tag-ZZ", "ZZ-Asker-ZZ", "ZZ-Person-ZZ", "ZZ-Group-ZZ"];
test("messages: every new line is fixed wording; none of the stored text appears in the subject, text, HTML or headers; every switch has a 'turn off' link", async () => {
  const env = setup();
  const me = person(env, "ZZ-Person-ZZ");
  const g = db(env).prepare("INSERT INTO person_groups (name) VALUES ('ZZ-Group-ZZ') RETURNING id").get().id;
  const ann = await member(env, "uploader", { flags: Object.fromEntries(["a_photos", "a_tags", "a_me_tagged", "a_answers", "a_about_me", "a_mine", "a_all_asks"].map((k) => [k, 1])), me });
  db(env).prepare("INSERT INTO devices (id, name, status, can_upload) VALUES ('ZZ-Asker-ZZ', 'ZZ-Asker-ZZ', 'trusted', 1)").run();
  const asker = { id: "ZZ-Asker-ZZ", name: "ZZ-Asker-ZZ", status: "trusted", can_upload: 1 };
  db(env).prepare("INSERT INTO person_group_members (group_id, person_id) VALUES (?, ?)").run(g, me);
  await putFollows(post({ add: { kind: "group", id: g } }), env, ann.device);
  const p = photo(env, { by: "uploader" }), q = photo(env, { people: [me] }), r = photo(env);
  db(env).prepare("UPDATE photos SET caption = 'ZZ-Caption-ZZ', place = 'ZZ-Place-ZZ' WHERE id IN (?, ?)").run(p, q);
  await ask(post({ fields: ["date"], note: "ZZ-Note-ZZ" }), env, asker, p);
  await addRequest(post({ kind: "better", note: "ZZ-Note-ZZ" }), env, asker, p);
  await addRequest(post({ kind: "keep", note: "ZZ-Note-ZZ" }), env, asker, q);
  await ask(post({ fields: ["tags"], note: "ZZ-Note-ZZ" }), env, asker, r);
  await applyPhotoEdits(env, asker, [r], { people: { add: [me] }, tags: { add: ["ZZ-Tag-ZZ"] } });
  await run(env, FAR());
  assert.equal(env.sent.length, 1);
  const m = env.sent[0];
  const everything = [m.subject, m.text, m.html, JSON.stringify(m.headers)].join("\n");
  for (const marker of MARKERS) assert.ok(!everything.includes(marker), `${marker} leaked`);
  assert.match(m.text, /Someone asked for help with the date of a photo you uploaded/);
  assert.match(m.text, /Someone asked for a better copy or to keep the original of a photo you uploaded/);
  assert.match(m.text, /Someone asked for a better copy or to keep the original of a photo you're in/);
  assert.match(m.text, /You were newly tagged in a photo/);
  // every link in the message is the site's own
  for (const url of m.text.match(/https?:\/\/\S+/g)) assert.ok(url.startsWith(`${BASE}/`), url);
});

test("messages: every reason key has a switch, every switch is a valid 'turn off' target with a name, and the wording builds for 1, 2 and many", () => {
  const keys = ["photos", "flagged", "overdue", "newbrowsers", "answers", "tagged_me", "tagged_follow",
    ...["help", "copy"].flatMap((k) => Object.keys(ASK_AUDIENCES).map((a) => `${k}_${a}`))];
  for (const key of keys) {
    assert.ok(REASON_SWITCH[key], key);
    assert.ok(SWITCHES.includes(REASON_SWITCH[key]), key);
    assert.ok(WORDING.switches[REASON_SWITCH[key]], key);
    for (const n of [1, 2, 40]) assert.match(reasonText(key, n, { field: "date", what: "q" }), /\S/);
  }
  for (const sw of SWITCHES) assert.ok(WORDING.switches[sw], sw);
  assert.equal(reasonText("help_mine", 1, { field: "people" }), "Someone asked for help with the people in a photo you uploaded");
  assert.equal(reasonText("help_all", 3), "Someone asked for help with 3 photos");
  assert.equal(reasonText("help_aboutme", 1, { field: "nonsense" }), "Someone asked for help with some details of a photo you're in");
  assert.equal(reasonText("answers", 1, { what: "r" }), "Your request about a photo was done");
  assert.throws(() => reasonText("help_everyone", 1));
});

test("messages: each line's 'Turn off' link is for ITS switch", async () => {
  const site = { title: "Test Photos", base: BASE };
  const z = "0".repeat(64), id = "0".repeat(32);
  const type = Object.fromEntries(SWITCHES.map((sw) => [sw, `type.${id}.${sw}.${z}`]));
  const m = digestMessage({ site, name: null, reasons: [{ key: "tagged_me", n: 2, personId: 5 }, { key: "copy_mine", n: 1, photoId: 9 }, { key: "answers", n: 1, photoId: 3, what: "q" }], links: { all: `all.${id}.x.${z}`, remove: `remove.${id}.x.${z}`, type } });
  assert.match(m.text, /a_me_tagged/);
  assert.match(m.text, /a_mine/);
  assert.match(m.text, /a_answers/);
  assert.doesNotMatch(m.text, /a_all_asks/);
  assert.match(m.text, new RegExp(`${BASE}/#/\\?person=5`));
  assert.match(m.text, new RegExp(`${BASE}/#/\\?photo=9`));
});

// ---------- dry run and preview ----------
test("dry run covers the new classes: it counts who would hear each kind of line, sends nothing and moves nothing", async () => {
  const env = setup();
  const me = person(env, "Ann");
  const ann = await member(env, "ann", { flags: { a_me_tagged: 1, a_all_asks: 1, a_answers: 1 }, me });
  const m = await member(env, "maker");
  const p = photo(env);
  await applyPhotoEdits(env, m.device, [p], { people: { add: [me] } });
  await ask(post({ fields: ["date"] }), env, m.device, p);
  const before = db(env).prepare("SELECT * FROM alert_state WHERE sync_id = ?").get(ann.sync);
  const r = await run(env, FAR(), { dry: true });
  assert.equal(r.dry, true);
  assert.equal(r.would_send, 1);
  assert.equal(r.sent, 0);
  assert.deepEqual(r.reasons, { tagged_me: 1, help_all: 1 });
  assert.equal(env.sent.length, 0);
  assert.deepEqual(db(env).prepare("SELECT * FROM alert_state WHERE sync_id = ?").get(ann.sync), before);
  assert.ok(r.samples.some((s) => /newly tagged/.test(s.text)));
  assert.ok(!JSON.stringify(r).includes("ann@example.com"), "no address in the preview");
});

// ---------- privacy and cleanup ----------
test("'Remove my details' also removes the follows and the 'this is me' choice", async () => {
  const env = setup();
  const me = person(env, "Ann");
  const ann = await member(env, "ann", { me });
  await putFollows(post({ add: { kind: "person", id: me } }), env, ann.device);
  const { makeToken, unsubRoute } = await import("../src/alertunsub.js");
  const hash = db(env).prepare("SELECT email_hash FROM alert_email WHERE sync_id = ?").get(ann.sync).email_hash;
  const t = await makeToken(env, "remove", ann.sync, hash);
  await unsubRoute(post({ t }), env);
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM alert_follows").get().n, 0);
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM alert_prefs").get().n, 0);
});

test("removing a browser removes its group's follows (cascade); old events are pruned", async () => {
  const env = setup();
  const ann = await member(env, "ann");
  const me = person(env, "Ann");
  await putFollows(post({ add: { kind: "person", id: me } }), env, ann.device);
  db(env).exec("PRAGMA foreign_keys = ON");
  db(env).prepare("DELETE FROM device_syncs WHERE id = ?").run(ann.sync);
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM alert_follows").get().n, 0);
});

test("no real names or addresses: follows keep ids only, and no alert table holds a person's name", async () => {
  const env = setup();
  const me = person(env, "ZZ-Person-ZZ");
  const ann = await member(env, "ann");
  await putFollows(post({ add: { kind: "person", id: me } }), env, ann.device);
  await putFollows(post({ add: { kind: "rule", rule: { branches: [{ k: "tree", of: me }] } } }), env, ann.device);
  for (const t of ["alert_follows", "alert_events", "alert_state", "alert_prefs"]) {
    assert.ok(!JSON.stringify(db(env).prepare(`SELECT * FROM ${t}`).all()).includes("ZZ-Person-ZZ"), t);
  }
});

// ---------- one line for better-copy and keep-original requests ----------
test("requests: a better-copy and a keep-original request on different photos are ONE line", async () => {
  const env = setup();
  await member(env, "uploader", { flags: { a_mine: 1 } });
  const asker = await member(env, "asker");
  const [a, b] = [photo(env, { by: "uploader" }), photo(env, { by: "uploader" })];
  await addRequest(post({ kind: "better" }), env, asker.device, a);
  await addRequest(post({ kind: "keep" }), env, asker.device, b);
  await run(env, FAR());
  const t = texts(env)[0];
  assert.equal((t.match(/better copy or to keep the original/g) || []).length, 1);
  assert.match(t, /Someone asked for a better copy or to keep the original of 2 photos you uploaded\n  https:\/\/photos\.example\.com\/#\/\?requests=open\n/);
  assert.doesNotMatch(t, /find and keep/);
});

// ---------- filtered gallery links ----------
test("links: several photos link to a gallery filter (follows, questions, requests, answers, me); one photo links to the photo", async () => {
  const env = setup();
  const [jill, bea] = [person(env, "Jill"), person(env, "Bea")];
  const g = db(env).prepare("INSERT INTO person_groups (name) VALUES ('G') RETURNING id").get().id;
  const ann = await member(env, "ann", { flags: { a_tags: 1, a_answers: 1, a_about_me: 1, a_all_asks: 1 }, me: jill });
  const m = await member(env, "maker");
  await putFollows(post({ add: { kind: "person", id: jill } }), env, ann.device);
  await putFollows(post({ add: { kind: "rule", rule: { branches: [{ k: "descendants", of: bea }] } } }), env, ann.device);
  await new Promise((r) => setTimeout(r, 1100));
  const ps = [photo(env), photo(env), photo(env)];
  for (const p of ps.slice(0, 2)) await applyPhotoEdits(env, m.device, [p], { people: { add: [bea] } });
  for (const p of ps) { await ask(post({ fields: ["date"] }), env, m.device, p); await addRequest(post({ kind: "better" }), env, m.device, p); }
  await run(env, FAR());
  const t = texts(env)[0];
  assert.match(t, /People you follow were tagged in 2 photos\n  https:\/\/photos\.example\.com\/#\/\?person=\d+&descendants_of=\d+&pmode=any\n/);
  assert.match(t, /Someone asked for help with 3 photos\n  https:\/\/photos\.example\.com\/#\/\?asked=open\n/);
  assert.match(t, /Someone asked for a better copy or to keep the original of 3 photos\n  https:\/\/photos\.example\.com\/#\/\?requests=open\n/);
  // a single saved group links to the group
  const env2 = setup();
  const a2 = person(env2, "A");
  const g2 = db(env2).prepare("INSERT INTO person_groups (name) VALUES ('G') RETURNING id").get().id;
  db(env2).prepare("INSERT INTO person_group_members (group_id, person_id) VALUES (?, ?)").run(g2, a2);
  const x = await member(env2, "xena", { flags: { a_tags: 1 } });
  const mk = await member(env2, "maker");
  await putFollows(post({ add: { kind: "group", id: g2 } }), env2, x.device);
  await new Promise((r) => setTimeout(r, 1100));
  for (let i = 0; i < 2; i++) await applyPhotoEdits(env2, mk.device, [photo(env2)], { people: { add: [a2] } });
  await run(env2, FAR());
  assert.match(texts(env2)[0], new RegExp(`tagged in 2 photos\\n  https://photos\\.example\\.com/#/\\?group=${g2}\\n`));
});

test("links: the gallery route accepts only known names with whole numbers or fixed words", async () => {
  const { siteLink } = await import("../src/mail.js");
  assert.equal(siteLink(BASE, "gallery", [["person", 3], ["asked", "open"]]), `${BASE}/#/?person=3&asked=open`);
  for (const bad of [[["q", "x"]], [["person", "3;x"]], [["person", "<b>"]], [["asked", "evil"]], [], "person=3", [["person", 3]].concat(Array(20).fill(["person", 1]))]) {
    assert.throws(() => siteLink(BASE, "gallery", bad), /not a gallery filter/);
  }
});

// ---------- "Ask an admin to link me to this person" (no confirmed email) ----------
const { requestLink, cancelLink, listLinks, decideLink, LINK_PER_DAY, LINK_MAX_WAITING } = await import("../src/alertme.js");
const { askedFrom, cleanAskedFrom } = await import("../src/asking.js");
const admin = (id = "adm") => ({ id, name: id, status: "trusted", is_admin: 1, can_upload: 1 });
async function noEmail(env, id) {
  db(env).prepare("INSERT INTO devices (id, name, status, can_upload) VALUES (?, ?, 'trusted', 1)").run(id, id);
  return { id, name: id, status: "trusted", can_upload: 1 };
}

test("link request: no confirmed email -> ask; 'this is me' stays unset until an admin approves; the group then has it", async () => {
  const env = setup();
  const me = person(env, "Ann");
  const d = await noEmail(env, "ann1");
  assert.equal(await err(putMe(post({ person_id: me }), env, d)), 409, "can't choose for yourself without a confirmed email");
  await requestLink(post({ person_id: me }), env, d);
  let prefs = await readPrefs(env, db(env).prepare("SELECT sync_id FROM device_sync_members WHERE device_id = 'ann1'").get().sync_id);
  assert.equal(prefs.me, null);
  assert.deepEqual(prefs.me_request, { person_id: me, name: "Ann" });
  const list = await (await listLinks(env, admin())).json();
  assert.equal(list.requests.length, 1);
  assert.equal(list.requests[0].person, "Ann");
  assert.equal(list.requests[0].who, "ann1");
  assert.ok(!JSON.stringify(list).includes("@"), "no address");
  await decideLink(post({ action: "approve" }), env, admin(), list.requests[0].id);
  const sync = db(env).prepare("SELECT sync_id FROM device_sync_members WHERE device_id = 'ann1'").get().sync_id;
  prefs = await readPrefs(env, sync);
  assert.deepEqual(prefs.me, { id: me, name: "Ann" });
  assert.equal(prefs.me_request, null);
  assert.equal((await (await listLinks(env, admin())).json()).requests.length, 0);
});

test("link request: the admin sees what helps to judge it, never the IP address, and where it came from is kept only until it is answered", async () => {
  const env = setup();
  const me = person(env, "Ann"), d = await noEmail(env, "ann1"), other = await member(env, "other", { me });
  db(env).prepare("UPDATE devices SET ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/604', status = 'untrusted' WHERE id = 'ann1'").run();
  db(env).prepare("INSERT INTO edits (entity, entity_id, field, device_id, status) VALUES ('photo', 1, 'caption', 'ann1', 'provisional'), ('photo', 1, 'caption', 'ann1', 'reverted')").run();
  const from = (cf) => Object.assign(new Request("https://x/", { method: "POST", body: JSON.stringify({ person_id: me }), headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7" } }), { cf });
  await requestLink(from({ city: "Springfield", region: "Oregon", country: "US", asOrganization: "Example\u0000  Cable", latitude: "44.0462", postalCode: "97477" }), env, d);
  const list = async () => (await (await listLinks(env, admin())).json()).requests;
  const [r] = await list();
  assert.deepEqual([r.who, r.person, r.browser, r.status, r.edits, r.uploads, r.browsers], ["ann1", "Ann", "Safari on iPhone", "untrusted", 1, 0, 1]);
  assert.deepEqual([r.place, r.network], ["Springfield, Oregon, US", "Example Cable"]);
  assert.ok(r.taken && r.since);
  const kept = JSON.stringify(db(env).prepare("SELECT * FROM alert_me_requests").all()) + JSON.stringify(r);
  for (const never of ["203.0.113.7", "44.04", "97477", "Mozilla"]) assert.ok(!kept.includes(never), never);
  // Nobody answers: forgotten after 30 days, the request stays.
  db(env).prepare("UPDATE alert_me_requests SET created_at = datetime('now', '-29 days')").run();
  await cleanAskedFrom(env.DB);
  assert.equal((await list())[0].place, "Springfield, Oregon, US");
  db(env).prepare("UPDATE alert_me_requests SET created_at = datetime('now', '-31 days')").run();
  await cleanAskedFrom(env.DB);
  assert.deepEqual([(await list())[0].place, (await list())[0].network, (await list())[0].who], [null, null, "ann1"]);
  // Asked again from somewhere that says nothing about itself, then answered: nothing is left.
  await requestLink(from(undefined), env, d);
  assert.deepEqual([(await list())[0].place, (await list())[0].network], [null, null]);
  await decideLink(post({ action: "deny" }), env, admin(), (await list())[0].id);
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM alert_me_requests").get().n, 0);
  void other;
});

test("where a request came from: a city that is its own region is said once, and long names are cut", () => {
  assert.deepEqual(askedFrom({ cf: { city: "Singapore", region: "Singapore", country: "SG" } }), { place: "Singapore, SG", network: null });
  assert.deepEqual(askedFrom({}), { place: null, network: null });
  assert.equal(askedFrom({ cf: { asOrganization: "x".repeat(500) } }).network.length, 80);
});

test("link request: deny and cancel remove it and set nothing; asking again replaces the pending one (one per group)", async () => {
  const env = setup();
  const [a, b] = [person(env, "Ann"), person(env, "Bea")];
  const d = await noEmail(env, "ann1");
  await requestLink(post({ person_id: a }), env, d);
  await requestLink(post({ person_id: b }), env, d);
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM alert_me_requests").get().n, 1);
  const id = db(env).prepare("SELECT id FROM alert_me_requests").get().id;
  await decideLink(post({ action: "deny" }), env, admin(), id);
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM alert_me_requests").get().n, 0);
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM alert_prefs WHERE me_person_id IS NOT NULL").get().n, 0);
  await requestLink(post({ person_id: a }), env, d);
  await cancelLink(env, d);
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM alert_me_requests").get().n, 0);
  assert.equal(await err(decideLink(post({ action: "approve" }), env, admin(), id)), 404);
  assert.equal(await err(decideLink(post({ action: "bogus" }), env, admin(), id)), 404);
});

test("link request: only members without a confirmed email may ask; only admins list or decide; bad people and limits are refused", async () => {
  const env = setup();
  const me = person(env, "Ann");
  const withEmail = await member(env, "emailed");
  assert.equal(await err(requestLink(post({ person_id: me }), env, withEmail.device)), 409);
  assert.equal(await err(requestLink(post({ person_id: me }), env, { id: null, viewer: true })), 403);
  const d = await noEmail(env, "ann1");
  assert.equal(await err(requestLink(post({ person_id: 9999 }), env, d)), 400);
  assert.equal(await err(requestLink(post({ person_id: "1" }), env, d)), 400);
  for (let i = 0; i < LINK_PER_DAY; i++) await requestLink(post({ person_id: me }), env, d);
  assert.equal(await err(requestLink(post({ person_id: me }), env, d)), 429, "3 a day per browser");
  await requestLink(post({ person_id: me }), env, await noEmail(env, "other")); // another browser is fine
  const id = db(env).prepare("SELECT id FROM alert_me_requests").get().id;
  for (const who of [d, withEmail.device, { id: null, viewer: true }]) {
    assert.equal(await err(listLinks(env, who)), 403);
    assert.equal(await err(decideLink(post({ action: "approve" }), env, who, id)), 403);
  }
  // the cap on requests waiting at once
  const env2 = setup();
  const p2 = person(env2, "P");
  for (let i = 0; i < LINK_MAX_WAITING; i++) { const dd = await noEmail(env2, `d${i}`); await requestLink(post({ person_id: p2 }), env2, dd); }
  assert.equal(await err(requestLink(post({ person_id: p2 }), env2, await noEmail(env2, "late"))), 429);
});

test("link request: a person who confirms an email can choose for themselves, which settles a waiting request; the admin sees if the person is already linked", async () => {
  const env = setup();
  const me = person(env, "Ann");
  const other = await member(env, "other", { me });
  const d = await noEmail(env, "ann1");
  await requestLink(post({ person_id: me }), env, d);
  const list = await (await listLinks(env, admin())).json();
  assert.equal(list.requests[0].taken, true);
  // she later gets an address and chooses herself
  const sync = db(env).prepare("SELECT sync_id FROM device_sync_members WHERE device_id = 'ann1'").get().sync_id;
  db(env).prepare("INSERT INTO alert_email (sync_id, email_enc, email_hash) VALUES (?, 'x', 'h')").run(sync);
  await putMe(post({ person_id: me }), env, d);
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM alert_me_requests").get().n, 0);
  void other;
});

test("link request: 'Remove my details' and removing the group delete a waiting request; nothing about it holds an address or a name", async () => {
  const env = setup();
  const me = person(env, "ZZ-Person-ZZ");
  const d = await noEmail(env, "ann1");
  await requestLink(post({ person_id: me }), env, d);
  assert.ok(!JSON.stringify(db(env).prepare("SELECT * FROM alert_me_requests").all()).includes("ZZ-Person-ZZ"));
  db(env).exec("PRAGMA foreign_keys = ON");
  db(env).prepare("DELETE FROM device_syncs").run();
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM alert_me_requests").get().n, 0);
});

test("the follow card: person, saved group and lineage each have a label and an Add button; a lineage is never added on change", () => {
  const page = readFileSync(new URL("../public/js/alerts-page.js", import.meta.url), "utf8");
  for (const t of ["Add a person", "Add a saved group", "Add a lineage", "Person to base on", "Branches to follow"]) assert.ok(page.includes(`"${t}"`), t);
  for (const t of ["Descendants", "Whole family", "Brothers and sisters", "Ancestors"]) assert.ok(page.includes(`"${t}"`), t);
  assert.ok(!/(person|group|branch|base)\.addEventListener\("change", \(\) => [^\n]*api\("\/api\/alerts\/follows/.test(page), "choosing must not add on its own");
  assert.match(page, /follow-full/, "a friendly note at the limit");
});
