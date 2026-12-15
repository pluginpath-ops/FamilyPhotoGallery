// Admin: a grouped sidebar (desktop) or a list you tap into (phone), and its pages: browsers & devices, access requests,
// copy requests, the edit log, Library tools (duplicates, trash, phone-size copies, face re-check, export, search index),
// family tree import & export, and the site's settings (General, Sharing, Alerts & email, Appearance). Addresses: lib/admin-tabs.js.
import { api, state, thumbUrl, imgUrl, untilDone } from "./api.js";
import { h, clear, toast, confirmDialog, timeAgo, fmtBytes, icon } from "./ui.js";
import { downloadAllMetadata } from "./download.js";
import { phoneCopiesCard } from "./midcopies.js";
import { renderRequests } from "./requests.js";
import { pickName } from "./devices-page.js";
import { renderFamilyAdmin } from "./family-import.js";
import { renderAlertsAdmin } from "./alerts-admin.js";
import { renderAppearance } from "./appearance.js";
import { recheckAll, recheckCount, onScanProgress, isScanning } from "./faces.js";
import { ADMIN_GROUPS, FIRST_PAGE, adminRoute, pageLabel } from "./lib/admin-tabs.js";
import { rowsCard, settingRow, segmented, toggleSwitch, statusRow, statusChip } from "./lib/rows.js";
import { checkAll, onCheckProgress, isChecking, closeness, reasons, BACKFILL_SOURCES, backfillSource, setBackfillSource } from "./dupes.js";

/** Wide enough for the sidebar beside the page; narrower, #/admin is the list and each page has "‹ Admin" (as the bottom nav, app.css). */
const wideQuery = typeof matchMedia === "function" ? matchMedia("(min-width: 861px)") : null;
const wide = () => !!wideQuery?.matches;

/** One line under each page's title. */
const LEADS = {
  devices: "Every browser that has signed in: trust, uploads, and undoing what one did.",
  access: "People without the password who asked to be let in.",
  requests: "Photos someone asked about: a better copy, or keep the slide.",
  edits: "Every change, newest first. Revert one that was a mistake.",
  tools: "Jobs for the whole library. Most run in this browser while the page is open.",
  family: "Bring in a family tree from a GEDCOM file, or take one out.",
  settings: "Who can do what on this site.",
  sharing: "Who can view the photos, and the view-only links.",
  alerts: "Email alerts: the switch, mail status, previews, and requests to be linked.",
  appearance: "The site's own colours, kept readable in light and dark.",
};
const TOOL_TITLES = { dupes: "Duplicates", trash: "Trash", copies: "Phone-size copies" };

let lastRoot = null;
export async function renderAdminPage(root, name = "") {
  const r = adminRoute(name, new URLSearchParams(location.hash.split("?")[1] || "").get("open"));
  if (r.redirect) { location.replace(r.redirect); return; }
  if (!state.me.is_admin) return clear(root, h("div.page", h("h1", "Admin"), h("p.muted", "This browser isn't an admin."), h("a", { href: "#/more/admin" }, "Make it one")));
  lastRoot = root;
  // #/admin: the list on a phone; on a wide screen the sidebar with the first page open.
  const home = !r.page;
  const page = r.page || (wide() ? FIRST_PAGE : null);
  const body = h("div.admin-body", h("p.muted", "Loading…"));
  const main = h("div.admin-main", page ? [
    r.tool ? h("a.admin-back.always", { href: "#/admin/tools" }, icon("left"), "Library tools") : h("a.admin-back", { href: "#/admin" }, icon("left"), "Admin"),
    h("h1", r.tool ? TOOL_TITLES[r.tool] : pageLabel(page)),
    r.tool ? null : h("p.admin-lead", LEADS[page]),
    body] : null);
  clear(root, h(`div.page.wide.admin${home ? ".admin-home" : ""}`, adminNav(page), main));
  fetchWaiting(); // the counts may have changed since the page loaded (and the sidebar's counts follow them)
  if (home && !wide()) navStatuses();
  if (!page) return;
  try {
    if (page === "devices") await devicesPage(body);
    else if (page === "access") await accessRequests(body);
    else if (page === "edits") await edits(body);
    else if (page === "requests") await renderRequests(body);
    else if (page === "family") await renderFamilyAdmin(body);
    else if (page === "tools") await (r.tool ? toolView(body, r.tool) : tools(body, r.row));
    else if (page === "settings") await settings(body, r.row);
    else if (page === "sharing") await sharing(body);
    else if (page === "alerts") await renderAlertsAdmin(body, (on) => setNavStatus("alerts", on ? "On" : "Off"));
    else if (page === "appearance") await renderAppearance(body);
  } catch (e) { clear(body, h("p.error", e.message)); }
}
// Turning a phone sideways (or widening the window) on #/admin: the list becomes the sidebar, with the first page beside it.
wideQuery?.addEventListener?.("change", () => {
  if (lastRoot?.isConnected && /^#\/admin\/?$/.test(location.hash) && lastRoot.querySelector(".admin-home")) renderAdminPage(lastRoot, "");
});

// ---------- navigation: the sidebar, and the list on a phone ----------
// The numbers that say something waits there (attention colour): browsers waiting for trust (when trust is manual), people
// asking in, open copy requests, people asking to be linked to a person, and photos flagged for deletion (in Trash).
const WAITING = {
  devices: ["untrusted", "Waiting for you to trust them"], access: ["access", "Waiting for an answer"],
  alerts: ["links", "Asking to be linked to a person"], tools: ["flagged", "Photos flagged for deletion (see Trash)"],
};
function navCount(k) {
  const [key, title] = WAITING[k] || [];
  const n = key ? state.me.admin_waiting?.[key] : k === "requests" ? state.facets?.requests : 0;
  return n ? h("span.count-badge", { title: title || "Photos with open requests" }, n) : null;
}
/** What the phone list shows on the right of a row ("2 links", "Off"), from the last time it was asked. */
const navStatus = {};
function setNavStatus(k, text) {
  navStatus[k] = text;
  document.querySelectorAll(`.admin-nav a[data-page="${k}"] .nav-status`).forEach((el) => (el.textContent = text || ""));
}
async function navStatuses() {
  const [shares, alerts, dupes] = await Promise.allSettled(["/api/admin/shares", "/api/admin/alerts", "/api/dupes"].map((u) => api(u, { quiet: true })));
  if (shares.status === "fulfilled") { const n = shares.value.filter((l) => !l.revoked_at).length; setNavStatus("sharing", `${n} link${n === 1 ? "" : "s"}`); }
  if (alerts.status === "fulfilled") setNavStatus("alerts", alerts.value.enabled ? "On" : "Off");
  if (dupes.status === "fulfilled") setNavStatus("tools", dupes.value.open ? `${dupes.value.open} to check` : "");
}
function adminNav(page) {
  return h("nav.admin-nav", { "aria-label": "Admin" },
    h("h2.admin-nav-title", "Admin"),
    ADMIN_GROUPS.map(([group, items]) => h("div.admin-group",
      h("h3.admin-group-name", group),
      h("ul", items.map(([k, label, ic]) => h("li", h("a", { href: `#/admin/${k}`, "data-page": k, "aria-current": k === page ? "page" : null },
        icon(ic), h("span.nav-label", label), h("span.nav-end", h("span.nav-status", navStatus[k] || ""), navCount(k), icon("right")))))))),
    h("p.admin-foot", "Your own name, theme and devices are under your initial, top right (", h("a", { href: "#/more" }, "My settings"), ")."));
}
window.addEventListener("admin-waiting-changed", () => {
  document.querySelectorAll(".admin-nav a[data-page]").forEach((a) => {
    const end = a.querySelector(".nav-end");
    end.querySelector(".count-badge")?.remove();
    const badge = navCount(a.dataset.page);
    if (badge) end.lastElementChild.before(badge);
  });
});
/** Ask the server what is waiting for the admin now, and let the Admin button and the sidebar's counts follow. */
async function fetchWaiting() {
  try { const { waiting } = await api("/api/admin/access/count", { quiet: true }); window.dispatchEvent(new CustomEvent("admin-waiting", { detail: { access: waiting.access, untrusted: waiting.untrusted, flagged: waiting.flagged, links: waiting.links } })); } catch {}
}

/** Save one site setting; says so, or why not. Resolves false when it didn't save (a switch or choice then flips back). */
async function saveSetting(key, value, done = "Saved") {
  try { await api("/api/admin/settings", { method: "POST", body: { [key]: value } }); toast(done); return true; } catch (e) { toast(e.message, { error: true }); return false; }
}

/** Duplicates for browsers that can upload but aren't admins: the same page, without the other admin tabs. */
/** The form that makes this browser an admin (shown on the More page's Admin tab). */
export function elevateForm() {
  const pw = h("input", { type: "password", autocomplete: "current-password", placeholder: "Admin password" });
  return h("form", {
    onsubmit: async (e) => {
      e.preventDefault();
      try {
        await api("/api/elevate", { method: "POST", body: { password: pw.value } });
        state.me = await api("/api/me");
        toast("This browser is now an admin");
        window.dispatchEvent(new CustomEvent("me-changed"));
      } catch (err) { toast(err.message, { error: true }); }
    },
  }, h("p", "Enter the admin password to make this browser an admin."), pw, h("button.primary", "Continue"));
}
export { duplicates as drawDuplicates };

async function devicesPage(body) {
  const { devices, me } = await api("/api/admin/devices");
  const act = async (d, action, confirmText) => {
    if (confirmText && !(await confirmDialog("Are you sure?", confirmText, "Yes", true))) return;
    try {
      let r = null;
      if (action === "revert" || action === "trust") r = await untilDone(`/api/admin/devices/${d.id}`, { action }, (r) => r.remaining && toast(`Working… ${r.remaining} left`));
      else await api(`/api/admin/devices/${d.id}`, { method: "POST", body: { action } });
      // Better copies this browser uploaded that couldn't be taken back (each was replaced again since): say which.
      if (r?.stuck?.length) toast(`Done, except the better ${r.stuck.length === 1 ? "copy" : "copies"} on ${r.stuck.map((id) => `#${id}`).join(", ")} (replaced again since, so they stay as they are)`, { error: true, ms: 10000 });
      else toast("Done");
      devices_();
    } catch (e) { toast(e.message, { error: true }); }
  };
  const devices_ = () => devicesPage(body).catch((e) => clear(body, h("p.error", e.message)));
  // Device sync: browsers of one person, counted as one on the leaderboard. Groups get a letter (A, B…) so the list shows who is together.
  const letters = new Map();
  for (const d of devices) if (d.sync_id && !letters.has(d.sync_id)) letters.set(d.sync_id, String.fromCharCode(65 + letters.size % 26));
  const nameKey = (d) => (d.name || "").trim().toLowerCase();
  const picked = new Set();
  const together = h("button.primary", { type: "button", disabled: true, onclick: async () => {
    // They will all use one name. The names in play are those of the ticked browsers and of everyone already in a group
    // with one of them (those groups merge too); the most recently used is pre-selected (the list is newest first).
    const chosen = devices.filter((d) => picked.has(d.id));
    const groups = new Set(chosen.map((d) => d.sync_id).filter(Boolean));
    const inPlay = devices.filter((d) => picked.has(d.id) || (d.sync_id && groups.has(d.sync_id)));
    const seen = new Map();
    for (const d of inPlay) { const n = (d.name || "").trim(); if (n && !seen.has(n.toLowerCase())) seen.set(n.toLowerCase(), n); }
    const options = [...seen.values()];
    let name = options[0] || "";
    if (options.length !== 1) {
      name = await pickName("Which name should they all use?", options, options[0], "These browsers will be called the same name and count as one person on the leaderboard. Each keeps its own permissions. Earlier edits keep the name they were made under.", "Treat as one person");
      if (!name) return;
    }
    try { await api("/api/admin/sync/group", { method: "POST", body: { device_ids: [...picked], name } }); toast(`Treated as one person, called ${name}`); devices_(); } catch (e) { toast(e.message, { error: true }); }
  } }, "Treat as one person");
  const bar = h("div.sync-bar", h("span.muted", "Tick two or more browsers that belong to one person. They will use one name and count as one on the leaderboard."), together);
  const sameNameHint = (d) => {
    if (!nameKey(d)) return null;
    const others = devices.filter((x) => x.id !== d.id && nameKey(x) === nameKey(d) && !(d.sync_id && x.sync_id === d.sync_id));
    return others.length ? h("small.also", `also named “${d.name.trim()}”: ${others.length} other browser${others.length === 1 ? "" : "s"}`) : null;
  };
  const separate = async (d) => {
    if (!(await confirmDialog("Separate this browser?", `${d.name || "This browser"} keeps its current name and counts as its own person again.`, "Separate", true))) return;
    try { await api("/api/admin/sync/separate", { method: "POST", body: { device_id: d.id } }); toast("Separated"); devices_(); } catch (e) { toast(e.message, { error: true }); }
  };
  // The pieces each browser shows, as a table row (wide screens) or a card (phones).
  const who = (d) => d.name || "this browser";
  const pick = (d) => ["trusted", "untrusted"].includes(d.status) ? h("input", { type: "checkbox", checked: picked.has(d.id), "aria-label": `Select ${d.name || "this browser"}`, onchange: (e) => {
    e.target.checked ? picked.add(d.id) : picked.delete(d.id);
    together.disabled = picked.size < 2;
  } }) : null;
  const chips = (d) => [d.id === me ? h("span.tag", "this browser") : null, d.is_admin ? h("span.tag", "admin") : null,
    d.can_upload && !d.is_admin ? h("span.tag", "uploader") : null,
    d.sync_id ? h("span.tag.sync", { title: d.sync_forced ? "Put together by the admin; they can leave" : "Together with the same letter (a code, or the admin)" }, `together ${letters.get(d.sync_id)}${d.sync_forced ? " · by admin" : ""}`) : null].filter(Boolean);
  // In the table: "4 (1 provisional) · 2 uploads". The count opens this browser's edits in the Edit log.
  const editsText = (d) => [h("a", { href: `#/admin/edits?device=${d.id}` }, `${d.edits}`),
    d.provisional ? ` (${d.provisional} provisional)` : null, d.reverted ? ` (${d.reverted} reverted)` : null, d.uploads ? ` · ${d.uploads} upload${d.uploads === 1 ? "" : "s"}` : null];
  // A card's grey line, "Chrome on Linux · trusted · 4 edits · seen 3 min ago": it wraps between the parts, each
  // kept whole with the dot after it, so no line starts with a dot.
  const cardMeta = (d) => {
    const parts = [shortUa(d.ua) || null, h("span.dev-status", d.status),
      [h("a", { href: `#/admin/edits?device=${d.id}` }, `${d.edits} edit${d.edits === 1 ? "" : "s"}`), d.provisional ? ` (${d.provisional} provisional)` : null, d.reverted ? ` (${d.reverted} reverted)` : null],
      d.uploads ? `${d.uploads} upload${d.uploads === 1 ? "" : "s"}` : null, d.last_seen ? `seen ${timeAgo(d.last_seen)}` : null].filter(Boolean);
    return h("div.dev-meta", parts.map((p, i) => i < parts.length - 1 ? [h("span.nowrap", p, " ·"), " "] : h("span.nowrap", p)));
  };
  const actions = (d) => [
    d.status !== "trusted" && d.status !== "blocked" ? [d.provisional ? "Trust & accept" : "Trust", () => act(d, "trust")] : null,
    d.status === "trusted" && !d.is_admin ? ["Untrust", () => act(d, "untrust")] : null,
    d.edits - d.reverted > 0 ? ["Revert all", () => act(d, "revert", `Revert all ${d.edits - d.reverted} edits by ${who(d)}? Photos they deleted come back.`), true] : null,
    d.id !== me && d.status !== "blocked" ? ["Block", () => act(d, "block", `Block ${who(d)}? It won't be able to see or edit anything, and any view-only links it made stop working.`), true] : null,
    d.status === "blocked" ? ["Unblock", () => act(d, "unblock")] : null,
    !d.is_admin ? [d.can_upload ? "Stop uploads" : "Allow uploads", () => act(d, d.can_upload ? "deny_upload" : "allow_upload")] : null,
    d.sync_id ? ["Separate", () => separate(d)] : null,
  ].filter(Boolean);
  const actionButton = ([label, run, danger]) => h(`button${danger ? ".danger" : ""}`, { type: "button", onclick: run }, label);
  // Up to two buttons in a row; more than two, the first stays and the rest go behind "⋯" (so a table row stays one line).
  const moreActions = (d) => {
    const all = actions(d);
    if (all.length <= 2) return h("div.dev-actions", all.map(actionButton));
    const list = h("div.dev-menu", { hidden: true }, all.slice(1).map(([label, run, danger]) => h(`button${danger ? ".danger" : ""}`, { type: "button", onclick: () => { showMenu(menu, false); run(); } }, label)));
    const menu = h("div.dev-more",
      h("button", { type: "button", "aria-expanded": "false", "aria-label": `More for ${d.name || "this browser"}`, title: "More", onclick: () => showMenu(menu, list.hidden) }, icon("dots")), list);
    return h("div.dev-actions", actionButton(all[0]), menu);
  };
  const table = () => h("table.devices.dev-table",
    h("thead", h("tr", h("th", h("span.sr-only", "Select")), ["Who", "Status", "Edits", "Last seen"].map((t) => h("th", t)), h("th", h("span.sr-only", "Actions")))),
    h("tbody", devices.map((d) => h(`tr.${d.status}`,
      h("td.pick", pick(d)),
      h("td.who", h("div.dev-head", h("strong", d.name || "(no name yet)"), chips(d)), h("small.muted", shortUa(d.ua)), sameNameHint(d)),
      h("td.status", d.status),
      h("td.num", editsText(d)),
      h("td.seen", timeAgo(d.last_seen)),
      h("td.act", moreActions(d))))));
  const cards = () => h("ul.dev-list", devices.map((d) => h(`li.dev-card.${d.status}`,
    h("label.dev-pick", pick(d)),
    h("div.dev-body",
      h("div.dev-head", h("strong", d.name || "(no name yet)"), chips(d)),
      cardMeta(d),
      sameNameHint(d),
      moreActions(d)))));
  const list = h("div.dev-host");
  const drawList = () => clear(list, wide() ? table() : cards());
  drawList();
  redrawDevices = () => list.isConnected && drawList();
  clear(body,
    h("p.muted", state.me.trust_mode === "manual"
      ? "Manual trust: new browsers' edits are provisional until you trust them."
      : "Every browser that signs in is trusted, so its edits count straight away. Untrust a browser to make its future edits provisional, or revert everything it did."),
    bar, list);
}
// The browsers list is a table beside the sidebar and cards on a phone; turning the phone redraws it (ticks are kept).
let redrawDevices = null;
wideQuery?.addEventListener?.("change", () => redrawDevices?.());
// A browser's "⋯" menu (on a phone card): one open at a time; it closes when you tap anywhere else, or press Escape.
function showMenu(menu, open) {
  if (open) document.querySelectorAll(".dev-more.open").forEach((m) => m !== menu && showMenu(m, false));
  menu.classList.toggle("open", open);
  menu.lastElementChild.hidden = !open;
  menu.firstElementChild.setAttribute("aria-expanded", String(open));
  if (open) menu.lastElementChild.querySelector("button")?.focus();
}
document.addEventListener("click", (e) => document.querySelectorAll(".dev-more.open").forEach((m) => { if (!m.contains(e.target)) showMenu(m, false); }));
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  document.querySelectorAll(".dev-more.open").forEach((m) => { showMenu(m, false); m.firstElementChild.focus(); });
});

/** The backlog of "Request access" asks: approve each at a level (never admin), or deny. Denied ones stay denied until removed.
 * The switch and its limits are in Site → General, under "Access requests". */
async function accessRequests(body) {
  const [{ requests, denied, levels }, s] = await Promise.all([api("/api/admin/access"), api("/api/admin/settings")]);
  window.dispatchEvent(new CustomEvent("admin-waiting", { detail: { access: requests.length } }));
  const again = () => accessRequests(body).catch((e) => clear(body, h("p.error", e.message)));
  const decide = async (r, payload, done) => {
    try { await api(`/api/admin/access/${r.id}`, { method: "POST", body: payload }); toast(done); again(); } catch (e) { toast(e.message, { error: true }); }
  };
  const who = (r) => r.name || "(no name given)";
  const card = (r, isDenied) => {
    const level = h("select", { "aria-label": "Access level" }, levels.map((l) => h("option", { value: l.level }, l.label)));
    return h("li.access-card",
      h("div.access-head", h("strong", who(r)), h("small.muted", timeAgo(r.created_at))),
      r.note ? h("p.access-note", `“${r.note}”`) : null,
      h("small.muted", shortUa(r.ua) || "Unknown browser"),
      h("div.access-actions",
        level,
        h("button.primary", { onclick: () => decide(r, { action: "approve", level: level.value }, `${who(r)} can now come in (${levels.find((l) => l.level === level.value).label.toLowerCase()})`) }, "Approve"),
        isDenied
          ? h("button.danger", { onclick: () => decide(r, { action: "remove" }, "Removed") }, "Remove")
          : h("button.danger", { onclick: () => decide(r, { action: "deny" }, "Denied. That browser can't ask again.") }, "Deny")));
  };
  clear(body,
    h("h2", `Waiting for you (${requests.length})`),
    requests.length ? h("ul.access-list", requests.map((r) => card(r, false))) : h("p.muted", "No one is waiting."),
    h("p.muted", "View only: look at the photos, change nothing. Family member: also tag and edit. Contributor: also upload. Admin access can't be given from here."),
    denied.length ? h("details.access-denied", h("summary", `Denied (${denied.length})`), h("ul.access-list", denied.map((r) => card(r, true)))) : null,
    h("p.muted", s.request_access === "on" ? "“Request access” is on: the sign-in page offers it. " : "“Request access” is off: the sign-in page only offers the password. ",
      h("a", { href: "#/admin/settings?open=access" }, "Change it in General")));
}

function shortUa(ua = "") {
  const os = /iPhone|iPad|Android|Mac OS X|Windows|Linux/.exec(ua)?.[0]?.replace("Mac OS X", "Mac") || "";
  const br = /Edg|Firefox|CriOS|Chrome|Safari/.exec(ua)?.[0]?.replace("Edg", "Edge").replace("CriOS", "Chrome") || "";
  return [br, os].filter(Boolean).join(" on ");
}

async function edits(body) {
  const params = new URLSearchParams(location.hash.split("?")[1] || "");
  const qs = params.get("device") ? `?device=${params.get("device")}` : "";
  const list = await api(`/api/admin/edits${qs}`);
  const val = (v, field) => {
    try { v = JSON.parse(v); } catch {}
    if (v === null || v === "") return "—";
    if (field === "people" && Array.isArray(v)) return v.map((id) => state.people.find((p) => p.id === id)?.name || `#${id}`).join(", ") || "—";
    if ((field === "rotation" || field === "rotation_old") && v?.o) return `orientation ${v.o}`;
    if (field === "file" && v?.sha) return `${v.w} × ${v.h} picture (${fmtBytes(v.bytes)})`;
    if (field === "xy" && v && "x" in v) return `marked at ${Math.round(v.x * 100)}%, ${Math.round(v.y * 100)}%`;
    if (field === "link") return v && typeof v === "object" ? [v.s, v.l, v.st && `from ${v.st}`, v.en && `to ${v.en}`].filter(Boolean).join(", ") || "linked" : "not linked";
    if (field === "ext_ref") return v ? `the imported tree's ${String(v).split(":").pop()}` : "—";
    if (field === "in_tree") return v === false ? "not in the tree" : "in the tree";
    if (field === "person" && v && "s" in v) return v.s === "rejected" ? "dismissed" : v.p ? state.people.find((p) => p.id === v.p)?.name || `#${v.p}` : "unnamed";
    return typeof v === "object" ? JSON.stringify(v).slice(0, 80) : String(v).slice(0, 80);
  };
  // "linked Arthur as parent of Clara: birth", "unlinked Clara & Dennis (partner)", "changed … : married → former".
  const relationText = (e) => {
    const who = e.rel_kind === "parent" ? `${e.rel_a} as parent of ${e.rel_b}` : `${e.rel_a} & ${e.rel_b} (${e.rel_kind})`;
    const on = (v) => { try { v = JSON.parse(v); } catch {} return v && typeof v === "object"; };
    if (!on(e.old_value)) return [` linked ${who}: `, h("span.new", val(e.new_value, e.field))];
    if (!on(e.new_value)) return [` unlinked ${who} (was `, h("span.old", val(e.old_value, e.field)), ")"];
    return [` changed ${who}: `, h("span.old", val(e.old_value, e.field)), " → ", h("span.new", val(e.new_value, e.field))];
  };
  // A suggested pair answered "Not related" (or the answer taken back): "said Ann & Bob aren't related".
  const dismissalText = (e) => (e.new_value === "true" ? [` said ${e.rel_a} & ${e.rel_b} aren't related (family suggestion)`] : [` took back “not related” for ${e.rel_a} & ${e.rel_b}`]);
  // Groups of friends and neighbours: "made the group “The Smiths” (neighbours)", "added Bob to “The Smiths”",
  // "tied “The Smiths” to Ann's household". Ending one never touches the people.
  const circleText = (e) => {
    const parse = (v) => { try { return JSON.parse(v); } catch { return null; } };
    const was = parse(e.old_value), now = parse(e.new_value);
    const g = `“${e.circle_name || e.circle_label || "a group"}”`;
    if (e.entity === "circle") {
      const say = (v) => [v.n, v.l].filter(Boolean).join(" · ");
      if (!was) return [` made the group `, h("span.new", say(now))];
      if (!now) return [` removed the group ${g} (the people stay as they are)`];
      return [` changed the group: `, h("span.old", say(was)), " → ", h("span.new", say(now))];
    }
    if (e.entity === "circle_member") {
      const who = e.circle_member || "someone";
      if (!was) return [` added ${who} to ${g}${now.r ? ` as ${now.r}` : ""}`];
      if (!now) return [` took ${who} out of ${g}`];
      return [` changed ${who}'s part in ${g}: `, h("span.old", was.r || "—"), " → ", h("span.new", now.r || "—")];
    }
    const to = `${e.circle_person || "someone"}${(now || was)?.h ? "'s household" : ""}`, from = e.circle_member ? ` (${e.circle_member})` : "";
    if (!was) return [` tied ${g}${from} to ${to}`];
    if (!now) return [` untied ${g}${from} from ${to}`];
    return [` changed how ${g}${from} is tied to ${e.circle_person || "someone"}: `, h("span.new", now.h ? "their household" : "just them")];
  };
  // One save of the family editor ("fam-…" batch) is a group: a heading over its edits, undone together.
  const savedTogether = (e) => /^fam-/.test(e.batch || "");
  const saveHead = (e, i) => {
    if (!savedTogether(e) || list[i - 1]?.batch === e.batch) return null;
    const all = list.filter((x) => x.batch === e.batch), live = all.filter((x) => x.status !== "reverted").length;
    return h("li.save-head", h("div", h("strong", e.author_name || e.device_name || "Someone"), ` saved ${all.length} family change${all.length === 1 ? "" : "s"} together`),
      live ? h("button", { onclick: async () => {
        try { await untilDone("/api/admin/family/import/undo", { batch: e.batch }); toast("Undone"); edits(body); } catch (err) { toast(err.message, { error: true }); }
      } }, live === all.length ? "Undo this save" : `Undo the other ${live}`) : null);
  };
  clear(body,
    qs ? h("p", "Showing one browser's edits. ", h("a", { href: "#/admin/edits" }, "Show everyone")) : null,
    list.length ? h("ul.edit-log", list.flatMap((e, i) => [saveHead(e, i), h(`li.${e.status}${savedTogether(e) ? ".in-save" : ""}`,
      e.thumb_key ? h("a", { href: `#/?photo=${e.photo_id}` }, h("img", { src: `/img/${e.thumb_key}`, alt: "", loading: "lazy" })) : h("span.ph", "👤"),
      h("div",
        h("strong", e.author_name || e.device_name || "Someone"), ...(e.entity === "relation" ? relationText(e) : /^circle/.test(e.entity) ? circleText(e) : e.entity === "dismissal" ? dismissalText(e) : e.entity === "person" && e.field === "create" ? [` added “${val(e.new_value, e.field)}” as a person`] : [e.entity === "point" ? ` changed where ${e.person_name || "someone"} is: ` : ` changed ${e.entity === "person" ? `person “${e.person_name}” ` : e.entity === "face" ? "a face" : ""}${e.entity === "face" ? "" : e.field}: `,
        h("span.old", val(e.old_value, e.field)), " → ", h("span.new", val(e.new_value, e.field))]),
        h("br"), h("small", `${timeAgo(e.created_at)} · ${e.status}`)),
      e.status !== "reverted" ? h("button", {
        onclick: async () => { try { await api(`/api/admin/edits/${e.id}/revert`, { method: "POST" }); toast("Reverted"); edits(body); } catch (err) { toast(err.message, { error: true }); } },
      }, "Revert") : null)])) : h("p.muted", "No edits yet."));
}

async function sharing(body) {
  const [s, links] = await Promise.all([api("/api/admin/settings"), api("/api/admin/shares")]);
  const explain = (v) => v === "public"
    ? `Anyone who visits ${location.host} can look at and download the photos without a password. Changing anything still needs the family password.`
    : "Visitors need the family password, or a view-only link someone made for them.";
  const hint = h("span", explain(s.view_mode));
  const save = async (v) => {
    if (v === "public" && !(await confirmDialog("Make the photos public?", `Anyone who finds ${location.host} will be able to see and download every photo (but not change anything). Search engines are asked not to list it.`, "Make public", true))) return false;
    if (!(await saveSetting("view_mode", v, v === "public" ? "The photos are now public (takes up to a minute everywhere)" : "The photos are private again (takes up to a minute everywhere)"))) return false;
    state.me.view_mode = v;
    hint.textContent = explain(v);
  };
  const active = links.filter((l) => !l.revoked_at);
  setNavStatus("sharing", `${active.length} link${active.length === 1 ? "" : "s"}`);
  const again = () => sharing(body).catch((e) => clear(body, h("p.error", e.message)));
  const revoke = async (l) => {
    if (!(await confirmDialog("Turn off this link?", `Made by ${l.author_name || l.device_name || "someone"}${l.label ? ` for “${l.label}”` : ""}. Anyone using it loses access within a minute.`, "Turn off", true))) return;
    try { await api(`/api/shares/${l.id}/revoke`, { method: "POST" }); toast("Link turned off"); again(); } catch (e) { toast(e.message, { error: true }); }
  };
  clear(body,
    rowsCard(null, settingRow({ name: "Who can view the photos", hint,
      control: ({ nameId }) => segmented({ labelledBy: nameId, value: s.view_mode === "public" ? "public" : "link", onChange: save,
        options: [["link", "Family password or a link", "Password or link"], ["public", "Anyone with the address", "Anyone"]] }) })),
    rowsCard(`View-only links (${active.length} active)`,
      settingRow({ name: "Who makes them", hint: "Anyone signed in, from their menu or from a photo. A link shows the photos without the password and can't change anything.",
        more: "Blocking a browser on Browsers & devices turns off its links too." }),
      h("div.set-extra", links.length ? h("div.table-wrap", h("table.devices",
        h("thead", h("tr", ["Made by", "For", "Made", "Opened", ""].map((t) => h("th", t)))),
        h("tbody", links.map((l) => h(`tr${l.revoked_at ? ".blocked" : ""}`,
          h("td", h("strong", l.author_name || l.device_name || "(no name)")),
          h("td", l.label || h("span.muted", "—")),
          h("td", timeAgo(l.created_at)),
          h("td", l.uses ? `${l.uses}×, last ${timeAgo(l.last_used)}` : h("span.muted", "never")),
          h("td", l.revoked_at ? h("small.muted", `off ${timeAgo(l.revoked_at)}${l.revoked_by ? ` (${l.revoked_by})` : ""}`)
            : h("button.danger", { onclick: () => revoke(l) }, "Turn off")))))))
        : h("p.muted", "Nobody has made a link yet."))));
}

// Pairs of photos that look alike (lib/phash.js): keep both, or delete one (an ordinary delete: it goes to the trash).
async function duplicates(body, onData) {
  const r = await api("/api/dupes");
  onData?.(r);
  const again = () => duplicates(body, onData).catch((e) => clear(body, h("p.error", e.message)));
  let off = null;
  const watch = () => { off?.(); off = onCheckProgress((s) => { if (!s.running) { off(); again(); } }); };
  if (isChecking()) watch();
  const size = h("span");
  const showSize = () => (size.textContent = `about ${Math.max(1, Math.round((r.unchecked * BACKFILL_SOURCES[backfillSource()].kb) / 1000))} MB`);
  const source = h("select", { disabled: isChecking(), onchange: () => { setBackfillSource(source.value); showSize(); } },
    Object.entries(BACKFILL_SOURCES).map(([v, s]) => h("option", { value: v, selected: v === backfillSource() }, `${s.label}, about ${s.kb} KB each`)));
  showSize();
  const check = r.unchecked ? h("section.card",
    h("h2", "Check older photos"),
    h("p.muted", `${r.unchecked} photo${r.unchecked === 1 ? " hasn't" : "s haven't"} been checked for look-alikes yet (new uploads are checked as they go up). ` +
      "This runs in this browser: it downloads a copy of each photo and compares it with every other photo. Keep the tab open; you can stop and carry on later."),
    h("label.field", h("span.lbl", "Check from"), source),
    h("div.row-buttons",
      h("button.primary", { type: "button", disabled: isChecking(), onclick: (e) => { e.target.disabled = true; source.disabled = true; watch(); checkAll({ from: source.value }); } },
        isChecking() ? "Checking…" : `Check ${r.unchecked} photo${r.unchecked === 1 ? "" : "s"}`),
      h("small.muted", size)))
    : null;
  const photoBox = (p, other, pair) => {
    const bigger = p.width * p.height > other.width * other.height ? "larger" : p.width * p.height < other.width * other.height ? null : p.bytes > other.bytes ? "larger file" : null;
    const facts = [p.date_text, p.place].filter(Boolean).join(" · ");
    const box = h("div.dupe-photo",
      h("a", { href: `#/?photo=${p.id}`, target: "_blank", title: "Open in a new tab" }, h("img", { src: imgUrl(p.thumb_key), alt: "", loading: "lazy" })),
      h("div.dupe-facts",
        h("strong", `#${p.id}`), bigger ? h("span.tag", bigger) : null, p.flagged ? h("span.tag", `flagged by ${p.flagged}`) : null,
        h("br"), h("small", `${p.width} × ${p.height} · ${fmtBytes(p.bytes)} · added ${timeAgo(p.uploaded_at.replace(" ", "T") + "Z")}`),
        p.original_filename ? [h("br"), h("small.muted", p.original_filename)] : null,
        facts ? [h("br"), h("small", facts)] : null,
        p.people || p.tags || p.caption ? [h("br"), h("small.muted", [p.people && `${p.people} ${p.people === 1 ? "person" : "people"}`, p.tags && `${p.tags} tag${p.tags === 1 ? "" : "s"}`, p.caption && "caption"].filter(Boolean).join(", "))] : null),
      h("button.danger", { type: "button", onclick: () => deleteOne(p, other, pair) }, "Delete this one"));
    return box;
  };
  // The one kept gets what only the deleted one knew (date, place, caption where it has none; people and tags added).
  const deleteOne = async (p, other, pair) => {
    try {
      const r = await api(`/api/photos/${other.id}/take-over`, { method: "POST", body: { from: p.id, prefer: "keep" } });
      // An untrusted browser's delete is only a flag for the admin to decide on.
      const gone = state.me.is_admin || state.me.status === "trusted" ? "moved to the trash" : `flagged for deletion (${state.site.admin} decides)`;
      const undo = () => state.me.is_admin ? api(`/api/admin/photos/${p.id}/restore`, { method: "POST" }) : api(`/api/photos/${p.id}/edit`, { method: "POST", body: { deleted: { value: false } } });
      clear(pair, h("p", `#${p.id} ${gone}${r.edits ? `; its details were copied to #${other.id}` : ""}. `,
        h("button.link", { type: "button", onclick: async () => { try { await undo(); toast("Restored"); again(); } catch (e) { toast(e.message, { error: true }); } } }, "Undo")));
    } catch (e) { toast(e.message, { error: true }); }
  };
  const keep = async (x, pair) => {
    try {
      await api("/api/dupes/keep", { method: "POST", body: { a: x.a.id, b: x.b.id } });
      clear(pair, h("p.muted", `Kept both #${x.a.id} and #${x.b.id}.`));
    } catch (e) { toast(e.message, { error: true }); }
  };
  clear(body,
    h("p.muted", "Pairs of photos that may be the same picture: the same shot edited, cropped, re-exported or scanned twice, or uploaded anyway with a file name that was already here. " +
      "Closest look-alikes come first; the last of those are often just two shots of the same scene, and pairs that only share a file name come after them. " +
      "Delete the one you don't want (it goes to the trash, so it can be restored), or keep both if they're different photos. " +
      "Whatever only the deleted one had (date, place, caption, people, tags) is copied to the one you keep."),
    check,
    r.pairs.length
      ? h("div.dupe-list", r.pairs.map((x) => {
          const pair = h("section.card.dupe-pair");
          clear(pair,
            h("p.dupe-head", h("strong", (x.source === "name" ? reasons({ name: true, dist: x.dist }) : closeness(x.dist)).replace(/^./, (c) => c.toUpperCase())),
              h("small.muted", ` · ${x.source !== "scan" ? `#${x.b.id} was uploaded anyway after a warning` : "found by the duplicate check"} · ${timeAgo(x.created_at.replace(" ", "T") + "Z")}`)),
            h("div.dupe-photos", photoBox(x.a, x.b, pair), photoBox(x.b, x.a, pair)),
            h("div.row-buttons", h("button", { type: "button", onclick: () => keep(x, pair) }, "Keep both")));
          return pair;
        }))
      : h("p.muted", r.unchecked ? "No possible duplicates among the photos checked so far." : "No possible duplicates."),
    r.open > r.pairs.length ? h("p.muted", `Showing the closest ${r.pairs.length} of ${r.open}.`) : null,
    r.kept ? h("p.muted", `${r.kept} pair${r.kept === 1 ? "" : "s"} marked “keep both”.`) : null);
}

async function trash(body, onData) {
  const { photos } = await api("/api/photos?trash=1&sort=added");
  onData?.(photos);
  fetchWaiting();
  clear(body,
    h("p.muted", "Photos people deleted (hidden) or flagged (still visible). Restore them, or delete them permanently."),
    photos.length ? h("div.trash", photos.map((r) => {
      const [id, hash, , , , , , flags] = r;
      return h("div.trash-item",
        h("a", { href: `#/?photo=${id}&trash=1` }, h("img", { src: thumbUrl(hash), alt: "", loading: "lazy" })),
        h("small", flags & 4 ? "In trash" : "Flagged"),
        h("div",
          h("button", { onclick: async () => { await api(`/api/admin/photos/${id}/restore`, { method: "POST" }); toast("Restored"); trash(body, onData); } }, flags & 4 ? "Restore" : "Keep"),
          flags & 4 ? h("button.danger", {
            onclick: async () => {
              if (!(await confirmDialog("Delete permanently?", "The photo and its files are erased from storage. This can't be undone.", "Delete forever", true))) return;
              try { await api(`/api/admin/photos/${id}/purge`, { method: "POST", body: { confirm: true } }); toast("Deleted permanently"); trash(body, onData); }
              catch (e) { toast(e.message, { error: true }); }
            },
          }, "Delete forever") : h("button.danger", {
            onclick: async () => { await api(`/api/photos/${id}/edit`, { method: "POST", body: { deleted: { value: true } } }); toast("Moved to trash"); trash(body, onData); },
          }, "Move to trash")));
    })) : h("p.muted", "The trash is empty."));
}

// ---------- Site → General ----------
async function settings(body, row) {
  const [s, { limits }] = await Promise.all([api("/api/admin/settings"), api("/api/admin/access")]);
  const choice = (key, options, after) => ({ nameId }) => segmented({ labelledBy: nameId, value: s[key], options, onChange: async (v) => {
    if (!(await saveSetting(key, v))) return false;
    s[key] = v;
    after?.(v);
  } });
  const onOff = (key, done, after) => ({ nameId, hintId }) => toggleSwitch({ labelledBy: nameId, describedBy: hintId, checked: s[key] === "on", onChange: async (on) => {
    if (!(await saveSetting(key, on ? "on" : "off", done))) return false;
    s[key] = on ? "on" : "off";
    after?.();
  } });
  // Limits: the site's default comes from its settings file; saving here overrides it, and a blank box goes back to the default.
  // Each box has its own visible name above it; the range and "empty = default" are its description.
  const limitBox = (name, key, label) => {
    const L = limits[name];
    const id = `limit-${name}`, hintId = `${id}-hint`;
    const input = h("input", { id, type: "number", inputmode: "numeric", min: L.min, max: L.max, value: L.value, placeholder: "Default", "aria-describedby": hintId });
    input.addEventListener("change", async () => {
      if (await saveSetting(key, input.value.trim())) { L.value = input.value.trim() === "" ? L.value : Number(input.value); explainAccess(); }
    });
    return h("div.limit-field", h("label", { for: id }, label), input, h("small", { id: hintId }, `${L.min} to ${L.max}`));
  };
  const accessMore = h("p");
  const explainAccess = () => (accessMore.textContent = s.request_access === "on"
    ? `On: someone without the password can ask to be let in. They give a name and a short note, nothing else, and wait for you under People → Access requests. At most ${limits.waiting.value} requests wait at once, and one address can ask ${limits.per_hour.value} time${limits.per_hour.value === 1 ? "" : "s"} an hour.`
    : "Off: the sign-in page only offers the password. Turn it on to let people ask for access; their requests wait under People → Access requests.");
  explainAccess();
  clear(body,
    rowsCard(null,
      settingRow({ name: "Warm-up mode", hint: "The family password gives nearly everything, for a site's first days. Admin always needs the admin password.",
        more: [h("p", "On: every browser signed in with the family password can upload, rotate photos, find faces and merge people, and has no limit on how many edits it makes. To take that away from one browser, Untrust or Block it on Browsers & devices. Turn this off once everyone is rolling; browsers you've allowed keep uploading."),
          h("p", "Off: those things follow the settings below and each browser's permissions on Browsers & devices.")],
        control: onOff("warmup") }),
      settingRow({ name: "New browsers", hint: "Whether a new browser's edits count straight away.",
        more: "Need my OK: a new browser's edits are provisional (they show, marked as waiting) until you trust it on Browsers & devices.",
        control: choice("trust_mode", [["auto", "Trusted straight away", "Trusted"], ["manual", "Need my OK"]], (v) => { state.me.trust_mode = v; }) }),
      settingRow({ name: "Who can upload", hint: "Admins always can. Uploaders can also rotate photos and find faces.",
        more: "Browsers I allow: those you turn on with Allow uploads on Browsers & devices. Everyone signed in: every browser that signs in with the family password.",
        control: choice("upload_mode", [["allowed", "Browsers I allow"], ["everyone", "Everyone signed in", "Everyone"]]) }),
      settingRow({ name: "Camera date and place", hint: "Ignore them for scanned prints: they describe the scan, not the photo.",
        more: "Use them, for photos taken on a camera or phone: each new upload gets the date it was taken and its GPS position, plus the city, state and country if Lightroom looked them up. They show up as normal, editable info (and in the photo's history). The stored file still has all camera metadata removed.",
        control: choice("upload_exif", [["use", "Use them"], ["ignore", "Ignore (scans)", "Ignore"]], (v) => { state.me.upload_exif = v; }) })),
    h("div", { "data-row": "access" }, rowsCard("Access requests",
      settingRow({ name: "“Request access” on the sign-in page", hint: "Lets people ask for access. Requests wait under People → Access requests.",
        more: accessMore, control: onOff("request_access", "Saved (takes up to a minute everywhere)", explainAccess) }),
      settingRow({ name: "Limits", hint: "How many requests can come in. Leave a box empty for the site's default.",
        more: `Per address per hour: how many times one internet address can ask in an hour (${limits.per_hour.min} to ${limits.per_hour.max}). Waiting at once: how many requests can wait for you before new ones are turned away (${limits.waiting.min} to ${limits.waiting.max}).`,
        control: [limitBox("per_hour", "access_limit", "Per address per hour"), limitBox("waiting", "access_max_waiting", "Waiting at once")] }))));
  if (row) body.querySelector(`[data-row="${row}"]`)?.scrollIntoView({ block: "start" });
}

// ---------- Photos → Library tools ----------
// One row per tool: what it does in a line, how much there is to do (coloured by role), and its button. Duplicates, Trash
// and Phone-size copies open a view of their own (#/admin/tools/<tool>) with the long lists and explanations.
async function tools(body, row) {
  const go = (tool, label, enabled = true) => enabled ? h("a.button", { href: `#/admin/tools/${tool}` }, label) : h("button", { type: "button", disabled: true }, label);
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const [dupes, trash, copies, faces] = await Promise.allSettled([api("/api/dupes"), api("/api/photos?trash=1&sort=added"), api("/api/mid/todo?after=1e15"), recheckCount()]);
  const failed = (r) => r.status === "rejected" ? ["Couldn't check", "neutral"] : null;

  const d = dupes.value;
  if (d) setNavStatus("tools", d.open ? `${d.open} to check` : "");
  const dupesRow = statusRow({ key: "dupes", name: "Duplicates", hint: "Photos that look alike: keep both, or delete one.",
    status: failed(dupes) || (d.open ? [`${d.open} to check`, "attention"] : d.unchecked ? [`${d.unchecked} not checked yet`, "neutral"] : ["None", "neutral"]),
    actions: [go("dupes", d?.open ? "Review" : "Open", !!(d?.open || d?.unchecked))] });

  const photos = trash.value?.photos || [];
  const flagged = photos.filter((p) => !(p[7] & 4)).length, binned = photos.length - flagged;
  const trashRow = statusRow({ key: "trash", name: "Trash", hint: "Deleted or flagged photos: restore, or delete for good.",
    status: failed(trash) || (flagged ? [`${flagged} flagged`, "attention"] : binned ? [plural(binned, "photo"), "neutral"] : ["Empty", "neutral"]),
    actions: [go("trash", "Open", photos.length > 0)] });

  const t = copies.value;
  const have = t ? t.total - t.missing - t.outdated : 0;
  const copiesRow = statusRow({ key: "copies", name: "Phone-size copies",
    hint: t ? [`${t.spec.edge} px at quality ${t.spec.quality}. `, h("a", { href: "#/admin/tools/copies" }, "Try other settings")] : "The smaller copy the viewer shows first.",
    status: failed(copies) || (t.missing || t.outdated ? [`${have} of ${t.total} done`, "attention"] : [`${t.total} of ${t.total} done`, "success"]),
    actions: t && (t.missing || t.outdated) ? [go("copies", "Make copies")] : [] });

  // Re-check faces runs here (its progress is on the pill at the bottom); the button follows it.
  let n = faces.value || 0;
  const start = h("button", { type: "button", onclick: async () => { await recheckAll(); redraw(); } });
  const facesStatus = h("span");
  const facesRow = statusRow({ key: "faces", name: "Re-check faces in turned photos", hint: "Runs in this browser; the face finder loads once (about 13 MB).",
    more: [h("p", "These photos were turned after their faces were found, which can miss faces and weaken matching. Re-checking adds missed faces and refreshes how each face is matched. Names and dismissed faces stay as they are."),
      h("p", "It runs a few photos at a time, and only while this page is open; the first photo takes about a minute. Stop any time with Stop on the pill at the bottom, and start again later: it carries on with the photos still flagged.")],
    status: facesStatus, actions: [start] });
  const redraw = async (sc = null) => {
    if (!sc) { try { n = await recheckCount(); } catch {} }
    const running = sc ? sc.running : isScanning();
    start.disabled = running || !n;
    start.textContent = running ? "Re-checking…" : "Start";
    clear(facesStatus, statusChipFor(running && sc ? [`${sc.done} of ${sc.total} done`, "neutral"] : n ? [`${n} to re-check`, "attention"] : ["Nothing to re-check", "neutral"]));
  };
  const off = onScanProgress((sc) => { if (!start.isConnected) return off(); redraw(sc); }); // the page was left: stop listening
  if (faces.status === "rejected") clear(facesStatus, statusChipFor(["Couldn't check", "neutral"]));
  else redraw({ running: isScanning(), done: 0, total: n });

  const exportRow = statusRow({ key: "export", name: "Export all metadata", hint: "Every photo's details, not the image files.",
    more: "For a full archive with the files, run the archive script on the Mac (see README).",
    actions: [h("button", { type: "button", onclick: () => downloadAllMetadata("json") }, icon("download"), "JSON"), h("button", { type: "button", onclick: () => downloadAllMetadata("csv") }, icon("download"), "CSV")] });

  const rebuildStatus = h("span");
  const rebuild = h("button", { type: "button", onclick: async () => {
    let after = 0, done = 0;
    rebuild.disabled = true;
    try {
      while (after !== null) {
        const r = await api("/api/admin/reindex", { method: "POST", body: { after } });
        done += r.done; after = r.next;
        clear(rebuildStatus, statusChipFor([`Rebuilt ${done}…`, "neutral"]));
      }
      clear(rebuildStatus, statusChipFor([`Rebuilt ${done} entries`, "success"]));
    } catch (e) { toast(e.message, { error: true }); }
    rebuild.disabled = false;
  } }, "Rebuild");
  const searchRow = statusRow({ key: "search", name: "Search index", hint: "Only needed after restoring the database from a backup.", status: rebuildStatus, actions: [rebuild] });

  clear(body, rowsCard(null, dupesRow, trashRow, copiesRow, facesRow, exportRow, searchRow));
  if (row) body.querySelector(`[data-row="${row}"]`)?.scrollIntoView({ block: "start" });
}
const statusChipFor = ([text, role]) => statusChip(text, role);

/** A Library tool's own view: Duplicates, Trash, or Phone-size copies with its comparison. */
async function toolView(body, tool) {
  if (tool === "dupes") return duplicates(body);
  if (tool === "trash") return trash(body);
  clear(body, await phoneCopiesCard());
}
