// Admin: devices (trust, revert, block, uploads), edit log, sharing, site settings, and Library tools (duplicates, trash, copies, face re-check, export).
import { api, state, thumbUrl, imgUrl, untilDone } from "./api.js";
import { h, clear, toast, confirmDialog, dialog, timeAgo, fmtBytes } from "./ui.js";
import { downloadAllMetadata } from "./download.js";
import { phoneCopiesCard } from "./midcopies.js";
import { renderRequests } from "./requests.js";
import { pickName } from "./devices-page.js";
import { renderFamilyAdmin } from "./family-import.js";
import { renderAlertsAdmin } from "./alerts-admin.js";
import { recheckAll, recheckCount, onScanProgress, isScanning } from "./faces.js";
import { ADMIN_TABS, adminRoute, adminHref } from "./lib/admin-tabs.js";
import { checkAll, onCheckProgress, isChecking, closeness, reasons, BACKFILL_SOURCES, backfillSource, setBackfillSource } from "./dupes.js";

export async function renderAdminPage(root, name = "devices") {
  const { tab, open } = adminRoute(name, new URLSearchParams(location.hash.split("?")[1] || "").get("open"));
  if (!state.me.is_admin) return clear(root, h("div.page", h("h1", "Admin"), h("p.muted", "This browser isn't an admin."), h("a", { href: "#/more/admin" }, "Make it one")));
  const tabs = ADMIN_TABS;
  const body = h("div.admin-body", h("p.muted", "Loading…"));
  clear(root, h("div.page.wide",
    h("h1", "Admin"),
    h("nav.subtabs", tabs.map(([k, label]) => h(`a${k === tab ? ".active" : ""}`, { href: adminHref(k), "data-tab": k }, label, tabBadge(k)))),
    body));
  root.querySelector(".subtabs a.active")?.scrollIntoView({ inline: "center", block: "nearest" }); // on a phone the open tab may be off to the side
  fetchWaiting(); // the counts may have changed since the page loaded (and the tab badges follow them)
  try {
    if (tab === "devices") await devices(body);
    else if (tab === "access") await accessRequests(body);
    else if (tab === "edits") await edits(body);
    else if (tab === "requests") await renderRequests(body);
    else if (tab === "family") await renderFamilyAdmin(body);
    else if (tab === "tools") await tools(body, open);
    else await settings(body, open);
  } catch (e) { clear(body, h("p.error", e.message)); }
}

// The red numbers on the tabs that hold something waiting: Access requests (people asking in), Alerts (people asking to be linked to a person), Devices (browsers
// waiting for trust, when trust is manual) and Library tools (photos flagged for deletion, in its Trash). Kept in step with the Admin button.
const WAITING_TABS = { access: ["access", "Waiting for an answer"], devices: ["untrusted", "Waiting for you to trust them"], settings: ["links", "Asking to be linked to a person (Alerts)"], tools: ["flagged", "Photos flagged for deletion (see Trash)"] };
function tabBadge(k) {
  const [key, title] = WAITING_TABS[k] || [];
  const n = key && state.me.admin_waiting?.[key];
  return n ? h("span.count-badge", { title }, n) : null;
}
window.addEventListener("admin-waiting-changed", () => {
  document.querySelectorAll(".subtabs a[data-tab]").forEach((a) => {
    a.querySelector(".count-badge")?.remove();
    const badge = tabBadge(a.dataset.tab);
    if (badge) a.append(badge);
  });
});
/** Ask the server what is waiting for the admin now, and let the Admin button and tab badges follow. */
async function fetchWaiting() {
  try { const { waiting } = await api("/api/admin/access/count", { quiet: true }); window.dispatchEvent(new CustomEvent("admin-waiting", { detail: { access: waiting.access, untrusted: waiting.untrusted, flagged: waiting.flagged, links: waiting.links } })); } catch {}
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

async function devices(body) {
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
  const devices_ = () => renderAdminPage(body.closest(".page").parentElement, "devices");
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
  clear(body,
    h("p.muted", state.me.trust_mode === "manual"
      ? "Manual trust: new browsers' edits are provisional until you trust them."
      : "Every browser that signs in is trusted, so its edits count straight away. Untrust a browser to make its future edits provisional, or revert everything it did."),
    bar,
    h("div.table-wrap", h("table.devices",
      h("thead", h("tr", ["", "Who", "Status", "Edits", "Last seen", ""].map((t) => h("th", t)))),
      h("tbody", devices.map((d) => h(`tr.${d.status}`,
        h("td.pick", ["trusted", "untrusted"].includes(d.status) ? h("input", { type: "checkbox", "aria-label": `Select ${d.name || "this browser"}`, onchange: (e) => {
          e.target.checked ? picked.add(d.id) : picked.delete(d.id);
          together.disabled = picked.size < 2;
        } }) : null),
        h("td", h("strong", d.name || "(no name yet)"), d.id === me ? h("span.tag", "this browser") : null, d.is_admin ? h("span.tag", "admin") : null,
          d.can_upload && !d.is_admin ? h("span.tag", "uploader") : null,
          d.sync_id ? h("span.tag.sync", { title: d.sync_forced ? "Put together by the admin; they can leave" : "Together with the same letter (a code, or the admin)" }, `together ${letters.get(d.sync_id)}${d.sync_forced ? " · by admin" : ""}`) : null,
          h("br"), h("small.muted", shortUa(d.ua)), sameNameHint(d) ? h("br") : null, sameNameHint(d)),
        h("td", d.status),
        h("td", h("a", { href: `#/admin/edits?device=${d.id}` }, `${d.edits}`), d.provisional ? h("small", ` (${d.provisional} provisional)`) : null,
          d.reverted ? h("small", ` (${d.reverted} reverted)`) : null, d.uploads ? h("small", ` · ${d.uploads} uploads`) : null),
        h("td", timeAgo(d.last_seen)),
        h("td", h("div.actions",
          d.status !== "trusted" && d.status !== "blocked" ? h("button", { onclick: () => act(d, "trust") }, d.provisional ? "Trust & accept" : "Trust") : null,
          d.status === "trusted" && !d.is_admin ? h("button", { onclick: () => act(d, "untrust") }, "Untrust") : null,
          d.edits - d.reverted > 0 ? h("button.danger", { onclick: () => act(d, "revert", `Revert all ${d.edits - d.reverted} edits by ${d.name || "this browser"}? Photos they deleted come back.`) }, "Revert all") : null,
          d.id !== me && d.status !== "blocked" ? h("button.danger", { onclick: () => act(d, "block", `Block ${d.name || "this browser"}? It won't be able to see or edit anything, and any view-only links it made stop working.`) }, "Block") : null,
          d.status === "blocked" ? h("button", { onclick: () => act(d, "unblock") }, "Unblock") : null,
          !d.is_admin ? h("button", { onclick: () => act(d, d.can_upload ? "deny_upload" : "allow_upload") }, d.can_upload ? "Stop uploads" : "Allow uploads") : null,
          d.sync_id ? h("button", { onclick: () => separate(d) }, "Separate") : null,
        ))))))));
}

/** The backlog of "Request access" asks: approve each at a level (never admin), or deny. Denied ones stay denied until removed. */
async function accessRequests(body) {
  const [{ requests, denied, levels, limits }, s] = await Promise.all([api("/api/admin/access"), api("/api/admin/settings")]);
  window.dispatchEvent(new CustomEvent("admin-waiting", { detail: { access: requests.length } }));
  const again = () => accessRequests(body);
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
  const toggle = h("select", [["off", "Off"], ["on", "On: show “Request access” on the sign-in page"]].map(([v, label]) => h("option", { value: v, selected: s.request_access === v }, label)));
  toggle.addEventListener("change", async () => {
    try { await api("/api/admin/settings", { method: "POST", body: { request_access: toggle.value } }); toast("Saved (takes up to a minute everywhere)"); again(); } catch (e) { toast(e.message, { error: true }); }
  });
  // Limits: the site's default comes from its settings file; saving here overrides it, and a blank box goes back to the default.
  const limitBox = (name, key, label) => {
    const L = limits[name];
    const input = h("input", { type: "number", inputmode: "numeric", min: L.min, max: L.max, value: L.value, "aria-label": label });
    input.addEventListener("change", async () => {
      try { await api("/api/admin/settings", { method: "POST", body: { [key]: input.value.trim() } }); toast("Saved"); again(); } catch (e) { toast(e.message, { error: true }); }
    });
    return h("label.field", h("span.lbl", `${label} (${L.min}–${L.max}; empty = the site's default)`), input);
  };
  clear(body,
    h("h2", `Waiting for you (${requests.length})`),
    requests.length ? h("ul.access-list", requests.map((r) => card(r, false))) : h("p.muted", "No one is waiting."),
    h("p.muted", "View only: look at the photos, change nothing. Family member: also tag and edit. Contributor: also upload. Admin access can't be given from here."),
    denied.length ? h("details.access-denied", h("summary", `Denied (${denied.length})`), h("ul.access-list", denied.map((r) => card(r, true)))) : null,
    h("section.card", h("h2", "Request access"), toggle,
      h("p.muted", s.request_access === "on"
        ? `Someone without the password can ask to be let in. They give a name and a short note, nothing else, and wait for you here. At most ${limits.waiting.value} requests wait at once, and one address can ask ${limits.per_hour.value} time${limits.per_hour.value === 1 ? "" : "s"} an hour.`
        : "Off: the sign-in page only offers the password. Turn it on to let people ask for access; their requests will wait on this page."),
      limitBox("per_hour", "access_limit", "Requests one address may make per hour"),
      limitBox("waiting", "access_max_waiting", "Requests waiting at once")));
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
        h("strong", e.author_name || e.device_name || "Someone"), ...(e.entity === "relation" ? relationText(e) : e.entity === "person" && e.field === "create" ? [` added “${val(e.new_value, e.field)}” as a person`] : [e.entity === "point" ? ` changed where ${e.person_name || "someone"} is: ` : ` changed ${e.entity === "person" ? `person “${e.person_name}” ` : e.entity === "face" ? "a face" : ""}${e.entity === "face" ? "" : e.field}: `,
        h("span.old", val(e.old_value, e.field)), " → ", h("span.new", val(e.new_value, e.field))]),
        h("br"), h("small", `${timeAgo(e.created_at)} · ${e.status}`)),
      e.status !== "reverted" ? h("button", {
        onclick: async () => { try { await api(`/api/admin/edits/${e.id}/revert`, { method: "POST" }); toast("Reverted"); edits(body); } catch (err) { toast(err.message, { error: true }); } },
      }, "Revert") : null)])) : h("p.muted", "No edits yet."));
}

async function sharing(body, onData) {
  const [s, links] = await Promise.all([api("/api/admin/settings"), api("/api/admin/shares")]);
  const mode = h("select",
    h("option", { value: "link", selected: s.view_mode !== "public" }, "Only people with the family password or a share link"),
    h("option", { value: "public", selected: s.view_mode === "public" }, "Anyone with the address (public, view only)"));
  const note = h("p.muted");
  const explain = () => (note.textContent = mode.value === "public"
    ? `Anyone who visits ${location.host} can look at and download the photos without a password. Changing anything still needs the family password.`
    : "Visitors need the family password, or a view-only link someone made for them.");
  explain();
  mode.addEventListener("change", async () => {
    if (mode.value === "public" && !(await confirmDialog("Make the photos public?", `Anyone who finds ${location.host} will be able to see and download every photo (but not change anything). Search engines are asked not to list it.`, "Make public", true))) {
      mode.value = "link"; return;
    }
    try {
      await api("/api/admin/settings", { method: "POST", body: { view_mode: mode.value } });
      state.me.view_mode = mode.value;
      explain();
      toast(mode.value === "public" ? "The photos are now public (takes up to a minute everywhere)" : "The photos are private again (takes up to a minute everywhere)");
    } catch (e) { toast(e.message, { error: true }); }
  });
  const active = links.filter((l) => !l.revoked_at);
  onData?.(active.length);
  const revoke = async (l) => {
    if (!(await confirmDialog("Turn off this link?", `Made by ${l.author_name || l.device_name || "someone"}${l.label ? ` for “${l.label}”` : ""}. Anyone using it loses access within a minute.`, "Turn off", true))) return;
    try { await api(`/api/shares/${l.id}/revoke`, { method: "POST" }); toast("Link turned off"); sharing(body, onData); } catch (e) { toast(e.message, { error: true }); }
  };
  clear(body,
    h("section.card", h("h2", "Who can view the photos"), mode, note),
    h("section.card",
      h("h2", `View-only links (${active.length} active)`),
      h("p.muted", "Anyone signed in can make a link from their menu or from a photo. A link shows the photos without the password and can't change anything. Blocking a browser turns off its links too."),
      links.length ? h("div.table-wrap", h("table.devices",
        h("thead", h("tr", ["Made by", "For", "Made", "Opened", ""].map((t) => h("th", t)))),
        h("tbody", links.map((l) => h(`tr${l.revoked_at ? ".blocked" : ""}`,
          h("td", h("strong", l.author_name || l.device_name || "(no name)")),
          h("td", l.label || h("span.muted", "—")),
          h("td", timeAgo(l.created_at)),
          h("td", l.uses ? `${l.uses}×, last ${timeAgo(l.last_used)}` : h("span.muted", "never")),
          h("td", l.revoked_at ? h("small.muted", `off ${timeAgo(l.revoked_at)}${l.revoked_by ? ` (${l.revoked_by})` : ""}`)
            : h("button.danger", { onclick: () => revoke(l) }, "Turn off")))))))
        : h("p.muted", "Nobody has made a link yet.")));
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

// Photos turned since their faces were found: look for faces again in all of them, a few at a time, in this browser.
async function recheckCard() {
  let n;
  try { n = await recheckCount(); } catch { return null; }
  const note = h("p.muted");
  const btn = h("button.primary", { type: "button", onclick: async () => { await recheckAll(); redraw(); } });
  const redraw = async (s = null) => {
    if (!s) { try { n = await recheckCount(); } catch {} }
    const running = s ? s.running : isScanning();
    btn.disabled = running || !n;
    btn.textContent = running ? "Re-checking…" : n ? `Re-check ${n} photo${n === 1 ? "" : "s"}` : "Nothing to re-check";
    note.textContent = running && s ? `${s.done} of ${s.total} done${s.stop ? " (stopping…)" : ""}. Press Stop on the pill at the bottom to pause.` : "";
  };
  const off = onScanProgress((s) => { if (!btn.isConnected && s.running) return off(); redraw(s); }); // the page was left: stop listening
  await redraw();
  return h("section.card",
    h("h2", `Re-check faces in turned photos (${n})`),
    h("p.muted", "These photos were turned after their faces were found, which can miss faces and weaken matching. Re-checking adds missed faces and refreshes how each face is matched. Names and faces set aside stay as they are."),
    h("p.muted", "It runs in this browser, a few photos at a time, and only while this page is open. The face finder (about 13 MB) loads once when you start, so the first photo takes about a minute. Stop any time and start again later: it carries on with the photos still flagged."),
    h("div.row-buttons", btn), note);
}

async function settings(body, open) {
  const s = await api("/api/admin/settings");
  const mode = h("select", h("option", { value: "auto", selected: s.trust_mode === "auto" }, "Trust every browser that signs in"),
    h("option", { value: "manual", selected: s.trust_mode === "manual" }, "New browsers' edits are provisional until I trust them"));
  mode.addEventListener("change", async () => {
    await api("/api/admin/settings", { method: "POST", body: { trust_mode: mode.value } });
    state.me.trust_mode = mode.value;
    toast("Saved");
  });
  const choice = (key, options, after) => {
    const sel = h("select", options.map(([v, label]) => h("option", { value: v, selected: s[key] === v }, label)));
    sel.addEventListener("change", async () => {
      try {
        await api("/api/admin/settings", { method: "POST", body: { [key]: sel.value } });
        s[key] = sel.value;
        after?.(sel.value);
        toast("Saved");
      } catch (e) { toast(e.message, { error: true }); }
    });
    return sel;
  };
  const warmNote = h("p.muted");
  const explainWarm = (v) => (warmNote.textContent = v === "on"
    ? "On: every browser signed in with the family password can upload, rotate photos, find faces and merge people, and has no limit on how many edits it makes. To take that away from one browser, Untrust or Block it on Devices. Turn this off once everyone is rolling; browsers you've allowed on Devices keep uploading."
    : "Off: those things follow the settings below and each browser's permissions on Devices.");
  const warm = choice("warmup", [["off", "Off"], ["on", "On: the family password gives nearly everything"]], explainWarm);
  explainWarm(s.warmup);
  const uploadMode = choice("upload_mode", [["allowed", "Only browsers I allow (Devices → Allow uploads)"], ["everyone", "Every browser that signs in with the family password"]]);
  const exifNote = h("p.muted");
  const explainExif = (v) => (exifNote.textContent = v === "use"
    ? "For photos taken on a camera or phone: each new upload gets the date it was taken and its GPS position, plus the city, state and country if Lightroom looked them up. They show up as normal, editable info (and in the photo's history). The stored file still has all camera metadata removed."
    : "For scanned prints and slides: the camera's date and location are ignored, because they describe the scan, not the photo.");
  const uploadExif = choice("upload_exif", [["use", "Fill in date and place from the camera"], ["ignore", "Ignore the camera's date and location (scans)"]], (v) => { state.me.upload_exif = v; explainExif(v); });
  explainExif(s.upload_exif);
  const sharingS = section(open, "sharing", "Sharing", "Who can view the photos, and the view-only links.");
  const alertsS = section(open, "alerts", "Alerts", "Email alerts: the switch, mail status, previews, and requests to be linked.");
  clear(body,
    h("section.card", h("h2", "Warm-up mode"), warm, warmNote,
      h("p.muted", "Either way, this Admin page (devices, settings, trash, sharing, undoing edits) still needs the admin password.")),
    h("section.card", h("h2", "New browsers"), mode),
    h("section.card", h("h2", "Who can upload"), uploadMode, h("p.muted", "Admin browsers can always upload. Anyone who can upload can also rotate photos and run face finding.")),
    h("section.card", h("h2", "Camera date and location on upload"), uploadExif, exifNote),
    h("nav.tool-jump", jump("settings", "sharing", "Sharing", sharingS.d), jump("settings", "alerts", "Alerts", alertsS.d)),
    sharingS.d, alertsS.d);
  if (open) body.querySelector(`[data-section="${open}"]`)?.scrollIntoView({ block: "start" });
  const asking = state.me.admin_waiting?.links;
  if (asking) alertsS.count.append(h("span.count-badge", { title: "Asking to be linked to a person" }, asking));
  await Promise.all([
    sharing(sharingS.inner, (n) => { sharingS.count.textContent = `· ${n} active link${n === 1 ? "" : "s"}`; }).catch((e) => clear(sharingS.inner, h("p.error", e.message))),
    renderAlertsAdmin(alertsS.inner).catch((e) => clear(alertsS.inner, h("p.error", e.message))),
  ]);
}

// Library tools: the batch and maintenance jobs, together. Each shows what it does, how much there is to do, and its button.
// Duplicates and Trash are long lists, so they fold away (their count stays on the line); the jump links at the top open them.
async function tools(body, open) {
  const reindexBtn = h("button", {
    onclick: async () => {
      let after = 0, n = 0;
      reindexBtn.disabled = true;
      while (after !== null) {
        const r = await api("/api/admin/reindex", { method: "POST", body: { after } });
        n += r.done; after = r.next;
        reindexBtn.textContent = `Rebuilt ${n}…`;
      }
      reindexBtn.textContent = `Rebuilt ${n} search entries`;
    },
  }, "Rebuild search index");
  const exportCard = h("section.card", h("h2", "Export all metadata"),
      h("p.muted", "Every photo's metadata (not the image files). For a full archive with the files, run the archive script on the Mac (see README)."),
      h("div.row-buttons", h("button", { onclick: () => downloadAllMetadata("json") }, "Download JSON"), h("button", { onclick: () => downloadAllMetadata("csv") }, "Download CSV")));
  const searchCard = h("section.card", h("h2", "Search"), h("p.muted", "Only needed after restoring the database from a backup."), reindexBtn);
  const dupes = section(open, "dupes", "Duplicates", "Photos that look alike: keep both, or delete one.");
  const trashS = section(open, "trash", "Trash", "Photos people deleted or flagged: restore, or delete for good.");
  const phone = await phoneCopiesCard(), faces = await recheckCard();
  const cards = [["copies", "Phone-size copies", phone], ["faces", "Re-check faces", faces], ["export", "Export", exportCard], ["search", "Search index", searchCard]];
  clear(body,
    h("p.muted", "Jobs for the whole library. Most run in this browser while the page is open."),
    h("nav.tool-jump", jump("tools", "dupes", "Duplicates", dupes.d), jump("tools", "trash", "Trash", trashS.d), ...cards.filter((c) => c[2]).map(([k, label, el]) => jump("tools", k, label, el))),
    dupes.d, trashS.d, ...cards.map((c) => c[2]).filter(Boolean));
  if (open) body.querySelector(`[data-section="${open}"]`)?.scrollIntoView({ block: "start" });
  await Promise.all([
    duplicates(dupes.inner, (r) => { dupes.count.textContent = `· ${r.open ? `${r.open} pair${r.open === 1 ? "" : "s"} to look at` : "none"}${r.unchecked ? `, ${r.unchecked} not checked yet` : ""}`; }).catch((e) => clear(dupes.inner, h("p.error", e.message))),
    trash(trashS.inner, (photos) => { trashS.count.textContent = `· ${photos.length ? `${photos.length} photo${photos.length === 1 ? "" : "s"}` : "empty"}`; }).catch((e) => clear(trashS.inner, h("p.error", e.message))),
  ]);
}


// A folding section inside an admin tab (open when the address says ?open=<key>), and a jump link to one.
function section(open, key, title, blurb) {
  const count = h("span.tool-count");
  const inner = h("div.tool-body", h("p.muted", "Loading…"));
  const d = h("details.tool-section", { "data-section": key }, h("summary", h("strong", title), " ", count, h("small.muted", blurb)), inner);
  d.open = open === key;
  return { d, inner, count };
}
function jump(tab, key, label, el) { return h("a", { href: adminHref(tab, key), onclick: (e) => { e.preventDefault(); if (el.matches("details")) el.open = true; el.scrollIntoView({ block: "start", behavior: "smooth" }); } }, label); }
