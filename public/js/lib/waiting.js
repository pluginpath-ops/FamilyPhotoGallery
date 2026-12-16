import { adminHref } from "./admin-tabs.js";
// What needs the admin, as the page shows it. Pure, so the tests can run it (the server sends the same shape: src/nudge.js).
export const NONE = { access: 0, untrusted: 0, links: 0, review: 0, flagged: 0, total: 0, tab: null };

/** Work out the sum and the tab to open first (Access requests (which also holds people asking to be linked to a person), Devices, then Trash in Library tools) from the four counts.
 * The tab names are the server's (src/nudge.js); adminHref() turns them into today's addresses. */
export function withTotal(w) {
  const access = w.access || 0, untrusted = w.untrusted || 0, links = w.links || 0, review = w.review || 0, flagged = w.flagged || 0;
  return { access, untrusted, links, review, flagged, total: access + untrusted + links + review + flagged, tab: access ? "access" : untrusted ? "devices" : links ? "access" : review ? "devices" : flagged ? "tools" : null };
}
/** The part of a waiting tab to open (adminHref maps tools + trash to #/admin/trash). */
const WAITING_SECTION = { tools: "trash" };
/** Where the More button goes: straight to the admin page with the most urgent item, else More. */
export const waitingHref = (w) => (w?.total && w.tab ? adminHref(w.tab, WAITING_SECTION[w.tab]) : "#/more");
/** The number on the More button: the count while it fits, then 99+. Empty when nothing waits. */
export const waitingLabel = (w) => (w?.total ? (w.total > 99 ? "99+" : String(w.total)) : "");
/** The hover/screen-reader text for it. */
export const waitingTitle = (w) => (w?.total ? `${w.total} thing${w.total === 1 ? "" : "s"} waiting for you` : "");
