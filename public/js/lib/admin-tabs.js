// Admin's tabs, and where old tab names went (pure, so the tests can run it). Old links (emails, the red badges, bookmarks)
// keep working: #/admin/dupes and #/admin/trash now open Library tools with that section open.
export const ADMIN_TABS = [["devices", "Devices"], ["access", "Access requests"], ["edits", "Edit log"], ["sharing", "Sharing"], ["requests", "Requests"], ["family", "Family tree"], ["alerts", "Alerts"], ["settings", "Site settings"], ["tools", "Library tools"], ["me", "My settings"]];
/** Library tools sections, in order. */
export const TOOL_SECTIONS = ["dupes", "trash", "copies", "faces", "export", "search"];
/** Old tab name → [new tab, section to open]. */
export const MOVED_TABS = { dupes: ["tools", "dupes"], trash: ["tools", "trash"], export: ["tools", "export"] };

/** { tab, open } for a name from the address (`open` is the ?open= value, if any). Unknown names give Devices, the first tab. */
export function adminRoute(name, open = null) {
  const moved = MOVED_TABS[name];
  const tab = moved ? moved[0] : ADMIN_TABS.some(([k]) => k === name) ? name : "devices";
  const section = moved ? moved[1] : open;
  return { tab, open: tab === "tools" && TOOL_SECTIONS.includes(section) ? section : null };
}
/** The address of a tab (and section) as it is now. */
export function adminHref(name, open = null) {
  const r = adminRoute(name, open);
  return r.tab === "me" ? "#/more" : `#/admin/${r.tab}${r.open ? `?open=${r.open}` : ""}`;
}
