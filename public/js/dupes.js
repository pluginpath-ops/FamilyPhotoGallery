// Duplicates by appearance, in the browser: the list of every photo's fingerprint, the "this looks like a photo
// that's already here" question during upload, and the scan that fingerprints older photos (no model to download).
// The maths is in lib/phash.js; the Worker side is src/dupes.js.
import { api, state, imgUrl } from "./api.js";
import { h, clear, toast, dialog } from "./ui.js";
import { prepare, findMatches, words } from "./lib/phash.js";
import { appearanceGrid } from "./imaging.js";

// ---------- every photo's fingerprint ----------
let server = null, serverAt = 0, loading = null;
const local = new Map(); // id -> words: fingerprinted in this tab, maybe not in `server` yet

function refresh() {
  loading ||= api("/api/dupes/fingerprints")
    .then((r) => { server = new Map(r.fps.map(([id, fp]) => [id, words(fp)]).filter(([, w]) => w)); serverAt = Date.now(); })
    .finally(() => (loading = null));
  return loading;
}

/** [[id, words]] for every photo not in the trash. Rechecked at most once a minute (a 304 when nothing changed). */
export async function fingerprintList({ fresh = false } = {}) {
  try {
    if (!server || fresh || Date.now() - serverAt > 60_000) await refresh();
  } catch (e) {
    if (!server) { console.warn("Fingerprint list unavailable:", e); server = new Map(); serverAt = Date.now(); }
  }
  const out = [...server];
  for (const [id, w] of local) if (!server.has(id)) out.push([id, w]);
  return out;
}

/** Note a photo fingerprinted in this tab, so later checks see it straight away. */
export const remember = (id, fp) => { const w = words(fp); if (w) local.set(id, w); };

/** How alike, in words, from the distance findMatches gives (0–128 bits). */
export const closeness = (dist) => (dist <= 4 ? "looks identical" : dist <= 14 ? "looks very similar" : "looks similar, could be another shot");

/** Why a file was flagged: { look, name, dist } → "same file name · looks very similar" and the like. */
export const reasons = (m) => [m.name && "same file name", m.look ? closeness(m.dist) : m.dist != null && m.dist < 128 ? "looks different" : null].filter(Boolean).join(" · ");

// ---------- the question at upload ----------
let chain = Promise.resolve();
let sticky = null; // { batch, answer }: "do the same for the rest of this upload"
let waiting = 0;

/**
 * Ask whether to upload `file` although it may be `matches` (photos here: [{ id, dist, look, name }]) and/or `inBatch`
 * (other files in this upload: [{ file, preview, dist, look, name, gone() }]): `look` = the pictures look alike,
 * `name` = same file name. `preview` is the new file's thumbnail (a Blob).
 * One question at a time; resolves "skip", "upload", or "none" when nothing is left to ask about (the other files
 * in this upload it looked like were skipped meanwhile).
 */
export function askLookalike({ file, preview, matches, inBatch, batch }) {
  waiting++;
  const run = async () => {
    try {
      inBatch = inBatch.filter((m) => !m.gone?.());
      if (!matches.length && !inBatch.length) return "none";
      if (sticky && sticky.batch === batch) return sticky.answer;
      return await lookalikeDialog({ file, preview, matches, inBatch, batch });
    } finally { waiting--; }
  };
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}

async function lookalikeDialog({ file, preview, matches, inBatch, batch }) {
  const urls = [];
  const blobImg = (b) => { const u = URL.createObjectURL(b); urls.push(u); return h("img", { src: u, alt: "" }); };
  const here = await Promise.all(matches.slice(0, 3).map((m) => api(`/api/photos/${m.id}`).then((p) => ({ ...m, p })).catch(() => null)));
  const old = [
    ...here.filter(Boolean).map((m) => h("a", { href: `#/?photo=${m.id}`, target: "_blank", title: [m.p.date_text, m.p.place].filter(Boolean).join(" · ") || "Open in a new tab" },
      h("img", { src: imgUrl(m.p.thumb_key), alt: "" }),
      h("small", `#${m.id} · ${reasons(m)}`))),
    ...inBatch.slice(0, 2).map((m) => h("div", m.preview ? blobImg(m.preview) : null, h("small", `${m.file.name} (this upload) · ${reasons(m)}`))),
  ];
  const look = [...matches, ...inBatch].some((m) => m.look);
  const more = waiting > 1 ? h("input", { type: "checkbox" }) : null;
  const title = matches.length
    ? (look ? "This looks like a photo that's already here" : "A photo with this file name is already here")
    : (look ? "This looks like another file in this upload" : "Another file in this upload has this name");
  const r = await dialog(title, h("div.name-dups.look-dups",
    h("p.muted", look
      ? "It may be the same picture edited, cropped, re-exported or scanned again. Skip it, or upload it anyway: it will be marked as a possible duplicate, so it can be sorted out later (Admin → Duplicates)."
      : "Usually that means it's already uploaded, but cameras reuse names like IMG_0001, so compare the pictures. Skip it, or upload it anyway; unless they plainly look different, it's marked as a possible duplicate (Admin → Duplicates)."),
    h("div.look-dup",
      h("div.look-dup-new", blobImg(preview), h("small", h("strong", file.name), h("br"), "New")),
      h("div.look-dup-old", old)),
    more ? h("label.name-dup-all", more, ` Do the same for the rest of this upload (${waiting - 1} more waiting)`) : null),
    [{ label: "Upload anyway", value: "upload" }, { label: "Skip it", value: "skip", primary: true }]);
  setTimeout(() => urls.forEach((u) => URL.revokeObjectURL(u)), 1000);
  const answer = r === "upload" ? "upload" : "skip"; // closing the dialog skips, the safe choice
  if (more?.checked) sticky = { batch, answer };
  return answer;
}

// ---------- fingerprinting older photos ----------
// Which copy older photos are fingerprinted from. Either matches uploads well; the choice is about download size,
// so it's remembered per browser (Admin → Duplicates).
export const BACKFILL_SOURCES = {
  display: { label: "2048 px copies (sharper)", kb: 400 },
  thumb: { label: "Thumbnails (for slow connections)", kb: 45 },
};
const SOURCE_KEY = "dupes-backfill-source";
export const backfillSource = () => (BACKFILL_SOURCES[localStorage.getItem(SOURCE_KEY)] ? localStorage.getItem(SOURCE_KEY) : "display");
export const setBackfillSource = (v) => { if (BACKFILL_SOURCES[v]) localStorage.setItem(SOURCE_KEY, v); };
const scan = { running: false, stop: false, done: 0, total: 0, found: 0, failed: 0, from: "display" };
const scanListeners = new Set();
export const onCheckProgress = (fn) => (scanListeners.add(fn), () => scanListeners.delete(fn));
export const isChecking = () => scan.running;
let pill = null;
function emit() {
  scanListeners.forEach((fn) => fn({ ...scan }));
  if (!scan.running) { pill?.remove(); pill = null; return; }
  if (!pill) { pill = h("div.scan-pill.dupe-scan", { role: "status" }); document.body.append(pill); }
  clear(pill, h("span.spinner"), h("span", scan.total ? `Checking for duplicates ${scan.done} / ${scan.total}` : "Checking for duplicates…"),
    h("button.link", { type: "button", onclick: () => { scan.stop = true; } }, "Stop"));
}

/** Fingerprint one older photo from its display copy or thumbnail and record what it looks like. Returns the number of new pairs. */
async function checkPhoto(list, [id, displayKey, thumbKey]) {
  const res = await fetch(imgUrl(scan.from === "thumb" ? thumbKey : displayKey), { credentials: "same-origin" });
  if (!res.ok) throw new Error(`image ${res.status}`);
  let gr;
  try {
    const bmp = await createImageBitmap(await res.blob());
    try { gr = appearanceGrid(bmp); } finally { bmp.close?.(); }
  } catch (e) {
    // An image the browser can't decode won't get better: mark it so it isn't tried again.
    await api(`/api/photos/${id}/dupes`, { method: "POST", body: { phash: "", matches: [], source: "scan" } });
    throw e;
  }
  const q = prepare(gr);
  const matches = findMatches(q, list, { exclude: id }).slice(0, 10).map(({ id, dist }) => ({ id, dist }));
  const r = await api(`/api/photos/${id}/dupes`, { method: "POST", body: { phash: q.stored, matches, source: "scan" } });
  if (r.already) return 0;
  list.push([id, words(q.stored)]);
  remember(id, q.stored);
  return r.added || 0;
}

/** Fingerprint every photo that hasn't been yet (resumable: it picks up where any earlier run stopped). One run per tab. */
export async function checkAll({ from = backfillSource() } = {}) {
  if (scan.running) return;
  if (!(state.me?.can_upload || state.me?.is_admin)) return;
  Object.assign(scan, { running: true, stop: false, done: 0, total: 0, found: 0, failed: 0, from: BACKFILL_SOURCES[from] ? from : "display" });
  emit();
  try {
    const list = await fingerprintList({ fresh: true });
    let after = 0;
    for (;;) {
      const todo = await api(`/api/dupes/todo?after=${after}`);
      scan.total = scan.done + todo.remaining;
      emit();
      if (!todo.photos.length || scan.stop) break;
      for (const p of todo.photos) {
        if (scan.stop) break;
        after = p[0];
        try { scan.found += await checkPhoto(list, p); }
        catch (e) { scan.failed++; console.warn(`Duplicate check failed for photo ${p[0]}:`, e); }
        scan.done++;
        emit();
      }
    }
    if (scan.done) toast(`Duplicate check ${scan.stop ? "stopped" : "finished"}: ${scan.done} photo${scan.done === 1 ? "" : "s"} checked, ${scan.found} possible duplicate${scan.found === 1 ? "" : "s"}${scan.failed ? `, ${scan.failed} failed` : ""}`);
  } catch (e) {
    toast(`Duplicate check couldn't run: ${e.message}`, { error: true });
  } finally {
    scan.running = false;
    emit();
  }
}
