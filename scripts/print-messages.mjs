// Prints every alert message exactly as the code would build it (plain-text part), with sample numbers, so all the wording can
// be read and edited in one sitting. The wording itself is in src/messages.js (the confirmation message is in src/alertemail.js
// and the admin's test message in src/mail.js). Run: npm run messages
import { digestMessage, quickMessage, breakerMessage, myTestMessage, reasonText } from "../src/messages.js";
import { SWITCHES } from "../src/alertunsub.js";
import { confirmMessage } from "../src/alertemail.js";
import { testMessage } from "../src/mail.js";

const site = { title: "Example Photos", base: "https://photos.example.com" };
const z = "0".repeat(64), id = "0".repeat(32);
const links = { all: `all.${id}.x.${z}`, remove: `remove.${id}.x.${z}`, type: Object.fromEntries(SWITCHES.map((sw) => [sw, `type.${id}.${sw}.${z}`])) };
const ev = (kind, detail, t = "12:00") => ({ kind, detail, created_at: `2026-12-10 ${t}:00` });
const show = (title, m) => console.log(`\n===== ${title} =====\nSubject: ${m.subject}\n\n${m.text}\n`);

show("Digest: one new photo", digestMessage({ site, name: "Sam", reasons: [{ key: "photos", n: 1, photoId: 42 }], links }));
show("Digest: several reasons", digestMessage({ site, name: "Sam", reasons: [{ key: "photos", n: 12 }, { key: "flagged", n: 3 }, { key: "overdue", n: 2 }, { key: "newbrowsers", n: 1 }], links }));
show("Digest: tags (one photo, then several)", digestMessage({ site, name: "Sam", reasons: [{ key: "tagged_me", n: 1, photoId: 7, personId: 3 }, { key: "tagged_follow", n: 1, photoId: 8 }], links }));
show("Digest: tags, several photos", digestMessage({ site, name: "Sam", reasons: [{ key: "tagged_me", n: 4, photoId: 7, personId: 3 }, { key: "tagged_follow", n: 6, photoId: 8 }], links }));
show("Digest: answers", digestMessage({ site, name: "Sam", reasons: [{ key: "answers", n: 1, photoId: 9, what: "q" }, { key: "answers", n: 3 }], links }));
for (const [aud, label] of [["mine", "photos I uploaded"], ["aboutme", "photos I'm in"], ["all", "every photo"]]) {
  show(`Digest: questions and requests on ${label} (one photo, one detail each)`, digestMessage({ site, name: "Sam", reasons: [
    { key: `help_${aud}`, n: 1, photoId: 11, field: "date" }, { key: `copy_${aud}`, n: 1, photoId: 12 }], links }));
  show(`Digest: questions and requests on ${label} (several photos)`, digestMessage({ site, name: "Sam", reasons: [
    { key: `help_${aud}`, n: 3, photoId: 11 }, { key: `copy_${aud}`, n: 2, photoId: 12 }], links }));
}
for (const field of ["date", "people", "place", "caption", "tags"]) console.log(`Help with ${field}: ${reasonText("help_mine", 1, { field })}`);
show("Digest: the fourth in a row", digestMessage({ site, name: "Sam", reasons: [{ key: "photos", n: 5 }], last: true, links }));
show("Quick: one new browser (manual trust mode)", quickMessage({ site, name: "Sam", cls: "security", events: [ev("newdev", "Android phone")], links }));
show("Quick: admin rights, several new browsers, wrong passwords", quickMessage({ site, name: "Sam", cls: "security", events: [ev("elevate", "iPhone", "12:00"), ev("newdev", "Mac", "12:01"), ev("newdev", "Mac", "12:02"), ev("badlogin", null, "12:03")], links }));
show("Quick: birth date, biography visibility, and person link", quickMessage({ site, name: "Sam", cls: "security", events: [ev("birthdate", null, "12:00"), ev("visibility", null, "12:01"), ev("claimme", null, "12:02")], links }));
show("Quick: access request", quickMessage({ site, name: "Sam", cls: "access", events: [ev("access", null)], waiting: 1, links }));
show("Quick: access requests grouped", quickMessage({ site, name: "Sam", cls: "access", events: [ev("access", null), ev("access", null, "12:04")], waiting: 3, links }));
show("Quick: the breaker's one summary", breakerMessage({ site, name: "Sam", links }));
show("A person's own test", myTestMessage({ site, name: "Sam", links }));
show("(Unchanged) the confirmation link", confirmMessage(site, `https://photos.example.com/#/alerts/confirm?t=${"A".repeat(43)}`, `https://photos.example.com/#/alerts/never?t=${"0".repeat(64)}.${"0".repeat(64)}`));
show("(Unchanged) the admin's test message", testMessage(site));
