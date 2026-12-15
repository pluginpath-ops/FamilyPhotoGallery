// Manage: the tools anyone who can upload may use (duplicates, copy requests, phone-size copies, re-checking faces,
// exporting the metadata), as one page under More. Pure, so the tests can run it.
//   #/manage                    the list of tools          #/manage?open=faces   the list, scrolled to a row
//   #/manage/dupes|requests|copies   a tool's own page, with "‹ Manage" to go back
// Where the old addresses (Admin's tools, More's Duplicates and Requests tabs) now go is here too.

/** Tools with a page of their own (#/manage/<tool>), and every row of the list (?open= scrolls to one). */
export const MANAGE_VIEWS = ["dupes", "requests", "copies"];
export const MANAGE_ROWS = ["dupes", "requests", "copies", "faces", "export"];
export const MANAGE_TITLES = { dupes: "Duplicates", requests: "Copy requests", copies: "Phone-size copies" };

/** Who sees Manage (the More tab and the page): anyone who can upload, and admins. Never a view-only visitor. */
export const canManage = (me) => !!me && !me.viewer && !!(me.is_admin || me.can_upload);

/**
 * Where a Manage address goes. `name` is the path after #/manage/ ("", "dupes"), `open` the ?open= value.
 * Returns { view, row, redirect }: view null is the list; `redirect`, when set, is the address to replace this one with.
 */
export function manageRoute(name = "", open = null) {
  const [view = "", extra = ""] = String(name || "").split("/");
  if (!view) return { view: null, row: MANAGE_ROWS.includes(open) ? open : null, redirect: null };
  if (!MANAGE_VIEWS.includes(view) || extra) return { view: null, row: null, redirect: "#/manage" };
  return { view, row: null, redirect: null };
}

/** The address of a Manage page (and a row in the list). */
export function manageHref(name = "", open = null) {
  const r = manageRoute(name, open);
  if (r.redirect) return r.redirect;
  return r.view ? `#/manage/${r.view}` : `#/manage${r.row ? `?open=${r.row}` : ""}`;
}

/**
 * Where an old Admin address now lives, or null when it stayed in Admin. `page` and `tool` are the first two parts after
 * #/admin/ and `open` the old ?open= value (lib/admin-tabs.js asks this before anything else).
 */
export function movedFromAdmin(page, tool = "", open = null) {
  if (page === "requests") return manageHref("requests");
  if (page === "dupes") return manageHref("dupes");
  if (page !== "tools") return null;
  if (tool === "dupes" || tool === "copies") return manageHref(tool);
  if (tool) return null;
  if (open === "dupes" || open === "copies") return manageHref(open);
  if (open === "faces" || open === "export") return manageHref("", open);
  return null;
}

/** The old More tabs Duplicates and Requests, and a Manage tab typed as #/more/manage, now live on Manage. Null for any other tab. */
export const movedFromMore = (tab) => ({ dupes: "#/manage/dupes", requests: "#/manage/requests", manage: "#/manage" })[tab] || null;
