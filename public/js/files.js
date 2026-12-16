// Files that aren't photos, in the browser (src/files.js is the other half): uploading one, a row for it, attaching files to a story
// (or person), replacing one, and the small editor for a file's name and note. The Manage → Files page is in manage-page.js.
import { api, state } from "./api.js";
import { h, clear, toast, dialog, confirmDialog, icon, fmtBytes } from "./ui.js";
import { FILE_TYPES, MAX_FILE_BYTES, KIND_LABEL, fileExt } from "./lib/filetypes.js";

/** For an <input type=file accept=…>: every allowed extension. */
export const ACCEPT = Object.keys(FILE_TYPES).map((e) => `.${e}`).join(",");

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

/** One file as a row: its name (a download), what it is, and the buttons its caller wants (`actions`). */
export function fileRow(f, actions = []) {
  const chips = [
    f.status === "pending" ? h("span.status-chip.attention", f.mine ? "Waiting for the admin" : "Waiting for review") : null,
    f.flagged ? h("span.status-chip.attention", `Delete asked by ${f.flagged}`) : null,
    f.marked ? h("span.status-chip.attention", "Queued for deletion") : null,
    f.provisional ? h("span.status-chip.attention", "Edited, waiting for review") : null,
    f.kind === "archive" ? h("span.status-chip.neutral", "Check what's inside before opening") : null];
  return h("li.file-row",
    h("span.file-icon", icon("file")),
    h("span.file-main",
      h("a.file-name", { href: `/api/files/${f.id}/download`, "aria-label": `Download ${f.name}, ${KIND_LABEL[f.kind] || f.kind}, ${fmtBytes(f.bytes)}` }, f.name),
      h("small.muted", [KIND_LABEL[f.kind] || f.kind, fmtBytes(f.bytes), f.by ? `added by ${f.by}` : null].filter(Boolean).join(" · ")),
      f.note ? h("small.file-note", f.note) : null,
      chips.some(Boolean) ? h("span.file-chips", chips) : null),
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
  [{ label: "Cancel", value: false }, { label: "Attach", value: true, primary: true }], { onOpen: load });
  if (!ok || !picked.size) return false;
  try { await api("/api/file-links", { method: "POST", body: { target, add: [...picked.keys()] } }); toast(`Attached ${picked.size === 1 ? "the file" : `${picked.size} files`}`); return true; }
  catch (e) { toast(e.message, { error: true }); return false; }
}

/** Swap a file for a newer one: the new file takes its place and the old one is queued for the admin to delete. Resolves true when done. */
export async function replaceFileDialog(target, f) {
  const input = h("input", { type: "file", accept: `.${f.ext}`, "aria-label": "Choose the newer file" });
  const ok = await dialog("Replace this file", h("div", h("p", `Choose the newer version of “${f.name}”. It takes its place here.`),
    h("p.muted", "The old file isn't deleted straight away: it waits in a queue for the admin to empty, and Undo brings it back until then."), h("label.field", h("span.lbl", "Newer file"), input)),
  [{ label: "Cancel", value: false }, { label: "Replace", value: true, primary: true }]);
  if (!ok) return false;
  const file = input.files[0];
  if (!file) { toast("Choose the newer file first", { error: true }); return false; }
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
      h("button", { type: "button", onclick: async () => { if (await replaceFileDialog(target, f)) again(); } }, "Replace"),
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
