// Faces in the browser: detection with face-api (TensorFlow.js, WebGL), grouping, and the naming dialogs.
// Nothing leaves the site: the browser downloads each photo's display copy, finds faces, and sends back only
// boxes, 128-number descriptors and small crops. face-api and its models (~13 MB) load only when scanning.
import { api, state, loadPeople, imgUrl, personSuggestions, ApiError } from "./api.js";
import { h, clear, toast, dialog, chipInput, pickerField } from "./ui.js";
import { fromUpright, toUpright, nearestCluster, addToCentroid, f32ToHex, hexToF32, b64ToF32, nms, regroup, matchFaces } from "./lib/faces.js";
import { cropJpeg } from "./imaging.js";
import { canFix } from "./lib/manage-tabs.js";
import { queueEdit, offerUndo } from "./saving.js";
import { POINTS } from "./lib/scoring.js";
import { NO_ONE } from "./lib/noone.js";
import { awardPoints } from "./provisional.js";

export const SOURCE = "face-api-1.7.15-ssd";
const MIN_SCORE = 0.5;    // detector confidence
const MIN_FACE_PX = 28;   // on the 2048 px display copy; smaller faces give unreliable descriptors

// ---------- detection ----------
// Loaded once per tab (later runs reuse it; nothing is downloaded again).
let faceapiPromise = null, faceapiLoaded = false;
function loadFaceApi() {
  faceapiPromise ||= (async () => {
    const faceapi = await import("/vendor/face-api/face-api.esm.js");
    try { await faceapi.tf.setBackend("webgl"); } catch { await faceapi.tf.setBackend("cpu"); }
    await faceapi.tf.ready();
    const uri = "/vendor/face-api/model";
    await Promise.all([
      faceapi.nets.ssdMobilenetv1.loadFromUri(uri),
      faceapi.nets.faceLandmark68Net.loadFromUri(uri),
      faceapi.nets.faceRecognitionNet.loadFromUri(uri),
    ]);
    faceapiLoaded = true;
    return faceapi;
  })();
  faceapiPromise.catch(() => (faceapiPromise = null));
  return faceapiPromise;
}

/** Find faces in an upright image. Returns boxes in its pixels with descriptors. */
async function detect(faceapi, img) {
  const W = img.width, H = img.height;
  const opts = new faceapi.SsdMobilenetv1Options({ minConfidence: MIN_SCORE, maxResults: 100 });
  // The detector works at 512 px, so small faces in group shots are found by also looking at 2×2 overlapping tiles.
  const tw = Math.round(W * 0.6), th = Math.round(H * 0.6);
  const regions = [{ x: 0, y: 0, w: W, h: H }, ...[[0, 0], [W - tw, 0], [0, H - th], [W - tw, H - th]].map(([x, y]) => ({ x, y, w: tw, h: th }))];
  const found = [];
  for (const r of regions) {
    const c = document.createElement("canvas");
    c.width = r.w; c.height = r.h;
    c.getContext("2d").drawImage(img, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    const res = await faceapi.detectAllFaces(c, opts).withFaceLandmarks().withFaceDescriptors();
    for (const d of res) {
      const b = d.detection.box;
      found.push({ x: r.x + b.x, y: r.y + b.y, w: b.width, h: b.height, score: d.detection.score, desc: d.descriptor });
    }
  }
  return nms(found).filter((f) => Math.min(f.w, f.h) >= MIN_FACE_PX);
}

// The face groups (about 1 KB each), kept between runs: with slow uploads a run starts for every photo or two, and
// each run keeps this copy up to date with the faces it finds. Fetched again after 10 minutes, for other browsers' work.
let clustersCache = null, clustersAt = 0;
async function loadClusters() {
  if (clustersCache && Date.now() - clustersAt < 10 * 60_000) return clustersCache;
  const rows = await api("/api/faces/clusters");
  clustersAt = Date.now();
  return (clustersCache = rows.map(([id, count, person, hex]) => ({ id, count, person, centroid: hexToF32(hex) })));
}

// Display copies made by this tab's uploads, kept until their faces have been looked for, so the face finder
// doesn't download what this browser just uploaded (id -> { blob, orientation }; the blob is the stored display copy).
// They're looked at first, before any older photos still waiting for the face finder.
const fresh = new Map();

/** A photo this tab just uploaded: look for its faces now, from the display copy still in memory. */
export function findFacesIn(id, displayBytes, orientation) {
  if (!(state.me?.can_upload || state.me?.is_admin)) return;
  fresh.set(id, { blob: new Blob([displayBytes], { type: "image/jpeg" }), orientation });
  scanAll();
}

/**
 * Scan one photo ([id, display_key, orientation]); returns the number of new faces found. With `existing` (the faces already on
 * the photo: boxes in the stored frame, with their status) it is looking again: faces set aside stay out, and the server
 * keeps names and refreshes the descriptor and crop of the faces it recognises (see saveFaces in src/faces.js).
 */
async function scanPhoto(faceapi, clusters, [id, displayKey, orientation], existing = null) {
  const again = !!existing;
  let blob = !again && fresh.get(id)?.blob;
  if (!blob) {
    const res = await fetch(imgUrl(displayKey), { credentials: "same-origin" });
    if (!res.ok) throw new Error(`image ${res.status}`);
    blob = await res.blob();
  }
  const bmp = await createImageBitmap(blob);
  try {
    let found = await detect(faceapi, bmp);
    if (again) {
      const stored = found.map((f) => ({ f, ...fromUpright({ x: f.x / bmp.width, y: f.y / bmp.height, w: f.w / bmp.width, h: f.h / bmp.height }, orientation) }));
      const m = matchFaces(stored, existing); // null: new; -1: a duplicate; else the face it is
      found = stored.filter((_, i) => m[i] === null || (m[i] >= 0 && existing[m[i]].status !== "rejected")).map((s) => s.f);
    }
    const faces = [];
    for (const f of found) {
      const up = { x: f.x / bmp.width, y: f.y / bmp.height, w: f.w / bmp.width, h: f.h / bmp.height };
      const crop = await cropJpeg(bmp, up, 160);
      const { key } = await api(`/api/upload/f/${crop.sha}`, { method: "PUT", body: crop.bytes, headers: { "content-type": "image/jpeg" } });
      const match = nearestCluster(f.desc, clusters);
      faces.push({ ...fromUpright(up, orientation), score: f.score, emb: f32ToHex(f.desc), crop_key: key, cluster: match ? match.cluster.id : null, desc: f.desc });
    }
    let r;
    try {
      r = await api(`/api/photos/${id}/faces`, { method: "POST", body: { source: SOURCE, orientation, ...(again ? { again: true } : {}), faces: faces.map(({ desc, ...x }) => x) } });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) return 0; // someone else scanned it meanwhile
      throw e;
    }
    // Keep the local groups in step so later photos in this run match faces found earlier.
    r.clusters.forEach((cid, i) => {
      if (cid === null) return; // looking again: left out
      const c = clusters.find((x) => x.id === cid);
      if (c) { c.centroid = addToCentroid(c.centroid, c.count, faces[i].desc); c.count++; }
      else clusters.push({ id: cid, count: 1, person: null, centroid: Float32Array.from(faces[i].desc) });
    });
    if (again) scan.updated += r.updated || 0;
    return again ? r.added : faces.length;
  } finally { bmp.close?.(); if (!again) fresh.delete(id); }
}

/**
 * Re-cut the face crops of photos rotated since their faces were found (the crops are cut from the upright copy, so
 * they'd still lie on their side). Runs quietly in a browser that can upload: after a rotation, and once per visit.
 */
let recropping = null;
export function fixCrops() {
  if (!canFix(state.me)) return Promise.resolve(0); // re-cutting crops replaces stored ones: trusted browsers and the admin
  if (recropping) { recropping.again = true; return recropping.done; }
  const run = { again: false };
  run.done = (async () => {
    let fixed = 0;
    try {
      for (let round = 0; round < 50; round++) {
        run.again = false;
        const { photos } = await api("/api/faces/recrop");
        if (!photos.length) { if (run.again) continue; break; }
        let saved = 0;
        for (const [id, displayKey, orientation, faces] of photos) {
          try {
            const res = await fetch(imgUrl(displayKey), { credentials: "same-origin" });
            if (!res.ok) continue;
            const bmp = await createImageBitmap(await res.blob());
            try {
              const crops = [];
              for (const [faceId, x, y, w, h] of faces) {
                const crop = await cropJpeg(bmp, toUpright({ x, y, w, h }, orientation), 160);
                const { key } = await api(`/api/upload/f/${crop.sha}`, { method: "PUT", body: crop.bytes, headers: { "content-type": "image/jpeg" } });
                crops.push({ id: faceId, crop_key: key });
              }
              const r = await api("/api/faces/recrop", { method: "POST", body: { photo: id, orientation, crops } });
              saved += r.saved; fixed += r.saved;
            } finally { bmp.close?.(); }
          } catch (e) { console.warn(`Couldn't re-cut the faces of photo ${id}:`, e); }
        }
        if (!saved && !run.again) break; // nothing could be done this round (e.g. images failing): don't spin
      }
    } catch (e) { console.warn("Face crop check failed:", e); }
    finally { recropping = null; }
    return fixed;
  })();
  recropping = run;
  return run.done;
}

/** How many photos uploaded in this tab are still waiting for the face finder. */
export const freshLeft = () => fresh.size;

// ---------- the scan queue (one per tab) ----------
const scan = { running: false, stop: false, done: 0, total: 0, faces: 0, updated: 0, failed: 0 };
const scanListeners = new Set();
export const onScanProgress = (fn) => (scanListeners.add(fn), () => scanListeners.delete(fn));
let pill = null;
function emit() {
  scanListeners.forEach((fn) => fn({ ...scan }));
  if (!scan.running) { pill?.remove(); pill = null; return; }
  if (!pill) {
    pill = h("div.scan-pill", { role: "status" });
    document.body.append(pill);
  }
  clear(pill, h("span.spinner"), h("span", scan.total ? `Finding faces ${scan.done} / ${scan.total}` : faceapiLoaded ? "Finding faces…" : "Loading face finder…"),
    h("button.link", { type: "button", onclick: () => { scan.stop = true; } }, "Stop"));
}

/**
 * Scan every photo that hasn't been scanned yet. Safe to call repeatedly: one run at a time, and a call during a run
 * (a new upload) makes it look for more work before it stops.
 */
export const isScanning = () => scan.running;
export async function scanAll() {
  if (scan.running) { scan.again = true; return; }
  if (!(state.me?.can_upload || state.me?.is_admin)) return;
  Object.assign(scan, { running: true, stop: false, again: false, done: 0, total: 0, faces: 0, updated: 0, failed: 0 });
  emit();
  try {
    const faceapi = await loadFaceApi();
    const clusters = await loadClusters();
    let after = 0, older = 0; // older: photos scanned that weren't just uploaded here
    for (;;) {
      scan.again = false;
      if (fresh.size) { // just uploaded here
        scan.total = scan.done + fresh.size;
        emit();
        for (const [id, f] of [...fresh]) {
          if (scan.stop) break;
          try { scan.faces += await scanPhoto(faceapi, clusters, [id, null, f.orientation]); }
          catch (e) { scan.failed++; console.warn(`Face scan failed for photo ${id}:`, e); }
          scan.done++;
          emit();
        }
        if (scan.stop) break;
        continue;
      }
      const todo = await api(`/api/faces/todo?after=${after}`);
      scan.total = scan.done + todo.remaining;
      emit();
      if (scan.stop) break;
      if (!todo.photos.length) { if (scan.again) continue; break; }
      for (const p of todo.photos) {
        if (scan.stop) break;
        after = p[0];
        older++;
        try { scan.faces += await scanPhoto(faceapi, clusters, p); }
        catch (e) { scan.failed++; console.warn(`Face scan failed for photo ${p[0]}:`, e); }
        scan.done++;
        emit();
      }
    }
    // Photos just uploaded here are reported on the Upload page ("Who's in this upload?"), so no toast for those alone
    // (with slow uploads there'd be one for every photo or two).
    if (older || scan.stop || scan.failed) toast(`Face scan ${scan.stop ? "stopped" : "finished"}: ${scan.faces} face${scan.faces === 1 ? "" : "s"} in ${scan.done} photo${scan.done === 1 ? "" : "s"}${scan.failed ? `, ${scan.failed} failed` : ""}`);
  } catch (e) {
    toast(`Face finder couldn't start: ${e.message}`, { error: true });
  } finally {
    scan.running = false;
    emit();
  }
}

/**
 * Look for faces again in these photos (also ones never scanned): the scan runs on the photo as it stands now (turned the
 * way it is shown). New faces are added and join the groups like a first scan; faces already there get a fresh descriptor
 * and crop (the old ones may come from a sideways scan) but keep their names; set-aside faces stay set aside.
 * Only runs when asked (the face finder is ~13 MB). Resolves { photos, added, updated } or null if the finder is busy.
 */
export async function redetect(source, { total = 0 } = {}) {
  if (!canFix(state.me)) return null; // looking again replaces faces already stored: trusted browsers and the admin
  if (scan.running) { toast("The face finder is busy. Try again when it has finished.", { error: true }); return null; }
  // `source` is a list of photo ids, or a function giving the next few (an empty list when there are no more), which keeps
  // each round small and picks up from what is still flagged.
  let pos = 0;
  const next = typeof source === "function" ? source : async () => source.slice(pos, (pos += 20));
  Object.assign(scan, { running: true, stop: false, again: false, done: 0, total: total || source.length, faces: 0, updated: 0, failed: 0 });
  emit();
  try {
    const faceapi = await loadFaceApi();
    clustersCache = null; // other browsers may have regrouped
    const clusters = await loadClusters();
    for (;;) {
      if (scan.stop) break;
      const part = await next();
      if (!part.length) break;
      const rows = await api(`/api/faces/photos?ids=${part.join(",")}`);
      for (const [id, displayKey, orientation, , boxes] of rows) {
        if (scan.stop) break;
        try { scan.faces += await scanPhoto(faceapi, clusters, [id, displayKey, orientation], boxes.map(([x, y, w, h, status]) => ({ x, y, w, h, status }))); }
        catch (e) { scan.failed++; console.warn(`Looking again failed for photo ${id}:`, e); }
        scan.done++;
        emit();
      }
      if (typeof source === "function") await new Promise((r) => setTimeout(r, 400)); // gentle on the browser and the server
    }
    const n = scan.faces, done = scan.done;
    toast(`${scan.stop ? "Stopped" : "Looked again"} in ${done} photo${done === 1 ? "" : "s"}: ${n ? `${n} new face${n === 1 ? "" : "s"} found` : "no new faces"}${scan.updated ? `, ${scan.updated} refreshed` : ""}${scan.failed ? `, ${scan.failed} failed` : ""}`);
    return { photos: done, added: n, updated: scan.updated };
  } catch (e) {
    toast(`Face finder couldn't start: ${e.message}`, { error: true });
    return null;
  } finally {
    scan.running = false;
    emit();
    scanAll(); // photos waiting from uploads carry on
  }
}

/** Has the photo been turned since its faces were found? (`photo` as GET /api/photos/:id gives it.) */
export { needsRecheck, faceLabel } from "./lib/faces.js";

/** How many photos were turned since their faces were found. */
export const recheckCount = async () => (await api("/api/faces/recheck?limit=1")).n;

/**
 * "Re-check faces" for every photo turned since its faces were found, a few at a time, from what is still flagged (so Stop,
 * and starting again later, carry on where it left off; a photo that fails is skipped for this run). Resolves true if it ran.
 */
export async function recheckAll() {
  let n, last = 0;
  try { n = await recheckCount(); } catch (e) { toast(e.message, { error: true }); return false; }
  if (!n) return false;
  return !!(await redetect(async () => {
    const ids = (await api(`/api/faces/recheck?limit=10&after=${last}`)).ids;
    if (ids.length) last = ids[ids.length - 1];
    return ids;
  }, { total: n }));
}

/** Bring back faces marked “Not a face”: `{ photos: [ids] }` or `{ faces: [ids] }`. Resolves how many came back (or null). */
export async function restoreFacesNow(body) {
  const r = await post("/api/faces/restore", body);
  if (!r) return null;
  toast(r.changed ? `Brought back ${r.changed} face${r.changed === 1 ? "" : "s"}` : "Nothing was marked “Not a face”");
  return r.changed;
}

/** The faces marked “Not a face” on a photo, with a button to bring each (or all) back. Resolves true if any came back. */
export async function setAsideDialog(photoId) {
  let rows;
  try { rows = await api(`/api/photos/${photoId}/set-aside`); } catch (e) { toast(e.message, { error: true }); return false; }
  if (!rows.length) { toast("Nothing on this photo is marked “Not a face”"); return false; }
  const back = new Set();
  let dlg = null;
  const grid = h("div.face-grid", rows.map(([id, crop]) => h("button.face-pick", { type: "button", title: "Tap to bring this face back", "aria-pressed": "false",
    onclick: (e) => { back.add(id); dlg.close("some"); } }, h("img", { src: imgUrl(crop), alt: "" }))));
  const r = await dialog("Dismissed detections", h("div.group-dialog", h("p.muted", "Marked “Not a face”. Tap one to bring it back, or bring them all back."), grid),
    [{ label: "Close", value: false }, { label: `Bring all back (${rows.length})`, value: "all", primary: true }], { onOpen: (d) => { dlg = d; } });
  if (r === "all") return !!(await restoreFacesNow({ photos: [photoId] }));
  if (r === "some") return !!(await restoreFacesNow({ faces: [...back] }));
  return false;
}

// ---------- learning from names ----------
// Each name confirmed teaches the groups: unconfirmed faces are regrouped around the faces already named (and away
// from people they were said not to be). The server says when the groups are behind (faces found, named, left out
// since); a trusted browser then works them out (well under a second for a few thousand faces) and saves what changed.
const embeddings = new Map(); // face id -> descriptor; descriptors never change, so each is downloaded once per tab
let embeddingsUpTo = 0, regrouping = null;
const closeness = new Map(); // face id -> distance to the named face it was matched to (closest first in the dialog)
export const canRegroup = () => !!(state.me?.is_admin || state.me?.status === "trusted");

export function regroupNow() {
  regrouping ||= (async () => {
    // Pages by face id: no single response grows with the archive. n, the "not" pairs and the groups come with the first page.
    let data = null, cursor = 0;
    const faces = [];
    for (let page = 0; page < 1000; page++) {
      const r = await api(`/api/faces/learn?after=${embeddingsUpTo}&cursor=${cursor}`);
      data ||= r;
      for (const [id, photo, status, person, cluster, score, b64] of r.faces) {
        if (b64) { embeddings.set(id, b64ToF32(b64)); embeddingsUpTo = Math.max(embeddingsUpTo, id); }
        const emb = embeddings.get(id);
        if (emb) faces.push({ id, photo, status, person, cluster, score, emb });
      }
      if (!r.next) break;
      cursor = r.next;
    }
    const not = new Map();
    for (const [f, p] of data.not) (not.get(f) || not.set(f, new Set()).get(f)).add(p);
    const r = regroup(faces, not, new Map(data.clusters.map(([id, person]) => [id, { person }])));
    closeness.clear();
    for (const [id, s] of r.suggestions) closeness.set(id, s.d);
    const dirty = r.groups.filter((g) => g.dirty);
    for (let i = 0; i === 0 || i < dirty.length; i += 100) {
      await api("/api/faces/regroup", { method: "POST", body: { n: data.n, done: i + 100 >= dirty.length,
        groups: dirty.slice(i, i + 100).map((g) => ({ id: g.id, person: g.person, centroid: f32ToHex(g.centroid), count: g.count, moved: g.moved })) } });
    }
    clustersCache = null; // the face finder matches new faces against the new groups
    return dirty.length;
  })().finally(() => { regrouping = null; });
  return regrouping;
}

// ---------- naming ----------
const personSuggest = (q) => personSuggestions(q, { create: true });
const personBody = (it) => (it.create ? { name: it.create } : it.id);

async function post(path, body) {
  try { return await api(path, { method: "POST", body }); }
  catch (e) { toast(e.message, { error: true }); return null; }
}

/**
 * Name (or dismiss) faces on the photo that's open. The face is named at once, but the photo's people are left to
 * wait with its other unsaved details (saving.js), so naming several faces in a row is one change to who's in it.
 * Resolves the server's answer, or null.
 */
async function nameOnPhoto(path, body) {
  const r = await post(path, { ...body, defer: true });
  if (!r) return null;
  for (const [photo, change] of Object.entries(r.people || {})) queueEdit(Number(photo), "people", change);
  return r;
}

/**
 * The save pill offers Undo for a face just named or dismissed on photo `photoId`: the face goes back to unnamed (with
 * its suggestion), and the person it added to the photo comes off again (still waiting, or saved since). Not when it
 * changed a name the face already had (that would need the old name put back on the photo too).
 */
function offerFaceUndo(photoId, r, label, iconName) {
  const change = r?.people?.[photoId] || {};
  if (!photoId || !r?.changed || !r.edits?.length || change.remove?.length) return;
  if ((change.add || []).includes(NO_ONE)) label = "Not a face · no one left to name"; // the last face: that answers "who" (the server says so)
  offerUndo(photoId, { label, icon: iconName, edits: r.edits, people: (change.add || []).filter(Number.isInteger) });
}

/**
 * The ✕ on someone in Who whose face is named on the photo: the name comes off the face too, or they would still be listed (as
 * "Remove name" on the face takes them off Who). `saved`: they are on the photo itself, or waiting to be. Undo puts both back.
 */
export async function takeOffPhoto(photo, person, saved) {
  const r = await post("/api/faces/name", { faces: photo.faces.filter((f) => f.status === "named" && f.person_id === person.id).map((f) => f.id), person: null, defer: true });
  if (!r) return false;
  if (saved) queueEdit(photo.id, "people", { remove: [person.id] });
  offerUndo(photo.id, { label: `Took ${person.label} off`, icon: "person", edits: r.edits, run: saved ? () => queueEdit(photo.id, "people", { add: [person.id] }) : null });
  return true;
}

/** Say yes to a face's suggestion ("Bob?") without opening the dialog. Resolves true if it was named. */
export async function acceptSuggestion(face, photoId = null) {
  const r = await nameOnPhoto("/api/faces/name", { faces: [face.id], person: face.suggest_id });
  offerFaceUndo(photoId, r, `Named ${face.suggest_name}`, "face");
  if (r?.changed) awardPoints(r.changed * POINTS.confirm);
  return !!r;
}

/** “Not a face” (or nobody to name) without opening the dialog. Resolves true if it was marked. */
export async function rejectFace(face, photoId = null) {
  const r = await nameOnPhoto("/api/faces/reject", { faces: [face.id] });
  offerFaceUndo(photoId, r, "Marked “Not a face”", "close");
  if (r?.changed) awardPoints(r.changed * POINTS.confirm);
  return !!r;
}

/**
 * “No one to name” on a photo with unnamed faces: all of them are marked “Not a face” in one go, which leaves nobody, so the
 * server answers "who" with it (public/js/lib/noone.js). Undo brings the faces back. Resolves true if they were marked.
 */
export async function dismissFaces(faceIds, photoId) {
  const r = await nameOnPhoto("/api/faces/reject", { faces: faceIds });
  offerFaceUndo(photoId, r, `Marked ${faceIds.length === 1 ? "the face" : `${faceIds.length} faces`} “Not a face”`, "close");
  if (r?.changed) awardPoints(r.changed * POINTS.confirm);
  return !!r;
}

/**
 * Name one face (from the info panel or the boxes on the photo).
 * `face` comes from GET /api/photos/:id; with `photoId` (the photo it's on), naming or dismissing an unnamed face
 * offers Undo in the save pill. Resolves true if anything changed.
 */
export async function nameFace(face, photoId = null) {
  let picked = null, dlg = null;
  const picker = chipInput({ values: [], placeholder: "Type a name", suggest: personSuggest, onAdd: (it) => { picked = it; dlg?.close(""); }, onRemove: () => {} });
  const suggest = face.status === "detected" && face.suggest_name;
  const buttons = [];
  if (face.status === "named") {
    if (face.person_id) buttons.push({ label: `See photos of ${face.name}`, value: "photos", row: 0 });
    buttons.push({ label: `Use as ${face.name}'s picture`, value: "cover", row: 0 });
    if (face.person_id && !state.me.viewer) buttons.push({ label: `Edit ${face.name}…`, value: "edit", row: 0 });
    buttons.push({ label: "Remove name", value: "clear", row: 0 });
  }
  buttons.push({ label: "Not a face", value: "reject", danger: true, row: 1, start: true });
  if (suggest) buttons.push({ label: "Someone else", value: "not", row: 1 });
  if (suggest) buttons.push({ label: `Yes, ${face.suggest_name}`, value: "yes", primary: true, row: 1 });
  buttons.push({ label: "Cancel", value: false, row: 1 });
  const r = await dialog(face.name ? face.name : suggest ? `Is this ${face.suggest_name}?` : "Who is this?",
    h("div.face-dialog",
      h("img.face-big", { src: imgUrl(face.crop_key), alt: "" }),
      pickerField(face.name || suggest ? "Someone else?" : "Name", picker)),
    buttons, { onOpen: (d) => { dlg = d; setTimeout(() => d.querySelector(".chip-input input")?.focus(), 50); }, backdropClose: true });
  const unnamed = face.status !== "named";
  if (picked) {
    // A new person: the people list must know them before the photo's (waiting) people can show their name.
    const ok = await nameOnPhoto("/api/faces/name", { faces: [face.id], person: personBody(picked) });
    if (ok && picked.create) await loadPeople().catch(() => {});
    if (unnamed) offerFaceUndo(photoId, ok, `Named ${picked.create || picked.label}`, "face");
    if (unnamed && ok?.changed) awardPoints(ok.changed * POINTS.name); // renaming a named face doesn't score
    return !!ok;
  }
  if (r === "photos") { location.hash = `#/?person=${face.person_id}`; return false; }
  if (r === "yes") return acceptSuggestion(face, photoId);
  if (r === "clear") return !!(await nameOnPhoto("/api/faces/name", { faces: [face.id], person: null }));
  if (r === "cover") {
    if (await post(`/api/people/${face.person_id}`, { cover: face.id })) { loadPeople(); toast(`${face.name}'s picture on the People page changed`); }
    return false;
  }
  if (r === "edit") {
    // Rename (or fix the aliases of) the person, in the People page's dialog. Imported here: people-page.js imports this file.
    const find = () => (state.people || []).find((p) => p.id === face.person_id);
    const person = find() || (await loadPeople().then(find, () => null));
    if (!person) { toast(`Couldn't find ${face.name} in the People list`, { error: true }); return false; }
    const { editPerson } = await import("./people-page.js");
    return !!(await editPerson(person));
  }
  if (r === "reject") return unnamed ? rejectFace(face, photoId) : !!(await nameOnPhoto("/api/faces/reject", { faces: [face.id] }));
  if (r === "not") return !!(await post("/api/faces/split", { faces: [face.id], not: face.suggest_id }));
  return false;
}

/**
 * Review a whole group: tap faces that don't belong, then name the rest in one go.
 * `group` = [clusterId, personId, count, crops]. Resolves true if anything changed.
 */
export async function reviewGroup([clusterId, personId]) {
  const data = await api(`/api/faces/clusters/${clusterId}`);
  if (!data.faces.length) return false;
  const person = personId ? state.people.find((p) => p.id === personId) : null;
  const off = new Set();
  // Most likely first: faces matched to a named face, closest first (the rest keep the detector's order).
  const order = (f) => closeness.get(f.id) ?? Infinity;
  const shown = [...data.faces].sort((a, b) => order(a) - order(b)).slice(0, 150);
  let yesBtn = null, notBtn = null;
  const count = h("span.muted");
  const sync = () => {
    for (const b of grid.querySelectorAll(".face-pick")) { const on = !off.has(Number(b.dataset.id)); b.classList.toggle("off", !on); b.setAttribute("aria-pressed", String(on)); }
    const n = shown.length - off.size;
    count.textContent = `${n} of ${shown.length} selected`;
    if (yesBtn) { yesBtn.textContent = person ? `Yes, ${person.name}${off.size ? ` (${n})` : ""}` : yesBtn.textContent; yesBtn.disabled = !n; }
    const noFace = grid.closest("dialog")?.querySelector('.dlg-actions button[value="reject"]');
    if (noFace) { noFace.textContent = notWords(n); noFace.disabled = !n; }
    if (notBtn) { notBtn.textContent = `Someone else${off.size ? ` (${n})` : ""}`; notBtn.disabled = !n; }
  };
  // Each face, with "Photo" under it to see the whole picture (handy for blurry faces and children).
  const grid = h("div.face-grid", shown.map((f) => h("div.face-cell",
    h("button.face-pick", { type: "button", title: "Tap to leave this face out (or back in)", "aria-pressed": "true", "data-id": f.id,
      onclick: () => { off.has(f.id) ? off.delete(f.id) : off.add(f.id); sync(); } },
      h("img", { src: imgUrl(f.crop_key), alt: "", loading: "lazy" })),
    f.display_key ? h("button.link.face-photo", { type: "button", title: "See the whole photo", onclick: (e) => showInPhoto(f, e.currentTarget.closest("dialog")) }, "Photo") : null)));
  const all = h("button.link", { type: "button", onclick: () => { off.clear(); sync(); } }, "Select all");
  const none = h("button.link", { type: "button", onclick: () => { shown.forEach((f) => off.add(f.id)); sync(); } }, "Select none");
  let picked = null, dlg = null;
  const picker = chipInput({ values: [], placeholder: person ? `Someone other than ${person.name}?` : "Type a name", suggest: personSuggest,
    onAdd: (it) => { picked = it; dlg?.close("name"); }, onRemove: () => {} });
  const notWords = (n) => (n === 1 ? "Not a face" : "Not faces");
  const buttons = [{ label: notWords(shown.length), value: "reject", danger: true }, { label: "Cancel", value: false }];
  // "Someone else": the selected faces leave this group and are never suggested as this person again (they stay unnamed).
  if (person) buttons.push({ label: "Someone else", value: "not" }, { label: `Yes, ${person.name}`, value: "yes", primary: true });
  const heading = person
    ? (data.faces.length === 1 ? `Is this ${person.name}?` : `Are these ${person.name}?`)
    : `Who is this? (${data.faces.length} face${data.faces.length === 1 ? "" : "s"})`;
  const r = await dialog(heading,
    h("div.group-dialog",
      h("p.muted.dlg-hint", "Tap a face to leave it out, or tap it again to put it back. Only the selected faces are named."),
      h("div.pick-bar", count, all, none),
      grid,
      data.faces.length > shown.length ? h("p.muted", `Showing ${shown.length} of ${data.faces.length}. The rest stay in this group for next time.`) : null,
      pickerField(person ? "Or name the selected faces" : "Name", picker)),
    buttons, { onOpen: (d) => { dlg = d; yesBtn = d.querySelector('.dlg-actions button[value="yes"]'); notBtn = d.querySelector('.dlg-actions button[value="not"]'); sync(); }, backdropClose: true });
  const chosen = shown.filter((f) => !off.has(f.id)).map((f) => f.id);
  const excluded = [...off];
  // Faces left out of "Are these X?" are remembered as not X, so they aren't suggested as X again.
  const leaveOut = () => (excluded.length ? post("/api/faces/split", { faces: excluded, not: person && r === "yes" && !picked ? person.id : undefined }) : null);
  if (picked || r === "yes") {
    if (!chosen.length) return false;
    await leaveOut();
    const ok = await post("/api/faces/name", { faces: chosen, person: picked ? personBody(picked) : person.id });
    if (ok) { if (picked?.create) await loadPeople(); toast(`Named ${chosen.length} face${chosen.length === 1 ? "" : "s"}`); }
    return !!ok;
  }
  if (r === "reject") {
    if (!chosen.length) return false;
    await leaveOut();
    return !!(await post("/api/faces/reject", { faces: chosen }));
  }
  if (r === "not") {
    if (!chosen.length) return false;
    const ok = await post("/api/faces/split", { faces: chosen, not: person.id }); // the faces left out stay as they are
    if (ok) toast(`${chosen.length} face${chosen.length === 1 ? "" : "s"} won't be suggested as ${person.name} again`);
    return !!ok;
  }
  return false;
}

/**
 * The whole photo a face is in, with that face outlined, over the dialog it was opened from. Tap anywhere to close;
 * "Open photo" opens it in a new tab.
 */
function showInPhoto(face, host) {
  const b = toUpright(face, face.orientation);
  const close = () => layer.remove();
  const layer = h("div.photo-peek", { onclick: (e) => { if (!e.target.closest("a")) close(); } },
    h("div.photo-peek-frame",
      h("img", { src: imgUrl(face.display_key), alt: "" }),
      h("span.photo-peek-box", { style: { left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` } })),
    h("div.photo-peek-bar", h("a", { href: `#/?photo=${face.photo_id}`, target: "_blank", rel: "noopener" }, `Open photo #${face.photo_id}`), h("span.muted", "Tap to close")));
  const onKey = (e) => { if (e.key === "Escape" && layer.isConnected) { e.preventDefault(); e.stopPropagation(); close(); } };
  host.addEventListener("keydown", onKey, { capture: true });
  host.addEventListener("cancel", (e) => { if (layer.isConnected) { e.preventDefault(); close(); } }, { once: true });
  host.append(layer);
}

/**
 * Choose which of a person's named faces is their picture on the People page (oldest photo first, by decade).
 * Resolves true if it changed.
 */
export async function choosePicture(person) {
  let data;
  try { data = await api(`/api/people/${person.id}/faces`); } catch (e) { toast(e.message, { error: true }); return false; }
  if (!data.faces.length) { toast(`None of ${person.name}'s faces are named yet. Name some (People → Faces to name, or tap a face on a photo), then pick one here.`); return false; }
  const decades = new Map();
  for (const [id, crop, from] of data.faces) {
    const k = from ? `${from.slice(0, 3)}0s` : "Undated";
    (decades.get(k) || decades.set(k, []).get(k)).push({ id, crop, year: from ? from.slice(0, 4) : "" });
  }
  let chosen = null, dlg = null;
  const body = h("div.cover-pick",
    h("p.muted", "Tap the one to show on the People page."),
    [...decades].map(([k, faces]) => [h("h3.cover-dec", k, " ", h("small.muted", `${faces.length}`)),
      h("div.face-grid.cover-grid", faces.map((f) => h(`button.face-pick.cover-face${f.id === data.cover ? ".current" : ""}`, {
        type: "button", title: f.year || "Undated", onclick: () => { chosen = f.id; dlg?.close("pick"); } },
        h("img", { src: imgUrl(f.crop), alt: "", loading: "lazy" }), f.year ? h("small", f.year) : null)))]));
  const r = await dialog(`${person.name}'s picture`, body,
    [{ label: "Cancel", value: false }, { label: "Automatic", value: "auto" }], { onOpen: (d) => { dlg = d; } });
  const next = r === "auto" ? null : chosen; // a tapped face sets `chosen` and closes the dialog
  if ((r !== "auto" && chosen === null) || next === data.cover) return false;
  if (!(await post(`/api/people/${person.id}`, { cover: next }))) return false;
  await loadPeople();
  toast(next === null ? "Back to automatic" : "Picture changed");
  return true;
}

/** Label for a face chip/box: the confirmed name, "Name?" for a suggestion, or "?" */

