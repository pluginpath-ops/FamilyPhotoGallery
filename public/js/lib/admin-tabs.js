// Admin's tabs and the sections that fold inside them (pure, so the tests can run it). A name that isn't a tab opens the first one.
export const ADMIN_TABS = [["devices", "Devices"], ["access", "Access requests"], ["edits", "Edit log"], ["requests", "Requests"], ["family", "Family tree"], ["settings", "Site settings"], ["tools", "Library tools"], ["me", "My settings"]];
/** Folding sections of a tab, opened by ?open=<name>. */
export const TAB_SECTIONS = { settings: ["sharing", "alerts"], tools: ["dupes", "trash", "copies", "faces", "export", "search"] };

/** { tab, open } for a name from the address (`open` is the ?open= value, if any). */
export function adminRoute(name, open = null) {
  const tab = ADMIN_TABS.some(([k]) => k === name) ? name : "devices";
  return { tab, open: TAB_SECTIONS[tab]?.includes(open) ? open : null };
}
/** The address of a tab (and section). */
export function adminHref(name, open = null) {
  const r = adminRoute(name, open);
  return r.tab === "me" ? "#/more" : `#/admin/${r.tab}${r.open ? `?open=${r.open}` : ""}`;
}
