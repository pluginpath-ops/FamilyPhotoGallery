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
    a_admin: "Other admin news",
    a_urgent: "Quick alerts (security events and access requests)",
  },
};

/** { key, n, photoId? } -> the one reason line. */
export function reasonText(key, n) {
  const r = WORDING.digest.reasons[key];
  return n === 1 ? r.one : r.many(n);
}

/** Which switch a digest reason belongs to (the "Turn off this type" link at the end of its line). */
export const REASON_SWITCH = { photos: "a_photos", flagged: "a_admin", overdue: "a_admin", newbrowsers: "a_admin" };
/** Where a reason's line links to. */
function reasonHref(base, r) {
  if (r.key === "photos") return r.n === 1 && r.photoId ? siteLink(base, "photo", r.photoId) : siteLink(base, "home");
  if (r.key === "flagged") return siteLink(base, "adminTrash");
  if (r.key === "overdue") return siteLink(base, "adminAccess");
  return siteLink(base, "adminDevices"); // newbrowsers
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
    lines: reasons.map((r) => ({ text: reasonText(r.key, r.n), href: reasonHref(site.base, r), offHref: siteLink(site.base, "unsub", links.type[REASON_SWITCH[r.key]]) })),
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
    for (const kind of ["elevate", "newdev", "badlogin"]) {
      const of = events.filter((e) => e.kind === kind);
      if (!of.length) continue;
      const where = DEVICE_WORDS.includes(of[0].detail) ? of[0].detail : ""; // only the fixed words, whatever was stored
      const line = of.length === 1 ? (kind === "badlogin" ? Q.badlogin.one : Q[kind].one(where)) : Q[kind].many(of.length);
      lines.push({ text: line, href: siteLink(site.base, "adminDevices"), offHref: siteLink(site.base, "unsub", links.type.a_urgent) });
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
