// Files that aren't photos, in the browser (src/files.js is the other half): uploading one, a row for it, attaching files to a story
// (or person), replacing one, and the small editor for a file's name and note. The Manage → Files page is in manage-page.js.
import { api, state } from "./api.js";
import { h, clear, toast, attempt, dialog, confirmDialog, icon, fmtBytes } from "./ui.js";
import { viewersToggle } from "./viewers-toggle.js";
import { FILE_TYPES, MAX_FILE_BYTES, KIND_LABEL, fileExt } from "./lib/filetypes.js";

/** For an <input type=file accept=…>: every allowed extension. */
export const ACCEPT = Object.keys(FILE_TYPES).map((e) => `.${e}`).join(",");

/** For choosing a photo's RAW file: just the RAW extensions. */
export const RAW_ACCEPT = Object.keys(FILE_TYPES).filter((e) => FILE_TYPES[e].kind === "raw").map((e) => `.${e}`).join(",");

const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");

/** Upload one file (checked here first, so a big wrong file isn't sent for nothing). Resolves { id, status, existed, name }; throws a sentence. */
export async function uploadOne(file) {
  const ext = fileExt(file.name);
  if (!FILE_TYPES[ext]) throw new Error(`${file.name}: that kind of file isn't allowed here. Allowed: PDFs, documents, spreadsheets, text, scans, ZIP and RAW photo files.`);
  if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} is ${fmtBytes(file.size)}; the limit is 90 MB.`);
  if (!file.size) throw new Error(`${file.name} is empty.`);
  const sha = hex(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
  try {
    const r = await api(`/api/files/${sha}?ext=${ext}&name=${encodeURIComponent(file.name)}`, { method: "PUT", body: file });
    return { ...r, name: file.name };
  } catch (e) { throw new Error(`${file.name}: ${e.message}`); }
}

/**
 * The photo's RAW in the raw archive (the cheap storage the admin's script fills), or null. Null too when it is the same file as the RAW
 * attached beside the photo (same name and size): that one is shown instead, and is the one downloaded.
 */
export function archivedRaw(photo) {
  const a = photo.raw_archive, r = photo.raw;
  if (!a) return null;
  return r && r.name.toLowerCase() === String(a.name).toLowerCase() && r.bytes === a.bytes ? null : a;
}
export const rawArchiveUrl = (photo) => `/api/photos/${photo.id}/raw-archive`;

/**
 * The photo's RAW file, in its details: the one place a RAW is downloaded from (the download row has the photo's sizes only).
 *  - None: one line by the heading, "None · Attach RAW" (a link), for people who can upload; nothing for anyone else.
 *  - Attached (a file kept beside the photo, in the site's own bucket): Download (with its size), Replace… and Remove.
 *    Replacing only ever swaps the attached file; the RAW archive is never touched (the site can only read it).
 *  - Only in the RAW archive (put there by the admin's script): Download (with its size), and an ⓘ saying it is kept in a separate archive. Nothing to
 *    replace or attach, so nothing can look like it changes the archive. (The section is headed "RAW file", so the buttons don't repeat it.)
 *  - Both: the attached one is downloaded; the ⓘ says the archive holds a copy, or a line links the archived file when it is a different one.
 * `canAttach` (people who can upload) adds and replaces; `canRemove` (also trusted browsers) takes it off. `onChange` redraws the details.
 */
export function rawField(photo, { canAttach, canRemove, onChange }) {
  const raw = photo.raw, archived = archivedRaw(photo), inArchive = !!photo.raw_archive;
  if (!raw && !inArchive && !canAttach) return null;
  const target = { kind: "photo", id: photo.id };
  const status = h("small.muted", { role: "status", "aria-live": "polite" });
  const input = h("input", { type: "file", accept: RAW_ACCEPT, hidden: true, "aria-label": "Choose the RAW file" });
  const attach = h("button", { type: "button", onclick: () => input.click() }, raw ? "Replace…" : "Attach RAW…");
  const mayReplace = !raw || canReplaceFiles();
  input.addEventListener("change", async () => {
    const file = input.files[0];
    input.value = "";
    if (!file) return;
    attach.disabled = true;
    status.textContent = `Uploading ${file.name}…`;
    try {
      if (FILE_TYPES[fileExt(file.name)]?.kind !== "raw") throw new Error(`${file.name} isn't a RAW file. Other files go in a story's Files.`);
      const up = await uploadOne(file);
      await api("/api/file-links", { method: "POST", body: { target, add: [up.id] } });
      toast(raw ? "RAW replaced" : "RAW attached");
      onChange();
    } catch (e) { status.textContent = ""; attach.disabled = false; toast(e.message, { error: true, ms: 7000 }); }
  });
  const shown = raw || photo.raw_archive; // what Download gets
  // The size goes inside the button, like the photo's sizes; the file's name is in the tooltip and in what is downloaded.
  const download = shown ? h("a.button.dl-btn", { href: raw ? `/api/files/${raw.id}/download` : rawArchiveUrl(photo), download: "", title: shown.name,
    "aria-label": `Download the RAW file, ${shown.name}, ${fmtBytes(shown.bytes)}` }, h("span", icon("download"), "Download"), h("small", fmtBytes(shown.bytes))) : null;
  // Where the RAW is kept, behind an ⓘ by the heading: hovered on a computer (data-tip), tapped on a phone (a toast).
  const where = !raw && inArchive ? "Kept in a separate archive." : raw && inArchive && !archived ? "A copy is also kept in a separate archive." : null;
  const info = where ? h("button.raw-info", { type: "button", "data-tip": where, "aria-label": where, onclick: () => toast(where) }, icon("info")) : null;
  // No RAW: one short line by the heading ("None · Attach RAW") instead of a big button for something rarely used.
  if (!raw && !inArchive) {
    attach.className = "link raw-attach";
    attach.textContent = "Attach RAW";
    return h("div.field.raw-field", h("span.lbl-row", h("span.lbl", "RAW file"), h("small.muted.raw-none", "None"), h("small.muted", "·"), attach), input, status);
  }
  return h("div.field.raw-field", h("span.lbl-row", h("span.lbl", "RAW file"), info, raw?.pending ? h("span.status-chip.attention", "Waiting for the admin") : null),
    raw && archived ? h("small.muted", "A separate archive also holds a different RAW, ", h("a.link", { href: rawArchiveUrl(photo), download: "" }, `${archived.name} (${fmtBytes(archived.bytes)})`), ".") : null,

    !mayReplace && canAttach && raw ? h("small.muted", "Only a trusted browser or the admin can replace a RAW file.") : null,
    h("div.raw-actions", download, canAttach && mayReplace && !(inArchive && !raw) ? attach : null, raw && canRemove ? h("button", { type: "button", onclick: async () => {
      try { await api("/api/file-links", { method: "POST", body: { target, remove: [raw.id] } }); toast("RAW taken off this photo (it is still under Files)"); onChange(); }
      catch (e) { toast(e.message, { error: true }); }
    } }, "Remove") : null, input), status);
}

/** Whether this browser's changes are taken at face value (the admin, or a trusted browser): only those may swap one file for another. */
export const canReplaceFiles = () => !!(state.me.is_admin || state.me.status === "trusted");

/** One file as a row: its name (a download), what it is, and the buttons its caller wants (`actions`). */
export function fileRow(f, actions = []) {
  const chips = [
    f.status === "pending" ? h("span.status-chip.attention", f.mine ? "Waiting for the admin" : "Waiting for review") : null,
    f.flagged ? h("span.status-chip.attention", `Delete asked by ${f.flagged}`) : null,
    f.trashed ? h("span.status-chip.attention", "In the trash") : f.marked ? h("span.status-chip.attention", "Replaced: queued for deletion") : null,
    f.provisional ? h("span.status-chip.attention", "Edited, waiting for review") : null,
    f.kind === "archive" ? h("span.status-chip.neutral", "Check what's inside before opening") : null];
  return h("li.file-row",
    h("span.file-icon", icon("file")),
    h("span.file-main",
      h("a.file-name", { href: `/api/files/${f.id}/download`, "aria-label": `Download ${f.name}, ${KIND_LABEL[f.kind] || f.kind}, ${fmtBytes(f.bytes)}` }, f.name),
      h("small.muted", [KIND_LABEL[f.kind] || f.kind, fmtBytes(f.bytes), f.by ? `added by ${f.by}` : null].filter(Boolean).join(" · ")),
      f.note ? h("small.file-note", f.note) : null,
      chips.some(Boolean) ? h("span.file-chips", chips) : null,
      // The admin decides what people with a view-only link may download: an accepted file, once it is attached to something they can read.
      state.me.is_admin && f.viewers !== undefined && f.status === "live" && !f.trashed && !f.marked
        ? viewersToggle({ checked: f.viewers, hint: f.links ? "Offered on view-only links where its story or biography is shown." : "", save: async (on) => { await api(`/api/files/${f.id}`, { method: "POST", body: { viewers: on } }); f.viewers = on; } }) : null),
    h("span.file-actions", actions));
}

/** Rename a file, change its note, or delete it. Resolves true when something changed. */
export async function editFileDialog(f) {
  const name = h("input", { type: "text", value: f.name, maxlength: 120, autocomplete: "off" });
  const note = h("input", { type: "text", value: f.note || "", maxlength: 160, placeholder: "e.g. Grandpa's discharge papers, 1946", autocomplete: "off" });
  const r = await dialog("File", h("div", h("label.field", h("span.lbl", "Name"), name), h("label.field", h("span.lbl", "Note (optional)"), note)),
    [{ label: "Delete this file", value: "delete", danger: true }, { label: "Cancel", value: false }, { label: "Save", value: "save", primary: true }], { onOpen: () => name.select() });
  if (!r) return false;
  try {
    if (r === "delete") {
      if (!(await confirmDialog("Delete this file?", state.me.status === "trusted" || state.me.is_admin ? "It goes to the trash, where the admin can bring it back." : "It is flagged for deletion. The admin decides.", "Delete", true))) return false;
      await api(`/api/files/${f.id}`, { method: "POST", body: { delete: true } });
      toast("Deleted");
    } else {
      const res = await api(`/api/files/${f.id}`, { method: "POST", body: { name: name.value, note: note.value } });
      toast(res.changed ? "Saved" : "Nothing changed");
    }
    return true;
  } catch (e) { toast(e.message, { error: true }); return false; }
}

/**
 * Choose files to attach: upload new ones, or pick ones already on the site. Resolves true when something was attached.
 * `target` is { kind: "story"|"person", id }. `have` are the ids already attached (not offered again).
 */
export async function attachFilesDialog(target, have = []) {
  const picked = new Map(); // id -> name
  const input = h("input", { type: "file", multiple: true, accept: ACCEPT, "aria-label": "Choose files to upload" });
  const progress = h("p.muted", { role: "status", "aria-live": "polite" }, "PDFs, documents, scans, ZIP and RAW files, up to 90 MB each.");
  const q = h("input", { type: "search", placeholder: "Search files already here", "aria-label": "Search files", autocomplete: "off" });
  const list = h("ul.rows.file-list", h("li.muted", "Loading…"));
  const chosen = h("p.muted", { "aria-live": "polite" });
  const drawChosen = () => { chosen.textContent = picked.size ? `Chosen: ${[...picked.values()].join(", ")}` : ""; };
  let timer = 0, seq = 0;
  const load = async () => {
    const mine = ++seq;
    try {
      const r = await api(`/api/files${q.value.trim() ? `?q=${encodeURIComponent(q.value.trim())}` : ""}`);
      if (mine !== seq) return;
      const rows = r.files.filter((f) => !have.includes(f.id)).slice(0, 40);
      clear(list, rows.length ? rows.map((f) => fileRow(f, [h("button", { type: "button", "aria-pressed": String(picked.has(f.id)), onclick: (e) => {
        if (picked.has(f.id)) picked.delete(f.id); else picked.set(f.id, f.name);
        e.currentTarget.setAttribute("aria-pressed", String(picked.has(f.id))); e.currentTarget.textContent = picked.has(f.id) ? "Chosen" : "Choose"; drawChosen();
      } }, picked.has(f.id) ? "Chosen" : "Choose")])) : [h("li.muted", q.value.trim() ? "No files match." : "No other files yet.")]);
    } catch (e) { if (mine === seq) clear(list, h("li.muted", e.message)); }
  };
  q.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(load, 300); });
  input.addEventListener("change", async () => {
    const files = [...input.files];
    input.value = "";
    for (const [i, file] of files.entries()) {
      progress.textContent = `Uploading ${file.name} (${i + 1} of ${files.length})…`;
      try { const r = await uploadOne(file); picked.set(r.id, file.name); }
      catch (e) { toast(e.message, { error: true, ms: 7000 }); }
    }
    progress.textContent = "Done. Press Attach, or add more.";
    drawChosen(); load();
  });
  const ok = await dialog("Attach files", h("div.file-dialog", state.me.can_upload || state.me.is_admin ? h("label.field", h("span.lbl", "Upload a file"), input, progress) : null,
    h("label.field", h("span.lbl", "Or one that's already here"), q), list, chosen),
  [{ label: "Cancel", value: false }, { label: "Attach", value: true, primary: true }], { onOpen: load, check: () => (picked.size ? null : ["Choose a file first", q]) });
  if (!ok) return false;
  try { await api("/api/file-links", { method: "POST", body: { target, add: [...picked.keys()] } }); toast(`Attached ${picked.size === 1 ? "the file" : `${picked.size} files`}`); return true; }
  catch (e) { toast(e.message, { error: true }); return false; }
}

/** Swap a file for a newer one: the new file takes its place and the old one is queued for the admin to delete. Resolves true when done. */
export async function replaceFileDialog(target, f) {
  const input = h("input", { type: "file", accept: `.${f.ext}`, "aria-label": "Choose the newer file" });
  const ok = await dialog("Replace this file", h("div", h("p", `Choose the newer version of “${f.name}”. It takes its place here.`),
    h("p.muted", "The old file isn't deleted straight away: it waits in a queue for the admin to empty, and Undo brings it back until then."), h("label.field", h("span.lbl", "Newer file"), input)),
  [{ label: "Cancel", value: false }, { label: "Replace", value: true, primary: true }], { check: () => (input.files[0] ? null : ["Choose the newer file first", input]) });
  if (!ok) return false;
  const file = input.files[0];
  try {
    const up = await uploadOne(file);
    if (up.id === f.id) { toast("That is the same file", { error: true }); return false; }
    await api("/api/file-links", { method: "POST", body: { target, replace: { from: f.id, to: up.id } } });
    toast("Replaced");
    return true;
  } catch (e) { toast(e.message, { error: true }); return false; }
}

/**
 * The Files part of a story's (or person's) page: its files with Download, and for writers Attach, Replace, Edit and Remove.
 * `onChange` is called after a change so the caller can draw the part again.
 */
export async function filesSection(target, { canWrite, heading = "Files" } = {}) {
  const box = h("section.story-links.files-section");
  const draw = async () => {
    let r;
    try { r = await api(`/api/files?target=${target.kind}:${target.id}`); } catch { clear(box); return; }
    const ids = r.files.map((f) => f.id);
    const again = () => draw();
    const rows = r.files.map((f) => fileRow(f, canWrite ? [
      h("button", { type: "button", onclick: async () => { if (await editFileDialog(f)) again(); } }, "Edit"),
      canReplaceFiles() ? h("button", { type: "button", onclick: async () => { if (await replaceFileDialog(target, f)) again(); } }, "Replace") : null,
      h("button", { type: "button", "aria-label": `Take ${f.name} off`, onclick: async () => {
        try { await api("/api/file-links", { method: "POST", body: { target, remove: [f.id] } }); toast("Taken off"); again(); } catch (e) { toast(e.message, { error: true }); }
      } }, "Remove")] : []));
    clear(box, r.files.length || canWrite ? [h("h2", `${heading}${r.files.length ? ` (${r.files.length})` : ""}`),
      r.files.length ? h("ul.rows.file-list", rows) : h("p.muted", "No files yet."),
      canWrite ? h("p", h("button", { type: "button", onclick: async () => { if (await attachFilesDialog(target, ids)) again(); } }, icon("upload"), "Attach a file")) : null] : []);
  };
  await draw();
  return box;
}

// ---------- the admin's views of every file ----------
/** The buttons for a file in the trash (the admin's): bring it back, or delete it for good (a flag is approved by moving it to the trash first). */
function trashActions(f, reload) {
  const run = async (button, path, body, done) => { if (await attempt(() => api(path, { method: "POST", body }), { done, button })) reload(); };
  const act = (button, action, done) => run(button, `/api/files/${f.id}/admin`, { action }, done);
  const flagOnly = f.flagged && !f.trashed && !f.marked;
  return [
    h("button", { type: "button", onclick: (e) => act(e.currentTarget, "keep", flagOnly ? "Kept" : "Restored") }, flagOnly ? "Keep" : "Restore"),
    flagOnly
      ? h("button.danger", { type: "button", onclick: (e) => run(e.currentTarget, `/api/files/${f.id}`, { delete: true }, "Moved to trash") }, "Move to trash")
      : h("button.danger", { type: "button", onclick: async ({ currentTarget: button }) => { if (await confirmDialog("Delete this file for good?", `“${f.name}” is erased from storage. This can't be undone.`, "Delete forever", true)) act(button, "purge", "Deleted"); } }, "Delete forever")];
}

/** The files in the trash, with Empty the trash (deleted and replaced files; a flag is still the admin's to decide). Used by Admin → Trash and the Files page. */
export async function trashFiles(box) {
  const draw = async () => {
    let r;
    try { r = await api("/api/files?view=trash"); } catch (e) { clear(box, h("p.error", e.message)); return; }
    const n = r.files.filter((f) => f.trashed || f.marked).length;
    clear(box,
      r.files.length ? h("ul.rows.file-list", r.files.map((f) => fileRow(f, trashActions(f, draw)))) : h("p.muted", "No files in the trash."),
      n ? h("p", h("button.danger", { type: "button", onclick: async () => {
        if (!(await confirmDialog(`Delete ${n} file${n === 1 ? "" : "s"} for good?`, "They are erased from storage. This can't be undone.", "Delete forever", true))) return;
        try { const res = await api("/api/files/purge-marked", { method: "POST" }); toast(`Deleted ${res.deleted}`); draw(); } catch (e) { toast(e.message, { error: true }); }
      } }, `Empty the trash (${n})`)) : null);
  };
  await draw();
}

/**
 * Every file on the site (Manage → Files and Admin → Files): who added it and where it is used, a search, and Add a file. For the admin also
 * Waiting (accept) and Trash (deleted files, flagged ones and replaced ones queued for deletion).
 */
export async function renderFilesPage(body) {
  const admin = state.me.is_admin;
  let view = "all", text = "";
  const search = h("input", { type: "search", placeholder: "Search files", "aria-label": "Search files", autocomplete: "off" });
  const tabs = h("nav.seg.seg-full", { "aria-label": "Which files" });
  const list = h("div");
  const sum = h("p.muted", { role: "status" });
  const upload = h("input", { type: "file", multiple: true, accept: ACCEPT, "aria-label": "Upload files" });
  const VIEWS = [["all", "All"], ["unattached", "Not attached"], ...(admin ? [["pending", "Waiting"], ["trash", "Trash"]] : [])];
  const act = async (f, action, done) => { try { await api(`/api/files/${f.id}/admin`, { method: "POST", body: { action } }); toast(done); load(); } catch (e) { toast(e.message, { error: true }); } };
  let seq = 0;
  async function load() {
    const mine = ++seq;
    clear(tabs, VIEWS.map(([k, label]) => h("button", { type: "button", "aria-pressed": String(view === k), onclick: () => { view = k; load(); } }, label)));
    if (view === "trash") { search.closest("label").hidden = true; await trashFiles(list); const t = await api("/api/files?view=totals").catch(() => null); if (t) sum.textContent = totalsText(t.totals); return; }
    search.closest("label").hidden = false;
    try {
      const r = await api(`/api/files?view=${view}${text ? `&q=${encodeURIComponent(text)}` : ""}`);
      if (mine !== seq) return;
      sum.textContent = totalsText(r.totals);
      clear(list, h("ul.rows.file-list", r.files.length ? r.files.map((f) => fileRow(f, [
        r.can_write ? h("button", { type: "button", onclick: async () => { if (await editFileDialog(f)) load(); } }, "Edit") : null,
        admin && f.status === "pending" ? h("button.primary", { type: "button", onclick: () => act(f, "accept", "Accepted") }, "Accept") : null,
      ].filter(Boolean))) : [h("li.muted", view === "pending" ? "Nothing is waiting." : "No files here.")]));
    } catch (e) { if (mine === seq) clear(list, h("p.error", e.message)); }
  }
  const totalsText = (t) => `${t.count} file${t.count === 1 ? "" : "s"}, ${fmtBytes(t.bytes)}${t.cap ? ` of ${fmtBytes(t.cap)} allowed` : ""}.`;
  let timer = 0;
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { text = search.value.trim(); load(); }, 300); });
  upload.addEventListener("change", async () => {
    const files = [...upload.files]; upload.value = "";
    for (const file of files) { try { const r = await uploadOne(file); toast(r.existed ? `${file.name} is already here` : `Added ${file.name}`); } catch (e) { toast(e.message, { error: true, ms: 7000 }); } }
    load();
  });
  clear(body, state.me.can_upload || admin ? h("label.field", h("span.lbl", "Add a file"), upload, h("small.muted", "PDFs, documents, scans, ZIP and RAW files, up to 90 MB each. Attach it to a story from the story. A RAW file goes with its photo: drop it on Upload with the photos, or use Attach RAW in the photo's details.")) : null,
    sum, h("p.muted", h("a", { href: "#/?has=raw" }, "See the photos that have a RAW file")), tabs, h("label.field.story-search", h("span.sr-only", "Search files"), search), list);
  await load();
}
