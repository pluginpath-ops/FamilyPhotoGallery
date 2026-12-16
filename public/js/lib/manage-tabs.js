// Manage: the tools anyone who can upload may use (duplicates, copy requests, phone-size copies, re-checking faces,
// exporting the metadata), as one page under More. Pure, so the tests can run it.
//   #/manage                    the list of tools          #/manage?open=faces   the list, scrolled to a row
//   #/manage/dupes|requests|copies   a tool's own page, with "‹ Manage" to go back
// Where the old addresses (Admin's tools, More's Duplicates and Requests tabs) now go is here too.

/** Tools with a page of their own (#/manage/<tool>), and every row of the list (?open= scrolls to one). */
export const MANAGE_VIEWS = ["dupes", "requests", "copies", "deleted", "edits", "files"];
export const MANAGE_ROWS = ["dupes", "requests", "copies", "faces", "deleted", "edits", "files", "export"];
export const MANAGE_TITLES = { dupes: "Duplicates", requests: "Copy requests", copies: "Phone-size copies", deleted: "Deleted photos", edits: "My edits", files: "Files" };

/** Who sees Manage (the More tab and the page): anyone who can upload, and admins. Never a view-only visitor. */
export const canManage = (me) => !!me && !me.viewer && !!(me.is_admin || me.can_upload);

/**
 * Who may CHANGE or REPLACE photos that are already there (make phone-size copies, re-check faces, upload a better copy, close a
 * copy request, bring back a deleted photo): the admin, and a browser that can upload AND is trusted. An untrusted uploader's
 * edits are provisional, so these (which take effect at once) are refused for it by the server too. Same rule as the server's
 * requireTrustedUploader (src/auth.js).
 */
export const canFix = (me) => !!me && !me.viewer && !!(me.is_admin || (me.can_upload && me.status === "trusted"));
/** What an untrusted uploader sees in place of a button it may not use: one short grey status, the same wording on every row. */
export const TRUSTED_ONLY = "Trusted browsers only";
/**
 * Who may see the family tree, the map and anything that shows who is related to whom: the admin and trusted browsers. A
 * view-only visitor and an untrusted browser never do, whatever its upload rights. The server enforces the same rule
 * (requireTrusted in src/auth.js); hiding the screens is only courtesy.
 */
export const canSeeTree = (me) => !!me && !me.viewer && !!(me.is_admin || me.status === "trusted");
/** What a deep link to the Map or Family view shows instead, to anyone who may not see them. */
export const TREE_LOCKED = `${TRUSTED_ONLY}. The family map and tree show how people are related, so they are kept for browsers the admin has trusted.`;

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
