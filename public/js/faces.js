// Faces in the browser: detection with face-api (TensorFlow.js, WebGL), grouping, and the naming dialogs.
// Nothing leaves the site: the browser downloads each photo's display copy, finds faces, and sends back only
// boxes, 128-number descriptors and small crops. face-api and its models (~13 MB) load only when scanning.
import { api, state, loadPeople, imgUrl, matchPeople, ApiError } from "./api.js";
import { h, clear, toast, dialog, chipInput } from "./ui.js";
import { fromUpright, nearestCluster, addToCentroid, f32ToHex, hexToF32, nms } from "./lib/faces.js";
import { cropJpeg } from "./imaging.js";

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

/** Scan one photo ([id, display_key, orientation]); returns the number of faces found. */
async function scanPhoto(faceapi, clusters, [id, displayKey, orientation]) {
  let blob = fresh.get(id)?.blob;
  if (!blob) {
    const res = await fetch(imgUrl(displayKey), { credentials: "same-origin" });
    if (!res.ok) throw new Error(`image ${res.status}`);
    blob = await res.blob();
  }
  const bmp = await createImageBitmap(blob);
  try {
    const found = await detect(faceapi, bmp);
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
      r = await api(`/api/photos/${id}/faces`, { method: "POST", body: { source: SOURCE, faces: faces.map(({ desc, ...x }) => x) } });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) return 0; // someone else scanned it meanwhile
      throw e;
    }
    // Keep the local groups in step so later photos in this run match faces found earlier.
    r.clusters.forEach((cid, i) => {
      const c = clusters.find((x) => x.id === cid);
      if (c) { c.centroid = addToCentroid(c.centroid, c.count, faces[i].desc); c.count++; }
      else clusters.push({ id: cid, count: 1, person: null, centroid: Float32Array.from(faces[i].desc) });
    });
    return faces.length;
  } finally { bmp.close?.(); fresh.delete(id); }
}

/** How many photos uploaded in this tab are still waiting for the face finder. */
export const freshLeft = () => fresh.size;

// ---------- the scan queue (one per tab) ----------
const scan = { running: false, stop: false, done: 0, total: 0, faces: 0, failed: 0 };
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
  Object.assign(scan, { running: true, stop: false, again: false, done: 0, total: 0, faces: 0, failed: 0 });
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

// ---------- naming ----------
function personSuggest(q) {
  const out = matchPeople(q).map((p) => ({ id: p.id, label: p.name, hint: p.aliases || null }));
  if (!state.people.some((p) => p.name.toLowerCase() === q.trim().toLowerCase())) out.push({ create: q.trim(), label: `Add “${q.trim()}” as a new person` });
  return out;
}
const personBody = (it) => (it.create ? { name: it.create } : it.id);

async function post(path, body) {
  try { return await api(path, { method: "POST", body }); }
  catch (e) { toast(e.message, { error: true }); return null; }
}

/**
 * Name one face (from the info panel or the boxes on the photo).
 * `face` comes from GET /api/photos/:id. Resolves true if anything changed.
 */
export async function nameFace(face) {
  let picked = null, dlg = null;
  const picker = chipInput({ values: [], placeholder: "Type a name", suggest: personSuggest, onAdd: (it) => { picked = it; dlg?.close(""); }, onRemove: () => {} });
  const suggest = face.status === "detected" && face.suggest_name;
  const buttons = [{ label: "Cancel", value: false }];
  if (face.status === "named") buttons.push({ label: "Remove name", value: "clear" });
  buttons.push({ label: "Not a face / ignore", value: "reject" });
  if (suggest) buttons.push({ label: `Yes, ${face.suggest_name}`, value: "yes", primary: true });
  const r = await dialog(face.name ? `This is ${face.name}` : suggest ? `Is this ${face.suggest_name}?` : "Who is this?",
    h("div.face-dialog",
      h("img.face-big", { src: imgUrl(face.crop_key), alt: "" }),
      h("label.field", h("span.lbl", face.name || suggest ? "Someone else?" : "Name"), picker)),
    buttons, { onOpen: (d) => { dlg = d; setTimeout(() => d.querySelector(".chip-input input")?.focus(), 50); } });
  if (picked) { await loadPeopleIfNew(picked); return !!(await post("/api/faces/name", { faces: [face.id], person: personBody(picked) })); }
  if (r === "yes") return !!(await post("/api/faces/name", { faces: [face.id], person: face.suggest_id }));
  if (r === "clear") return !!(await post("/api/faces/name", { faces: [face.id], person: null }));
  if (r === "reject") return !!(await post("/api/faces/reject", { faces: [face.id] }));
  return false;
}
async function loadPeopleIfNew(it) { if (it.create) setTimeout(loadPeople, 300); }

/**
 * Review a whole group: tap faces that don't belong, then name the rest in one go.
 * `group` = [clusterId, personId, count, crops]. Resolves true if anything changed.
 */
export async function reviewGroup([clusterId, personId]) {
  const data = await api(`/api/faces/clusters/${clusterId}`);
  if (!data.faces.length) return false;
  const person = personId ? state.people.find((p) => p.id === personId) : null;
  const off = new Set();
  const shown = data.faces.slice(0, 150);
  const grid = h("div.face-grid", shown.map((f) => {
    const b = h("button.face-pick", { type: "button", title: "Tap to leave this face out", "aria-pressed": "true",
      onclick: () => { off.has(f.id) ? off.delete(f.id) : off.add(f.id); b.classList.toggle("off", off.has(f.id)); b.setAttribute("aria-pressed", String(!off.has(f.id))); } },
      h("img", { src: imgUrl(f.crop_key), alt: "", loading: "lazy" }));
    return b;
  }));
  let picked = null, dlg = null;
  const picker = chipInput({ values: [], placeholder: person ? `Someone other than ${person.name}?` : "Type a name", suggest: personSuggest,
    onAdd: (it) => { picked = it; dlg?.close("name"); }, onRemove: () => {} });
  const buttons = [{ label: "Cancel", value: false }, { label: "Not faces / ignore", value: "reject" }];
  if (person) buttons.push({ label: `Yes, ${person.name}`, value: "yes", primary: true });
  const r = await dialog(person ? `Are these ${person.name}?` : `Who is this? (${data.faces.length} face${data.faces.length === 1 ? "" : "s"})`,
    h("div.group-dialog",
      h("p.muted", "Tap any face that doesn't belong to leave it out."),
      grid,
      data.faces.length > shown.length ? h("p.muted", `Showing ${shown.length} of ${data.faces.length}. The rest stay in this group for next time.`) : null,
      h("label.field", h("span.lbl", person ? "Or name them" : "Name"), picker)),
    buttons, { onOpen: (d) => { dlg = d; } });
  const chosen = shown.filter((f) => !off.has(f.id)).map((f) => f.id);
  const excluded = [...off];
  if (picked || r === "yes") {
    if (!chosen.length) return false;
    if (excluded.length) await post("/api/faces/split", { faces: excluded });
    const ok = await post("/api/faces/name", { faces: chosen, person: picked ? personBody(picked) : person.id });
    if (ok) { if (picked?.create) await loadPeople(); toast(`Named ${chosen.length} face${chosen.length === 1 ? "" : "s"}`); }
    return !!ok;
  }
  if (r === "reject") {
    if (!chosen.length) return false;
    if (excluded.length) await post("/api/faces/split", { faces: excluded });
    return !!(await post("/api/faces/reject", { faces: chosen }));
  }
  return false;
}

/** Label for a face chip/box: the confirmed name, "Name?" for a suggestion, or "?" */
export const faceLabel = (f) => (f.status === "named" ? f.name : f.suggest_name ? `${f.suggest_name}?` : "?");
