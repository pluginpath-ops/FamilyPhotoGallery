// More: everything about you and this browser, as tabs like Admin's: You, Alerts, My devices, Share links, (for browsers that
// can upload) Duplicates and Requests, and Admin (the admin password, or a way into the admin pages). It holds what the
// menu under your initial holds. Paths: #/more/<tab>; #/alerts and #/devices open the matching tab too.
import { api, state } from "./api.js";
import { h, clear } from "./ui.js";
import { drawAlerts } from "./alerts-page.js";
import { drawMyDevices } from "./devices-page.js";
import { elevateForm, drawDuplicates } from "./admin-page.js";
import { renderRequests } from "./requests.js";
import { shareDialog } from "./share.js";

// Theme: System / Light / Dark, kept in this browser. The inline script in index.html applies it (and fires on "themechange").
const THEMES = [["system", "System"], ["light", "Light"], ["dark", "Dark"]];
const savedTheme = () => { try { const t = localStorage.getItem("theme"); return t === "light" || t === "dark" ? t : "system"; } catch { return "system"; } };
function themeCard() {
  const btns = THEMES.map(([v, label]) => h("button.seg-btn", { type: "button", "data-theme-choice": v, onclick: () => {
    try { if (v === "system") localStorage.removeItem("theme"); else localStorage.setItem("theme", v); } catch { /* private mode: applies for this visit only */ }
    window.dispatchEvent(new Event("themechange"));
    mark(v);
  } }, label));
  const mark = (cur) => btns.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.themeChoice === cur)));
  mark(savedTheme());
  return h("section.card", h("h2", "Theme"),
    h("p.muted", "System follows your device's light or dark setting. This is kept on this browser only."),
    h("div.theme-seg", { role: "group", "aria-label": "Theme" }, btns));
}

const tabHref = { you: "#/more", alerts: "#/alerts", devices: "#/devices" };

export async function renderMore(root, tab = "you") {
  const me = state.me;
  const tabs = [["you", "You"], ["alerts", "Alerts"], ["devices", "My devices"], ["share", "Share links"]];
  if (!me.is_admin && me.can_upload) tabs.push(["dupes", "Duplicates"], ["requests", "Requests"]);
  tabs.push(["admin", "Admin"]);
  if (!tabs.some(([k]) => k === tab)) tab = "you";
  const body = h("div.more-body", h("p.muted", "Loading…"));
  clear(root, h("div.page.wide",
    h("h1", "More"),
    h("nav.subtabs", tabs.map(([k, label]) => h(`a${k === tab ? ".active" : ""}`, { href: k === "admin" && me.is_admin ? "#/admin" : (tabHref[k] || `#/more/${k}`), "data-tab": k }, label))),
    body));
  root.querySelector(".subtabs a.active")?.scrollIntoView({ inline: "center", block: "nearest" });
  const act = (what) => window.dispatchEvent(new CustomEvent("user-action", { detail: what }));
  try {
    if (tab === "alerts") await drawAlerts(body);
    else if (tab === "devices") { clear(body, h("p.muted", "Loading…")); await drawMyDevices(body); }
    else if (tab === "dupes") await drawDuplicates(body);
    else if (tab === "requests") await renderRequests(body);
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
