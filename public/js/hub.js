// The frame of the page behind the circle (called Profile, or Admin on an admin's browser; "More" in the code and in the addresses): a grouped sidebar (wide screen) or a list you tap into (phone), with the page beside or under it. Every
// page of it is drawn in it: yours (Profile & Theme, Alerts, My devices, Share links), Manage, the admin's pages and "Admin sign-in".
// Which pages are there for this browser: lib/more-tabs.js. Each page says what it draws (more-page.js, manage-page.js, admin-page.js).
import { api, state } from "./api.js";
import { h, clear, icon } from "./ui.js";
import { circleName } from "./lib/marks.js";
import { moreGroups, pageLabel, LEADS, FIRST_PAGE } from "./lib/more-tabs.js";
import { plural } from "./lib/words.js";

/** Wide enough for the sidebar beside the page; narrower, #/more is the list and each page has "‹ Profile" (as the bottom nav, app.css). */
export const wideQuery = typeof matchMedia === "function" ? matchMedia("(min-width: 861px)") : null;
export const wide = () => !!wideQuery?.matches;

let lastRoot = null, redraw = null;
/**
 * Draw the frame into `root` and return { body, page }: `page` is the page to draw into `body` (null on a phone's list, which
 * has nothing beside it). `active` is the page the address names; with none (#/more) a wide screen opens the first page.
 * `again` redraws the whole thing when a phone is turned sideways on the list. A page inside a page (Manage's Duplicates) gives
 * its own `title`, `lead` ("" for none, when the page explains itself) and `back` ({ href, label }, shown on every width), else the page's own title and "‹ Profile" (phones only).
 */
export function drawHub(root, { active = null, again = null, bodyClass = "", title = null, lead = null, back = null } = {}) {
  const me = state.me;
  const home = !active;
  const page = active || (wide() ? FIRST_PAGE : null);
  const body = h(`div.admin-body${bodyClass}`, h("p.muted", "Loading…"));
  const main = h("div.admin-main", page ? [
    back ? h("a.admin-back.always", { href: back.href }, icon("left"), back.label) : h("a.admin-back", { href: "#/more" }, icon("left"), circleName(me)),
    h("h1", title || pageLabel(me, page)),
    (lead ?? LEADS[page]) ? h("p.admin-lead", lead ?? LEADS[page]) : null,
    body] : null);
  lastRoot = root; redraw = again;
  clear(root, h(`div.page.wide.admin${home ? ".admin-home" : ""}`, hubNav(me, page), main));
  if (me.is_admin) {
    fetchWaiting(); // the counts may have changed since the page loaded (and the sidebar's counts follow them)
    if (home && !wide()) navStatuses();
  }
  return { body, page };
}
// Turning a phone sideways (or widening the window) on the list: it becomes the sidebar, with the first page beside it.
wideQuery?.addEventListener?.("change", () => {
  if (lastRoot?.isConnected && /^#\/more\/?$/.test(location.hash) && lastRoot.querySelector(".admin-home")) redraw?.();
});

// ---------- the sidebar, and the list on a phone ----------
// The numbers that say something waits there (attention colour), for admins: browsers waiting for trust (when trust is
// manual, or edits to accept), people asking in, people asking to be linked to a person, and photos flagged for deletion (in Trash).
const WAITING = {
  devices: ["untrusted+review", "Waiting for you: browsers to trust, or edits to accept"], access: ["access+links", "Waiting for an answer (access, or being linked to a person)"],
  trash: ["flagged", "Photos flagged for deletion"],
};
function navCount(k) {
  const [key, title] = WAITING[k] || [];
  const n = key ? key.split("+").reduce((sum, k) => sum + (state.me.admin_waiting?.[k] || 0), 0) : 0;
  return n ? h("span.count-badge", { title }, n) : null;
}
/** What the phone list shows on the right of a row ("2 links", "Off"), from the last time it was asked. */
const navStatus = {};
export function setNavStatus(k, text) {
  navStatus[k] = text;
  document.querySelectorAll(`.admin-nav a[data-page="${k}"] .nav-status`).forEach((el) => (el.textContent = text || ""));
}
async function navStatuses() {
  const [shares, alerts] = await Promise.allSettled(["/api/admin/shares", "/api/admin/alerts"].map((u) => api(u, { quiet: true })));
  if (shares.status === "fulfilled") { const n = shares.value.filter((l) => !l.revoked_at).length; setNavStatus("sharing", `${plural(n, "link")}`); }
  if (alerts.status === "fulfilled") setNavStatus("alerts", alerts.value.enabled ? "On" : "Off");
}
function hubNav(me, page) {
  return h("nav.admin-nav", { "aria-label": circleName(me) },
    h("h2.admin-nav-title", circleName(me)),
    moreGroups(me).map(([group, items]) => h("div.admin-group",
      h("h3.admin-group-name", group),
      h("ul", items.map(([k, label, ic, href]) => h("li", h("a", { href, "data-page": k, "aria-current": k === page ? "page" : null },
        icon(ic), h("span.nav-label", label), h("span.nav-end", h("span.nav-status", navStatus[k] || ""), navCount(k), icon("right")))))))));
}
window.addEventListener("admin-waiting-changed", () => {
  document.querySelectorAll(".admin-nav a[data-page]").forEach((a) => {
    const end = a.querySelector(".nav-end");
    end.querySelector(".count-badge")?.remove();
    const badge = navCount(a.dataset.page);
    if (badge) end.lastElementChild.before(badge);
  });
});
/** Ask the server what is waiting for the admin now, and let the circle's number and the sidebar's counts follow. */
export async function fetchWaiting() {
  try { const { waiting } = await api("/api/admin/access/count", { quiet: true }); window.dispatchEvent(new CustomEvent("admin-waiting", { detail: { access: waiting.access, untrusted: waiting.untrusted, flagged: waiting.flagged, links: waiting.links } })); } catch {}
}
