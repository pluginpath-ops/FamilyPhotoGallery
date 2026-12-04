// Info panel: inline metadata editors for one photo, plus the bulk-edit dialog.
import { api, state, imgUrl, thumbUrl, matchPeople, loadPeople, noteFacet, facetsChanged } from "./api.js";
import { h, clear, chipInput, toast, dialog, confirmDialog, icon, iconButton, timeAgo, fmtBytes } from "./ui.js";
import { parseDate, formatRange } from "./lib/dates.js";
import { rotateOrientation } from "./lib/jpeg.js";
import { renderTurned } from "./imaging.js";
import { downloadOne } from "./download.js";
import { nameFace, acceptSuggestion, rejectFace, faceLabel, scanAll, fixCrops } from "./faces.js";
import { addToAlbumDialog } from "./collections.js";
import { requestsField } from "./requests.js";
import { askable, noteAnswersSeen } from "./questions.js";

const FIELD_LABELS = { file: "picture (a better copy)", caption: "caption", date_text: "date", place: "place", city: "city", state: "state", country: "country", geo: "coordinates", people: "people", tags: "tags", rotation: "rotation", deleted: "deletion" };

async function save(id, changes) {
  try {
    await api(`/api/photos/${id}/edit`, { method: "POST", body: changes });
    facetsChanged(); // it may have answered a question, or filled in what a photo needed (the chips' counts)
    return true;
  } catch (e) {
    toast(e.message, { error: true });
    return false;
  }
}

function provNote(photo, ...fields) {
  const who = fields.map((f) => photo.provisional?.[f]).find(Boolean);
  return who ? h("small.prov-note", `Suggested by ${who}, not yet confirmed`) : null;
}

// The panel is rebuilt after every save, so "just saved" is remembered here and replayed on the new panel.
let lastSaved = null; // { id, key, at }
const SAVED_MS = 2200;
function markSaved(id, key) { lastSaved = { id, key, at: Date.now() }; }

/**
 * The little status next to a field's label: a Save button while there are unsaved changes,
 * "Saving…" during the request, then a green "Saved" tick that pops in and fades away.
 */
function saveStatus(photoId, key) {
  const el = h("span.save-state", { "aria-live": "polite" });
  let timer = null;
  const set = (s, { onSave, onRetry } = {}) => {
    clearTimeout(timer);
    el.className = `save-state ${s}`;
    if (s === "dirty") clear(el, h("button.save-btn", { type: "button", onclick: onSave }, "Save"));
    else if (s === "saving") clear(el, h("span.spinner"), "Saving…");
    else if (s === "saved") {
      clear(el, icon("check"), "Saved");
      const left = lastSaved && lastSaved.id === photoId && lastSaved.key === key ? SAVED_MS - (Date.now() - lastSaved.at) : SAVED_MS;
      timer = setTimeout(() => { el.classList.add("gone"); }, Math.max(left, 600));
    } else if (s === "error") clear(el, "Not saved · ", h("button.link", { type: "button", onclick: onRetry }, "Retry"));
    else clear(el);
  };
  if (lastSaved && lastSaved.id === photoId && lastSaved.key === key && Date.now() - lastSaved.at < SAVED_MS) set("saved");
  return { el, set };
}

// The label row is a div with a <label> in it (not the whole field in a <label>), so the ? and Save buttons in the row
// don't become what tapping the label activates.
function labelRow(label, status, forId) { return h("span.lbl-row", forId ? h("label.lbl", { for: forId }, label) : h("span.lbl", label), status.el); }

function textField({ photoId, key, label, value, placeholder, multiline, onSave, prov, hint, list }) {
  const input = multiline
    ? h("textarea", { rows: 2, placeholder, value: value || "" })
    : h("input", { type: "text", placeholder, value: value || "", list, enterkeyhint: "done" });
  input.dataset.key = key;
  input.id = `f-${photoId}-${key}`;
  const status = saveStatus(photoId, key);
  let last = value || "";
  let inflight = null;
  const dirty = () => input.value.trim() !== last.trim();
  input.isDirty = dirty;
  const commit = async () => {
    const v = input.value.trim();
    if (v === last.trim() || v === inflight) return;
    inflight = v;
    status.set("saving");
    const ok = await onSave(v || null);
    inflight = null;
    if (ok) {
      last = v;
      status.set(dirty() ? "dirty" : "saved", { onSave: commit });
      if (!input.isConnected || !input.offsetParent) toast(`${label} saved`); // the panel was closed or moved on
    } else status.set("error", { onRetry: commit });
  };
  input.addEventListener("input", () => { if (!inflight) status.set(dirty() ? "dirty" : "idle", { onSave: commit }); });
  input.addEventListener("blur", commit);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) { e.preventDefault(); input.blur(); }
    if (e.key === "Escape") { input.value = last; status.set("idle"); input.blur(); e.stopPropagation(); }
  });
  if (multiline) {
    const fit = () => { input.style.height = "auto"; input.style.height = `${input.scrollHeight + 2}px`; };
    input.addEventListener("input", fit);
    requestAnimationFrame(fit);
  }
  return h(`div.field${prov ? ".provisional" : ""}`, labelRow(label, status, input.id), input, hint || null, prov);
}

/** Wrap a chip add/remove so the field's label shows Saving… / Saved. */
function chipSaver(status, fn) {
  return async (it) => {
    status.set("saving");
    const ok = await fn(it);
    status.set(ok ? "saved" : "error", { onRetry: () => chipSaver(status, fn)(it) });
  };
}

function datePreview(text) {
  if (!text) return "e.g. “summer 1978”, “c. 1965”, “early 70s”, “4 July 1976”";
  const d = parseDate(text);
  return d ? `→ ${d.label}` : "Not recognised as a date (kept as written; the photo stays “undated”)";
}

function peopleSuggest(q, current) {
  const have = new Set(current.map((p) => p.id));
  const out = matchPeople(q).filter((p) => !have.has(p.id)).map((p) => ({ id: p.id, label: p.name, hint: p.aliases || null }));
  if (!state.people.some((p) => p.name.toLowerCase() === q.trim().toLowerCase())) out.push({ create: q.trim(), label: `Add “${q.trim()}” as a new person` });
  return out;
}

function tagSuggest(q, current) {
  const t = q.trim().toLowerCase();
  const have = new Set(current.map((x) => x.toLowerCase()));
  const out = state.facets.tags.filter((x) => x.v.toLowerCase().includes(t) && !have.has(x.v.toLowerCase())).slice(0, 8).map((x) => ({ id: x.v, label: x.v, hint: `${x.n}` }));
  if (!out.some((x) => x.label.toLowerCase() === t)) out.push({ id: q.trim(), label: `Add tag “${q.trim()}”` });
  return out;
}

function describeEdit(e) {
  const val = (v) => {
    try { v = JSON.parse(v); } catch {}
    if (v === null || v === "" || (Array.isArray(v) && !v.length)) return "nothing";
    if (Array.isArray(v)) return v.map((x) => (typeof x === "number" ? state.people.find((p) => p.id === x)?.name || `#${x}` : x)).join(", ");
    if (typeof v === "object" && "lat" in v) return `${v.lat}, ${v.lng}`;
    if (typeof v === "object" && "o" in v) return "new orientation";
    if (typeof v === "boolean") return v ? "deleted" : "restored";
    return `“${String(v).slice(0, 60)}”`;
  };
  if (e.field === "file") return `${e.author_name || "Someone"} replaced the picture with a better copy`;
  if (e.field === "rotation_old") return `${e.author_name || "Someone"} rotated an earlier copy of the picture`;
  if (e.field === "point") {
    const who = state.people.find((p) => p.id === e.person_id)?.name || "someone";
    return `${e.author_name || "Someone"} ${e.new_value && e.new_value !== "null" ? (e.old_value && e.old_value !== "null" ? "moved" : "marked") : "took away"} where ${who} is`;
  }
  return `${e.author_name || "Someone"} set ${FIELD_LABELS[e.field] || e.field} to ${val(e.new_value)}`;
}

/**
 * Rotate by quarter turns. Only the copies the site shows are turned; the original keeps its pixels and gets the new
 * orientation as metadata (written into downloads). If the photo has stood this way before, the copies from then are
 * reused (instant, and turning back and forth doesn't re-compress them); otherwise they're made from the display copy.
 */
async function rotate(photo, delta, { quiet = false } = {}) {
  const o = rotateOrientation(photo.orientation, delta);
  try {
    const before = (photo.history || []).filter((e) => e.field === "rotation" && e.status !== "reverted")
      .flatMap((e) => [e.new_value, e.old_value]).map((v) => { try { return JSON.parse(v); } catch { return null; } })
      .find((v) => v?.o === o && v.d && v.t && v.tw && v.th);
    if (before) return await saveRotation(photo.id, before, quiet);
    if (!quiet) toast("Rotating…");
    const res = await fetch(imgUrl(photo.display_key), { credentials: "same-origin" });
    if (!res.ok) throw new Error(`couldn't load the photo (${res.status})`);
    const bmp = await createImageBitmap(await res.blob());
    let d;
    try { d = await renderTurned(bmp, delta); } finally { bmp.close?.(); }
    const put = (kind, x) => api(`/api/upload/${kind}/${x.sha}`, { method: "PUT", body: x.bytes, headers: { "content-type": "image/jpeg" } });
    const [dk, mk, tk] = await Promise.all([put("d", d.display), put("m", d.mid), put("t", d.thumb)]);
    return await saveRotation(photo.id, { o, d: dk.key, m: mk.key, me: d.mid.edge, mq: d.mid.quality, t: tk.key, tw: d.thumb.w, th: d.thumb.h }, quiet);
  } catch (e) {
    if (quiet) throw e;
    toast(`Rotate failed: ${e.message}`, { error: true });
    return false;
  }
}

/** Its face crops still show it the old way round: re-cut them, then show the new ones. */
async function afterRotate(photo, onChange) {
  if (photo.faces?.length && (await fixCrops())) onChange();
}

async function saveRotation(id, value, quiet) {
  if (!quiet) return save(id, { rotation: { value } });
  await api(`/api/photos/${id}/edit`, { method: "POST", body: { rotation: { value } } });
  return true;
}

/**
 * Rotate several photos by the same quarter turns (-1 left, 1 right, 2 upside down), two at a time, in this browser.
 * Returns how many were turned; failures are reported once at the end.
 */
export async function rotateMany(ids, delta, onProgress = () => {}) {
  let done = 0, failed = 0, next = 0;
  const work = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      try { await rotate(await api(`/api/photos/${id}`), delta, { quiet: true }); done++; }
      catch { failed++; }
      onProgress(done + failed, ids.length);
    }
  };
  await Promise.all([work(), work()]);
  if (done) fixCrops(); // their face crops, in the background
  if (failed) toast(`Rotated ${done}, but couldn't rotate ${failed}. Try those again.`, { error: true });
  return done;
}

/**
 * Render the info panel for `photo` (from GET /api/photos/:id).
 * onChange() is called after a successful save so the caller can reload the photo.
 */
export function renderInfo(photo, { onChange, onDeleted, onHover = () => {}, onMark = null }) {
  if (state.me.viewer) return renderReadOnly(photo, onHover);
  const id = photo.id;
  const me = state.me;
  const saveField = (field) => async (value) => {
    const ok = await save(id, { [field]: { value } });
    if (ok) { markSaved(id, field); onChange(); }
    return ok;
  };
  const tf = (field, opts) => textField({ photoId: id, key: field, onSave: saveField(field), prov: provNote(photo, field), ...opts });
  const dateHint = h("small.hint", datePreview(photo.date_text));

  const dateField = tf("date_text", { label: "When", value: photo.date_text, placeholder: "Add a date, even a rough one", hint: dateHint });
  dateField.querySelector("input").addEventListener("input", (e) => (dateHint.textContent = datePreview(e.target.value)));

  const chipDone = async (key, ok, after) => { if (ok) { markSaved(id, key); await after?.(); onChange(); } return ok; };
  const peopleStatus = saveStatus(id, "people");
  // Someone the face finder missed (back of a head, a profile, a baby): a pin on their chip marks where they are.
  const pinFor = (v) => {
    if (!onMark || namedFace(photo, v.id)) return null;
    const pt = pointOf(photo, v.id);
    const tip = pt ? `Move or take away where ${v.label} is` : `Mark where ${v.label} is in the photo`;
    return h(`button.chip-pin${pt ? ".set" : ""}`, { type: "button", "data-tip": tip, "aria-label": tip,
      onclick: (e) => { e.stopPropagation(); onHover(null); onMark({ id: v.id, name: v.label }, pt); } }, icon("pin"));
  };
  const peopleField = h(`div.field${photo.provisional.people ? ".provisional" : ""}`, labelRow("Who", peopleStatus),
    chipInput({
      values: photo.people.map((p) => ({ id: p.id, label: p.name })),
      placeholder: photo.people.length ? "Add someone" : "Who's in this photo?",
      suggest: (q) => peopleSuggest(q, photo.people),
      onAdd: chipSaver(peopleStatus, async (it) => chipDone("people", await save(id, { people: { add: [it.create ? { name: it.create } : it.id] } }), it.create ? loadPeople : null)),
      onRemove: chipSaver(peopleStatus, async (it) => chipDone("people", await save(id, { people: { remove: [it.id] } }))),
      extra: pinFor,
    }), provNote(photo, "people"));
  peopleField.dataset.field = "people";
  // Pointing at a name outlines that person's face on the photo (when their face is named there), or shows a small
  // marker where someone marked them.
  const hoverPerson = (e) => {
    const chip = e.target.closest?.(".chip");
    const i = chip ? [...chip.parentElement.querySelectorAll(":scope > .chip")].indexOf(chip) : -1;
    onHover(personMarks(photo, photo.people[i]?.id));
  };
  peopleField.addEventListener("mouseover", hoverPerson);
  peopleField.addEventListener("mouseleave", () => onHover(null));

  // Faces found in the photo: tap one to name it (or confirm a suggestion).
  const canScan = me.can_upload || me.is_admin;
  const facesRow = photo.faces.length
    ? h("div.field", h("span.lbl-row", h("span.lbl", "Faces"), h("small.muted", photo.faces.some((f) => f.status !== "named") ? "Tap a face to name it" : "")),
        h("div.face-row", photo.faces.map((f) => h("div.face-wrap", {
            // Pointing at a face outlines it on the photo.
            onmouseenter: () => onHover([f.id]), onmouseleave: () => onHover(null), onfocusin: () => onHover([f.id]), onfocusout: () => onHover(null) },
          h(`button.face-chip.${f.status === "named" ? "named" : f.suggest_name ? "suggested" : "unknown"}`, {
            type: "button", "data-tip": "Edit", "aria-label": f.status === "named" ? `${f.name}: edit` : "Who is this? Edit",
            onclick: async () => { if (await nameFace(f)) { markSaved(id, "people"); onChange(); } },
          }, h("img", { src: `/img/${f.crop_key}`, alt: "", loading: "lazy" }), h("span", faceLabel(f))),
          f.status === "detected" ? faceQuickButtons(f, () => { onHover(null); markSaved(id, "people"); onChange(); }) : null))))
    : !photo.faces_scanned && canScan
      ? h("p.hint", h("button.link", { type: "button", onclick: () => scanAll() }, "Find faces"), " in this and other new photos")
      : null;

  const placeList = `places-${id}`;
  const details = h("details.place-details", { open: !!(photo.city || photo.state || photo.country || photo.lat !== null) },
    h("summary", "Place details"),
    tf("city", { label: "City / town", value: photo.city }),
    tf("state", { label: "State / region", value: photo.state }),
    tf("country", { label: "Country", value: photo.country }),
    tf("geo", { label: "Coordinates", value: photo.lat !== null ? `${photo.lat}, ${photo.lng}` : "", placeholder: "39.0968, -120.0324 (paste from a maps app)" }),
  );
  const placeField = h("div",
    tf("place", { label: "Where", value: photo.place, placeholder: "e.g. Lake Tahoe, Grandma's house", list: placeList }),
    h("datalist", { id: placeList }, state.facets.places.map((p) => h("option", { value: p.v }))),
    details);

  const tagsStatus = saveStatus(id, "tags");
  const tagsField = h(`div.field${photo.provisional.tags ? ".provisional" : ""}`, labelRow("Tags", tagsStatus),
    chipInput({
      values: photo.tags.map((t) => ({ id: t, label: t })),
      placeholder: "Add a tag (wedding, christmas, beach…)",
      suggest: (q) => tagSuggest(q, photo.tags),
      onAdd: chipSaver(tagsStatus, async (it) => chipDone("tags", await save(id, { tags: { add: [it.id] } }), () => noteFacet("tags", it.id))),
      onRemove: chipSaver(tagsStatus, async (it) => chipDone("tags", await save(id, { tags: { remove: [it.id] } }))),
    }), provNote(photo, "tags"));

  const caption = tf("caption", { label: "Caption", value: photo.caption, multiline: true, placeholder: "What's happening? Any story behind it?" });

  // "Ask for help" on each of these asks the family about it.
  askable(dateField, photo, "date", onChange);
  askable(peopleField, photo, "people", onChange);
  askable(placeField.firstElementChild, photo, "place", onChange);
  askable(caption, photo, "caption", onChange);
  askable(tagsField, photo, "tags", onChange);
  noteAnswersSeen(photo);

  // Albums this photo is in: tap one to open it, × to take the photo out, or add it to another.
  const albumsField = h("div.field", h("span.lbl", "Albums"),
    h("div.chips.album-chips",
      (photo.albums || []).map((a) => h("span.chip", h("a", { href: `#/?album=${a.id}` }, a.name),
        h("button", { type: "button", "aria-label": `Take out of ${a.name}`, onclick: async () => {
          try { await api(`/api/albums/${a.id}/photos`, { method: "POST", body: { remove: [id] } }); onChange(); } catch (e) { toast(e.message, { error: true }); }
        } }, "×"))),
      h("button.link", { type: "button", onclick: async () => { if (await addToAlbumDialog([id])) onChange(); } }, "+ Add to album")));

  const canRotate = me.can_upload || me.is_admin;
  const actions = h("div.info-actions",
    downloadButtons(photo),
    h("div.tool-group",
      canRotate ? iconButton("rotl", "Rotate left", async () => { if (await rotate(photo, -1)) { onChange(); afterRotate(photo, onChange); } }) : null,
      canRotate ? iconButton("rotr", "Rotate right", async () => { if (await rotate(photo, 1)) { onChange(); afterRotate(photo, onChange); } }) : null,
      photo.deleted_at || photo.delete_flagged_by ? null : iconButton("trash", "Delete", async () => {
        if (!(await confirmDialog("Delete this photo?", me.status === "trusted" ? `It goes to the trash, where ${state.site.admin} can restore it.` : `It will be flagged for deletion. ${state.site.admin.charAt(0).toUpperCase() + state.site.admin.slice(1)} decides.`, "Delete", true))) return;
        if (await save(id, { deleted: { value: true } })) { toast(me.status === "trusted" ? "Moved to trash" : "Flagged for deletion"); onDeleted(); }
      }, ".danger")));

  const banner = photo.deleted_at ? h("p.banner", "In the trash") : photo.delete_flagged_by ? h("p.banner", `Flagged for deletion by ${photo.delete_flagged_by}`) : null;
  const hist = photo.history.length ? h("details.history", h("summary", `History (${photo.history.length})`),
    h("ul", photo.history.map((e) => h(`li.${e.status}`, describeEdit(e), h("small", ` · ${timeAgo(e.created_at)}${e.status !== "accepted" ? ` · ${e.status}` : ""}`))))) : null;
  const meta = h("p.meta", `${photo.width} × ${photo.height} · ${fmtBytes(photo.bytes)} · #${id}`,
    me.is_admin && photo.original_filename ? h("span", ` · ${photo.original_filename}`) : null,
    me.is_admin && photo.raw_filename ? h("span", { title: "The raw file this was exported from (only you see this)" }, ` · from ${photo.raw_filename}`) : null,
    me.is_admin && photo.scanned_at ? h("span", ` · scanned ${photo.scanned_at.replace("T", " ")}`) : null);

  const dupes = photo.dupes?.length ? h("p.hint.dupe-hint", "Possibly the same photo as ",
    photo.dupes.map((d, i) => [i ? ", " : "", h("a", { href: `#/?photo=${d.id}` }, `#${d.id}`)]), me.is_admin || me.can_upload ? [" (", h("a", { href: "#/admin/dupes" }, "sort it out"), ")"] : null) : null;
  return h("div.info", banner, dateField, peopleField, facesRow, placeField, caption, tagsField, albumsField, requestsField(photo, onChange), nearbyStrip(photo), actions, dupes, hist, meta);
}

const namedFace = (photo, pid) => photo.faces.some((f) => f.status === "named" && f.person_id === pid);
const pointOf = (photo, pid) => (photo.points || []).find((p) => p.person_id === pid) || null;
/** What to show on the photo for a person: their named faces' ids, else "p<id>" for their point, else null. */
function personMarks(photo, pid) {
  if (!pid) return null;
  const ids = photo.faces.filter((f) => f.status === "named" && f.person_id === pid).map((f) => f.id);
  return ids.length ? ids : pointOf(photo, pid) ? [`p${pid}`] : null;
}

/**
 * ✓ (yes, it's the suggested person) and ✗ (not a face) on an unconfirmed face, so neither needs the dialog.
 * `done` runs after either one worked.
 */
export function faceQuickButtons(f, done) {
  const run = (fn) => async (e) => {
    e.stopPropagation();
    const btns = e.currentTarget.parentElement.querySelectorAll("button.face-yes, button.face-no");
    btns.forEach((b) => (b.disabled = true));
    if (await fn(f)) done(); else btns.forEach((b) => (b.disabled = false));
  };
  return h("span.face-quick",
    // data-tip, not title: the browser's own tooltip waits a second or more; this one shows at once (see ui.js).
    f.suggest_name ? h("button.face-yes", { type: "button", "data-tip": `Yes, this is ${f.suggest_name}`, "aria-label": `Yes, this is ${f.suggest_name}`, onclick: run(acceptSuggestion) }, "✓") : null,
    h("button.face-no", { type: "button", "data-tip": "Not a face", "aria-label": "Not a face", onclick: run(rejectFace) }, "✕"));
}

/**
 * Taken / uploaded around the same time: thumbnails of the photos just before and after this one in date order or in
 * upload order. Tapping one opens it in a list of everything from around then, in that order, so the arrows walk on.
 */
function nearbyStrip(photo) {
  return [
    aroundStrip(photo, photo.taken, "dnear", "Taken around then"),
    aroundStrip(photo, photo.nearby, "near", "Uploaded around then", photo.batch_id ? [" · ", h("a", { href: `#/?batch=${encodeURIComponent(photo.batch_id)}` }, "Same upload")] : null),
  ];
}

function aroundStrip(photo, rows, param, label, extra = null) {
  if (!rows || rows.length < 2) return null;
  const link = (more = "") => `#/?${param}=${photo.id}${more}`;
  return h("div.field.nearby",
    h("span.lbl-row", h("span.lbl", label), h("small", h("a", { href: link() }, "See all"), extra)),
    h("div.nearby-strip", rows.map((r) => h(`a.nearby-tile${r[0] === photo.id ? ".current" : ""}`, {
      href: r[0] === photo.id ? link() : link(`&photo=${r[0]}`), title: `#${r[0]}`, "aria-label": r[0] === photo.id ? "This photo" : `Photo ${r[0]}`,
      style: { aspectRatio: `${r[2]} / ${r[3]}` },
    }, h("img", { src: thumbUrl(r[1]), alt: "", loading: "lazy" })))));
}

/**
 * Download: [Original] [HD (2048 px)] [SD (1024 px)], each with its file size. Every one has the photo's metadata
 * written in. HD and SD only when they're smaller than the original; SD once the photo has a phone-size copy.
 */
function downloadButtons(photo) {
  const s = photo.sizes || {};
  const btn = (size, label, bytes, primary) => h(`button.dl-btn${primary ? ".primary" : ""}`, { type: "button", onclick: () => downloadOne(photo.id, size) },
    h("span", label), bytes ? h("small", fmtBytes(bytes)) : null);
  // A smaller copy is only offered when it really is smaller than the original.
  const long = Math.max(photo.width, photo.height), midEdge = photo.mid_edge || 1024;
  return h("div.dl",
    h("div.dl-head", h("strong", "Download"),
      h("a.link", { href: `/api/photos/${photo.id}/download?inline=1`, target: "_blank", rel: "noopener" }, "View original in a new tab")),
    h("div.dl-group",
      btn("original", "Original", s.original, true),
      long > 2048 ? btn("display", "HD (2048 px)", s.display) : null,
      photo.mid_key && long > midEdge ? btn("mid", `SD (${midEdge} px)`, s.mid) : null));
}

/** What a view-only visitor sees: the information, as text, and the download buttons. */
function renderReadOnly(photo, onHover = () => {}) {
  const row = (label, ...value) => value.some(Boolean) ? h("div.field.ro", h("span.lbl", label), h("div.ro-val", ...value)) : null;
  const when = photo.date_text ? [photo.date_text, photo.date_from && formatRange(photo.date_from, photo.date_to) !== photo.date_text ? h("small.muted", ` (${formatRange(photo.date_from, photo.date_to)})`) : null] : [];
  const where = [photo.place, [photo.city, photo.state, photo.country].filter(Boolean).join(", ")].filter(Boolean);
  const named = photo.faces.filter((f) => f.status === "named");
  return h("div.info.read-only",
    row("When", ...when),
    row("Who", photo.people.length ? h("div.ro-chips", photo.people.map((p) => h("a.chip", { href: `#/?person=${p.id}`,
      onmouseenter: () => onHover(personMarks(photo, p.id)), onmouseleave: () => onHover(null) }, p.name))) : null),
    named.length ? h("div.face-row", named.map((f) => h("a.face-chip.named", { href: `#/?person=${f.person_id}`, title: f.name,
      onmouseenter: () => onHover([f.id]), onmouseleave: () => onHover(null) },
      h("img", { src: `/img/${f.crop_key}`, alt: "", loading: "lazy" }), h("span", f.name)))) : null,
    row("Where", where.length ? where.join(" · ") : null),
    row("Caption", photo.caption ? h("p.ro-caption", photo.caption) : null),
    row("Tags", photo.tags.length ? h("div.ro-chips", photo.tags.map((t) => h("a.chip", { href: `#/?tag=${encodeURIComponent(t)}` }, t))) : null),
    row("Albums", photo.albums?.length ? h("div.ro-chips", photo.albums.map((a) => h("a.chip", { href: `#/?album=${a.id}` }, a.name))) : null),
    !photo.date_text && !photo.people.length && !photo.place && !photo.caption ? h("p.muted", "Nothing is known about this photo yet.") : null,
    nearbyStrip(photo),
    h("div.info-actions", downloadButtons(photo)),
    h("p.meta", `${photo.width} × ${photo.height} · ${fmtBytes(photo.bytes)} · #${photo.id}`));
}

/**
 * The details form used for a selection and for an upload batch: set date/place/caption, add people/tags.
 * `values` prefills it (from a previous call). Returns { changes, values } with new people already created, or null.
 */
export async function detailsDialog(title, values = {}, { intro = null, applyLabel = "Apply", fileDates = false } = {}) {
  const people = [...(values.people || [])], tags = [...(values.tags || [])];
  let peopleBox, tagsBox;
  const date = h("input", { type: "text", value: values.date || "", placeholder: "Leave empty to keep each photo's date" });
  const dateHint = h("small.hint", values.date ? datePreview(values.date) : "");
  date.addEventListener("input", () => (dateHint.textContent = date.value ? datePreview(date.value) : ""));
  const place = h("input", { type: "text", value: values.place || "", placeholder: "Leave empty to keep", list: "bulk-places" });
  const caption = h("textarea", { rows: 2, value: values.caption || "", placeholder: "Leave empty to keep each photo's caption" });
  const renderPeople = () => clear(peopleBox, chipInput({
    values: people.map((p) => ({ id: p.id ?? p.create, label: p.label })), placeholder: "Add people to all",
    suggest: (q) => peopleSuggest(q, people.filter((p) => p.id)),
    onAdd: (it) => { people.push(it.create ? { create: it.create, label: it.create } : it); renderPeople(); peopleBox.querySelector("input").focus(); },
    onRemove: (it) => { people.splice(people.findIndex((p) => (p.id ?? p.create) === it.id), 1); renderPeople(); },
  }));
  const renderTags = () => clear(tagsBox, chipInput({
    values: tags.map((t) => ({ id: t, label: t })), placeholder: "Add tags to all",
    suggest: (q) => tagSuggest(q, tags),
    onAdd: (it) => { tags.push(it.id); renderTags(); tagsBox.querySelector("input").focus(); },
    onRemove: (it) => { tags.splice(tags.indexOf(it.id), 1); renderTags(); },
  }));
  peopleBox = h("div"); tagsBox = h("div");
  renderPeople(); renderTags();
  const ok = await dialog(title, h("div.bulk",
    intro ? h("p.muted", intro) : null,
    h("label.field", h("span.lbl", "When"), date, dateHint),
    h("label.field", h("span.lbl", "Where"), place, h("datalist", { id: "bulk-places" }, state.facets.places.map((p) => h("option", { value: p.v })))),
    h("div.field", h("span.lbl", "Add people"), peopleBox),
    h("div.field", h("span.lbl", "Add tags"), tagsBox),
    h("label.field", h("span.lbl", "Caption"), caption)),
    [{ label: "Cancel", value: false }, ...(fileDates ? [{ label: "Use file dates…", value: "filedates" }] : []), { label: applyLabel, value: true, primary: true }],
    { onOpen: () => (values.date || values.place ? null : date.focus()) });
  if (ok === "filedates") return { fileDates: true };
  if (!ok) return null;
  // Create new people once, then reuse their ids everywhere.
  try {
    for (const p of people) if (p.create && !p.id) { p.id = (await api("/api/people", { method: "POST", body: { name: p.create } })).id; p.label = p.create; delete p.create; }
    if (people.length) await loadPeople();
  } catch (e) { toast(e.message, { error: true }); return null; }
  const changes = {};
  if (date.value.trim()) changes.date_text = { value: date.value.trim() };
  if (place.value.trim()) changes.place = { value: place.value.trim() };
  if (caption.value.trim()) changes.caption = { value: caption.value.trim() };
  if (people.length) changes.people = { add: people.map((p) => p.id) };
  if (tags.length) changes.tags = { add: [...tags] };
  return { changes, values: { date: date.value.trim(), place: place.value.trim(), caption: caption.value.trim(), people, tags } };
}

/** One line describing a set of details, e.g. "summer 1985 · Alaska · Bob, Sue · #roll 12". */
export function describeDetails(v) {
  if (!v) return "";
  return [v.date, v.place, v.people?.map((p) => p.label).join(", "), v.tags?.map((t) => `#${t}`).join(" "), v.caption && `“${v.caption.slice(0, 40)}${v.caption.length > 40 ? "…" : ""}”`].filter(Boolean).join(" · ");
}

/** Apply details to photos in chunks of 100. Returns true if all went through. */
export async function applyDetails(ids, changes, { quiet = false } = {}) {
  if (!ids.length || !Object.keys(changes).length) return true;
  try {
    for (let i = 0; i < ids.length; i += 100) {
      if (!quiet) toast(`Saving ${Math.min(i + 100, ids.length)} of ${ids.length}…`);
      await api("/api/edit", { method: "POST", body: { ids: ids.slice(i, i + 100), changes } });
    }
    if (!quiet) toast(`Updated ${ids.length} photo${ids.length === 1 ? "" : "s"}`);
    for (const t of changes.tags?.add || []) noteFacet("tags", t); // so they're suggested at once (the server's counts catch up within minutes)
    if (changes.place?.value) noteFacet("places", changes.place.value);
    return true;
  } catch (e) {
    toast(e.message, { error: true });
    return false;
  }
}

/** Bulk edit for a selection. */
export async function bulkEdit(ids) {
  const canFile = !!(state.me.is_admin || state.me.can_upload);
  const r = await detailsDialog(`Edit ${ids.length} photo${ids.length === 1 ? "" : "s"}`, {}, { fileDates: canFile });
  if (r?.fileDates) return useFileDates(ids);
  if (!r || !Object.keys(r.changes).length) return false;
  return applyDetails(ids, r.changes);
}

const fmtDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/**
 * "When" from each photo's own file date: the camera's "date taken", or, if the file doesn't say, when it was last
 * changed. Shows what that would give first. Only for photos this browser uploaded (or any, for the admin).
 */
export async function useFileDates(ids) {
  const chunks = [];
  for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
  let sum;
  try {
    const parts = await Promise.all(chunks.map((c) => api("/api/photos/file-dates", { method: "POST", body: { ids: c } })));
    sum = parts.reduce((a, p) => ({
      usable: a.usable + p.usable, without: a.without + p.without_when,
      from: [a.from, p.from].filter(Boolean).sort()[0] || null, to: [a.to, p.to].filter(Boolean).sort().at(-1) || null,
      years: Object.entries(p.years).reduce((y, [k, n]) => ({ ...y, [k]: (y[k] || 0) + n }), a.years),
    }), { usable: 0, without: 0, from: null, to: null, years: {} });
  } catch (e) { toast(e.message, { error: true }); return false; }
  const n = ids.length;
  if (!sum.usable) {
    await dialog("No file dates", h("p", state.me.is_admin ? "None of these photos has a file date." : "None of these photos has a file date you can use (only the photos you uploaded yourself)."));
    return false;
  }
  const replace = h("input", { type: "checkbox" });
  const withWhen = sum.usable - sum.without;
  const years = Object.entries(sum.years).sort(([a], [b]) => a.localeCompare(b));
  const ok = await dialog("Use the files' dates?", h("div.bulk",
    h("p", `${sum.usable === n ? (n === 1 ? "This photo's file" : `All ${n} files`) : `${sum.usable} of these ${n} files`} ${sum.from === sum.to ? `say ${fmtDay(sum.from)}` : `range from ${fmtDay(sum.from)} to ${fmtDay(sum.to)}`}.`),
    years.length > 1 ? h("p.muted", years.map(([y, k]) => `${y}: ${k}`).join(" · ")) : null,
    h("p.muted", "That's the date the camera recorded or, if the file doesn't say, when the file was last changed. For scans it's the scan date, so check the years look right."),
    withWhen ? h("label.opt-check", replace, ` Also replace the When on the ${withWhen} that already have one`) : null,
    h("p.muted", "Each change shows in the photo's history and can be undone.")),
  [{ label: "Cancel", value: false }, { label: "Set When", value: true, primary: true }]);
  if (!ok) return false;
  let changed = 0;
  try {
    for (const [i, c] of chunks.entries()) {
      if (chunks.length > 1) toast(`Setting dates… ${i * 100} of ${n}`, { ms: 60000 });
      changed += (await api("/api/photos/file-dates", { method: "POST", body: { ids: c, apply: true, replace: replace.checked } })).changed;
    }
  } catch (e) { toast(e.message, { error: true }); }
  toast(`Set the When on ${changed} photo${changed === 1 ? "" : "s"}`);
  return changed > 0;
}
