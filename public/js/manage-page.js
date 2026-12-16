// Manage: the tools anyone who can upload may use, a page of More (#/manage; addresses and old redirects: lib/manage-tabs.js).
// One row per tool, in the same shape as Admin's tool rows: what it does, how much there is to do (coloured by role), a button.
// Duplicates, Copy requests and Phone-size copies open a page of their own (#/manage/<tool>) with the long lists. Admins use
// this page too; the few parts only an admin may change (the phone-size copy setting) say so for everyone else.
import { api, state, imgUrl, thumbUrl } from "./api.js";
import { h, clear, toast, fmtBytes, timeAgo, icon } from "./ui.js";
import { downloadAllMetadata } from "./download.js";
import { phoneCopiesCard } from "./midcopies.js";
import { renderRequests } from "./requests.js";
import { recheckAll, recheckCount, onScanProgress, isScanning } from "./faces.js";
import { drawHub } from "./hub.js";
import { MANAGE_TITLES, manageRoute, canManage, canFix, TRUSTED_NOTE } from "./lib/manage-tabs.js";
import { rowsCard, statusRow, statusChip } from "./lib/rows.js";
import { checkAll, onCheckProgress, isChecking, closeness, reasons, BACKFILL_SOURCES, backfillSource, setBackfillSource } from "./dupes.js";

export async function renderManagePage(root, name = "") {
  const r = manageRoute(name, new URLSearchParams(location.hash.split("?")[1] || "").get("open"));
  if (r.redirect) { location.replace(r.redirect); return; }
  if (!canManage(state.me)) { location.replace("#/more"); return; }
  const sub = r.view && { title: MANAGE_TITLES[r.view], lead: "", back: { href: "#/manage", label: "Manage" } };
  const { body } = drawHub(root, { active: "manage", bodyClass: ".more-body", ...sub });
  try {
    if (!r.view) return await tools(body, r.row);
    if (r.view === "dupes") await duplicates(body);
    else if (r.view === "requests") await renderRequests(body);
    else if (r.view === "deleted") await deletedPhotos(body);
    else clear(body, await phoneCopiesCard());
  } catch (e) { clear(body, h("p.error", e.message)); }
}

// ---------- the list ----------
const statusChipFor = ([text, role]) => statusChip(text, role);
async function tools(body, row) {
  const go = (tool, label, enabled = true) => enabled ? h("a.button", { href: `#/manage/${tool}` }, label) : h("button", { type: "button", disabled: true }, label);
  const fix = canFix(state.me); // changing or replacing photos that are already there needs a trusted browser (the server checks too)
  const [dupes, copies, faces, facets, deleted] = await Promise.allSettled([api("/api/dupes"), fix ? api("/api/mid/todo?after=1e15") : Promise.reject(new Error("trusted only")), recheckCount(), api("/api/facets", { quiet: true }), fix ? api("/api/photos?trash=1&sort=added") : Promise.reject(new Error("trusted only"))]);
  const failed = (r) => r.status === "rejected" ? ["Couldn't check", "neutral"] : null;
  const untrusted = ["Trusted browsers only", "neutral"];

  const d = dupes.value;
  const dupesRow = statusRow({ key: "dupes", name: "Duplicates", hint: "Photos that look alike: keep both, or delete one.",
    status: failed(dupes) || (d.open ? [`${d.open} to check`, "attention"] : d.unchecked ? [`${d.unchecked} not checked yet`, "neutral"] : ["None", "neutral"]),
    actions: [go("dupes", d?.open ? "Review" : "Open", !!(d?.open || d?.unchecked))] });

  const asked = facets.value?.requests ?? state.facets?.requests ?? 0; // fresh, not the count from when the page loaded
  const requestsRow = statusRow({ key: "requests", name: "Copy requests", hint: "Photos someone asked about: a better copy, or keep the slide.",
    status: asked ? [`${asked} open`, "attention"] : ["None", "neutral"], actions: [go("requests", asked ? "Review" : "Open", asked > 0)] });

  const t = copies.value;
  const have = t ? t.total - t.missing - t.outdated : 0;
  const copiesRow = statusRow({ key: "copies", name: "Phone-size copies",
    hint: t ? [`${t.spec.edge} px at quality ${t.spec.quality}. `, state.me.is_admin ? h("a", { href: "#/manage/copies" }, "Try other settings") : null, fix ? null : TRUSTED_NOTE] : "The smaller copy the viewer shows first.",
    status: !fix ? untrusted : failed(copies) || (t.missing || t.outdated ? [`${have} of ${t.total} done`, "attention"] : [`${t.total} of ${t.total} done`, "success"]),
    actions: fix && t && (t.missing || t.outdated) ? [go("copies", "Make copies")] : [] });

  // Re-check faces runs here (its progress is on the pill at the bottom); the button follows it.
  let n = faces.value || 0;
  const start = h("button", { type: "button", onclick: async () => { await recheckAll(); redraw(); } });
  const facesStatus = h("span");
  const facesRow = statusRow({ key: "faces", name: "Re-check faces in turned photos", hint: "Runs in this browser; the face finder loads once (about 13 MB).",
    more: [h("p", "These photos were turned after their faces were found, which can miss faces and weaken matching. Re-checking adds missed faces and refreshes how each face is matched. Names and dismissed faces stay as they are."),
      h("p", "It runs a few photos at a time, and only while this page is open; the first photo takes about a minute. Stop any time with Stop on the pill at the bottom, and start again later: it carries on with the photos still flagged.")],
    status: facesStatus, actions: fix ? [start] : [] });
  const redraw = async (sc = null) => {
    if (!sc) { try { n = await recheckCount(); } catch {} }
    const running = sc ? sc.running : isScanning();
    start.disabled = running || !n;
    start.textContent = running ? "Re-checking…" : "Start";
    clear(facesStatus, statusChipFor(running && sc ? [`${sc.done} of ${sc.total} done`, "neutral"] : n ? [`${n} to re-check`, "attention"] : ["Nothing to re-check", "neutral"]));
  };
  const off = onScanProgress((sc) => { if (!start.isConnected) return off(); redraw(sc); }); // the page was left: stop listening
  if (faces.status === "rejected") clear(facesStatus, statusChipFor(["Couldn't check", "neutral"]));
  else if (!fix) clear(facesStatus, statusChipFor(untrusted), " ", TRUSTED_NOTE);
  else redraw({ running: isScanning(), done: 0, total: n });

  const exportRow = statusRow({ key: "export", name: "Export all metadata", hint: "Every photo's details, not the image files.",
    more: "For a full archive with the files, run the archive script on the Mac (see README).",
    actions: [h("button", { type: "button", onclick: () => downloadAllMetadata("json") }, icon("download"), "JSON"), h("button", { type: "button", onclick: () => downloadAllMetadata("csv") }, icon("download"), "CSV")] });

  // Deleted photos: restore one that was deleted by mistake. Trusted browsers and the admin only; photos flagged for deletion (an
  // untrusted browser's request) are the admin's to decide, in Admin → Trash.
  const nDeleted = (deleted.value?.photos || []).filter((r) => r[7] & 4).length; // flagged ones are Admin → Trash's
  const deletedRow = fix ? statusRow({ key: "deleted", name: "Deleted photos", hint: "Photos someone deleted: bring one back.",
    status: failed(deleted) || (nDeleted ? [`${nDeleted} deleted`, "neutral"] : ["None", "neutral"]), actions: [go("deleted", "Open", nDeleted > 0)] }) : null;
  clear(body, rowsCard(null, dupesRow, requestsRow, copiesRow, facesRow, deletedRow, exportRow));
  if (row) body.querySelector(`[data-row="${row}"]`)?.scrollIntoView({ block: "start" });
}

// ---------- Duplicates ----------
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
      // Undo brings a trashed photo back: for the admin and trusted uploaders. An untrusted browser's flag is the admin's to review.
      const undo = () => api(`/api/photos/${p.id}/restore`, { method: "POST" });
      clear(pair, h("p", `#${p.id} ${gone}${r.edits ? `; its details were copied to #${other.id}` : ""}. `,
        state.me.is_admin || state.me.status === "trusted" ? h("button.link", { type: "button", onclick: async () => { try { await undo(); toast("Restored"); again(); } catch (e) { toast(e.message, { error: true }); } } }, "Undo") : null));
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

// ---------- Deleted photos ----------
// Photos in the trash. The server hands a trusted uploader only the deleted ones (the admin also sees flagged ones, which are
// left to Admin → Trash), and refuses a restore of anything else.
async function deletedPhotos(body) {
  const { photos } = await api("/api/photos?trash=1&sort=added");
  const gone = photos.filter((r) => r[7] & 4);
  const again = () => deletedPhotos(body).catch((e) => clear(body, h("p.error", e.message)));
  clear(body,
    h("p.muted", "Photos someone deleted. Bring one back if it was a mistake; only the admin deletes them for good."),
    gone.length ? h("div.trash", gone.map((r) => {
      const id = r[0];
      return h("div.trash-item",
        h("a", { href: `#/?photo=${id}&trash=1` }, h("img", { src: thumbUrl(r[1]), alt: "", loading: "lazy" })),
        h("div", h("button", { type: "button", onclick: async () => {
          try { await api(`/api/photos/${id}/restore`, { method: "POST" }); toast("Restored"); again(); } catch (e) { toast(e.message, { error: true }); }
        } }, "Restore")));
    })) : h("p.muted", "No deleted photos."));
}
