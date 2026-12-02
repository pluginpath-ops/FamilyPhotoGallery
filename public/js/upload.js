// Upload page: JPEGs only. Each file is stripped losslessly in the browser, de-duplicated by
// hash, given a display copy and thumbnail, then streamed to R2 through the Worker.
import { api, state } from "./api.js";
import { h, clear, toast, fmtBytes } from "./ui.js";
import { stripJpeg, isJpeg } from "./lib/jpeg.js";
import { nameKey } from "./lib/names.js";
import { prepare, findMatches, words } from "./lib/phash.js";
import { fingerprintList, remember, askLookalike } from "./dupes.js";
import { renderDerivatives, sha256Hex } from "./imaging.js";
import { scanAll, onScanProgress, isScanning } from "./faces.js";
import { drawFaces } from "./people-page.js";
import { detailsDialog, describeDetails, applyDetails } from "./editor.js";

const CONCURRENCY = 3;
const queue = [];
let running = 0;
// A batch is one drop (or several drops in a row) of files. Details set for it (date, place, people, tags, caption) go
// with every photo as it is registered; photos that finished before the details were set get them straight away.
const newBatch = () => ({ id: null, idP: null, details: null, version: 0, items: [], looks: [] }); // looks: [item, words] fingerprinted so far
let cur = newBatch(), last = null;
let listEl = null, summaryEl = null, detailsEl = null;
let batchFaces = null; // { batch, el, ready }: the "who's in this upload" section for the last finished batch
const listeners = new Set();
export const onUploaded = (fn) => listeners.add(fn);

async function putBlob(kind, sha, bytes) {
  const res = await api(`/api/upload/${kind}/${sha}`, { method: "PUT", body: bytes, headers: { "content-type": "image/jpeg" } });
  return res.key;
}

/**
 * Upload one file. `edits()` gives the batch details to apply at registration. `lookalike(d)` checks the rendered
 * copies against the photos already here and returns { skip } or { phash, dupes }.
 * Returns { id, existed, skipped, camera, batch, version }.
 */
export async function uploadFile(file, batch, onStatus = () => {}, edits = () => ({}), lookalike = async () => ({})) {
  const raw = new Uint8Array(await file.arrayBuffer());
  if (!isJpeg(raw)) throw new Error("Not a JPEG. Export JPEG from Lightroom (RAW, HEIC and PNG aren't accepted).");
  onStatus("Stripping metadata");
  const s = stripJpeg(raw);
  const sha = await sha256Hex(s.bytes);
  const { existing } = await api("/api/upload/check", { method: "POST", body: { hashes: [sha] } });
  if (existing[sha]) return { id: existing[sha].id, existed: true, trashed: existing[sha].trashed };
  onStatus("Making preview");
  const d = await renderDerivatives(s.bytes, s.orientation);
  const look = await lookalike(d);
  if (look.skip) return { skipped: true, like: look.like, why: look.why };
  onStatus(`Uploading ${fmtBytes(s.bytes.length)}`);
  const [, displayKey, thumbKey] = await Promise.all([
    putBlob("o", sha, s.bytes),
    putBlob("d", d.display.sha, d.display.bytes),
    putBlob("t", d.thumb.sha, d.thumb.bytes),
  ]);
  const e = edits();
  const r = await api("/api/photos", {
    method: "POST",
    body: {
      sha256: sha, display_key: displayKey, thumb_key: thumbKey,
      width: s.width, height: s.height, thumb_w: d.thumb.w, thumb_h: d.thumb.h,
      orientation: s.orientation,
      original_filename: file.name,
      scanned_at: s.scannedAt || new Date(file.lastModified).toISOString().slice(0, 19),
      batch_id: batch,
      camera: s.camera, // used only if the site is set to fill date and place from the camera
      edits: e.changes,
      phash: look.phash, // appearance fingerprint (lib/phash.js)
      dupes: look.dupes, // photos it looks like, uploaded anyway: [{ id, dist }]
    },
  });
  return { id: r.id, existed: !!r.existed, removed: s.removed, camera: r.camera || [], batch: r.batch || [], editError: r.edit_error, version: r.edit_error ? -1 : e.version };
}

export async function enqueue(files) {
  if (!files.length) return;
  // Photos already here with the same file name (ignoring case and .jpg/.jpeg). One request per drop; each file
  // is asked about later, together with any look-alikes, once it has been read.
  const named = api("/api/upload/check-names", { method: "POST", body: { names: files.map((f) => f.name) } })
    .then((r) => r.matches).catch(() => ({}));
  for (const f of files) {
    const item = { file: f, status: "Waiting", state: "wait", el: null, batch: cur, version: 0 };
    item.idP = new Promise((res) => (item.gotId = res)); // its photo id once registered (null if it never is)
    item.namedP = named.then((m) => (m[f.name] || []).filter((p) => !p.trashed));
    cur.items.push(item);
    item.el = h("li.up-item", h("span.name", f.name), h("span.status", item.status));
    listEl?.append(item.el);
    queue.push(item);
  }
  pump();
  renderSummary();
  renderDetails();
}

function setStatus(item, text, st) {
  item.status = text;
  if (st) item.state = st;
  item.el.className = `up-item ${item.state}`;
  item.el.querySelector(".status").textContent = text;
}

async function pump() {
  while (running < CONCURRENCY) {
    const item = queue.find((i) => i.state === "wait");
    if (!item) break;
    const b = item.batch;
    running++;
    setStatus(item, "Reading", "busy");
    b.idP ||= api("/api/upload/batch").then((r) => (b.id = r.batch_id)).catch((e) => { b.idP = null; throw e; });
    b.idP.then(() => uploadFile(item.file, b.id, (s) => setStatus(item, s), () => ({ changes: b.details?.changes, version: b.version }), (d) => lookalike(item, d)))
      .then(async (r) => {
        item.id = r.id;
        item.gotId(r.skipped || r.existed ? null : r.id);
        if (r.skipped) {
          setStatus(item, `Skipped: ${r.why}`, "skip");
          if (r.like) item.el.append(h("a.see", { href: `#/?photo=${r.like}` }, "see it"));
          return;
        }
        if (r.existed) return setStatus(item, r.trashed ? "Already uploaded (in trash)" : "Already uploaded – skipped", "skip");
        item.version = r.version;
        item.camera = r.camera;
        if (item.phash) remember(r.id, item.phash);
        setStatus(item, doneText(item), "done");
        listeners.forEach((fn) => fn(r.id));
        scheduleFaceScan();
        // Details were set (or changed) while this one was on its way: apply the latest now.
        if (b.details && item.version < b.version) await catchUp(b);
      })
      .catch((e) => { item.gotId(null); setStatus(item, e.message, "error"); })
      .finally(() => { running--; renderSummary(); pump(); });
  }
}

/** How far apart two fingerprints may be and still be compared at all (used only to say "looks different"). */
const ANY = { p: 64, d: 64, sum: 128 };

/**
 * Before a file goes up: is it possibly a photo that's already here, or an earlier file in this upload? Either because
 * it looks like one (appearance fingerprint) or because it has the same file name. If so, ask, the same way for both.
 * Returns what uploadFile needs: { skip, like, why } or { phash, dupes }.
 */
async function lookalike(item, d) {
  const q = prepare(d.grid);
  const b = item.batch;
  const list = await fingerprintList();
  const mine = new Set(b.items.map((i) => i.id).filter(Boolean)); // finished files of this upload count as "in this upload"
  const key = nameKey(item.file.name);
  const named = (await item.namedP).filter((p) => !mine.has(p.id));
  const namedIds = new Set(named.map((p) => p.id));
  const here = findMatches(q, list).filter((m) => !mine.has(m.id)).slice(0, 5).map((m) => ({ ...m, look: true, name: namedIds.has(m.id) }));
  // Same name but not a look-alike: how different does it look? (dist null = that photo isn't fingerprinted yet)
  for (const p of named) {
    if (here.some((m) => m.id === p.id)) continue;
    const fp = list.find(([id]) => id === p.id);
    here.push({ id: p.id, dist: fp ? findMatches({ ...q, rule: ANY }, [fp])[0]?.dist ?? null : null, look: false, name: true });
  }
  // Earlier files in this upload (checked and added in one step, so two look-alikes in flight see each other once).
  const gone = (o) => () => ["skip", "error"].includes(o.state);
  const inBatch = findMatches(q, b.looks, { exclude: item }).slice(0, 3)
    .map((m) => ({ item: m.id, file: m.id.file, preview: m.id.preview, dist: m.dist, look: true, name: nameKey(m.id.file.name) === key, gone: gone(m.id) }));
  for (const o of b.items.slice(0, b.items.indexOf(item))) {
    if (nameKey(o.file.name) !== key || gone(o)() || inBatch.some((m) => m.item === o)) continue;
    const fp = b.looks.find(([it]) => it === o); // null dist: that file hasn't been read yet
    inBatch.push({ item: o, file: o.file, preview: o.preview, dist: fp ? findMatches({ ...q, rule: ANY }, [fp])[0]?.dist ?? null : null, look: false, name: true, gone: gone(o) });
  }
  b.looks.push([item, words(q.stored)]);
  item.phash = q.stored;
  item.preview = new Blob([d.thumb.bytes], { type: "image/jpeg" });
  if (!here.length && !inBatch.length) return { phash: q.stored };
  setStatus(item, "Possible duplicate: waiting for you to choose");
  const answer = await askLookalike({ file: item.file, preview: item.preview, matches: here, inBatch, batch: b });
  if (answer === "none") return { phash: q.stored };
  if (answer === "skip") {
    b.looks = b.looks.filter(([it]) => it !== item);
    const all = [...here, ...inBatch];
    const why = `${all.some((m) => m.look) ? "looks like" : "same file name as"} ${here.length ? "a photo already here" : "another file in this upload"}`;
    return { skip: true, like: here[0]?.id, why };
  }
  setStatus(item, "Uploading anyway");
  // Uploaded anyway: mark it as a possible duplicate of each match, unless the only reason was the file name and the
  // pictures plainly look different (cameras reuse names like IMG_0001).
  const doubt = (m) => m.look || m.dist === null;
  const pair = (m, id) => ({ id, dist: m.dist ?? 128, source: m.look ? "upload" : "name" });
  item.maybeDup = [...here, ...inBatch].some(doubt);
  const later = inBatch.filter(doubt);
  // Pairs with files in this upload are recorded once both have ids.
  if (later.length) {
    Promise.all([item.idP, ...later.map((m) => m.item.idP)]).then(([id, ...others]) => {
      const matches = later.map((m, i) => pair(m, others[i])).filter((m) => m.id);
      if (id && matches.length) api(`/api/photos/${id}/dupes`, { method: "POST", body: { matches, source: "upload" } }).catch(() => {});
    });
  }
  return { phash: q.stored, dupes: here.filter(doubt).map((m) => pair(m, m.id)) };
}

function doneText(item) {
  const c = item.camera || [];
  const bits = [];
  if (c.length) bits.push(`${[c.includes("date_text") && "date", (c.includes("geo") || c.includes("place")) && "place"].filter(Boolean).join(" and ") || "details"} from camera`);
  if (item.version > 0 && item.version === item.batch.version) bits.push("batch details added");
  if (item.version < 0) bits.push("batch details not saved yet");
  if (item.maybeDup) bits.push("marked as a possible duplicate");
  return ["Done", ...bits].join(" · ");
}

/** Bring every finished photo in batch `b` up to its latest details. */
async function catchUp(b) {
  const version = b.version;
  const todo = b.items.filter((i) => i.state === "done" && i.version < version);
  if (!todo.length || !b.details) return;
  if (await applyDetails(todo.map((i) => i.id), b.details.changes, { quiet: true })) {
    for (const i of todo) if (i.version < version) { i.version = version; setStatus(i, doneText(i)); }
    listeners.forEach((fn) => fn(null));
  }
  renderDetails();
}

/** The details form for batch `b` (the one uploading now, the next one, or the one that just finished). */
async function editBatch(b) {
  const n = b.items.filter((i) => i.state !== "skip" && i.state !== "error").length;
  const r = await detailsDialog(n ? `Details for these ${n} photos` : "Details for the next upload", b.details?.values, {
    intro: n ? "Everything you set here goes on every photo in this batch, including the ones still uploading. You can still change any photo on its own afterwards."
      : "Set these before you drop the files, and every photo in the upload gets them.",
    applyLabel: n ? "Apply to all" : "Save",
  });
  if (!r) return;
  b.details = Object.keys(r.changes).length ? r : null;
  b.version++;
  renderDetails();
  if (b.details) await catchUp(b);
}

function renderDetails() {
  if (!detailsEl) return;
  const b = cur.items.length || cur.details ? cur : last || cur;
  const n = b.items.filter((i) => i.state !== "skip" && i.state !== "error").length;
  const pending = b.items.filter((i) => i.state === "done" && b.details && i.version < b.version).length;
  const label = b === cur && !b.items.length ? "the next upload" : b === last ? `the last upload (${n} photo${n === 1 ? "" : "s"})` : `this upload (${n} photo${n === 1 ? "" : "s"})`;
  clear(detailsEl,
    h("div.batch-details-text",
      h("strong", `Details for ${label}`),
      h("small.muted", b.details ? describeDetails(b.details.values) + (pending ? ` · applying to ${pending}…` : "") : "Trip name, roll number, date, place, people… set them once for the whole batch.")),
    h("button", { type: "button", onclick: () => editBatch(b) }, b.details ? "Change…" : "Add details…"));
}

function renderSummary() {
  if (!summaryEl) return;
  const n = (s) => queue.filter((i) => i.state === s).length;
  const done = n("done"), skip = n("skip"), err = n("error"), left = n("wait") + n("busy");
  if (!left && cur.items.length) {
    last = cur;
    cur = newBatch(); // the next drop starts a new batch
    const added = last.items.filter((i) => i.state === "done").length;
    if (added) {
      toast(`Upload finished: ${added} new photo${added === 1 ? "" : "s"}`);
      batchFaces = { batch: last.id, el: h("section.faces-sec.batch-faces", h("p.muted", h("span.spinner"), " Looking for faces in these photos…")), ready: false };
    }
    renderDetails();
  }
  const lastId = last?.id;
  clear(summaryEl,
    queue.length ? h("p", `${done} uploaded · ${skip} skipped · ${err} failed${left ? ` · ${left} to go` : ""}`) : null,
    !left && lastId ? h("a.button.primary", { href: `#/?batch=${lastId}&select=all` }, "Review this batch (all selected) →") : null,
    !left && lastId && batchFaces?.batch === lastId ? batchFaces.el : null);
}

export function renderUploadPage(root) {
  if (!state.me.can_upload && !state.me.is_admin) {
    return clear(root, h("div.page", h("h1", "Upload"), h("p", `This browser isn't set up for uploading. Ask ${state.site.admin} to allow uploads for you on the admin page.`)));
  }
  const input = h("input", { type: "file", multiple: true, accept: "image/jpeg,.jpg,.jpeg", hidden: true, onchange: () => { enqueue([...input.files]); input.value = ""; } });
  const drop = h("div.drop", { tabIndex: 0, role: "button", onclick: () => input.click(), onkeydown: (e) => (e.key === "Enter" || e.key === " ") && input.click() },
    h("p.big", "Drop JPEGs here"),
    h("p", "or click to choose files"),
    input);
  for (const ev of ["dragenter", "dragover"]) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); });
  for (const ev of ["dragleave", "drop"]) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); });
  drop.addEventListener("drop", (e) => enqueue([...e.dataTransfer.files]));
  listEl = h("ol.up-list", queue.map((i) => i.el));
  summaryEl = h("div.up-summary");
  detailsEl = h("div.batch-details.card");
  renderSummary();
  renderDetails();
  clear(root, h("div.page",
    h("h1", "Upload"),
    h("p.muted", "Export from Lightroom as JPEG: sRGB, full size, quality 85–90. Exact copies are skipped automatically, and you're asked about files whose name is already here or that look like a photo already here (even edited, cropped or scanned again)."),
    h("p.muted", state.me.upload_exif === "use"
      ? "Each photo's date taken and location (GPS, plus the city, state and country if Lightroom filled them in) become its date and place, which you can still edit. All camera and Lightroom metadata is then removed from the stored file, without recompressing it."
      : "Camera and Lightroom metadata are removed here before upload, without recompressing the photo. The camera's date isn't used, because for scans it's the date of the scan."),
    detailsEl, drop, summaryEl, listEl));
}

// Look for faces in new uploads once the queue settles (one scan run picks up every unscanned photo).
// When that scan finishes, offer to name the faces from the batch right here.
let faceTimer = null;
function scheduleFaceScan() {
  clearTimeout(faceTimer);
  faceTimer = setTimeout(() => {
    if (running || queue.some((i) => i.state === "wait" || i.state === "busy")) return scheduleFaceScan();
    const off = onScanProgress((s) => { if (!s.running) { off(); showBatchFaces(); } });
    scanAll().then(() => { if (!isScanning()) { off(); showBatchFaces(); } });
  }, 3000);
}
function showBatchFaces() {
  const bf = batchFaces;
  if (!bf || bf.ready) return;
  bf.ready = true;
  drawFaces(bf.el, () => {}, { batch: bf.batch });
}
