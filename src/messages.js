// ALL the wording of the alert emails sent by the sweep (PR 4), in one place, so it can be read and edited at once.
// (The confirmation message is in src/alertemail.js and the admin's test message in src/mail.js; `npm run messages` prints
// every message as it would be sent, with sample numbers.)
//
// Rules this file keeps (alerts plan, 4.2 and 6.2; a test checks them):
//   - wording is fixed text with whole numbers put in; no stored text (names, captions, places, tags, notes, device names) is ever placed in it,
//     except the recipient's own display name ("Hi Sam,"), which renderEmail cleans and escapes;
//   - every link is the site's own, built by siteLink() from a fixed table of routes and integer ids;
//   - the only "device" words are the fixed ones from coarseDevice() in src/alertevents.js.
import { renderEmail, siteLink, cleanText } from "./mail.js";
import { DEVICE_WORDS } from "./alertevents.js";

export const WORDING = {
  // ---- ordinary digest (the hourly sweep) ----
  digest: {
    subject: (title) => `${title}: something new`,
    heading: (title) => `Here is what's new on ${title} since you last visited:`,
    // Tag, question and request lines (PR 5). Every piece is fixed text; nothing about the photo, the people or the asker is ever put in.
    // `field` is one of the five fixed question fields (src/../public/js/lib/questions.js), never stored text.
    tagged: {
      me: { one: "You were newly tagged in a photo", many: (n) => `You were newly tagged in ${n} photos` },
      follow: { one: "Someone you follow was tagged in a photo", many: (n) => `People you follow were tagged in ${n} photos` },
    },
    answers: {
      question: "Your question about a photo was answered",
      request: "Your request about a photo was done",
      many: (n) => `${n} of your questions or requests were answered`,
    },
    // Who a question or request is about: "mine" = a photo the recipient put on the site, "aboutme" = a photo they're tagged in, "all" = any photo.
    asks: {
      tail: { mine: "you uploaded", aboutme: "you're in", all: "" },
      // Needing help: a person asked for help with one specific detail.
      helpField: { date: "the date of", people: "the people in", place: "the place of", caption: "the caption of", tags: "the tags of" },
      help: { fields: "Someone asked for help with some details of a photo", many: "Someone asked for help with" },
      // A request: a better copy, or keep the original (one line for both).
      copy: { one: "Someone asked for a better copy or to keep the original of a photo", many: "Someone asked for a better copy or to keep the original of" },
    },
    reasons: {
      photos: { one: "1 new photo", many: (n) => `${n} new photos` },
      flagged: { one: "1 photo is flagged for deletion", many: (n) => `${n} photos are flagged for deletion` },
      overdue: { one: "1 access request has been waiting more than 7 days", many: (n) => `${n} access requests have been waiting more than 7 days` },
      newbrowsers: { one: "1 new browser signed in", many: (n) => `${n} new browsers signed in` },
    },
    why: "You get this because you turned on alerts on this site.",
    lastOne: "You haven't visited since the last few emails, so this is the last one for now. You won't get more until you visit the site.",
  },
  // ---- quick alerts for admins ----
  quick: {
    subject: { security: (title) => `${title}: security notice`, access: (title) => `${title}: access request` },
    heading: { security: (title) => `Something happened on ${title} that an admin should look at:`, access: (title) => `Someone asked for access to ${title}:` },
    // `where` is one of the fixed words from coarseDevice(), or empty.
    newdev: { one: (where) => (where ? `A new browser signed in (${where})` : "A new browser signed in"), many: (n) => `${n} new browsers signed in` },
    elevate: { one: (where) => (where ? `A browser was given admin rights (${where})` : "A browser was given admin rights"), many: (n) => `${n} browsers were given admin rights` },
    badlogin: { one: "Several wrong passwords were tried in a short time", many: (n) => `Wrong passwords were tried in ${n} separate bursts` },
    birthdate: { one: "A person's birth date was changed", many: (n) => `${n} birth dates were changed` },
    visibility: { one: "An About page's view-only visibility was changed", many: (n) => `${n} About pages' view-only visibility was changed` },
    claimme: { one: "Someone linked their browser to a person in the family list", many: (n) => `${n} browsers linked themselves to a person in the family list` },
    access: { one: "1 person is waiting for access", many: (n) => `${n} people are waiting for access` },
    latest: (when) => `Latest: ${when} UTC.`,
    why: "You get quick alerts because you turned them on. You can change that on the Alerts page.",
    breakerLine: "More than 20 security events or access requests happened in the last hour.",
    breakerNote: "To keep your inbox calm we've stopped sending single messages until the hour is over. The Devices and Access requests tabs on the site show everything.",
  },
  // ---- the footer of every alert message ----
  footer: { change: "Change email notifications", all: "Unsubscribe from all email", remove: "Remove my details from the site" },
  // ---- "Send me a test" (a person's own test) ----
  test: {
    subject: (title) => `${title}: test message`,
    heading: "This is a test of your alerts.",
    notes: ["If you can read this, email alerts reach you. Nothing else is being sent right now.", "You get this because you asked for a test on the Alerts page."],
  },
  // ---- what each switch is called on the "turn off this type" page (also on the Alerts page) ----
  switches: {
    email_on: "all email",
    a_photos: "New photos",
    a_tags: "Someone I follow is tagged",
    a_me_tagged: "I'm newly tagged in a photo",
    a_answers: "Answers to my questions and requests",
    a_about_me: "Questions and requests on photos I'm in",
    a_mine: "Questions and requests on photos I uploaded",
    a_all_asks: "Every new question and request",
    a_admin: "Other admin news",
    a_urgent: "Quick alerts (security events and access requests)",
  },
};

/** The three audiences of the question and request switches, with the switch each one belongs to. */
export const ASK_AUDIENCES = { mine: "a_mine", aboutme: "a_about_me", all: "a_all_asks" };
const ASK_KINDS = ["help", "copy"];

/** The key of a question/request reason: help_mine, copy_aboutme, keep_all … */
export const askKey = (kind, aud) => `${kind}_${aud}`;

/**
 * The gallery filter a multi-photo line links to (pairs of fixed names and whole numbers / fixed words), or null for the home page.
 * Follows bring their own (`r.query`, worked out from the follow). Questions: photos with open questions; requests: photos with open
 * requests; for "photos I'm in" also filtered to me. (There is no "uploaded by me" filter in the gallery, so those lines show every open one.)
 */
function galleryQuery(r) {
  if (r.query) return r.query;
  const [kind, aud] = r.key.split("_");
  const me = r.personId ? [["person", r.personId]] : [];
  if (r.key === "tagged_me") return me.length ? me : null;
  if (r.key === "answers") return [["asked", "answered"]];
  if (kind === "help") return [...(aud === "aboutme" ? me : []), ["asked", "open"]];
  if (kind === "copy") return [...(aud === "aboutme" ? me : []), ["requests", "open"]];
  return null;
}

/** { key, n, photoId?, field?, what? } -> the one reason line. */
export function reasonText(key, n, extra = {}) {
  const W = WORDING.digest;
  const r = W.reasons[key];
  if (r) return n === 1 ? r.one : r.many(n);
  if (key === "tagged_me") return n === 1 ? W.tagged.me.one : W.tagged.me.many(n);
  if (key === "tagged_follow") return n === 1 ? W.tagged.follow.one : W.tagged.follow.many(n);
  if (key === "answers") return n === 1 ? W.answers[extra.what === "r" ? "request" : "question"] : W.answers.many(n);
  const [kind, aud] = key.split("_");
  if (!ASK_KINDS.includes(kind) || !(aud in W.asks.tail)) throw new Error(`no such reason: ${key}`);
  const tail = W.asks.tail[aud] ? ` ${W.asks.tail[aud]}` : "";
  const A = W.asks[kind];
  if (kind === "help") {
    if (n === 1 && W.asks.helpField[extra.field]) return `Someone asked for help with ${W.asks.helpField[extra.field]} a photo${tail}`;
    return n === 1 ? `${A.fields}${tail}` : `${A.many} ${n} photos${tail}`;
  }
  return n === 1 ? `${A.one}${tail}` : `${A.many} ${n} photos${tail}`;
}

/** Which switch a digest reason belongs to (the "Turn off this type" link at the end of its line). */
export const REASON_SWITCH = {
  photos: "a_photos", flagged: "a_admin", overdue: "a_admin", newbrowsers: "a_admin",
  answers: "a_answers", tagged_me: "a_me_tagged", tagged_follow: "a_tags",
  ...Object.fromEntries(ASK_KINDS.flatMap((k) => Object.entries(ASK_AUDIENCES).map(([aud, sw]) => [askKey(k, aud), sw]))),
};
/** Where a reason's line links to. */
function reasonHref(base, r) {
  if (r.key === "flagged") return siteLink(base, "adminTrash");
  if (r.key === "overdue") return siteLink(base, "adminAccess");
  if (r.key === "newbrowsers") return siteLink(base, "adminDevices");
  // Everything else is about photos: straight to the photo when it is exactly one, else the gallery (for "me", filtered to me).
  if ((r.n === 1 || r.key === "answers") && r.photoId) return siteLink(base, "photo", r.photoId); // answers only carries photoId when it is one photo
  const q = galleryQuery(r);
  return q ? siteLink(base, "gallery", q) : siteLink(base, "home");
}

const footerFor = (base, links) => [
  { label: WORDING.footer.change, href: siteLink(base, "alerts") },
  { label: WORDING.footer.all, href: siteLink(base, "unsub", links.all) },
  { label: WORDING.footer.remove, href: siteLink(base, "unsub", links.remove) },
];
const titleOf = (site) => cleanText(site.title, 80) || "Family Photos";

/**
 * The ordinary digest. reasons: [{ key, n, photoId? }] (n > 0). links: { all, remove, type: { a_photos: token, ... } } (signed tokens).
 */
export function digestMessage({ site, name, reasons, last = false, links }) {
  const title = titleOf(site);
  const m = renderEmail({
    site, name,
    heading: WORDING.digest.heading(title),
    lines: reasons.map((r) => ({ text: reasonText(r.key, r.n, r), href: reasonHref(site.base, r), offHref: siteLink(site.base, "unsub", links.type[REASON_SWITCH[r.key]]) })),
    notes: [WORDING.digest.why, ...(last ? [WORDING.digest.lastOne] : [])],
    footer: footerFor(site.base, links),
    unsubscribe: siteLink(site.base, "oneClick", links.all),
  });
  return { subject: WORDING.digest.subject(title), fromName: title, ...m };
}

/**
 * A quick alert. cls: "security" | "access". events: the unsent ones since this recipient's cursor, [{ kind, detail, created_at }];
 * waiting: for the access class, the number of requests waiting now.
 */
export function quickMessage({ site, name, cls, events, waiting = 0, links }) {
  const title = titleOf(site);
  const Q = WORDING.quick;
  const lines = [];
  if (cls === "access") {
    lines.push({ text: waiting === 1 ? Q.access.one : Q.access.many(waiting), href: siteLink(site.base, "adminAccess"), offHref: siteLink(site.base, "unsub", links.type.a_urgent) });
  } else {
    const NO_WHERE = new Set(["badlogin", "birthdate", "visibility", "claimme"]);
    const ROUTE_FOR = { birthdate: "adminEdits", visibility: "adminEdits" };
    for (const kind of ["elevate", "newdev", "badlogin", "birthdate", "visibility", "claimme"]) {
      const of = events.filter((e) => e.kind === kind);
      if (!of.length) continue;
      const where = DEVICE_WORDS.includes(of[0].detail) ? of[0].detail : ""; // only the fixed words, whatever was stored
      const line = of.length === 1 ? (NO_WHERE.has(kind) ? Q[kind].one : Q[kind].one(where)) : Q[kind].many(of.length);
      lines.push({ text: line, href: siteLink(site.base, ROUTE_FOR[kind] || "adminDevices"), offHref: siteLink(site.base, "unsub", links.type.a_urgent) });
    }
  }
  const latest = events.reduce((a, e) => (e.created_at > a ? e.created_at : a), "");
  const m = renderEmail({
    site, name,
    heading: Q.heading[cls](title),
    lines,
    notes: [...(latest ? [Q.latest(latest.slice(0, 16))] : []), Q.why],
    footer: footerFor(site.base, links),
    unsubscribe: siteLink(site.base, "oneClick", links.all),
  });
  return { subject: Q.subject[cls](title), fromName: title, ...m };
}

/** The one summary sent when the site-wide breaker trips. */
export function breakerMessage({ site, name, links }) {
  const title = titleOf(site);
  const Q = WORDING.quick;
  const m = renderEmail({
    site, name,
    heading: Q.heading.security(title),
    lines: [{ text: Q.breakerLine, href: siteLink(site.base, "adminDevices") }],
    notes: [Q.breakerNote, Q.why],
    footer: footerFor(site.base, links),
    unsubscribe: siteLink(site.base, "oneClick", links.all),
  });
  return { subject: Q.subject.security(title), fromName: title, ...m };
}

/** A person's own "Send me a test". */
export function myTestMessage({ site, name, links }) {
  const title = titleOf(site);
  const m = renderEmail({ site, name, heading: WORDING.test.heading, notes: WORDING.test.notes, footer: footerFor(site.base, links), unsubscribe: siteLink(site.base, "oneClick", links.all) });
  return { subject: WORDING.test.subject(title), fromName: title, ...m };
}
