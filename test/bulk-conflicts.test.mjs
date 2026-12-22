// Editing many photos at once: which values would be replaced, and what is sent for each of the four answers (lib/conflicts.js),
// plus what the server says the selection holds (POST /api/edit/current, and the file-dates preview).
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { findConflicts, countConflicts, planEdits, replacing, conflictKey, stoppedMessage } from "../public/js/lib/conflicts.js";
import { currentValues, useFileDates } from "../src/photos.js";

const changes = { date_text: { value: "1984" }, place: { value: "Alaska" }, tags: { add: ["snow"] } };
const current = new Map([
  [1, { id: 1, date_text: "1970", place: "Rome", thumb: "t/1.jpg" }],
  [2, { id: 2, date_text: "1984", place: "alaska" }], // the same date; the place differs in its capitals, so it would be replaced
  [4, { id: 4, date_text: "1971", place: null }],
]);
const found = findConflicts([1, 2, 3, 4], changes, current);
const at = (field, id) => conflictKey({ field, id });

test("only a different value that is already there conflicts, a field at a time", () => {
  assert.deepEqual(found.map((c) => [c.field, c.id, c.old, c.next]), [
    ["date_text", 1, "1970", "1984"], ["date_text", 4, "1971", "1984"],
    ["place", 1, "Rome", "Alaska"], ["place", 2, "alaska", "Alaska"],
  ]);
  assert.equal(found[0].thumb, "t/1.jpg");
  assert.deepEqual(countConflicts(found), { fields: [["date_text", 2], ["place", 2]], photos: 3 });
});

test("people and tags only add, so they never conflict", () => {
  assert.deepEqual(replacing({ people: { add: [1] }, tags: { add: ["a"] } }), []);
  assert.deepEqual(findConflicts([1], { tags: { add: ["a"] } }, current), []);
});

test("replace all, and no conflicts: every photo gets everything, in one group", () => {
  assert.deepEqual(planEdits([1, 2, 3, 4], changes), [{ ids: [1, 2, 3, 4], changes }]);
});

test("only fill blanks: a filled field stays, the rest of that photo's changes still go", () => {
  assert.deepEqual(planEdits([1, 2, 3, 4], changes, new Set(found.map(conflictKey))), [
    { ids: [1], changes: { tags: changes.tags } },
    { ids: [2], changes: { date_text: changes.date_text, tags: changes.tags } }, // its date is the same already: nothing happens to it
    { ids: [3], changes },
    { ids: [4], changes: { place: changes.place, tags: changes.tags } },
  ]);
});

test("one by one: only the values answered Keep stay, and a photo with nothing left isn't sent", () => {
  const only = { date_text: { value: "1984" } };
  assert.deepEqual(planEdits([1, 4], only, new Set([at("date_text", 1)])), [{ ids: [4], changes: only }]);
  assert.deepEqual(planEdits([1], only, new Set([at("date_text", 1)])), []);
});

const admin = { id: "adm", name: "Admin", is_admin: true, can_upload: true, status: "trusted" };
const member = { id: "me", name: "Me", is_admin: false, can_upload: false, status: "trusted" };
const post = (body) => new Request("https://x/", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

function env(n) {
  const e = { DB: testDb() };
  const add = e.DB.raw.prepare("INSERT INTO photos (id, sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes) VALUES (?, ?, 'o', 'd', ?, 10, 10, 10, 10, 1)");
  for (let i = 1; i <= n; i++) add.run(i, `s${i}`, `t/${i}.jpg`);
  return e;
}

test("what a selection says comes in one request, however many photos, and only for those that say something", async () => {
  const e = env(300);
  e.DB.raw.exec("UPDATE photos SET date_text = '1970' WHERE id IN (1, 250); UPDATE photos SET caption = 'Hi', place = 'Rome' WHERE id = 2");
  const r = await (await currentValues(post({ ids: Array.from({ length: 300 }, (_, i) => i + 1), fields: ["date_text", "caption", "bogus"] }), e, member)).json();
  assert.deepEqual(r.photos.map((p) => p.id), [1, 2, 250]);
  assert.deepEqual(r.photos[1], { id: 2, thumb: "t/2.jpg", date_text: null, caption: "Hi" });
  assert.deepEqual(r.gone, []);
});

test("a photo in the trash says nothing to a browser that may not see it", async () => {
  const e = env(2);
  e.DB.raw.exec("UPDATE photos SET caption = 'Secret', deleted_at = datetime('now') WHERE id = 1");
  const ask = async (device) => (await currentValues(post({ ids: [1, 2], fields: ["caption"] }), e, device)).json();
  assert.deepEqual(await ask(member), { photos: [], gone: [1] });
  assert.equal((await ask(admin)).photos[0].caption, "Secret");
});

test("Use file dates: the preview lists the Whens that say something else", async () => {
  const e = env(3);
  e.DB.raw.exec("UPDATE photos SET scanned_at = '1998-07-04T10:00:00'; UPDATE photos SET date_text = '1950' WHERE id = 1; UPDATE photos SET date_text = '4 Jul 1998' WHERE id = 2");
  const r = await (await useFileDates(post({ ids: [1, 2, 3] }), e, admin)).json();
  assert.deepEqual(r.conflicts, [{ id: 1, old: "1950", value: "4 Jul 1998", thumb: "t/1.jpg" }]);
});

test("stopped: says what was changed, what was kept and what is left, leaving out the zeros", () => {
  const say = (changed, open, more = {}) => stoppedMessage({ total: 3, changed, open, ...more });
  const tail = " Photos still to answer stay selected.";
  assert.equal(say(0, 3), "Stopped. Of 3 values: 3 still to answer." + tail);
  assert.equal(say(0, 1), "Stopped. Of 3 values: 2 kept as they were, 1 still to answer." + tail);
  assert.equal(say(1, 1), "Stopped. Of 3 values: 1 changed, 1 kept as it was, 1 still to answer." + tail);
  assert.equal(say(2, 1), "Stopped. Of 3 values: 2 changed, 1 still to answer." + tail);
  assert.equal(say(1, 2, { also: "blank fields and tags", alsoPhotos: 1 }), "Stopped. Of 3 values: 1 changed, 2 still to answer. Blank fields and tags saved on 1 photo." + tail);
  assert.equal(say(0, 3, { also: "blank dates", alsoPhotos: 0 }), "Stopped. Of 3 values: 3 still to answer." + tail);
  assert.equal(say(0, 3, { saved: false }), "Stopped: nothing was saved. 3 values still to answer; your selection is kept.");
});
