// Admin: devices (trust, revert, block, uploads), edit log, trash, settings and exports.
import { api, state, thumbUrl, untilDone } from "./api.js";
import { h, clear, toast, confirmDialog, dialog, timeAgo } from "./ui.js";
import { downloadAllMetadata } from "./download.js";

export async function renderAdminPage(root, tab = "devices") {
  if (!state.me.is_admin) return renderElevate(root);
  const tabs = [["devices", "Devices"], ["edits", "Edit log"], ["sharing", "Sharing"], ["trash", "Trash"], ["settings", "Settings & export"]];
  const body = h("div.admin-body", h("p.muted", "Loading…"));
  clear(root, h("div.page.wide",
    h("h1", "Admin"),
    h("nav.subtabs", tabs.map(([k, label]) => h(`a${k === tab ? ".active" : ""}`, { href: `#/admin/${k}` }, label))),
    body));
  try {
    if (tab === "devices") await devices(body);
    else if (tab === "edits") await edits(body);
    else if (tab === "trash") await trash(body);
    else if (tab === "sharing") await sharing(body);
    else await settings(body);
  } catch (e) { clear(body, h("p.error", e.message)); }
}

function renderElevate(root) {
  const pw = h("input", { type: "password", autocomplete: "current-password", placeholder: "Admin password" });
  const form = h("form.card", {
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
  clear(root, h("div.page", h("h1", "Admin"), form));
}

async function devices(body) {
  const { devices, me } = await api("/api/admin/devices");
  const act = async (d, action, confirmText) => {
    if (confirmText && !(await confirmDialog("Are you sure?", confirmText, "Yes", true))) return;
    try {
      if (action === "revert" || action === "trust") await untilDone(`/api/admin/devices/${d.id}`, { action }, (r) => r.remaining && toast(`Working… ${r.remaining} left`));
      else await api(`/api/admin/devices/${d.id}`, { method: "POST", body: { action } });
      toast("Done");
      devices_();
    } catch (e) { toast(e.message, { error: true }); }
  };
  const devices_ = () => renderAdminPage(body.closest(".page").parentElement, "devices");
  clear(body,
    h("p.muted", state.me.trust_mode === "manual"
      ? "Manual trust: new browsers' edits are provisional until you trust them."
      : "Every browser that signs in is trusted, so its edits count straight away. Untrust a browser to make its future edits provisional, or revert everything it did."),
    h("div.table-wrap", h("table.devices",
      h("thead", h("tr", ["Who", "Status", "Edits", "Last seen", ""].map((t) => h("th", t)))),
      h("tbody", devices.map((d) => h(`tr.${d.status}`,
        h("td", h("strong", d.name || "(no name yet)"), d.id === me ? h("span.tag", "this browser") : null, d.is_admin ? h("span.tag", "admin") : null,
          d.can_upload && !d.is_admin ? h("span.tag", "uploader") : null, h("br"), h("small.muted", shortUa(d.ua))),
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
        ))))))));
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
    if (field === "rotation" && v?.o) return `orientation ${v.o}`;
    if (field === "person" && v && "s" in v) return v.s === "rejected" ? "not a face" : v.p ? state.people.find((p) => p.id === v.p)?.name || `#${v.p}` : "unnamed";
    return typeof v === "object" ? JSON.stringify(v).slice(0, 80) : String(v).slice(0, 80);
  };
  clear(body,
    qs ? h("p", "Showing one browser's edits. ", h("a", { href: "#/admin/edits" }, "Show everyone")) : null,
    list.length ? h("ul.edit-log", list.map((e) => h(`li.${e.status}`,
      e.thumb_key ? h("a", { href: `#/?photo=${e.photo_id}` }, h("img", { src: `/img/${e.thumb_key}`, alt: "", loading: "lazy" })) : h("span.ph", "👤"),
      h("div",
        h("strong", e.author_name || e.device_name || "Someone"), ` changed ${e.entity === "person" ? `person “${e.person_name}” ` : e.entity === "face" ? "a face" : ""}${e.entity === "face" ? "" : e.field}: `,
        h("span.old", val(e.old_value, e.field)), " → ", h("span.new", val(e.new_value, e.field)),
        h("br"), h("small", `${timeAgo(e.created_at)} · ${e.status}`)),
      e.status !== "reverted" ? h("button", {
        onclick: async () => { try { await api(`/api/admin/edits/${e.id}/revert`, { method: "POST" }); toast("Reverted"); edits(body); } catch (err) { toast(err.message, { error: true }); } },
      }, "Revert") : null))) : h("p.muted", "No edits yet."));
}

async function sharing(body) {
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
  const revoke = async (l) => {
    if (!(await confirmDialog("Turn off this link?", `Made by ${l.author_name || l.device_name || "someone"}${l.label ? ` for “${l.label}”` : ""}. Anyone using it loses access within a minute.`, "Turn off", true))) return;
    try { await api(`/api/shares/${l.id}/revoke`, { method: "POST" }); toast("Link turned off"); sharing(body); } catch (e) { toast(e.message, { error: true }); }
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

async function trash(body) {
  const { photos } = await api("/api/photos?trash=1&sort=added");
  clear(body,
    h("p.muted", "Photos people deleted (hidden) or flagged (still visible). Restore them, or delete them permanently."),
    photos.length ? h("div.trash", photos.map((r) => {
      const [id, hash, , , , , , flags] = r;
      return h("div.trash-item",
        h("a", { href: `#/?photo=${id}&trash=1` }, h("img", { src: thumbUrl(hash), alt: "", loading: "lazy" })),
        h("small", flags & 4 ? "In trash" : "Flagged"),
        h("div",
          h("button", { onclick: async () => { await api(`/api/admin/photos/${id}/restore`, { method: "POST" }); toast("Restored"); trash(body); } }, flags & 4 ? "Restore" : "Keep"),
          flags & 4 ? h("button.danger", {
            onclick: async () => {
              if (!(await confirmDialog("Delete permanently?", "The photo and its files are erased from storage. This can't be undone.", "Delete forever", true))) return;
              try { await api(`/api/admin/photos/${id}/purge`, { method: "POST", body: { confirm: true } }); toast("Deleted permanently"); trash(body); }
              catch (e) { toast(e.message, { error: true }); }
            },
          }, "Delete forever") : h("button.danger", {
            onclick: async () => { await api(`/api/photos/${id}/edit`, { method: "POST", body: { deleted: { value: true } } }); toast("Moved to trash"); trash(body); },
          }, "Move to trash")));
    })) : h("p.muted", "The trash is empty."));
}

async function settings(body) {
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
  clear(body,
    h("section.card", h("h2", "Warm-up mode"), warm, warmNote,
      h("p.muted", "Either way, this Admin page (devices, settings, trash, sharing, undoing edits) still needs the admin password.")),
    h("section.card", h("h2", "New browsers"), mode),
    h("section.card", h("h2", "Who can upload"), uploadMode, h("p.muted", "Admin browsers can always upload. Anyone who can upload can also rotate photos and run face finding.")),
    h("section.card", h("h2", "Camera date and location on upload"), uploadExif, exifNote),
    h("section.card", h("h2", "Export all metadata"),
      h("p.muted", "Every photo's metadata (not the image files). For a full archive with the files, run the archive script on the Mac (see README)."),
      h("div.row-buttons", h("button", { onclick: () => downloadAllMetadata("json") }, "Download JSON"), h("button", { onclick: () => downloadAllMetadata("csv") }, "Download CSV"))),
    h("section.card", h("h2", "Search"), h("p.muted", "Only needed after restoring the database from a backup."), reindexBtn));
}
