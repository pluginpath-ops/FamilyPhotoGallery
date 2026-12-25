// Admin's pages, drawn in More's frame (hub.js; which pages a browser has: lib/more-tabs.js): browsers & devices, access requests,
// the edit log, Trash, Library tools (the search index), family tree import & export, and the site's settings (General,
// Sharing, Alerts & email, Appearance). What anyone who can upload may do (duplicates, copy requests, phone-size copies,
// face re-check, export) is on the Manage page instead (manage-page.js). Addresses: lib/admin-tabs.js.
import { api, state, thumbUrl, untilDone, loadPeople } from "./api.js";
import { h, clear, toast, attempt, confirmDialog, dialog, timeAgo, fmtBytes, icon, combobox, personOption } from "./ui.js";
import { renderFilesPage, trashFiles } from "./files.js";
import { pickName } from "./devices-page.js";
import { renderFamilyAdmin } from "./family-import.js";
import { renderAlertsAdmin, linkRequests, requestFacts, requestFactsNote } from "./alerts-admin.js";
import { renderAppearance } from "./appearance.js";
import { adminRoute } from "./lib/admin-tabs.js";
import { shortUa } from "./lib/useragent.js";
import { turnOffText } from "./share.js";
import { drawHub, setNavStatus, fetchWaiting, wide, wideQuery } from "./hub.js";
import { rowsCard, settingRow, segmented, toggleSwitch, statusRow, statusChip } from "./lib/rows.js";

export async function renderAdminPage(root, name = "") {
  const r = adminRoute(name, new URLSearchParams(location.hash.split("?")[1] || "").get("open"));
  if (r.redirect) { location.replace(r.redirect); return; }
  if (!state.me.is_admin) return clear(root, h("div.page", h("h1", "Admin"), h("p.muted", "This browser isn't an admin."), h("a", { href: "#/more/admin" }, "Make it one")));
  const { body, page } = drawHub(root, { active: r.page });
  try {
    if (page === "devices") await devicesPage(body);
    else if (page === "access") await accessRequests(body);
    else if (page === "edits") await edits(body);
    else if (page === "trash") await trash(body);
    else if (page === "files") await renderFilesPage(body);
    else if (page === "family") await renderFamilyAdmin(body);
    else if (page === "tools") await tools(body, r.row);
    else if (page === "settings") await settings(body, r.row);
    else if (page === "sharing") await sharing(body);
    else if (page === "alerts") await renderAlertsAdmin(body, (on) => setNavStatus("alerts", on ? "On" : "Off"));
    else if (page === "appearance") await renderAppearance(body);
  } catch (e) { clear(body, h("p.error", e.message)); }
}

/** Save one site setting; says so, or why not. Resolves false when it didn't save (a switch or choice then flips back). */
async function saveSetting(key, value, done = "Saved") {
  try { await api("/api/admin/settings", { method: "POST", body: { [key]: value } }); toast(done); return true; } catch (e) { toast(e.message, { error: true }); return false; }
}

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
/** Person picker for proactively linking a browser to someone in the family list when trusting, approving or managing it. */
function personSelect(currentId = null, prefillName = "", emptyLabel = "Don't link to a person") {
  const sorted = [...(state.people || [])].sort((a, b) => a.name.localeCompare(b.name));
  let selected = currentId ? Number(currentId) : null;
  if (!selected && prefillName) {
    const k = prefillName.trim().toLowerCase();
    const match = sorted.find((p) => p.name.trim().toLowerCase() === k);
    if (match) selected = match.id;
  }
  return combobox({
    options: sorted.map(personOption),
    value: selected ? String(selected) : "",
    emptyLabel,
    ariaLabel: "Link to person in family list",
  });
}

async function devicesPage(body) {
  const [{ devices: all, me }] = await Promise.all([api("/api/admin/devices"), loadPeople().catch(() => {})]);
  // Idle browsers (no name, no edits, seen over a day ago; see IDLE_SQL in src/admin.js) are hidden unless asked for.
  const idleCount = all.filter((d) => d.idle).length;
  const dupeCount = all.filter((d) => d.script_dupe).length;
  const devices = showIdle ? all : all.filter((d) => !d.idle);
  const act = async (d, action, confirmText, extra = {}) => {
    if (confirmText && !(await confirmDialog("Are you sure?", confirmText, "Yes", true))) return;
    try {
      let r = null;
      if (action === "revert" || action === "trust" || action === "accept") r = await untilDone(`/api/admin/devices/${d.id}`, { action, ...extra }, (r) => r.remaining && toast(`Working… ${r.remaining} left`));
      else await api(`/api/admin/devices/${d.id}`, { method: "POST", body: { action, ...extra } });
      // Better copies this browser uploaded that couldn't be taken back (each was replaced again since): say which.
      if (r?.stuck?.length) toast(`Done, except the better ${r.stuck.length === 1 ? "copy" : "copies"} on ${r.stuck.map((id) => `#${id}`).join(", ")} (replaced again since, so they stay as they are)`, { error: true, ms: 10000 });
      else toast("Done");
      devices_();
      fetchWaiting(); // the badge follows (deciding ends a "Not now")
    } catch (e) { toast(e.message, { error: true }); }
  };
  const pointsDialog = async (d) => {
    const mutedIn = h("input", { type: "checkbox", checked: !!d.points_muted });
    const exclIn = h("input", { type: "checkbox", checked: !!d.exclude_uploads });
    const baseIn = h("input", { type: "number", min: 0, max: 1000000, step: 1, inputmode: "numeric", value: String(d.points_base || 0), "aria-label": "Starting points after reset" });
    let resetAction = null;
    const resetNote = h("p.muted", d.points_reset_at ? `Currently reset since ${d.points_reset_at} (starting at ${d.points_base || 0} pts).` : "Ignores earlier activity for points only. Photos, edits and history are never touched.");
    const resetBtn = h("button", { type: "button", onclick: () => { resetAction = "reset"; resetNote.textContent = `Will reset from now, starting at ${baseIn.value || 0} pts (press Save to apply).`; } }, "Reset score from now");
    const clearBtn = d.points_reset_at
      ? h("button.link", { type: "button", onclick: () => { resetAction = "clear"; resetNote.textContent = "Will clear the reset and restore full history (press Save to apply)."; } }, "Clear reset")
      : null;
    const content = h("div.points-dlg",
      h("label.tree-check", mutedIn, " Mute points ", h("small.muted", "(hide from leaderboard, dot and popups)")),
      h("label.tree-check", exclIn, " Exclude upload age bonuses ", h("small.muted", "(still earns points for faces, details, stories and vouches)")),
      h("label.field", h("span.lbl", "Start fresh from now at (pts)"), baseIn),
      h("div.points-dlg-row", resetBtn, clearBtn),
      resetNote);
    const r = await dialog(`Points for ${who(d)}`, content, [{ label: "Cancel", value: false }, { label: "Save", value: true, primary: true }]);
    if (!r) return;
    const payload = { points_muted: mutedIn.checked, exclude_uploads: exclIn.checked };
    if (resetAction === "reset") payload.reset = { base_points: baseIn.value.trim() === "" ? 0 : Number(baseIn.value) };
    else if (resetAction === "clear") payload.clear_reset = true;
    try {
      await api(`/api/admin/devices/${d.id}/points`, { method: "POST", body: payload });
      toast("Points settings saved");
      devices_();
    } catch (e) { toast(e.message, { error: true }); }
  };
  const trustDevice = async (d) => {
    const sel = personSelect(d.me_person_id, d.name);
    const label = d.provisional ? "Trust & accept" : "Trust";
    const ok = await dialog(`${label} ${who(d)}?`, h("div",
      h("p", d.provisional ? `Accept ${d.provisional} waiting edit${d.provisional === 1 ? "" : "s"} and trust this browser so future edits count straight away.` : "Trust this browser so its edits count straight away and it can see the family tree and life dates."),
      h("label.field", h("span.lbl", "Link to person in family list (optional)"), sel, h("small.muted", "Sets “This is me” for this browser now, so they don't have to ask later."))),
      [{ label: "Cancel", value: false }, { label, value: true, primary: true }]);
    if (!ok) return;
    await act(d, "trust", null, sel.value ? { person_id: Number(sel.value) } : {});
  };
  const blockDevice = async (d) => {
    const others = d.sync_id ? all.filter((x) => x.sync_id === d.sync_id && x.id !== d.id && x.id !== me && x.status !== "blocked") : [];
    const too = h("input", { type: "checkbox", checked: true });
    const toPassword = h("a", { href: "#/admin/settings", onclick: () => toPassword.closest("dialog").close("") }, "change the family password");
    const ok = await dialog(`Block ${who(d)}?`, h("div.points-dlg",
      h("p", "It won't be able to see or edit anything, and view-only links it made stop working."),
      others.length ? h("label.tree-check", too, ` Also block their ${others.length === 1 ? "other browser" : `${others.length} other browsers`} `, h("small.muted", `(${others.map((x) => shortUa(x.ua) || "unknown browser").join(", ")})`)) : null,
      h("p.muted", "Someone who knows the family password can still sign in on another browser, or after clearing this one's cookies. To stop that, ", toPassword, ".")),
      [{ label: "Cancel", value: false }, { label: "Block", value: true, danger: true }]);
    if (ok) await act(d, "block", null, others.length && too.checked ? { together: true } : {});
  };
  const linkPersonDialog = async (d) => {
    const sel = personSelect(d.me_person_id, d.name, "Not linked");
    const ok = await dialog(`Link ${who(d)} to a person`, h("div",
      h("p.muted", "Sets who this browser (and any synced browsers) is in the family list."),
      h("label.field", h("span.lbl", "Person"), sel)),
      [{ label: "Cancel", value: false }, { label: "Save", value: true, primary: true }]);
    if (!ok) return;
    await act(d, "link_person", null, { person_id: sel.value ? Number(sel.value) : null });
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
    d.me_person_name ? h("span.tag", { title: "Linked to this person in the family list (“This is me”)" }, `as ${d.me_person_name}`) : null,
    d.approved && !d.is_admin ? h("span.tag", { title: "Stays signed in when the family password changes" }, "approved") : null,
    d.uploads_stopped ? h("span.tag", { title: "The admin stopped uploads from this browser" }, "uploads stopped") : d.can_upload && !d.is_admin ? h("span.tag", "uploader") : null,
    d.snoozed_until ? h("span.tag", { title: "Not counted in the badge until then, or until it makes more edits" }, `snoozed until ${new Date(d.snoozed_until.replace(" ", "T") + "Z").toLocaleDateString(undefined, { month: "short", day: "numeric" })}`) : null,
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
    d.status !== "trusted" && d.status !== "blocked" ? [d.provisional ? "Trust & accept" : "Trust", () => trustDevice(d)] : null,
    d.status === "untrusted" && d.provisional ? [`Accept ${d.provisional} edit${d.provisional === 1 ? "" : "s"}`, () => act(d, "accept")] : null,
    d.status === "trusted" && !d.is_admin ? ["Untrust", () => act(d, "untrust")] : null,
    ["trusted", "untrusted"].includes(d.status) && !d.is_admin ? (d.approved ? ["Take back approval", () => act(d, "unapprove")] : ["Approve", () => act(d, "approve")]) : null,
    ["trusted", "untrusted"].includes(d.status) ? [d.me_person_id ? "Change linked person…" : "Link person…", () => linkPersonDialog(d)] : null,
    d.edits - d.reverted > 0 ? ["Revert all", () => act(d, "revert", `Revert all ${d.edits - d.reverted} edits by ${who(d)}? Photos they deleted come back.`), true] : null,
    d.id !== me && d.status !== "blocked" ? ["Block…", () => blockDevice(d), true] : null,
    d.status === "blocked" ? ["Unblock", () => act(d, "unblock")] : null,
    !d.is_admin ? [d.can_upload ? "Stop uploads" : "Allow uploads", () => act(d, d.can_upload ? "deny_upload" : "allow_upload")] : null,
    ["Points…", () => pointsDialog(d)],
    d.sync_id ? ["Separate", () => separate(d)] : null,
    d.waiting && !d.snoozed_until ? ["Not now", async () => { await act(d, "snooze"); fetchWaiting(); }] : null,
    d.snoozed_until ? ["Stop snoozing", async () => { await act(d, "unsnooze"); fetchWaiting(); }] : null,
    d.idle ? ["Remove", () => act(d, "remove", `Remove ${shortUa(d.ua) || "this browser"}, seen ${timeAgo(d.last_seen)}? It has no name and no edits. If it comes back it signs in as a new one.`), true] : null,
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
      h("td.who", h("div.dev-head", h("strong", h("a", { href: `#/admin/edits?person=${encodeURIComponent(d.id)}`, title: "Everything they changed, in the Edit log" }, d.name || "(no name yet)")), chips(d)), h("small.muted", shortUa(d.ua)), sameNameHint(d)),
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
    bar, idleLine(idleCount, devices_), dupeLine(dupeCount, devices_), list);
}
let showIdle = false;
/** "N idle browsers hidden. Show them" (or "Hide them"), and the admin's "Remove idle browsers…". */
function idleLine(n, again) {
  if (!n && !showIdle) return null;
  const toggle = h("button.link", { type: "button", onclick: () => { showIdle = !showIdle; again(); } }, showIdle ? "Hide them" : "Show them");
  const remove = h("button.link", { type: "button", onclick: removeIdle }, "Remove idle browsers…");
  return h("p.muted.idle-line", showIdle ? `Showing ${n} idle browser${n === 1 ? "" : "s"}. ` : `${n} idle browser${n === 1 ? "" : "s"} hidden. `, toggle, " · ", remove);
  async function removeIdle() {
    try {
      const { count, sample, hours } = await api("/api/admin/devices/idle");
      if (!count) return toast("No idle browsers");
      const list = h("ul", sample.map((d) => h("li", `${shortUa(d.ua) || "Unknown browser"}, seen ${timeAgo(d.last_seen)}`)));
      const ok = await dialog(`Remove ${count} idle browser${count === 1 ? "" : "s"}?`, h("div",
        h("p", `No name, no edits, no uploads, no links, and not seen for ${hours} hours. A browser that comes back signs in again as a new one.`),
        list, count > sample.length ? h("p.muted", `…and ${count - sample.length} more like them`) : null),
        [{ label: "Cancel", value: false }, { label: "Remove", value: true, danger: true }]);
      if (!ok) return;
      const r = await api("/api/admin/devices/remove-idle", { method: "POST", body: { hours } });
      toast(`Removed ${r.removed}`);
      again();
    } catch (e) { toast(e.message, { error: true }); }
  }
}
/**
 * "Remove duplicate script browsers…": older copies of an admin script's browser (each script run used to sign in as a new one; see
 * DUP_SQL in src/admin.js). Shown whenever there are some; the newest of each name is kept, and only ones nothing points at are hidden.
 */
function dupeLine(n, again) {
  if (!n) return null;
  return h("p.muted.idle-line", `${n} older script browser${n === 1 ? "" : "s"}. `, h("button.link", { type: "button", onclick: removeDupes }, "Remove duplicate script browsers…"));
  async function removeDupes() {
    try {
      const { count, sample } = await api("/api/admin/devices/script-duplicates");
      if (!count) return toast("No duplicate script browsers");
      const list = h("ul", sample.map((d) => h("li", `${d.name}: ${shortUa(d.ua) || "Unknown browser"}, seen ${timeAgo(d.last_seen)}`)));
      const ok = await dialog(`Remove ${count} duplicate script browser${count === 1 ? "" : "s"}?`, h("div",
        h("p", "Older copies of a script's browser, with no edits, uploads or links. The newest of each name is kept. They are hidden, not deleted; one that is used again shows again."),
        list, count > sample.length ? h("p.muted", `…and ${count - sample.length} more like them`) : null),
        [{ label: "Cancel", value: false }, { label: "Remove", value: true, danger: true }]);
      if (!ok) return;
      const r = await api("/api/admin/devices/remove-script-duplicates", { method: "POST", body: {} });
      toast(`Removed ${r.removed}`);
      again();
    } catch (e) { toast(e.message, { error: true }); }
  }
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
  const [{ requests, denied, levels }, s] = await Promise.all([api("/api/admin/access"), api("/api/admin/settings"), loadPeople().catch(() => {})]);
  window.dispatchEvent(new CustomEvent("admin-waiting", { detail: { access: requests.length } }));
  const again = () => accessRequests(body).catch((e) => clear(body, h("p.error", e.message)));
  const names = await linkRequests(again); // people asking to be linked to a person ("this is me"), the other kind of request to answer here
  const decide = async (e, r, payload, done) => { if (await attempt(() => api(`/api/admin/access/${r.id}`, { method: "POST", body: payload }), { done, button: e.currentTarget })) again(); };
  const who = (r) => r.name || "(no name given)";
  const card = (r, isDenied) => {
    // Someone who can look already (r.looking) is asking for more, so they start at the next level up.
    const level = h("select", { "aria-label": "Access level" }, levels.map((l) => h("option", { value: l.level, selected: l.level === (r.looking ? "member" : "view") }, l.label)));
    const person = personSelect(null, r.name, "Don't link to a person");
    const syncPerson = () => { person.hidden = level.value === "view"; };
    level.addEventListener("change", syncPerson);
    syncPerson();
    return h("li.access-card",
      h("div.access-head", h("strong", who(r)), r.looking ? h("span.tag", "View only now, asks for more") : null, h("small.muted", timeAgo(r.created_at))),
      r.note ? h("p.access-note", `“${r.note}”`) : null,
      requestFacts({ ...r, status: r.looking ? "viewonly" : "new" }),
      h("div.access-actions",
        level,
        person,
        h("button.primary", { onclick: (e) => decide(e, r, { action: "approve", level: level.value, ...(level.value !== "view" && person.value ? { person_id: Number(person.value) } : {}) }, `${who(r)} can now come in (${levels.find((l) => l.level === level.value).label.toLowerCase()})`) }, "Approve"),
        isDenied
          ? h("button.danger", { onclick: (e) => decide(e, r, { action: "remove" }, "Removed") }, "Remove")
          : h("button.danger", { onclick: (e) => decide(e, r, { action: "deny" }, r.looking ? "Kept at View only. That browser can't ask again." : "Denied. That browser can't ask again.") }, r.looking ? "Keep at View only" : "Deny")));
  };
  clear(body,
    names,
    h("h2", `Waiting for you (${requests.length})`),
    requests.length ? h("ul.access-list", requests.map((r) => card(r, false))) : h("p.muted", "No one is waiting."),
    names || requests.length ? requestFactsNote() : null,
    h("p.muted", "View only: look at the photos, change nothing. Family member: also tag and edit. Contributor: also upload. Admin access can't be given from here."),
    denied.length ? h("details.access-denied", h("summary", `Denied (${denied.length})`), h("ul.access-list", denied.map((r) => card(r, true)))) : null,
    h("p.muted", s.request_access === "on" ? "“Request access” is on: the sign-in page offers it. " : "“Request access” is off: the sign-in page only offers the password. ",
      h("a", { href: "#/admin/settings?open=access" }, "Change it in General")));
}

/** A name in the Edit log: it opens the log for that person (all their browsers). */
const whoLink = (e) => h("strong", e.device_id ? h("a", { href: `#/admin/edits?person=${encodeURIComponent(e.device_id)}`, title: "Everything they changed" }, e.author_name || e.device_name || "Someone") : (e.author_name || e.device_name || "Someone"));

async function edits(body) {
  const params = new URLSearchParams(location.hash.split("?")[1] || "");
  const qs = params.get("person") ? `?person=${encodeURIComponent(params.get("person"))}` : params.get("device") ? `?device=${params.get("device")}` : "";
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
    if (field === "bio_optin") return v ? "public biography on" : "public biography off";
    if (field === "person" && v && "s" in v) return v.s === "rejected" ? "not a face" : v.p ? state.people.find((p) => p.id === v.p)?.name || `#${v.p}` : "unnamed";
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
  // Files and links to stories: "attached the RAW file “IMG_2261.CR2” to this photo", "took “Letter.pdf” off the story “The farm”". The photo, if any, is the picture on the left.
  const linkedOn = (e) => { try { const v = JSON.parse(e.new_value); return !!v && typeof v === "object"; } catch { return false; } };
  const fileLinkText = (e) => {
    const where = e.file_target_kind === "photo" ? "this photo" : e.file_target_kind === "story" ? `the story “${e.file_target_name || "untitled"}”` : e.file_target_kind === "person" ? `${e.file_target_name || "someone"}'s page` : "something";
    let raw = false; try { raw = JSON.parse(linkedOn(e) ? e.new_value : e.old_value)?.r === "raw"; } catch {}
    const name = h("span.new", `“${e.file_name || "a file"}”`);
    return linkedOn(e) ? [` attached ${raw ? "the RAW file " : ""}`, name, ` to ${where}`] : [" took ", name, ` off ${where}`];
  };
  const textLinkText = (e) => {
    const what = { photo: "a photo", person: "a person", album: "an album", story: "a story", file: "a file" }[e.link_kind] || "something";
    return [linkedOn(e) ? ` linked ${what} to ` : ` took ${what} off `, e.bio_person ? h("span.new", `${e.bio_person}'s biography`) : e.story_title ? h("span.new", `the story “${e.story_title}”`) : "a story"];
  };
  // Albums: "made the album “Farm”", "added this photo to the album “Farm”". The photo is the picture on the left.
  const albumText = (e) => {
    const name = `“${e.album_name || "an album"}”`, old = val(e.old_value), now = val(e.new_value);
    if (e.entity === "album_photo") return [now === "true" ? " added this photo to the album " : " took this photo out of the album ", h("span.new", name)];
    if (e.field === "created") return [" made the album ", h("span.new", `“${now}”`)];
    if (e.field === "name") return [" renamed the album ", h("span.old", `“${old}”`), " → ", h("span.new", `“${now}”`)];
    if (e.field === "deleted") return [e.status === "provisional" ? " asked to delete the album " : " deleted the album ", h("span.new", name)];
    return [e.field === "cover" ? " changed the cover of the album " : now === "true" ? " made a bounty album of " : " ended the bounty of the album ", h("span.new", name)];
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
  // A merge (people.js): one row; reverting it brings the merged person back with their photos, faces and links.
  const mergeText = (e) => {
    let v = null; try { v = JSON.parse(e.new_value); } catch {}
    return [` merged “${v?.from_name || e.person_name || "someone"}” into “${v?.name || "someone"}”${e.status === "reverted" ? "" : " (Revert undoes the whole merge)"}`];
  };
  // One save of the family editor ("fam-…" batch) is a group: a heading over its edits, undone together.
  const savedTogether = (e) => /^fam-/.test(e.batch || "");
  const saveHead = (e, i) => {
    if (!savedTogether(e) || list[i - 1]?.batch === e.batch) return null;
    const all = list.filter((x) => x.batch === e.batch), live = all.filter((x) => x.status !== "reverted").length;
    return h("li.save-head", h("div", whoLink(e), ` saved ${all.length} family change${all.length === 1 ? "" : "s"} together`),
      live ? h("button", { onclick: async (ev) => {
        if (await attempt(() => untilDone("/api/admin/family/import/undo", { batch: e.batch }), { done: "Undone", button: ev.currentTarget })) edits(body);
      } }, live === all.length ? "Undo this save" : `Undo the other ${live}`) : null);
  };
  // Accept everything provisional in view, browser by browser (the same accept as Browsers & devices: a browser's whole backlog, not just the 100 shown).
  const waiting = list.filter((e) => e.status === "provisional" && e.device_id);
  const waitingDevices = [...new Set(waiting.map((e) => e.device_id))];
  const acceptAll = waiting.length ? h("p", h("button.primary", { type: "button", onclick: async () => {
    const n = waiting.length;
    if (!(await confirmDialog("Accept all?", `Accept ${n} provisional edit${n === 1 ? "" : "s"} shown here${waitingDevices.length > 1 ? `, from ${waitingDevices.length} browsers` : ""}? Every provisional edit those browsers have waiting is accepted, including any older than this list shows. They stay untrusted.`, "Accept all"))) return;
    try {
      for (const id of waitingDevices) await untilDone(`/api/admin/devices/${id}`, { action: "accept" }, (r) => r.remaining && toast(`Working… ${r.remaining} left`));
      toast("Accepted"); fetchWaiting(); edits(body);
    } catch (err) { toast(err.message, { error: true }); }
  } }, `Accept all ${waiting.length} provisional`)) : null;
  clear(body,
    qs ? h("p", params.get("person") ? `Showing ${list[0]?.author_name || list[0]?.device_name || "one person"}'s edits, from all their browsers. ` : "Showing one browser's edits. ", h("a", { href: "#/admin/edits" }, "Show everyone")) : null,
    acceptAll,
    list.length ? h("ul.edit-log", list.flatMap((e, i) => [saveHead(e, i), h(`li.${e.status}${savedTogether(e) ? ".in-save" : ""}`,
      e.thumb_key ? h("a", { href: `#/?photo=${e.photo_id}`, "aria-label": `Photo ${e.photo_id}` }, h("img", { src: `/img/${e.thumb_key}`, alt: "", loading: "lazy" })) : h("span.ph", "👤"),
      h("div",
        whoLink(e), ...(e.entity === "relation" ? relationText(e) : /^circle/.test(e.entity) ? circleText(e) : e.entity === "dismissal" ? dismissalText(e) : e.entity === "file_link" ? fileLinkText(e) : e.entity === "text_link" ? textLinkText(e) : /^album/.test(e.entity) ? albumText(e) : e.entity === "person" && e.field === "create" ? [` added “${val(e.new_value, e.field)}” as a person`] : e.entity === "person" && e.field === "merged" ? mergeText(e) : [e.entity === "point" ? ` changed where ${e.person_name || "someone"} is: ` : ` changed ${e.entity === "person" ? `person “${e.person_name}” ` : e.entity === "face" ? "a face" : ""}${e.entity === "face" ? "" : e.field}: `,
        h("span.old", val(e.old_value, e.field)), " → ", h("span.new", val(e.new_value, e.field))]),
        h("br"), h("small", `${timeAgo(e.created_at)} · ${e.status}`)),
      h("span.edit-actions",
        e.status === "provisional" ? h("button", {
          onclick: async (ev) => { if (await attempt(() => api(`/api/admin/edits/${e.id}/accept`, { method: "POST" }), { done: "Accepted", button: ev.currentTarget })) edits(body); },
        }, "Accept") : null,
        e.status !== "reverted" ? h("button", {
          onclick: async (ev) => { if (await attempt(() => api(`/api/admin/edits/${e.id}/revert`, { method: "POST" }), { done: "Reverted", button: ev.currentTarget })) edits(body); },
        }, "Revert") : null))])) : h("p.muted", "No edits yet."));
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
    state.me.view_mode = s.view_mode = v;
    hint.textContent = explain(v);
  };
  const active = links.filter((l) => !l.revoked_at);
  setNavStatus("sharing", `${active.length} link${active.length === 1 ? "" : "s"}`);
  const again = () => sharing(body).catch((e) => clear(body, h("p.error", e.message)));
  const revoke = async (l) => {
    if (!(await confirmDialog("Turn off this link?", `Made by ${l.author_name || l.device_name || "someone"}${l.label ? ` for “${l.label}”` : ""}. ${s.view_mode === "public" ? turnOffText() : "Anyone using it loses access within a minute."}`, "Turn off", true))) return;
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

async function trash(body) {
  const { photos } = await api("/api/photos?trash=1&sort=added");
  fetchWaiting();
  const filesBox = h("div");
  const act = async (button, run, done) => { if (await attempt(run, { done, button })) trash(body); };
  clear(body,
    h("h2.trash-head", "Photos"),
    photos.length ? h("div.trash", photos.map((r) => {
      const [id, hash, , , , , , flags] = r;
      return h("div.trash-item",
        h("a", { href: `#/?photo=${id}&trash=1`, "aria-label": `Photo ${id}` }, h("img", { src: thumbUrl(hash), alt: "", loading: "lazy" })),
        h("small", flags & 4 ? "In trash" : "Flagged"),
        h("div",
          h("button", { onclick: (e) => act(e.currentTarget, () => api(`/api/photos/${id}/restore`, { method: "POST" }), "Restored") }, flags & 4 ? "Restore" : "Keep"),
          flags & 4 ? h("button.danger", {
            onclick: async ({ currentTarget: button }) => {
              if (!(await confirmDialog("Delete permanently?", "The photo and its files are erased from storage. This can't be undone.", "Delete forever", true))) return;
              act(button, () => api(`/api/admin/photos/${id}/purge`, { method: "POST", body: { confirm: true } }), "Deleted permanently");
            },
          }, "Delete forever") : h("button.danger", {
            onclick: (e) => act(e.currentTarget, () => api(`/api/photos/${id}/edit`, { method: "POST", body: { deleted: { value: true } } }), "Moved to trash"),
          }, "Move to trash")));
    })) : h("p.muted", "No photos in the trash."),
    h("h2.trash-head", "Files"), filesBox);
  await trashFiles(filesBox);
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
  const passwordHint = h("span");
  const showPassword = () => {
    const p = s.family_password;
    passwordHint.textContent = p ? `Changed ${new Date(p.at * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}${p.by ? ` by ${p.by}` : ""}.` : "The one from the site's setup.";
  };
  showPassword();
  // Typed in plain sight: it is about to be told to the family.
  const changePassword = async () => {
    const input = h("input", { type: "text", autocomplete: "off", autocapitalize: "off", spellcheck: "false", maxlength: 200 });
    const who = s.password_change === "none" ? "Everyone signed in stays signed in."
      : s.unapproved ? `${s.unapproved} browser${s.unapproved === 1 ? "" : "s"} not approved will need it to come back in.` : "Every signed-in browser is approved, so none will need it.";
    await dialog("Change the family password", h("div", h("label.field", h("span.lbl", "New password"), input), h("p.muted", who)),
      [{ label: "Cancel", value: false }, { label: "Change", value: true, primary: true }], {
        onOpen: () => input.focus(),
        check: () => (input.value.trim().length < 8 ? ["At least 8 characters", input] : null),
        beforeClose: async (yes) => {
          if (!yes) return true;
          try { ({ family_password: s.family_password } = await api("/api/admin/family-password", { method: "POST", body: { password: input.value } })); } catch (e) { toast(e.message, { error: true }); return false; }
          showPassword();
          toast("Family password changed");
          return true;
        },
      });
  };
  // File attachments: on or off, and an optional ceiling on all the files together (empty = no limit).
  const gbIn = h("input", { type: "number", min: 0, step: "any", inputmode: "decimal", value: s.files_max_gb && s.files_max_gb !== "0" ? s.files_max_gb : "", placeholder: "No limit", "aria-label": "File storage limit in GB" });
  gbIn.addEventListener("change", async () => { if (await saveSetting("files_max_gb", gbIn.value.trim())) s.files_max_gb = gbIn.value.trim() || "0"; });
  // Points & leaderboard knobs
  const numKnob = (key, def, min, max, label, placeholder) => {
    const cur = s[key] !== undefined && s[key] !== "" ? String(s[key]) : "";
    const inp = h("input", { type: "number", min, max, step: 1, inputmode: "numeric", value: cur === "0" && placeholder ? "" : cur, placeholder: placeholder || String(def), "aria-label": label });
    inp.addEventListener("change", async () => { if (await saveSetting(key, inp.value.trim())) s[key] = inp.value.trim() || String(def); });
    return inp;
  };
  const capIn = numKnob("upload_points_cap_per_day", 0, 0, 1000000, "Daily upload age-bonus cap (pts/day)", "No limit");
  const ageIn = numKnob("points_age_per_decade", 10, 0, 100, "Upload age bonus (pts per decade)", "10");
  const streakIn = numKnob("points_streak_threshold", 100, 10, 10000, "Weekly streak threshold (pts/week)", "100");
  const bountyMultSel = h("select", { "aria-label": "Bounty album multiplier", onchange: async () => { if (await saveSetting("points_bounty_mult", bountyMultSel.value)) s.points_bounty_mult = bountyMultSel.value; } },
    [["1.5", "1.5×"], ["2", "2× (default)"], ["3", "3×"]].map(([v, t]) => h("option", { value: v, selected: String(s.points_bounty_mult || "2") === v }, t)));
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
      settingRow({ name: "Family password", hint: passwordHint,
        more: "It can't be looked up here, only changed. Locked out? The admin password always signs in, and setting the site's FAMILY_PASSWORD secret again replaces this one.",
        control: h("button.change-password", { type: "button", onclick: changePassword }, "Change…") }),
      settingRow({ name: "When the family password changes", hint: "Which signed-in browsers need the new one.",
        more: [`${s.unapproved} browser${s.unapproved === 1 ? " isn't" : "s aren't"} approved. `, h("a", { href: "#/admin/devices" }, "Browsers & devices"), " shows which are: ones you trusted, let upload, let in by request, or chose Approve for. Admins never need it."],
        control: choice("password_change", [["unapproved", "Ones not approved", "Not approved"], ["none", "None"]]) }),
      settingRow({ name: "Who can upload", hint: "Admins always can. Uploaders can also rotate photos and find faces.",
        more: "Browsers I allow: those you turn on with Allow uploads on Browsers & devices. Everyone signed in: every browser that signs in with the family password, except any you have stopped with Stop uploads.",
        control: choice("upload_mode", [["allowed", "Browsers I allow"], ["everyone", "Everyone signed in", "Everyone"]]) }),
      settingRow({ name: "Camera date and place", hint: "Ignore them for scanned prints: they describe the scan, not the photo.",
        more: "Use them, for photos taken on a camera or phone: each new upload gets the date it was taken and its GPS position, plus the city, state and country if Lightroom looked them up. They show up as normal, editable info (and in the photo's history). The stored file still has all camera metadata removed.",
        control: choice("upload_exif", [["use", "Use them"], ["ignore", "Ignore (scans)", "Ignore"]], (v) => { state.me.upload_exif = v; }) }),
      settingRow({ name: "File attachments", hint: "PDFs, scans, documents and RAW files kept with stories. Only people who can upload can add them.",
        more: "Files are stored with the photos, so they count toward storage (about $0.02 per GB a month after the free 10 GB). An untrusted browser's files wait for your OK. Turning this off stops new files; the ones already here stay.",
        control: onOff("files_enabled") }),
      settingRow({ name: "Biographies for view-only visitors", hint: "Off: only people who sign in can read biographies.",
        more: "On: a biography is shown on view-only links and a public site for anyone who has died, and for a living person only once they have agreed (they choose who they are under Profile → Profile & Theme, then “Make my bio public” on their page). Dates of someone living are never shown. A biography with a change waiting for review is not shown. Stories and files are chosen one by one.",
        control: onOff("bios_viewers") }),
      settingRow({ name: "RAW downloads for view-only visitors", hint: "Off: only people who sign in can download a photo's RAW file.",
        more: "A RAW file is a big working file, not a keepsake, so view-only links and a public site don't offer it unless you turn this on.",
        control: onOff("files_raw_viewers") }),
      settingRow({ name: "File storage limit (GB)", hint: "Stop new files once they add up to this much. Empty means no limit.",
        control: gbIn })),
    h("div", { "data-row": "points" }, rowsCard("Points & leaderboard",
      settingRow({ name: "Daily upload age-bonus cap (pts/day)", hint: "Cap how many upload age-bonus points one person can earn in a day. Empty means no limit.", control: capIn }),
      settingRow({ name: "Upload age bonus (pts per decade old)", hint: "Default 10. Set to 0 to turn off upload age bonuses.", control: ageIn }),
      settingRow({ name: "Weekly streak threshold (pts/week)", hint: "Points needed in a week to keep a streak going. Default 100.", control: streakIn }),
      settingRow({ name: "Bounty album multiplier", hint: "Multiplier for edits, face naming, pins and answers inside bounty albums.", control: bountyMultSel }))),
    h("div", { "data-row": "access" }, rowsCard("Access requests",
      settingRow({ name: "“Request access” on the sign-in page", hint: "Lets people ask for access. Requests wait under People → Access requests.",
        more: accessMore, control: onOff("request_access", "Saved (takes up to a minute everywhere)", explainAccess) }),
      settingRow({ name: "Limits", hint: "How many requests can come in. Leave a box empty for the site's default.",
        more: `Per address per hour: how many times one internet address can ask in an hour (${limits.per_hour.min} to ${limits.per_hour.max}). Waiting at once: how many requests can wait for you before new ones are turned away (${limits.waiting.min} to ${limits.waiting.max}).`,
        control: [limitBox("per_hour", "access_limit", "Per address per hour"), limitBox("waiting", "access_max_waiting", "Waiting at once")] }))));
  if (row) body.querySelector(`[data-row="${row}"]`)?.scrollIntoView({ block: "start" });
}

// ---------- Photos → Library tools ----------
// Only what the admin alone needs. (Duplicates, copy requests, phone-size copies, face re-check and the export are on Manage.)
async function tools(body, row) {
  const rebuildStatus = h("span");
  const rebuild = h("button", { type: "button", onclick: async () => {
    let after = 0, done = 0;
    rebuild.disabled = true;
    try {
      while (after !== null) {
        const r = await api("/api/admin/reindex", { method: "POST", body: { after } });
        done += r.done; after = r.next;
        clear(rebuildStatus, statusChip(`Rebuilt ${done}…`, "neutral"));
      }
      clear(rebuildStatus, statusChip(`Rebuilt ${done} entries`, "success"));
    } catch (e) { toast(e.message, { error: true }); }
    rebuild.disabled = false;
  } }, "Rebuild");
  const searchRow = statusRow({ key: "search", name: "Search index", hint: "Only needed after restoring the database from a backup.", status: rebuildStatus, actions: [rebuild] });
  clear(body, rowsCard(null, searchRow));
  if (row) body.querySelector(`[data-row="${row}"]`)?.scrollIntoView({ block: "start" });
}
