import { adminHref } from "./admin-tabs.js";
// What needs the admin, as the page shows it. Pure, so the tests can run it (the server sends the same shape: src/nudge.js).
export const NONE = { access: 0, untrusted: 0, links: 0, flagged: 0, total: 0, tab: null };

/** Work out the sum and the tab to open first (Access requests, Devices, link requests in Site settings → Alerts, then Trash in Library tools) from the four counts. */
export function withTotal(w) {
  const access = w.access || 0, untrusted = w.untrusted || 0, links = w.links || 0, flagged = w.flagged || 0;
  return { access, untrusted, links, flagged, total: access + untrusted + links + flagged, tab: access ? "access" : untrusted ? "devices" : links ? "settings" : flagged ? "tools" : null };
}
/** The folding section a waiting tab opens at. */
const WAITING_SECTION = { settings: "alerts", tools: "trash" };
/** Where the Admin button goes: straight to the tab with the most urgent item, else the Admin page. */
export const waitingHref = (w) => (w?.total && w.tab ? adminHref(w.tab, WAITING_SECTION[w.tab]) : "#/admin");
/** The number on the Admin button: the count while it fits, then 99+. Empty when nothing waits. */
export const waitingLabel = (w) => (w?.total ? (w.total > 99 ? "99+" : String(w.total)) : "");
/** The hover/screen-reader text for it. */
export const waitingTitle = (w) => (w?.total ? `${w.total} thing${w.total === 1 ? "" : "s"} waiting for you` : "");
