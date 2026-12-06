// Upload page: JPEG and HEIC photos (other files are left out of a drop, not rejected). Each file has its metadata
// removed in the browser (a JPEG's losslessly; a HEIC's blanked in place), is de-duplicated by hash, given the 2048 px and
// phone-size copies (JPEG, converted from the HEIC when that's what it is) and a thumbnail, then streamed to R2 through the Worker.
import { api, state, loadCollections } from "./api.js";
import { h, clear, toast, fmtBytes, dialog } from "./ui.js";
import { stripJpeg, isJpeg } from "./lib/jpeg.js";
import { isHeic, readHeicMetadata, stripHeic, looksUploadable as looksOk } from "./lib/heic.js";
import { decodeHeic } from "./heicdecode.js";
import { nameKey } from "./lib/names.js";
import { prepare, findMatches, words } from "./lib/phash.js";
import { fingerprintList, remember, forget, conflictView } from "./dupes.js";
import { renderDerivatives, renderDerivativesFrom, sha256Hex } from "./imaging.js";
import { findFacesIn, freshLeft, onScanProgress } from "./faces.js";
import { drawFaces } from "./people-page.js";
import { detailsDialog, describeDetails, applyDetails } from "./editor.js";
import { pickAlbumDialog } from "./collections.js";

const CONCURRENCY = 3;
const queue = [];
let running = 0;
// A batch is one drop (or several drops in a row) of files. Details set for it (date, place, people, tags, caption) go
// with every photo as it is registered; photos that finished before the details were set get them straight away.
// looks: [item, words] fingerprinted so far; sticky: "skip" | "upload" once "do the same for the rest" was ticked.
const newBatch = () => ({ id: null, idP: null, details: null, version: 0, items: [], looks: [], sticky: null });
let cur = newBatch(), last = null;
let listEl = null, summaryEl = null, detailsEl = null, askEl = null, clearBtn = null;
// Files waiting for a decision (possible duplicates), oldest first. They don't hold up the rest of the upload:
// each one steps out of the queue, and goes back in (read again from disk) if the answer is "upload anyway".
const asks = [];
// Keep the camera's date and location for files added from now on? Starts at the site's setting each time the
// Upload page is opened; the uploader can change it for their files.
let keepCamera = false;
let resetCamera = () => {}; // back to the site default (set by the Upload page while it's shown)
let batchFaces = null; // { batch, el, ready }: the "who's in this upload" section for the last finished batch
const listeners = new Set();
export const onUploaded = (fn) => listeners.add(fn);

/** A time as local wall-clock ISO (like camera dates), so a file changed late in the evening keeps its own day. */
const localIso = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 19);

async function putBlob(kind, sha, bytes) {
  const res = await api(`/api/upload/${kind}/${sha}`, { method: "PUT", body: bytes, headers: { "content-type": kind === "h" ? "image/heic" : "image/jpeg" } });
  return res.key;
}

// "Only JPEG": leave HEIC files out too (a folder from a phone has both; this is for picking just the JPEGs). Remembered per browser.
const JPEG_ONLY_KEY = "upload-jpeg-only";
export const jpegOnly = () => { try { return localStorage.getItem(JPEG_ONLY_KEY) === "1"; } catch { return false; } };
const setJpegOnly = (on) => { try { localStorage.setItem(JPEG_ONLY_KEY, on ? "1" : "0"); } catch {} };
export const looksUploadable = (file, onlyJpeg = jpegOnly()) => looksOk(file, onlyJpeg);
const WRONG_FILE = "Not a JPEG or HEIC photo. Export JPEG from Lightroom (RAW and PNG aren't accepted).";

/**
 * Take a file apart for upload: what gets stored as the original (`bytes`, without the camera's metadata, `kind` "o" or
 * "h" for JPEG or HEIC), what the camera recorded, and `render()`, which makes the copies the site shows. For a HEIC, the
 * picture is only decoded in render() (after the duplicate check), and sets width and height then. A HEIC is always
 * upright once decoded, so its orientation is 1.
 */
function prepareFile(raw, onStatus, allowHeic = !jpegOnly()) {
  if (isJpeg(raw)) {
    onStatus("Stripping metadata");
    const s = stripJpeg(raw);
    return { ...s, kind: "o", type: "jpeg", render: () => renderDerivatives(s.bytes, s.orientation) };
  }
  if (isHeic(raw) && allowHeic) {
    onStatus("Stripping metadata");
    const meta = readHeicMetadata(raw);
    const s = { ...meta, ...stripHeic(raw), kind: "h", type: "heic", orientation: 1, width: 0, height: 0 };
    s.render = async () => {
      onStatus("Converting HEIC");
      const dec = await decodeHeic(s.bytes);
      s.width = dec.width; s.height = dec.height;
      return renderDerivativesFrom(dec.source, 1);
    };
    return s;
  }
  throw Object.assign(new Error(isHeic(raw) ? "HEIC photos are switched off (\"Only JPEG\" is ticked on the Upload page)." : WRONG_FILE), { final: true });
}

/**
 * Upload one file. `edits()` gives the batch details to apply at registration. `lookalike(d)` checks the rendered
 * copies against the photos already here and returns { skip } or { phash, dupes }.
 * Returns { id, existed, skipped, camera, batch, version }.
 */
export async function uploadFile(file, batch, onStatus = () => {}, edits = () => ({}), lookalike = async () => ({}), keepCamera = state.me.upload_exif === "use") {
  const raw = new Uint8Array(await file.arrayBuffer());
  const s = prepareFile(raw, onStatus);
  const sha = await sha256Hex(s.bytes);
  const { existing } = await api("/api/upload/check", { method: "POST", body: { hashes: [sha] } });
  if (existing[sha]) return { id: existing[sha].id, existed: true, trashed: existing[sha].trashed };
  onStatus("Making preview");
  const d = await s.render();
  const look = await lookalike(d);
  if (look.ask) return { parked: true };
  if (look.skip) return { skipped: true, like: look.like, why: look.why };
  onStatus(`Uploading ${fmtBytes(s.bytes.length)}`);
  const [, displayKey, midKey, thumbKey] = await Promise.all([
    putBlob(s.kind, sha, s.bytes),
    putBlob("d", d.display.sha, d.display.bytes),
    putBlob("m", d.mid.sha, d.mid.bytes),
    putBlob("t", d.thumb.sha, d.thumb.bytes),
  ]);
  const e = edits();
  const r = await api("/api/photos", {
    method: "POST",
    body: {
      sha256: sha, orig_type: s.type, display_key: displayKey, mid_key: midKey, mid_edge: d.mid.edge, mid_quality: d.mid.quality, thumb_key: thumbKey,
      width: s.width, height: s.height, thumb_w: d.thumb.w, thumb_h: d.thumb.h,
      orientation: s.orientation,
      original_filename: file.name,
      source: s.source, // the raw file it was developed from, if Lightroom recorded it (admin only; not in downloads)
      scanned_at: s.scannedAt || localIso(file.lastModified),
      batch_id: batch,
      // The camera's date and place are only sent when they're to be kept; otherwise they never leave this computer.
      camera: keepCamera ? s.camera : undefined,
      camera_mode: keepCamera ? "use" : "ignore",
      edits: e.changes,
      album_id: e.album ?? undefined, // the album chosen for the batch, if any
      phash: look.phash, // appearance fingerprint (lib/phash.js)
      dupes: look.dupes, // photos it looks like, uploaded anyway: [{ id, dist }]
    },
  });
  return { id: r.id, existed: !!r.existed, album: r.existed ? null : e.album ?? null, replace: look.replace, display: d.display.bytes, orientation: s.orientation, removed: s.removed, camera: r.camera || [], batch: r.batch || [], editError: r.edit_error, version: r.edit_error ? -1 : e.version };
}

/**
 * Put `file` in place of photo `id`'s picture (a better scan or edit of the same photo): it stays the same photo, with
 * the same details. The camera's date and place in the file are ignored. Faces are found again straight away.
 */
export async function replaceWithFile(id, file, onStatus = () => {}) {
  const raw = new Uint8Array(await file.arrayBuffer());
  const s = prepareFile(raw, onStatus);
  const sha = await sha256Hex(s.bytes);
  onStatus("Making preview");
  const d = await s.render();
  const phash = prepare(d.grid).stored;
  onStatus(`Uploading ${fmtBytes(s.bytes.length)}`);
  const [, displayKey, midKey, thumbKey] = await Promise.all([
    putBlob(s.kind, sha, s.bytes),
    putBlob("d", d.display.sha, d.display.bytes),
    putBlob("m", d.mid.sha, d.mid.bytes),
    putBlob("t", d.thumb.sha, d.thumb.bytes),
  ]);
  onStatus("Saving");
  await api(`/api/photos/${id}/replace`, {
    method: "POST",
    body: {
      sha256: sha, orig_type: s.type, display_key: displayKey, mid_key: midKey, mid_edge: d.mid.edge, mid_quality: d.mid.quality, thumb_key: thumbKey,
      width: s.width, height: s.height, thumb_w: d.thumb.w, thumb_h: d.thumb.h, orientation: s.orientation,
      original_filename: file.name, source: s.source,
      scanned_at: s.scannedAt || localIso(file.lastModified),
      phash,
    },
  });
  forget(id); // its old picture's fingerprint
  remember(id, phash);
  findFacesIn(id, d.display.bytes, s.orientation);
  listeners.forEach((fn) => fn(id));
  return { width: s.width, height: s.height, bytes: s.bytes.length };
}

// Phones (Android especially) let the page read a photo picked from a cloud gallery only for a short while: read
// minutes later, after the ones before it have uploaded, it fails with "the requested file could not be read". So on
// a phone or tablet every file is copied into the page as soon as it's picked (a few at a time), and uploads come
// from the copies. On a computer files are read when their turn comes, as a big drop could be gigabytes.
const COPY_FIRST = matchMedia("(pointer: coarse)").matches;
const COPY_AT_ONCE = 4;
// Holding every picked photo also means a phone can run out of memory on a big pick (the browser then closes the page
// without warning), so phones are asked to pick at most this many at a time.
export const PHONE_MAX = 50;
const RUN_KEY = "upload-running"; // { n, done, at }: an upload under way on this phone (see trackRun)
const copyQueue = [];
let copying = 0;
function copyIn(item) {
  item.ready = new Promise((res) => copyQueue.push({ item, res }));
  pumpCopies();
}
function pumpCopies() {
  while (copying < COPY_AT_ONCE && copyQueue.length) {
    const { item, res } = copyQueue.shift();
    const f = item.file;
    copying++;
    if (item.state === "wait") setStatus(item, "Getting it from your phone");
    f.arrayBuffer()
      .then((buf) => { item.file = new File([buf], f.name, { type: f.type, lastModified: f.lastModified }); res(null); }, (e) => { item.readFailed = true; res(e); })
      .finally(() => { copying--; if (item.state === "wait") setStatus(item, "Waiting"); pumpCopies(); });
  }
}
/** Whether an error means the browser ran out of memory (reading a file, or decoding a picture). */
const outOfMemory = (e) => e instanceof RangeError || /out of memory|memory|allocat/i.test(`${e?.name} ${e?.message}`);
function noMemory() {
  return new Error(`Your phone ran out of memory. Tap Retry once the others are done, and pick fewer photos at a time (up to ${PHONE_MAX}).`);
}
/** A file the phone wouldn't hand over: choosing it again is the only fix, so there's no Retry. */
function unreadable() {
  const e = new Error("Couldn't get this photo from your phone. Choose it again to upload it.");
  e.final = true;
  return e;
}

/** Files this page won't take (RAW, XMP, video…) are left out of a drop rather than failing it; say how many, and of what. */
let leftOut = { n: 0, kinds: new Map() };
let leftOutEl = null;
function noteLeftOut(files) {
  for (const f of files) {
    const ext = /\.([^.\\/]+)$/.exec(f.name || "")?.[1]?.toLowerCase() || "no extension";
    leftOut.kinds.set(ext, (leftOut.kinds.get(ext) || 0) + 1);
  }
  leftOut.n += files.length;
  renderLeftOut();
}
function renderLeftOut() {
  if (!leftOutEl) return;
  const kinds = [...leftOut.kinds].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${k === "no extension" ? k : "." + k}`).join(", ");
  leftOutEl.hidden = !leftOut.n;
  clear(leftOutEl, leftOut.n ? [`Left out ${leftOut.n} file${leftOut.n === 1 ? "" : "s"} that ${jpegOnly() ? "aren't JPEG" : "aren't JPEG or HEIC"} (${kinds}). `,
    h("button.link", { type: "button", onclick: () => { leftOut = { n: 0, kinds: new Map() }; renderLeftOut(); } }, "Dismiss")] : []);
}

export async function enqueue(files) {
  const skipped = files.filter((f) => !looksUploadable(f));
  if (skipped.length) { noteLeftOut(skipped); files = files.filter((f) => looksUploadable(f)); }
  if (!files.length) return;
  // Too many for a phone at once: offer to take the first ones, and say which to choose next.
  const waiting = queue.filter((i) => ["wait", "busy"].includes(i.state)).length;
  if (COPY_FIRST && waiting + files.length > PHONE_MAX) {
    const room = Math.max(PHONE_MAX - waiting, 0);
    const r = await dialog(`That's ${files.length} photos`, h("div",
      h("p", `A phone can run out of memory uploading more than ${PHONE_MAX} photos at once, and then the page closes partway through.`),
      room ? h("p", `Upload the first ${room} now, then choose the rest (from ${files[room].name}) once they're done.`)
        : h("p", `Wait for the ${waiting} already on their way, then choose these.`)),
      [{ label: "Cancel", value: false }, { label: `Try all ${files.length}`, value: "all" }, ...(room ? [{ label: `Upload ${room}`, value: "some", primary: true }] : [])]);
    if (!r) return;
    if (r === "some") files = files.slice(0, room);
  }
  // Photos already here with the same file name (ignoring case and .jpg/.jpeg). One request per drop; each file
  // is asked about later, together with any look-alikes, once it has been read.
  const named = api("/api/upload/check-names", { method: "POST", body: { names: files.map((f) => f.name) } })
    .then((r) => r.matches).catch(() => ({}));
  for (const f of files) {
    const item = { file: f, status: "Waiting", state: "wait", el: null, batch: cur, version: 0, keepCamera };
    item.idP = new Promise((res) => (item.gotId = res)); // its photo id once registered (null if it never is)
    item.namedP = named.then((m) => (m[f.name] || []).filter((p) => !p.trashed));
    cur.items.push(item);
    item.el = h("li.up-item", h("span.name", f.name), h("span.status", item.status));
    listEl?.append(item.el);
    queue.push(item);
    item.ready = Promise.resolve(null);
    if (COPY_FIRST) copyIn(item);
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
    b.idP.then(() => item.ready).then((readErr) => {
      if (readErr) throw outOfMemory(readErr) ? noMemory() : unreadable();
      return uploadFile(item.file, b.id, (s) => setStatus(item, s), () => ({ changes: b.details?.changes, version: b.version, album: b.album?.id }), (d) => lookalike(item, d), item.keepCamera);
    })
      .then(async (r) => {
        if (r.parked) return park(item);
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
        if (r.replace?.length) { setStatus(item, "Copying details from the old one"); await replaceOld(item, r.replace); }
        setStatus(item, doneText(item), "done");
        // Let go of the phone's copy of the file (a big upload would otherwise hold every picture in memory), but keep
        // its name: later files in this upload compare their names with it.
        if (COPY_FIRST) item.file = { name: item.file.name };
        // The batch's album was chosen (or changed) while this one was on its way.
        if (b.album && r.album !== b.album.id) await api(`/api/albums/${b.album.id}/photos`, { method: "POST", body: { add: [r.id] } }).catch(() => {});
        listeners.forEach((fn) => fn(r.id));
        if (!r.existed) findFacesIn(r.id, r.display, r.orientation); // straight away, from the copy still in memory
        // Details were set (or changed) while this one was on its way: apply the latest now.
        if (b.details && item.version < b.version) await catchUp(b);
      })
      .catch((e) => {
        item.gotId(null);
        // fetch() failing outright ("Failed to fetch", "Load failed", "NetworkError…") means the connection dropped.
        setStatus(item, e instanceof TypeError && /fetch|load failed|network/i.test(e.message) ? "Failed: the connection dropped"
          : e.name === "NotReadableError" ? unreadable().message : outOfMemory(e) ? noMemory().message : e.message, "error");
        if (e.name === "NotReadableError") e.final = true;
        // A dropped connection or a server hiccup is worth another go; a file that isn't a JPEG isn't.
        item.retryable = !e.final;
        if (item.retryable) item.el.append(h("button.link.retry", { type: "button", onclick: () => retry([item]) }, "Retry"));
      })
      .finally(() => { running--; renderSummary(); pump(); });
  }
}

/** Put failed files back in the queue, in their own batch (so they get its details and its review link). */
function retry(items) {
  for (const item of items) {
    if (item.state !== "error") continue;
    item.el.querySelector(".retry")?.remove();
    item.idP = new Promise((res) => (item.gotId = res));
    setStatus(item, "Waiting to try again", "wait");
    // The copy from the phone failed (out of memory, say): get it again.
    if (item.readFailed) { item.readFailed = false; copyIn(item); }
  }
  renderSummary();
  pump();
}
const failed = () => queue.filter((i) => i.state === "error" && i.retryable);
const inFlight = () => queue.some((i) => ["wait", "busy", "ask"].includes(i.state));

/** Empty the list, so the next files dropped start a batch of their own with nothing from before on screen. */
function clearList() {
  if (inFlight()) return;
  queue.length = 0;
  last = null;
  batchFaces = null;
  if (cur.items.length) cur = newBatch(); // (details already set for the next upload are kept)
  resetCamera();
  clear(listEl);
  renderSummary();
  renderDetails();
  toast("List cleared. The next files you add start a new batch.");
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
  // Files that failed or were skipped don't count: they're not going to be on the site. (Counting them sent a file
  // re-added after its first copy failed round and round: asked about, then let go because that copy had failed.)
  const gone = (o) => () => ["skip", "error"].includes(o.state);
  const inBatch = findMatches(q, b.looks.filter(([it]) => !gone(it)()), { exclude: item }).slice(0, 3)
    .map((m) => ({ item: m.id, file: m.id.file, preview: m.id.preview, dist: m.dist, look: true, name: nameKey(m.id.file.name) === key, gone: gone(m.id) }));
  for (const o of b.items.slice(0, b.items.indexOf(item))) {
    if (nameKey(o.file.name) !== key || gone(o)() || inBatch.some((m) => m.item === o)) continue;
    const fp = b.looks.find(([it]) => it === o); // null dist: that file hasn't been read yet
    inBatch.push({ item: o, file: o.file, preview: o.preview, dist: fp ? findMatches({ ...q, rule: ANY }, [fp])[0]?.dist ?? null : null, look: false, name: true, gone: gone(o) });
  }
  b.looks = b.looks.filter(([it]) => it !== item); // read again after a decision
  b.looks.push([item, words(q.stored)]);
  item.phash = q.stored;
  item.preview = new Blob([d.thumb.bytes], { type: "image/jpeg" });
  if (!here.length && !inBatch.length) return { phash: q.stored };
  item.conflict = { matches: here, inBatch };
  const answer = item.answer || b.sticky;
  if (!answer) return { ask: true }; // step aside until someone decides (see park)
  if (answer === "skip") {
    b.looks = b.looks.filter(([it]) => it !== item);
    return { skip: true, like: here[0]?.id, why: whyFlagged(item.conflict) };
  }
  // Replacing: the photos here it was shown with (at most 3) give it their details and go to the trash once it's in.
  const replace = answer === "replace" ? here.slice(0, 3).map((m) => m.id) : [];
  setStatus(item, replace.length ? "Uploading to replace the one here" : "Uploading anyway");
  // Uploaded anyway: mark it as a possible duplicate of each match, unless the only reason was the file name and the
  // pictures plainly look different (cameras reuse names like IMG_0001).
  const doubt = (m) => (m.look || m.dist === null) && !replace.includes(m.id);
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
  return { phash: q.stored, dupes: here.filter(doubt).map((m) => pair(m, m.id)), replace };
}

/** The new photo takes over from the old ones: their details are copied onto it, then they go to the trash. */
async function replaceOld(item, ids) {
  const done = [];
  for (const from of ids) {
    try {
      await api(`/api/photos/${item.id}/take-over`, { method: "POST", body: { from, prefer: "from" } });
      forget(from);
      done.push(from);
    } catch (e) { toast(`Couldn't replace #${from}: ${e.message}`, { error: true }); }
  }
  item.replaced = done;
  if (done.length) listeners.forEach((fn) => fn(null));
}

const whyFlagged = ({ matches, inBatch }) =>
  `${[...matches, ...inBatch].some((m) => m.look) ? "looks like" : "same file name as"} ${matches.length ? "a photo already here" : "another file in this upload"}`;

/** A possible duplicate: take it out of the upload queue and ask about it at the top of the Upload page. */
function park(item) {
  setStatus(item, "Possible duplicate: waiting for you (top of the Upload page)", "ask");
  asks.push(item);
  if (asks.length === 1 && !location.hash.startsWith("#/upload")) toast("A possible duplicate is waiting for you on the Upload page");
  renderAsk();
}

/** The answer for `item`, and with `rest` for every other file waiting from its upload and any still to come. */
function decide(item, answer, rest) {
  const b = item.batch;
  if (rest) b.sticky = answer;
  for (const it of rest ? asks.filter((i) => i.batch === b) : [item]) {
    asks.splice(asks.indexOf(it), 1);
    if (answer === "skip") {
      b.looks = b.looks.filter(([x]) => x !== it);
      it.gotId(null);
      setStatus(it, `Skipped: ${whyFlagged(it.conflict)}`, "skip");
      const like = it.conflict.matches[0]?.id;
      if (like) it.el.append(h("a.see", { href: `#/?photo=${like}` }, "see it"));
    } else {
      it.answer = answer; // "upload" or "replace"
      setStatus(it, answer === "replace" && it.conflict.matches.length ? "Replacing the one here: waiting" : "Uploading anyway: waiting", "wait");
    }
  }
  renderAsk();
  renderSummary();
  pump();
}

let askShown = null; // the item the card shows
async function renderAsk() {
  document.querySelectorAll('a[data-nav="upload"]').forEach((a) => (asks.length ? (a.dataset.badge = asks.length) : delete a.dataset.badge));
  if (!askEl) return;
  // Files from this upload that it looked like may have been skipped meanwhile: then there may be nothing to ask.
  while (asks.length) {
    const c = asks[0].conflict;
    c.inBatch = c.inBatch.filter((m) => !m.gone());
    if (c.matches.length || c.inBatch.length) break;
    const it = asks.shift();
    setStatus(it, "Waiting", "wait");
    pump();
  }
  const item = asks[0];
  if (!item) { askShown = null; askEl.hidden = true; clear(askEl); return; }
  if (askShown === item && askEl.childElementCount) return updateAskCount();
  askShown = item;
  const v = await conflictView({ file: item.file, preview: item.preview, ...item.conflict });
  if (askShown !== item) return v.done();
  const rest = h("input", { type: "checkbox" });
  const answer = (a) => { v.done(); askShown = null; decide(item, a, rest.checked); };
  clear(askEl,
    h("div.dup-ask-head", h("h2", v.title), h("span.dup-ask-count")),
    v.body,
    h("label.name-dup-all", rest, h("span.dup-ask-rest")),
    h("div.row-buttons",
      h("button", { type: "button", onclick: () => answer("upload") }, "Upload anyway, keep both"),
      item.conflict.matches.length ? h("button", { type: "button", onclick: () => answer("replace") },
        item.conflict.matches.length === 1 ? "Replace the one here" : `Replace the ${Math.min(3, item.conflict.matches.length)} here`) : null,
      h("button.primary", { type: "button", onclick: () => answer("skip") }, "Skip it")));
  askEl.hidden = false;
  updateAskCount();
}
function updateAskCount() {
  const others = asks.filter((i) => i !== askShown && i.batch === askShown.batch).length;
  askEl.querySelector(".dup-ask-count").textContent = asks.length > 1 ? `1 of ${asks.length} waiting` : "";
  askEl.querySelector(".dup-ask-rest").textContent = others
    ? ` Do the same for the other ${others} waiting and the rest of this upload`
    : " Do the same for the rest of this upload";
}

function doneText(item) {
  const c = item.camera || [];
  const bits = [];
  if (c.length) bits.push(`${[c.includes("date_text") && "date", (c.includes("geo") || c.includes("place")) && "place"].filter(Boolean).join(" and ") || "details"} from camera`);
  if (item.version > 0 && item.version === item.batch.version) bits.push("batch details added");
  if (item.version < 0) bits.push("batch details not saved yet");
  if (item.maybeDup) bits.push("marked as a possible duplicate");
  if (item.replaced?.length) bits.push(`replaced ${item.replaced.map((id) => `#${id}`).join(", ")} (details copied, old one in the trash)`);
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

/** Optionally put every photo of batch `b` in an album: the ones already up now, the rest as they arrive. */
async function chooseAlbum(b) {
  const a = await pickAlbumDialog("Album for this upload", { action: "Make album" });
  if (!a) return;
  b.album = a;
  renderDetails();
  const ids = b.items.filter((i) => i.state === "done" && i.id).map((i) => i.id);
  try {
    for (let i = 0; i < ids.length; i += 500) await api(`/api/albums/${a.id}/photos`, { method: "POST", body: { add: ids.slice(i, i + 500) } });
    toast(ids.length ? `Added ${ids.length} photo${ids.length === 1 ? "" : "s"} to ${a.name}${queue.some((i) => i.batch === b && ["wait", "busy", "ask"].includes(i.state)) ? "; the rest follow as they upload" : ""}` : `Photos in this upload go into ${a.name}`);
    loadCollections().catch(() => {});
  } catch (e) { toast(e.message, { error: true }); }
}

function renderDetails() {
  if (!detailsEl) return;
  const b = cur.items.length || cur.details ? cur : last || cur;
  const n = b.items.filter((i) => i.state !== "skip" && i.state !== "error").length;
  const pending = b.items.filter((i) => i.state === "done" && b.details && i.version < b.version).length;
  clear(detailsEl,
    h("div.batch-details-text",
      h("strong", "Details for current upload batch", n ? h("span.muted", ` (${n} photo${n === 1 ? "" : "s"})`) : null),
      h("small.muted", b.details ? describeDetails(b.details.values) + (pending ? ` · applying to ${pending}…` : "") : "Date, place, people, or any other comments. Set for all photos in this batch.")),
    h("button", { type: "button", onclick: () => editBatch(b) }, b.details ? "Change…" : "Add details…"),
    h("div.batch-details-text",
      h("strong", "Album ", h("span.muted", "(optional)")),
      h("small.muted", b.album ? h("span", "Going into ", h("a", { href: `#/?album=${b.album.id}` }, b.album.name)) : "Put the photos in this batch into an album (new or existing).")),
    h("div.row-buttons",
      b.album ? h("button.link", { type: "button", title: "Photos already added stay in the album", onclick: () => { b.album = null; renderDetails(); } }, "None") : null,
      h("button", { type: "button", onclick: () => chooseAlbum(b) }, b.album ? "Change…" : "Choose album…")));
}

/**
 * On a phone, remember that an upload is under way. A phone that runs out of memory closes the page without any
 * warning, so if the note is still there when the Upload page next opens, that's most likely what happened.
 */
function trackRun(total, done, left) {
  if (!COPY_FIRST) return;
  try {
    if (left) localStorage.setItem(RUN_KEY, JSON.stringify({ n: total, done, at: Date.now() }));
    else localStorage.removeItem(RUN_KEY);
  } catch {}
}
// Leaving the page on purpose (closing it, going to another site) isn't a crash.
window.addEventListener("pagehide", () => { try { localStorage.removeItem(RUN_KEY); } catch {} });

/** A note about an upload that stopped partway last time (see trackRun), or null. Shown once. */
function stoppedNote() {
  let r = null;
  try { r = JSON.parse(localStorage.getItem(RUN_KEY) || "null"); localStorage.removeItem(RUN_KEY); } catch {}
  if (!r || Date.now() - r.at > 86400000) return null;
  return h("section.card.up-stopped", { role: "alert" },
    h("strong", "Your last upload stopped partway"),
    h("p", `${r.done} of ${r.n} photos had finished when the page closed. That usually means the phone ran out of memory. `,
      h("a", { href: "#/?sort=added" }, "See the newest photos"), ` to check which made it, then choose the rest, up to ${PHONE_MAX} at a time.`));
}

function renderSummary() {
  const n = (s) => queue.filter((i) => i.state === s).length;
  const done = n("done"), skip = n("skip"), err = n("error"), ask = n("ask"), left = n("wait") + n("busy") + ask;
  trackRun(queue.length, done + skip + err, left);
  if (!summaryEl) return;
  if (!left && cur.items.length) {
    last = cur;
    cur = newBatch(); // the next drop starts a new batch
    resetCamera();
  }
  // Finished, or finished again after retrying failed files: announce what's new and offer its faces.
  if (!left && last) {
    const added = last.items.filter((i) => i.state === "done").length;
    if (added > (last.announced || 0)) {
      toast(`Upload finished: ${added - (last.announced || 0)} new photo${added - (last.announced || 0) === 1 ? "" : "s"}`);
      last.announced = added;
      batchFaces = { batch: last.id, el: h("section.faces-sec.batch-faces", h("p.muted", h("span.spinner"), " Looking for faces in these photos…")), ready: false };
      whenFacesFound();
    }
    renderDetails();
  }
  if (clearBtn) {
    clearBtn.hidden = !queue.length;
    clearBtn.disabled = left > 0;
    clearBtn.title = left ? "You can start a new batch once this upload has finished" : "";
  }
  const retryable = failed().length;
  const lastId = last?.id;
  clear(summaryEl,
    queue.length ? h("p", `${done} uploaded · ${skip} skipped · ${err} failed${left ? ` · ${left} to go` : ""}${ask ? ` (${ask} waiting for you)` : ""}`) : null,
    retryable > 1 ? h("button", { type: "button", onclick: () => retry(failed()) }, `Retry the ${retryable} that failed`) : null,
    !left && lastId ? h("a.button.primary", { href: `#/?batch=${lastId}&select=all` }, "Review this batch (all selected) →") : null,
    !left && lastId && batchFaces?.batch === lastId ? batchFaces.el : null);
}

export function renderUploadPage(root) {
  if (!state.me.can_upload && !state.me.is_admin) {
    return clear(root, h("div.page", h("h1", "Upload"), h("p", `This browser isn't set up for uploading. Ask ${state.site.admin} to allow uploads for you on the admin page.`)));
  }
  const stopped = COPY_FIRST && !inFlight() ? stoppedNote() : null; // before renderSummary, which clears the note
  const acceptTypes = () => (jpegOnly() ? "image/jpeg,.jpg,.jpeg" : "image/jpeg,image/heic,image/heif,.jpg,.jpeg,.heic,.heif");
  const input = h("input", { type: "file", multiple: true, accept: acceptTypes(), hidden: true, onchange: () => { enqueue([...input.files]); input.value = ""; } });
  const drop = h("div.drop", { tabIndex: 0, role: "button", onclick: () => input.click(), onkeydown: (e) => (e.key === "Enter" || e.key === " ") && input.click() },
    COPY_FIRST ? h("p.big", "Tap to choose photos") : h("p.big", "Drop photos here"),
    COPY_FIRST ? h("p", `Up to ${PHONE_MAX} at a time`) : h("p", "or click to choose files"),
    input);
  const onlyJpeg = h("input", { type: "checkbox", checked: jpegOnly(), onchange: () => { setJpegOnly(onlyJpeg.checked); input.accept = acceptTypes(); renderLeftOut(); } });
  const jpegOnlyRow = h("label.jpeg-only", onlyJpeg, h("span", " Only JPEG: leave out HEIC and everything else when I choose or drop files"));
  leftOutEl = h("p.muted.up-left-out", { hidden: true, role: "status" });
  renderLeftOut();
  for (const ev of ["dragenter", "dragover"]) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); });
  for (const ev of ["dragleave", "drop"]) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); });
  drop.addEventListener("drop", (e) => enqueue([...e.dataTransfer.files]));
  listEl = h("ol.up-list", queue.map((i) => i.el));
  summaryEl = h("div.up-summary");
  detailsEl = h("div.batch-details");
  askEl = h("section.card.dup-ask", { hidden: true });
  askShown = null;
  clearBtn = h("button.up-clear", { type: "button", onclick: clearList }, "Clear list and start a new batch");
  const cameraNote = h("p.muted.camera-note");
  const radios = {};
  const choice = (value, label) => h("label.camera-opt",
    radios[value] = h("input", { type: "radio", name: "camera", value, onchange: () => setCamera(value === "keep") }),
    h("span", label));
  // The choice is for this batch: files of it still waiting follow a change, and the next batch starts at the site default.
  const setCamera = (keep) => {
    keepCamera = keep;
    for (const i of cur.items) if (i.state === "wait") i.keepCamera = keep;
    radios.keep.checked = keep;
    radios.remove.checked = !keep;
    cameraNote.textContent = keep ? "Location, time, and date from the images are imported." : "Removes all data from files except name.";
  };
  resetCamera = () => setCamera(state.me.upload_exif === "use");
  const cameraCard = h("div.camera-card",
    h("strong", "Date and location"),
    h("div.camera-opts", choice("keep", "Keep photo data"), choice("remove", "Clear photo data")),
    cameraNote,
    h("small.muted", "Applies to all photos in this batch. Reverts to site default for the next batch."));
  if (!cur.items.length) resetCamera(); else setCamera(keepCamera);
  renderSummary();
  renderDetails();
  clear(root, h("div.page",
    h("div.up-head", h("h1", "Upload"), clearBtn),
    h("p.muted", "JPEG (full size, 75–90% quality) or HEIC from a phone; HEIC is kept as it is and shown as JPEG. Duplicates and faces are detected on upload. ",
      h("a", { href: "#/admin/dupes" }, "Review possible duplicates")),
    stopped,
    askEl,
    h("section.card.batch-card", detailsEl, cameraCard), // both are for the current batch
    drop, jpegOnlyRow, leftOutEl, summaryEl, listEl));
  renderAsk();
}

// Faces are looked for in each photo as soon as it's uploaded (faces.js, findFacesIn). Once the batch has finished
// and the face finder has caught up with it, offer to name the batch's faces right here.
function whenFacesFound() {
  if (!freshLeft()) return showBatchFaces();
  const off = onScanProgress((s) => { if (!freshLeft() || !s.running) { off(); showBatchFaces(); } });
}
function showBatchFaces() {
  const bf = batchFaces;
  if (!bf || bf.ready) return;
  bf.ready = true;
  drawFaces(bf.el, () => {}, { batch: bf.batch });
}
