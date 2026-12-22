// The dots and numbers on the navigation (public/js/lib/marks.js): when each shows, where it goes, what is said.
import { test } from "node:test";
import assert from "node:assert/strict";
import { navMarks, streakAtRisk, circleName, circlePicture } from "../public/js/lib/marks.js";
import { LATEST_CHANGE } from "../public/js/lib/changelog-meta.js";
import { CHANGELOG } from "../public/js/changelog.js";
import { withTotal, waitingRows } from "../public/js/lib/waiting.js";

const member = { id: "a", name: "Anna", status: "trusted" };
const admin = (w = {}) => ({ ...member, is_admin: true, admin_waiting: withTotal(w) });

test("LATEST_CHANGE is the newest What's new entry, or the entry never raises a dot", () => {
  assert.equal(LATEST_CHANGE, CHANGELOG[0].id);
  assert.equal(LATEST_CHANGE, Math.max(...CHANGELOG.map((c) => c.id)));
});

test("Photos: with new ones it opens just those, and says how many; otherwise the whole library", () => {
  assert.deepEqual(navMarks({ me: member }).photos, { dot: false, href: "#/", label: "Photos" });
  assert.deepEqual(navMarks({ me: member, fresh: 3, since: 41 }).photos, { dot: true, href: "#/?newer=41&uploaded=others", label: "Photos, 3 new" });
  assert.equal(navMarks({ me: member, fresh: 999 }).photos.label, "Photos, 999 new");
  assert.equal(navMarks({ me: member, fresh: 1000 }).photos.label, "Photos, 999+ new");
  assert.equal(navMarks({ me: { viewer: true }, fresh: true, since: 4 }).photos.label, "Photos, new photos");
});

test("Needs info: with an answer waiting it opens your answered questions, otherwise the usual list", () => {
  assert.deepEqual(navMarks({ me: member }).needs, { dot: false, href: "#/?needs=1", label: "Needs info" });
  assert.deepEqual(navMarks({ me: { ...member, answered: 1 } }).needs, { dot: true, href: "#/?asked=answered", label: "Needs info, 1 answer to your questions" });
  assert.equal(navMarks({ me: { ...member, answered: 3 } }).needs.label, "Needs info, 3 answers to your questions");
  assert.deepEqual(navMarks({ me: { ...member, new_questions: 1 } }).needs, { dot: true, href: "#/?needs=1", label: "Needs info, 1 new question" });
  assert.deepEqual(navMarks({ me: { ...member, answered: 1, new_questions: 2 } }).needs, { dot: true, href: "#/?asked=answered", label: "Needs info, 1 answer to your questions, 2 new questions" });
  assert.ok(!navMarks({ me: { viewer: true, new_questions: 2 } }).needs.dot);
});

test("ⓘ: with a new entry it opens the About page, otherwise the short box", () => {
  assert.equal(navMarks({ me: { viewer: true }, change: true }).about.href, "#/about");
  assert.deepEqual(navMarks({ me: { viewer: true } }).about, { dot: false, href: null, label: "About this site" });
});

test("the last button: the admin's number wins over the dot; both reasons are still told to the menu", () => {
  for (const news of [{ change: true }, { points: true }]) {
    const m = navMarks({ me: member, ...news }).circle;
    assert.ok(m.dot);
    assert.equal(m.count, "");
    assert.equal(m.label, "Profile, Anna, something new");
  }
  const busy = navMarks({ me: admin({ untrusted: 1, access: 1 }), change: true }).circle;
  assert.deepEqual([busy.dot, busy.count, busy.change], [false, "2", true]);
  assert.equal(busy.label, "Admin, Anna, 2 waiting for you");
  assert.equal(navMarks({ me: admin({ flagged: 140 }) }).circle.count, "99+");
  assert.ok(navMarks({ me: admin(), change: true }).circle.dot, "an admin with nothing waiting gets the dot like anyone else");
  assert.equal(navMarks({ me: { ...member, admin_waiting: withTotal({ access: 2 }) } }).circle.count, "", "a member never shows the admin's number");
});

test("points: only with a streak to lose, under this week's goal, not muted, and once a week", () => {
  const score = { week: 35, threshold: 100, streakLen: 3, muted: false }, week = "2026-12-21";
  assert.ok(streakAtRisk(score, week, null));
  assert.ok(streakAtRisk(score, week, "2026-12-14"), "looked at last week");
  assert.ok(!streakAtRisk(score, week, week), "looked at this week");
  assert.ok(!streakAtRisk({ ...score, streakLen: 0 }, week, null), "someone who doesn't play never gets it");
  assert.ok(!streakAtRisk({ ...score, week: 100 }, week, null));
  assert.ok(!streakAtRisk({ ...score, muted: true }, week, null));
});

test("the circle is called Admin on an admin's browser and Profile on every other, whoever holds it", () => {
  assert.equal(circleName(admin()), "Admin");
  assert.equal(circleName(member), "Profile");
  assert.equal(navMarks({ me: member }).circle.label, "Profile, Anna");
  assert.equal(navMarks({ me: { ...member, name: "" } }).circle.label, "Profile");
});

test("in the circle: the first letter of your name, or the person icon before you have one", () => {
  assert.deepEqual(circlePicture(member), { kind: "initial", text: "A" });
  assert.deepEqual(circlePicture({ name: "  éva" }), { kind: "initial", text: "É" });
  assert.deepEqual(circlePicture({ name: " " }), { kind: "icon" });
  assert.deepEqual(circlePicture({}), { kind: "icon" });
});

test("the admin's menu starts with one row per kind of thing waiting, each with its own page", () => {
  assert.deepEqual(waitingRows(withTotal({ access: 1, untrusted: 1 })).map(([, words, href]) => [words, href]), [["1 person asking to be let in", "#/admin/access"], ["1 browser to trust", "#/admin/devices"]]);
  assert.deepEqual(waitingRows(withTotal({ links: 2, review: 3, flagged: 1 })).map(([, words, href]) => [words, href]),
    [["2 people asking who they are", "#/admin/access"], ["3 browsers with edits to check", "#/admin/devices"], ["1 photo flagged for deletion", "#/admin/trash"]]);
  assert.deepEqual(waitingRows(withTotal({})), []);
  assert.deepEqual(waitingRows(undefined), []);
});
