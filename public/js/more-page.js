// More: one list (a sidebar on a wide screen) of everything about you and the site, drawn by hub.js: your own pages (You,
// Alerts, My devices, Share links) here, then Manage and the admin's pages for the browsers that may use them, and "Admin
// sign-in" for the rest. Paths: #/more (the list), #/more/<page>; #/alerts and #/devices open their pages too.
import { state } from "./api.js";
import { h, clear } from "./ui.js";
import { drawHub } from "./hub.js";
import { drawAlerts } from "./alerts-page.js";
import { drawMyDevices } from "./devices-page.js";
import { elevateForm } from "./admin-page.js";
import { shareDialog } from "./share.js";
import { meCard } from "./me-person.js";
import { segmented } from "./lib/rows.js";
import { moreRoute } from "./lib/more-tabs.js";
import { movedFromMore } from "./lib/manage-tabs.js";

// Theme: System / Light / Dark, kept in this browser. The inline script in index.html applies it (and fires on "themechange").
const THEMES = [["system", "System"], ["light", "Light"], ["dark", "Dark"]];
const savedTheme = () => { try { const t = localStorage.getItem("theme"); return t === "light" || t === "dark" ? t : "system"; } catch { return "system"; } };
function themeCard() {
  const labelId = "theme-label";
  const seg = segmented({ options: THEMES, value: savedTheme(), labelledBy: labelId, onChange: (v) => {
    try { if (v === "system") localStorage.removeItem("theme"); else localStorage.setItem("theme", v); } catch { /* private mode: applies for this visit only */ }
    window.dispatchEvent(new Event("themechange"));
  } });
  return h("section.card", h("h2", { id: labelId }, "Theme"),
    h("p.muted", "System follows your device's light or dark setting. This is kept on this browser only."),
    seg);
}

/** Draw a page of More. `tab` is the path after #/more/ ("" is the list, or the You page beside the sidebar on a wide screen). */
export async function renderMore(root, tab = "") {
  const me = state.me;
  const r = moreRoute(tab, me, movedFromMore(tab));
  if (r.redirect) { location.replace(r.redirect); return; }
  const { body, page } = drawHub(root, { active: r.page, bodyClass: ".more-body", again: () => renderMore(root, tab) });
  const act = (what) => window.dispatchEvent(new CustomEvent("user-action", { detail: what }));
  try {
    if (page === "alerts-me") await drawAlerts(body);
    else if (page === "devices-me") await drawMyDevices(body);
    else if (page === "share") clear(body, h("section.card", h("h2", "Share a view-only link"),
      h("p.muted", "Let someone look at the photos without the family password. You can see and turn off your links here."),
      h("button.primary", { type: "button", onclick: () => shareDialog() }, "Share a view-only link…")));
    else if (page === "elevate") clear(body, h("section.card", h("h2", "Admin"), elevateForm()));
    else if (page === "me") clear(body,
      h("section.card", h("h2", me.name || "You"),
        h("p.muted", `This browser: ${me.is_admin ? "admin" : me.status}${me.can_upload ? ", can upload" : ""}.`),
        h("button", { type: "button", onclick: () => act("name") }, "Change name")),
      meCard(),
      themeCard(),
      h("section.card", h("h2", "Sign out"), h("p.muted", "You'll need the family password to sign back in. Your edits stay."),
        h("button.danger", { type: "button", onclick: () => act("out") }, "Sign out")));
  } catch (e) { clear(body, h("p.error", e.message)); }
}
