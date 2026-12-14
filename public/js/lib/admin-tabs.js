// Admin's pages, in the groups the sidebar (desktop) and the list (phone) show, and where an address goes. Pure, so the
// tests can run it. Each page has its own address, #/admin/<page>; Library tools' longer tools open at #/admin/tools/<tool>.
// Older addresses (the tab strip's ?open= sections, "My settings") still work: adminRoute() says where they went.

/** [group, [[page, label, icon], …]]. A new page goes in its group here and gets a renderer in admin-page.js. */
export const ADMIN_GROUPS = [
  ["People", [["devices", "Browsers & devices", "people"], ["access", "Access requests", "mail"]]],
  ["Photos", [["requests", "Copy requests", "wrench"], ["edits", "Edit log", "clock"], ["tools", "Library tools", "photos"]]],
  ["Family tree", [["family", "Import & export", "tree"]]],
  ["Site", [["settings", "General", "gear"], ["sharing", "Sharing", "link"], ["alerts", "Alerts & email", "mail"], ["appearance", "Appearance", "eye"]]],
];
export const ADMIN_PAGES = ADMIN_GROUPS.flatMap(([, items]) => items.map(([k]) => k));
/** The page opened on a wide screen when the address is just #/admin (a phone shows the list instead). */
export const FIRST_PAGE = "devices";
/** Library tools with a view of their own (#/admin/tools/<tool>), and the rows of the tools list (?open= scrolls to one). */
export const TOOL_VIEWS = ["dupes", "trash", "copies"];
export const TOOL_ROWS = ["dupes", "trash", "copies", "faces", "export", "search"];
/** Parts of a page an address can scroll to (?open=<row>). */
const PAGE_ROWS = { settings: ["access"], tools: TOOL_ROWS };

export const pageLabel = (page) => ADMIN_GROUPS.flatMap(([, items]) => items).find(([k]) => k === page)?.[1] || "Admin";

/**
 * Where an admin address goes. `name` is the path after #/admin/ ("", "settings", "tools/trash"), `open` the old ?open= value.
 * Returns { page, tool, row, redirect }: page null is the Admin home (the list); `redirect`, when set, is the address to
 * replace this one with (an old tab or section, or a name that isn't a page).
 */
export function adminRoute(name = "", open = null) {
  const [page = "", tool = ""] = String(name || "").split("/");
  const go = (redirect) => ({ page: null, tool: null, row: null, redirect });
  if (!page) return { page: null, tool: null, row: null, redirect: null };
  if (page === "me") return go("#/more"); // "My settings" was a tab; it lives under your initial
  if (page === "settings" && (open === "sharing" || open === "alerts")) return go(`#/admin/${open}`); // were sections of Site settings
  if (page === "dupes" || page === "trash") return go(`#/admin/tools/${page}`);
  if (!ADMIN_PAGES.includes(page)) return go("#/admin");
  if (page === "tools") {
    if (tool) return TOOL_VIEWS.includes(tool) ? { page, tool, row: null, redirect: null } : go("#/admin/tools");
    if (TOOL_VIEWS.includes(open)) return go(`#/admin/tools/${open}`);
    return { page, tool: null, row: TOOL_ROWS.includes(open) ? open : null, redirect: null };
  }
  if (tool) return go(`#/admin/${page}`);
  return { page, tool: null, row: PAGE_ROWS[page]?.includes(open) ? open : null, redirect: null };
}

/** The address of a page (and a tool or section in it). Old names and sections give their new address. */
export function adminHref(name, open = null) {
  const r = adminRoute(name, open);
  if (r.redirect) return r.redirect;
  if (!r.page) return "#/admin";
  return `#/admin/${r.page}${r.tool ? `/${r.tool}` : ""}${r.row ? `?open=${r.row}` : ""}`;
}
