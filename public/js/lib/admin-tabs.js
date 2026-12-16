// Admin's pages, in the groups More's sidebar (desktop) and list (phone) show them in (lib/more-tabs.js), and where an address goes.
// Pure, so the tests can run it. Each page has its own address, #/admin/<page>; #/admin on its own is More. Older addresses (the tab strip's ?open= sections, "My
// settings", and the tools that moved to Manage, lib/manage-tabs.js) still work: adminRoute() says where they went.
import { movedFromAdmin, canManage } from "./manage-tabs.js";

/** [group, [[page, label, icon], …]]. A new page goes in its group here and gets a renderer in admin-page.js. */
export const ADMIN_GROUPS = [
  ["People", [["devices", "Browsers & devices", "people"], ["access", "Access requests", "mail"]]],
  ["Library", [["edits", "Edit log", "clock"], ["trash", "Trash", "trash"], ["files", "Files", "file"], ["tools", "Library tools", "photos"]]],
  ["Family tree", [["family", "Import & export", "tree"]]],
  ["Site", [["settings", "General", "gear"], ["sharing", "Sharing", "link"], ["alerts", "Alerts & email", "mail"], ["appearance", "Appearance", "eye"]]],
];
export const ADMIN_PAGES = ADMIN_GROUPS.flatMap(([, items]) => items.map(([k]) => k));
/** The rows of the Library tools list (?open= scrolls to one). Duplicates, copy requests, phone-size copies, re-checking faces and the export moved to Manage. */
export const TOOL_ROWS = ["search"];
/** Parts of a page an address can scroll to (?open=<row>). */
const PAGE_ROWS = { settings: ["access"], tools: TOOL_ROWS };

export const pageLabel = (page) => ADMIN_GROUPS.flatMap(([, items]) => items).find(([k]) => k === page)?.[1] || "Admin";

/**
 * Where an admin address goes. `name` is the path after #/admin/ ("", "settings", "trash"), `open` the old ?open= value.
 * Returns { page, row, redirect }: page null with no redirect never happens (#/admin is More); `redirect`, when set, is the address to
 * replace this one with (an old tab or section, a tool that moved to Manage, or a name that isn't a page).
 */
export function adminRoute(name = "", open = null) {
  const [page = "", tool = ""] = String(name || "").split("/");
  const go = (redirect) => ({ page: null, row: null, redirect });
  if (!page) return go("#/more"); // Admin's list is part of More now
  if (page === "me") return go("#/more"); // "My settings" was a tab; it lives in More
  if (page === "settings" && (open === "sharing" || open === "alerts")) return go(`#/admin/${open}`); // were sections of Site settings
  const moved = movedFromAdmin(page, tool, open);
  if (moved) return go(moved);
  if (page === "tools" && (tool === "trash" || (!tool && open === "trash"))) return go("#/admin/trash"); // Trash was a Library tool
  if (!ADMIN_PAGES.includes(page)) return go("#/more");
  if (tool) return go(`#/admin/${page}`);
  return { page, row: PAGE_ROWS[page]?.includes(open) ? open : null, redirect: null };
}

/** The address of a page (and a section in it). Old names and sections give their new address. */
export function adminHref(name, open = null) {
  const r = adminRoute(name, open);
  if (r.redirect) return r.redirect;
  if (!r.page) return "#/more";
  return `#/admin/${r.page}${r.row ? `?open=${r.row}` : ""}`;
}

/**
 * Where a browser that isn't an admin goes when it opens an admin address: the Manage page that now holds the tool, if
 * it can use Manage and there is one; else More.
 */
export function nonAdminRoute(name = "", open = null, me = null) {
  const r = adminRoute(name, open).redirect;
  return r?.startsWith("#/manage") && canManage(me) ? r : "#/more";
}
