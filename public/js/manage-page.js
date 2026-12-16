// Manage: the tools anyone who can upload may use, a page of More (#/manage; addresses and old redirects: lib/manage-tabs.js).
// One row per tool, in the same shape as Admin's tool rows: what it does, how much there is to do (coloured by role), a button.
// Duplicates, Copy requests and Phone-size copies open a page of their own (#/manage/<tool>) with the long lists. Admins use
// this page too; the few parts only an admin may change (the phone-size copy setting) say so for everyone else.
import { api, state, imgUrl, thumbUrl } from "./api.js";
import { h, clear, toast, fmtBytes, timeAgo, icon, confirmDialog } from "./ui.js";
import { downloadAllMetadata } from "./download.js";
import { phoneCopiesCard } from "./midcopies.js";
import { renderRequests } from "./requests.js";
import { recheckAll, recheckCount, onScanProgress, isScanning } from "./faces.js";
import { drawHub } from "./hub.js";
import { MANAGE_TITLES, manageRoute, canManage, canFix, TRUSTED_ONLY } from "./lib/manage-tabs.js";
import { rowsCard, statusRow, statusChip } from "./lib/rows.js";
import { fileRow, editFileDialog, uploadOne, ACCEPT } from "./files.js";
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
    else if (r.view === "edits") await myEdits(body);
    else if (r.view === "files") await filesPage(body);
    else clear(body, await phoneCopiesCard());
  } catch (e) { clear(body, h("p.error", e.message)); }
}

// ---------- the list ----------
const statusChipFor = ([text, role]) => statusChip(text, role);
async function tools(body, row) {
  const go = (tool, label, enabled = true) => enabled ? h("a.button", { href: `#/manage/${tool}` }, label) : h("button", { type: "button", disabled: true }, label);
  const fix = canFix(state.me); // changing or replacing photos that are already there needs a trusted browser (the server checks too)
  const [dupes, copies, faces, facets, deleted, mine, filesInfo] = await Promise.allSettled([api("/api/dupes"), fix ? api("/api/mid/todo?after=1e15") : Promise.reject(new Error("trusted only")), recheckCount(), api("/api/facets", { quiet: true }), fix ? api("/api/photos?trash=1&sort=added") : Promise.reject(new Error("trusted only")), api("/api/edits/mine", { quiet: true }), api("/api/files?view=totals", { quiet: true })]);
  const failed = (r) => r.status === "rejected" ? ["Couldn't check", "neutral"] : null;
  const untrusted = [TRUSTED_ONLY, "neutral"];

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
    hint: t ? [`${t.spec.edge} px at quality ${t.spec.quality}. `, state.me.is_admin ? h("a", { href: "#/manage/copies" }, "Try other settings") : null] : "The smaller copy the viewer shows first.",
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
  else if (!fix) clear(facesStatus, statusChipFor(untrusted));
  else redraw({ running: isScanning(), done: 0, total: n });

  const exportRow = statusRow({ key: "export", name: "Export all metadata", hint: "Every photo's details, not the image files.",
    more: "For a full archive with the files, run the archive script on the Mac (see README).",
    actions: [h("button", { type: "button", onclick: () => downloadAllMetadata("json") }, icon("download"), "JSON"), h("button", { type: "button", onclick: () => downloadAllMetadata("csv") }, icon("download"), "CSV")] });

  // Deleted photos: restore one that was deleted by mistake. Trusted browsers and the admin only; photos flagged for deletion (an
  // untrusted browser's request) are the admin's to decide, in Admin → Trash.
  const nDeleted = (deleted.value?.photos || []).filter((r) => r[7] & 4).length; // flagged ones are Admin → Trash's
  const deletedRow = fix ? statusRow({ key: "deleted", name: "Deleted photos", hint: "Photos someone deleted: bring one back.",
    status: failed(deleted) || (nDeleted ? [`${nDeleted} deleted`, "neutral"] : ["None", "neutral"]), actions: [go("deleted", "Open", nDeleted > 0)] }) : null;
  // My edits: what this browser changed today, with Undo for the last few minutes (the save pill's own Undo, on a list).
  const m = mine.value?.edits || [], nUndo = m.filter((e) => e.undo).length;
  const editsRow = statusRow({ key: "edits", name: "My edits", hint: `What this browser changed today. Undo works for ${mine.value?.minutes || 10} minutes; after that, ask the admin.`,
    status: failed(mine) || (nUndo ? [`${nUndo} can be undone`, "attention"] : m.length ? [`${m.length} today`, "neutral"] : ["None today", "neutral"]), actions: [go("edits", "Open", m.length > 0)] });
  // Files: PDFs, scans and documents attached to stories. The admin's waiting files and deletion queue show as work to do.
  const ft = filesInfo.value?.totals;
  const waiting = (ft?.pending || 0) + (ft?.marked || 0);
  const filesRow = statusRow({ key: "files", name: "Files", hint: "PDFs, scans, documents and RAW files attached to stories.",
    status: failed(filesInfo) || (waiting ? [`${ft.pending ? `${ft.pending} waiting` : ""}${ft.pending && ft.marked ? ", " : ""}${ft.marked ? `${ft.marked} to delete` : ""}`, "attention"] : [ft.count ? `${ft.count} file${ft.count === 1 ? "" : "s"}, ${fmtBytes(ft.bytes)}` : "None yet", "neutral"]),
    actions: [go("files", waiting ? "Review" : "Open")] });
  clear(body, rowsCard(null, dupesRow, requestsRow, copiesRow, facesRow, deletedRow, editsRow, filesRow, exportRow));
  if (row) body.querySelector(`[data-row="${row}"]`)?.scrollIntoView({ block: "start" });
}

// ---------- Files ----------
// Every file on the site: who added it, where it is used, and for the admin the ones waiting to be accepted and the deletion queue
// (replaced files wait there until the admin empties it).
async function filesPage(body) {
  const admin = state.me.is_admin;
  let view = "all", text = "";
  const search = h("input", { type: "search", placeholder: "Search files", "aria-label": "Search files", autocomplete: "off" });
  const tabs = h("nav.seg", { "aria-label": "Which files" });
  const list = h("ul.rows.file-list");
  const sum = h("p.muted", { role: "status" });
  const upload = h("input", { type: "file", multiple: true, accept: ACCEPT, "aria-label": "Upload files" });
  const VIEWS = [["all", "All"], ["unattached", "Not attached"], ...(admin ? [["pending", "Waiting"], ["marked", "Deletion queue"]] : [])];
  const act = async (f, action, done) => { try { await api(`/api/files/${f.id}/admin`, { method: "POST", body: { action } }); toast(done); load(); } catch (e) { toast(e.message, { error: true }); } };
  let seq = 0;
  async function load() {
    const mine = ++seq;
    clear(tabs, VIEWS.map(([k, label]) => h("button", { type: "button", "aria-pressed": String(view === k), onclick: () => { view = k; load(); } }, label)));
    try {
      const r = await api(`/api/files?view=${view}${text ? `&q=${encodeURIComponent(text)}` : ""}`);
      if (mine !== seq) return;
      const t = r.totals;
      sum.textContent = `${t.count} file${t.count === 1 ? "" : "s"}, ${fmtBytes(t.bytes)}${t.cap ? ` of ${fmtBytes(t.cap)} allowed` : ""}.`;
      clear(list, r.files.length ? r.files.map((f) => fileRow(f, [
        r.can_write && view !== "marked" ? h("button", { type: "button", onclick: async () => { if (await editFileDialog(f)) load(); } }, "Edit") : null,
        admin && f.status === "pending" ? h("button.primary", { type: "button", onclick: () => act(f, "accept", "Accepted") }, "Accept") : null,
        admin && (f.marked || f.trashed) ? h("button", { type: "button", onclick: () => act(f, "keep", "Kept") }, "Keep") : null,
        admin && f.links === 0 ? h("button.danger", { type: "button", onclick: async () => { if (await confirmDialog("Delete this file for good?", `“${f.name}” is erased from storage. This can't be undone.`, "Delete forever", true)) act(f, "purge", "Deleted"); } }, "Delete forever") : null,
      ].filter(Boolean))) : [h("li.muted", view === "marked" ? "The queue is empty." : view === "pending" ? "Nothing is waiting." : "No files here.")]);
      if (admin && view === "marked" && r.files.length) list.after(emptyBtn(r.files.length));
      else list.parentNode?.querySelector(".empty-queue")?.remove();
    } catch (e) { if (mine === seq) clear(list, h("li.error", e.message)); }
  }
  const emptyBtn = (n) => { list.parentNode?.querySelector(".empty-queue")?.remove(); return h("p.empty-queue", h("button.danger", { type: "button", onclick: async () => {
    if (!(await confirmDialog(`Delete ${n} file${n === 1 ? "" : "s"} for good?`, "They are erased from storage. This can't be undone.", "Delete forever", true))) return;
    try { const r = await api("/api/files/purge-marked", { method: "POST" }); toast(`Deleted ${r.deleted}`); load(); } catch (e) { toast(e.message, { error: true }); }
  } }, `Empty the queue (${n})`)); };
  let timer = 0;
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { text = search.value.trim(); load(); }, 300); });
  upload.addEventListener("change", async () => {
    const files = [...upload.files]; upload.value = "";
    for (const file of files) { try { const r = await uploadOne(file); toast(r.existed ? `${file.name} is already here` : `Added ${file.name}`); } catch (e) { toast(e.message, { error: true, ms: 7000 }); } }
    load();
  });
  clear(body, state.me.can_upload || admin ? h("label.field", h("span.lbl", "Add a file"), upload, h("small.muted", "PDFs, documents, scans, ZIP and RAW files, up to 90 MB each. Attach it to a story from the story.")) : null,
    sum, tabs, h("label.field.story-search", h("span.sr-only", "Search files"), search), list);
  await load();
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

// ---------- My edits ----------
// This browser's own edits from today (GET /api/edits/mine), newest first. Undo is the save pill's own (POST /api/edits/undo):
// only for a photo's details and a face's name, within its time limit, and only while nobody has changed the same thing since.
const DESCRIBE = { caption: "caption", date_text: "date", place: "place", city: "town", state: "state", country: "country", geo: "map position", people: "people", tags: "tags", deleted: "deleted", rotation: "turned" };
async function myEdits(body) {
  const { edits, minutes } = await api("/api/edits/mine");
  const short = (v) => { try { v = JSON.parse(v); } catch {} if (v == null || v === "") return "—"; if (Array.isArray(v)) return `${v.length} item${v.length === 1 ? "" : "s"}`; return typeof v === "object" ? "changed" : String(v).slice(0, 60); };
  const what = (e) => e.entity === "face" ? (e.field === "person" ? "Named or dismissed a face" : `Face: ${e.field}`)
    : e.entity === "photo" ? (e.field === "people" ? "Changed who is in a photo" : `Photo ${DESCRIBE[e.field] || e.field}: ${short(e.new_value)}`)
    : e.entity === "person" && e.field === "merged" ? (() => { let v = null; try { v = JSON.parse(e.new_value); } catch {} return `Merged ${v?.from_name || e.person_name || "someone"} into ${v?.name || "someone else"}`; })()
    : e.entity === "person" ? `${e.person_name || "A person"}: ${e.field === "aliases" ? "also known as" : e.field}`
    : `${e.entity.replace("_", " ")} ${e.field}`;
  const undo = async (e, btn) => {
    btn.disabled = true;
    try { await api("/api/edits/undo", { method: "POST", body: { ids: [e.id] } }); toast("Undone"); await myEdits(body); }
    catch (err) { btn.disabled = false; toast(err.message, { error: true }); }
  };
  clear(body,
    h("p.muted", `Changes made in this browser today. Undo takes one back for ${minutes} minutes after it was made, if nobody has changed the same thing since. After that, or for other kinds of change, the admin can take it back from the Edit log.`),
    edits.length ? h("ul.edit-log.my-edits", edits.map((e) => h(`li.${e.status}`,
      e.thumb_key ? h("a", { href: `#/?photo=${e.photo_id}` }, h("img", { src: imgUrl(e.thumb_key), alt: "", loading: "lazy" })) : h("span.ph", icon("edit")),
      h("div", h("span.new", what(e)), h("br"), h("small", `${timeAgo(e.created_at.replace(" ", "T") + "Z")}${e.status === "reverted" ? " · undone" : e.status === "provisional" ? " · waiting for the admin" : ""}`)),
      e.undo ? h("button", { type: "button", onclick: (ev) => undo(e, ev.currentTarget) }, "Undo") : null))) : h("p.muted", "No edits from this browser today."));
}
