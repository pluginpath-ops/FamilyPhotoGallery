import { adminHref } from "./admin-tabs.js";
// What needs the admin, as the page shows it. Pure, so the tests can run it (the server sends the same shape: src/nudge.js).
import { plural } from "./words.js";
export const NONE = { access: 0, untrusted: 0, links: 0, review: 0, flagged: 0, total: 0, tab: null };

/** Work out the sum and the tab to open first (Access requests (which also holds people asking to be linked to a person), Devices, then Trash in Library tools) from the four counts.
 * The tab names are the server's (src/nudge.js); adminHref() turns them into today's addresses. */
export function withTotal(w) {
  const access = w.access || 0, untrusted = w.untrusted || 0, links = w.links || 0, review = w.review || 0, flagged = w.flagged || 0;
  return { access, untrusted, links, review, flagged, total: access + untrusted + links + review + flagged, tab: access ? "access" : untrusted ? "devices" : links ? "access" : review ? "devices" : flagged ? "tools" : null };
}
/** The part of a waiting tab to open (adminHref maps tools + trash to #/admin/trash). */
const WAITING_SECTION = { tools: "trash" };
/** One row per kind of thing waiting, for the top of the admin's menu: [icon, words, address], most urgent first. */
export function waitingRows(w) {
  const rows = [
    ["access", "mail", (n) => (n === 1 ? "1 person asking to be let in" : `${n} people asking to be let in`), "access"],
    ["untrusted", "shield", (n) => `${plural(n, "browser")} to trust`, "devices"],
    ["links", "face", (n) => (n === 1 ? "1 person asking who they are" : `${n} people asking who they are`), "access"],
    ["review", "edit", (n) => (n === 1 ? "1 browser with edits to check" : `${n} browsers with edits to check`), "devices"],
    ["flagged", "trash", (n) => `${plural(n, "photo")} flagged for deletion`, "trash"],
  ];
  return rows.filter(([k]) => w?.[k]).map(([k, ic, words, page]) => [ic, words(w[k]), adminHref(page)]);
}
/** Where Admin tools goes: straight to the admin page with the most urgent item, else the list. */
export const waitingHref = (w) => (w?.total && w.tab ? adminHref(w.tab, WAITING_SECTION[w.tab]) : "#/more");
/** The number on the circle: the count while it fits, then 99+. Empty when nothing waits. */
export const waitingLabel = (w) => (w?.total ? (w.total > 99 ? "99+" : String(w.total)) : "");
