// More: everything about you and this browser, as tabs like Admin's: You, Alerts, My devices, Share links, (for browsers that
// can upload) Manage, and Admin (the admin password, or a way into the admin pages). It holds what the menu under your
// initial holds. Paths: #/more/<tab>; #/alerts and #/devices open the matching tab too, and Manage is its own page (#/manage).
import { api, state } from "./api.js";
import { h, clear } from "./ui.js";
import { drawAlerts } from "./alerts-page.js";
import { drawMyDevices } from "./devices-page.js";
import { elevateForm } from "./admin-page.js";
import { shareDialog } from "./share.js";
import { segmented } from "./lib/rows.js";
import { canManage } from "./lib/manage-tabs.js";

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

const tabHref = { you: "#/more", alerts: "#/alerts", devices: "#/devices", manage: "#/manage" };

/** The tab strip of More (and of Manage, which sits in it): Manage is there for anyone who can upload, and for admins. */
export function moreTabs(me, tab) {
  const tabs = [["you", "You"], ["alerts", "Alerts"], ["devices", "My devices"], ["share", "Share links"]];
  if (canManage(me)) tabs.push(["manage", "Manage"]);
  tabs.push(["admin", "Admin"]);
  return h("nav.subtabs", tabs.map(([k, label]) => h(`a${k === tab ? ".active" : ""}`, { href: k === "admin" && me.is_admin ? "#/admin" : (tabHref[k] || `#/more/${k}`), "data-tab": k }, label)));
}

export async function renderMore(root, tab = "you") {
  const me = state.me;
  if (!["you", "alerts", "devices", "share", "admin"].includes(tab)) tab = "you";
  const body = h("div.more-body", h("p.muted", "Loading…"));
  clear(root, h("div.page.wide", h("h1", "More"), moreTabs(me, tab), body));
  root.querySelector(".subtabs a.active")?.scrollIntoView({ inline: "center", block: "nearest" });
  const act = (what) => window.dispatchEvent(new CustomEvent("user-action", { detail: what }));
  try {
    if (tab === "alerts") await drawAlerts(body);
    else if (tab === "devices") { clear(body, h("p.muted", "Loading…")); await drawMyDevices(body); }
    else if (tab === "share") clear(body, h("section.card", h("h2", "Share a view-only link"),
      h("p.muted", "Let someone look at the photos without the family password. You can see and turn off your links here."),
      h("button.primary", { type: "button", onclick: () => shareDialog() }, "Share a view-only link…")));
    else if (tab === "admin") clear(body, h("section.card", h("h2", "Admin"), elevateForm()));
    else clear(body,
      h("section.card", h("h2", me.name || "You"),
        h("p.muted", `This browser: ${me.is_admin ? "admin" : me.status}${me.can_upload ? ", can upload" : ""}.`),
        h("button", { type: "button", onclick: () => act("name") }, "Change name")),
      themeCard(),
      h("section.card", h("h2", "Sign out"), h("p.muted", "You'll need the family password to sign back in. Your edits stay."),
        h("button.danger", { type: "button", onclick: () => act("out") }, "Sign out")));
  } catch (e) { clear(body, h("p.error", e.message)); }
}
