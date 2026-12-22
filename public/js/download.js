// Downloads with metadata written in: one photo, a ZIP of a selection, or a selection as separate files.
// The Worker only streams files; zipping happens here in the browser (client-zip, no compression).
import { api } from "./api.js";
import { dialog, h, toast } from "./ui.js";
import { photoFilename, toCsv, EXPORT_COLUMNS, SOURCE_COLUMNS } from "./lib/names.js";

const ZIP_FALLBACK_LIMIT = 500;
const isTouch = () => matchMedia("(pointer: coarse)").matches;
export const downloadUrl = (id, size = "original") => `/api/photos/${id}/download${size === "original" ? "" : `?size=${size}`}`;

function canShareFiles() {
  try { return !!navigator.canShare?.({ files: [new File([new Uint8Array(1)], "x.jpg", { type: "image/jpeg" })] }); } catch { return false; }
}

export function anchorDownload(url, name = "") {
  const a = h("a", { href: url, download: name, style: { display: "none" } });
  document.body.append(a);
  a.click();
  a.remove();
}

/** One photo. On phones, hand it to the Share sheet ("Save Image" puts it in Photos). */
export async function downloadOne(id, size = "original") {
  const url = downloadUrl(id, size);
  if (!(isTouch() && canShareFiles())) return anchorDownload(url);
  toast("Preparing…");
  const res = await fetch(url, { credentials: "same-origin" });
  if (!res.ok) return toast("Download failed", { error: true });
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") || "")?.[1] || `photo_${id}.jpg`;
  const file = new File([await res.blob()], name, { type: res.headers.get("content-type") || "image/jpeg" });
  // Sharing needs a fresh tap, so ask for one.
  const go = await dialog("Photo ready", h("p", name), [{ label: "Cancel", value: false }, { label: "Save / Share", value: true, primary: true }]);
  if (go) await navigator.share({ files: [file] }).catch(() => {});
}

/** Metadata records for the selection, with descriptive file names (unique within the set). */
export async function selectionMetadata(ids) {
  const records = [];
  for (let i = 0; i < ids.length; i += 2000) records.push(...(await api("/api/export", { method: "POST", body: { ids: ids.slice(i, i + 2000) } })));
  const seen = new Set();
  for (const r of records) {
    let name = photoFilename(r);
    if (seen.has(name)) name = name.replace(/\.(jpg|png|gif|webp|avif)$/, (e) => `_${r.sha256.slice(0, 6)}${e}`);
    seen.add(name);
    r.filename = name;
  }
  return records;
}

export function sidecars(records) {
  const json = JSON.stringify({ exported_at: new Date().toISOString(), source: location.host, photos: records }, null, 2);
  return [
    { name: "metadata.json", input: json },
    { name: "metadata.csv", input: toCsv(records, EXPORT_COLUMNS) },
  ];
}

function progressDialog(title) {
  const bar = h("progress", { max: 1, value: 0 });
  const text = h("p", "Starting…");
  const ctl = new AbortController();
  let dlg = null;
  const done = dialog(title, [text, bar], [{ label: "Cancel", value: "cancel" }], { onOpen: (d) => { dlg = d; }, backdropClose: false }).then((v) => { if (v === "cancel") ctl.abort(); });
  const close = () => dlg?.close(); // its own, not whichever is open
  return { set: (i, n, label) => { bar.max = n; bar.value = i; text.textContent = label || `${i} of ${n}`; }, signal: ctl.signal, close, done };
}

/** A ZIP of the selection (with metadata.json/csv). Streams to disk where the browser allows it. */
export async function downloadZip(ids) {
  const { downloadZip: makeZip } = await import("/vendor/client-zip.js");
  const records = await selectionMetadata(ids);
  const zipName = `family-photos_${new Date().toISOString().slice(0, 10)}_${records.length}.zip`;
  let handle = null;
  if (window.showSaveFilePicker) {
    try { handle = await showSaveFilePicker({ suggestedName: zipName, types: [{ description: "ZIP archive", accept: { "application/zip": [".zip"] } }] }); }
    catch (e) { if (e.name === "AbortError") return; }
  } else if (records.length > ZIP_FALLBACK_LIMIT) {
    return toast(`This browser can only zip up to ${ZIP_FALLBACK_LIMIT} photos at once. Select fewer, use "Separate files", or use Chrome on a computer.`, { error: true, ms: 8000 });
  }
  const prog = progressDialog("Building ZIP");
  let i = 0;
  async function* files() {
    for (const f of sidecars(records)) yield { name: f.name, input: f.input, lastModified: new Date() };
    for (const r of records) {
      if (prog.signal.aborted) throw new DOMException("Cancelled", "AbortError");
      prog.set(i++, records.length, `Adding ${r.filename}`);
      const res = await fetch(downloadUrl(r.id), { credentials: "same-origin", signal: prog.signal });
      if (!res.ok) throw new Error(`Photo ${r.id}: ${res.status}`);
      yield { name: r.filename, input: res, lastModified: new Date() };
    }
  }
  try {
    const zip = makeZip(files());
    if (handle) {
      const w = await handle.createWritable();
      await zip.body.pipeTo(w);
    } else {
      const blob = await zip.blob();
      const url = URL.createObjectURL(blob);
      anchorDownload(url, zipName);
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    prog.close();
    toast(`Saved ${records.length} photos`);
  } catch (e) {
    prog.close();
    if (e.name !== "AbortError") toast(`ZIP failed: ${e.message}`, { error: true });
  }
}

/** The selection as separate files: into a chosen folder (Chrome/Edge), the Share sheet (phones), or one by one. */
export async function downloadFiles(ids) {
  const records = await selectionMetadata(ids);
  if (window.showDirectoryPicker) {
    let dir;
    try { dir = await showDirectoryPicker({ mode: "readwrite", id: "family-photos" }); } catch { return; }
    const prog = progressDialog("Saving photos");
    try {
      for (const f of sidecars(records)) {
        const w = await (await dir.getFileHandle(f.name, { create: true })).createWritable();
        await w.write(f.input);
        await w.close();
      }
      for (let i = 0; i < records.length; i++) {
        if (prog.signal.aborted) break;
        const r = records[i];
        prog.set(i, records.length, `Saving ${r.filename}`);
        const res = await fetch(downloadUrl(r.id), { credentials: "same-origin", signal: prog.signal });
        if (!res.ok) throw new Error(`Photo ${r.id}: ${res.status}`);
        const w = await (await dir.getFileHandle(r.filename, { create: true })).createWritable();
        await res.body.pipeTo(w);
      }
      prog.close();
      toast(`Saved ${records.length} photos to "${dir.name}"`);
    } catch (e) {
      prog.close();
      if (e.name !== "AbortError") toast(`Saving failed: ${e.message}`, { error: true });
    }
    return;
  }
  if (isTouch() && canShareFiles() && records.length <= 20) {
    toast("Preparing…");
    const files = [];
    for (const r of records) {
      const res = await fetch(downloadUrl(r.id), { credentials: "same-origin" });
      files.push(new File([await res.blob()], r.filename, { type: "image/jpeg" }));
    }
    const go = await dialog(`${files.length} photos ready`, h("p", "Choose “Save Images” to put them in your Photos app."), [{ label: "Cancel", value: false }, { label: "Save / Share", value: true, primary: true }]);
    if (go) await navigator.share({ files }).catch(() => {});
    return;
  }
  const ok = await dialog("Download separate files", h("p", `Your browser will download ${records.length} files one after another and may ask you to allow multiple downloads. Chrome or Edge on a computer can save them straight into a folder instead.`),
    [{ label: "Cancel", value: false }, { label: "Download", value: true, primary: true }]);
  if (!ok) return;
  for (const r of records) {
    anchorDownload(downloadUrl(r.id), r.filename);
    await new Promise((res) => setTimeout(res, 600));
  }
}

/** Admin: all metadata as JSON or CSV. */
export async function downloadAllMetadata(format) {
  const records = await api("/api/export");
  for (const r of records) r.filename = photoFilename(r);
  // The JSON also carries everyone's names (trusted browsers and the admin are sent them; for anyone else this is left out).
  let names = null;
  if (format !== "csv") try {
    const [list, extra] = await Promise.all([api("/api/people"), api("/api/people/names")]);
    names = list.map((p) => ({ id: p.id, name: p.name, birth_name: extra[p.id]?.birth_name ?? null, other_names: extra[p.id]?.others ?? [] }));
  } catch { names = null; }
  const blob = format === "csv"
    ? new Blob([toCsv(records, [...EXPORT_COLUMNS, ...SOURCE_COLUMNS])], { type: "text/csv" })
    : new Blob([JSON.stringify({ exported_at: new Date().toISOString(), ...(names ? { people: names } : {}), photos: records }, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  anchorDownload(url, `family-photos-metadata_${new Date().toISOString().slice(0, 10)}.${format}`);
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
