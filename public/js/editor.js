// Info panel: inline metadata editors for one photo, plus the bulk-edit dialog.
import { api, state, imgUrl, thumbUrl, matchPeople, loadPeople, noteFacet, personName } from "./api.js";
import { h, clear, chipInput, toast, dialog, confirmDialog, icon, iconButton, timeAgo, fmtBytes } from "./ui.js";
import { parseDate, formatRange } from "./lib/dates.js";
import { applyPending, parseGeo } from "./lib/pending.js";
import { queueEdit, dropField, flush, pendingFor, fieldStatus, isSending, onSaved, onStatus } from "./saving.js";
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

/**
 * The little status next to a field's label, drawn from saving.js: "Saving in 10" (counting down; tap it to save
 * now) while a change waits, "Saving…" during the request, then a green "Saved" tick that pops in and fades away.
 * Found again by photo and field whenever that changes, so it keeps up after the panel is rebuilt.
 */
function saveStatus(photoId, key) {
  const el = h("span.save-state", { "aria-live": "polite", "data-photo": photoId, "data-save": key });
  paintStatus(el);
  return { el };
}

function paintStatus(el) {
  const id = Number(el.dataset.photo), key = el.dataset.save;
  const s = fieldStatus(id, key);
  const sig = s?.state || "idle";
  if (sig === "counting") {
    let b = el.querySelector(".save-btn");
    if (el.dataset.sig !== "counting" || !b) {
      el.className = "save-state counting";
      // Read out once ("Saving in 10 seconds"), not every second.
      el.setAttribute("aria-live", "off");
      b = h("button.save-btn", { type: "button", "aria-label": "Save now", "data-tip": "Tap to save now", onclick: (e) => { e.preventDefault(); flush(id); } });
      clear(el, b);
    }
    const text = `Saving in ${s.left}`;
    if (b.textContent !== text) b.textContent = text;
  } else if (sig !== el.dataset.sig) {
    clearTimeout(el.fade);
    el.className = `save-state ${sig}`;
    el.setAttribute("aria-live", "polite");
    if (sig === "saving") clear(el, h("span.spinner"), "Saving…");
    else if (sig === "saved") {
      clear(el, icon("check"), "Saved");
      el.fade = setTimeout(() => el.classList.add("gone"), Math.max(s.left, 600));
    } else if (sig === "error") clear(el, "Not saved · ", h("button.link", { type: "button", title: s.message, onclick: () => flush(id) }, "Retry"));
    else clear(el);
  }
  el.dataset.sig = sig;
}
onStatus((id) => document.querySelectorAll(`.save-state[data-photo="${id}"]`).forEach(paintStatus));
// Tags and places used in a save are suggested at once (the server's counts catch up later).
onSaved((id, r, changes) => {
  if (!r) return;
  for (const t of changes.tags?.add || []) noteFacet("tags", t);
  if (changes.place?.value) noteFacet("places", changes.place.value);
});

// The label row is a div with a <label> in it (not the whole field in a <label>), so the ? and Save buttons in the row
// don't become what tapping the label activates.
function labelRow(label, status, forId) { return h("span.lbl-row", forId ? h("label.lbl", { for: forId }, label) : h("span.lbl", label), status.el); }

/** A text field's saved value as its input shows it. */
export function fieldText(photo, key) {
  if (key === "geo") return photo.lat !== null && photo.lat !== undefined ? `${photo.lat}, ${photo.lng}` : "";
  return photo[key] || "";
}

const MAX = { caption: 5000, date_text: 120, place: 200, city: 100, state: 100, country: 100, geo: 60 };

/**
 * A text field. Each keystroke queues the change (saving.js saves it a few seconds after the last one); Enter saves
 * at once, Escape puts back what's saved. `value` is the saved value; a change still waiting is shown instead.
 */
function textField({ photoId, key, label, value, placeholder, multiline, prov, hint, list, onLocal, valid = () => true }) {
  const waiting = pendingFor(photoId)[key];
  const shown = waiting ? waiting.value ?? "" : value || "";
  const input = multiline
    ? h("textarea", { rows: 2, placeholder, value: shown, maxlength: MAX[key] })
    : h("input", { type: "text", placeholder, value: shown, list, enterkeyhint: "done", maxlength: MAX[key] });
  input.dataset.key = key;
  input.id = `f-${photoId}-${key}`;
  const status = saveStatus(photoId, key);
  let base = value || "";
  // After a save while this field has the focus, the panel is rebuilt around it (see graft in lightbox.js), so this
  // very field stays and is told the new saved value.
  input.setBase = (v) => { base = v || ""; };
  input.addEventListener("input", () => {
    const v = input.value.trim();
    if ((v === base.trim() && !isSending(photoId, key)) || !valid(v, input)) dropField(photoId, key);
    else queueEdit(photoId, key, { value: v || null });
    onLocal?.();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) { e.preventDefault(); flush(photoId); input.blur(); }
    if (e.key === "Escape") {
      input.value = base;
      dropField(photoId, key);
      input.dispatchEvent(new Event("input"));
      input.blur();
      e.stopPropagation();
    }
  });
  if (multiline) {
    const fit = () => { input.style.height = "auto"; input.style.height = `${input.scrollHeight + 2}px`; };
    input.addEventListener("input", fit);
    requestAnimationFrame(fit);
  }
  return h(`div.field${prov ? ".provisional" : ""}`, labelRow(label, status, input.id), input, hint || null, prov);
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
 * Render the info panel for `photo` (from GET /api/photos/:id), showing changes still waiting to be saved.
 * onChange() is called after an action that needs the photo reloaded (naming a face, asking, albums…);
 * onLocal(rebuild) after a change is queued: redraw what's under the photo, and with `rebuild` this panel too.
 */
export function renderInfo(photo, { onChange, onDeleted, onLocal = () => {}, onHover = () => {}, onMark = null }) {
  if (state.me.viewer) return renderReadOnly(photo, onHover);
  const id = photo.id;
  const me = state.me;
  const view = applyPending(photo, pendingFor(id), personName);
  const tf = (field, opts) => textField({ photoId: id, key: field, prov: provNote(photo, field), onLocal: () => onLocal(false), ...opts });
  const dateHint = h("small.hint", datePreview(view.date_text));

  const dateField = tf("date_text", { label: "When", value: photo.date_text, placeholder: "Add a date, even a rough one", hint: dateHint });
  // (Found from the field each time: after a save the panel is rebuilt around a field being typed in.)
  const hintOf = (input) => input.closest(".field")?.querySelector(".hint");
  dateField.querySelector("input").addEventListener("input", (e) => { const el = hintOf(e.target); if (el) el.textContent = datePreview(e.target.value); });

  // People and tags: each add or remove is queued (and shown at once); they're saved together a few seconds later.
  const chipChange = (field, change) => { queueEdit(id, field, change); onLocal(true); };
  const peopleStatus = saveStatus(id, "people");
  // Someone the face finder missed (back of a head, a profile, a baby): a pin on their chip marks where they are.
  // Only for people already saved on the photo.
  const pinFor = (v) => {
    if (!onMark || typeof v.id !== "number" || !photo.people.some((p) => p.id === v.id) || namedFace(photo, v.id)) return null;
    const pt = pointOf(photo, v.id);
    const tip = pt ? `Move or take away where ${v.label} is` : `Mark where ${v.label} is in the photo`;
    return h(`button.chip-pin${pt ? ".set" : ""}`, { type: "button", "data-tip": tip, "aria-label": tip,
      onclick: (e) => { e.stopPropagation(); onHover(null); onMark({ id: v.id, name: v.label }, pt); } }, icon("pin"));
  };
  const peopleField = h(`div.field${photo.provisional.people ? ".provisional" : ""}`, labelRow("Who", peopleStatus),
    chipInput({
      values: view.people.map((p) => ({ id: p.id, label: p.name })),
      placeholder: view.people.length ? "Add someone" : "Who's in this photo?",
      suggest: (q) => peopleSuggest(q, view.people),
      onAdd: (it) => chipChange("people", { add: [it.create ? { name: it.create } : it.id] }),
      onRemove: (it) => chipChange("people", { remove: [it.id] }),
      extra: pinFor,
    }), provNote(photo, "people"));
  peopleField.dataset.field = "people";
  // Pointing at a name outlines that person's face on the photo (when their face is named there), or shows a small
  // marker where someone marked them.
  const hoverPerson = (e) => {
    const chip = e.target.closest?.(".chip");
    const i = chip ? [...chip.parentElement.querySelectorAll(":scope > .chip")].indexOf(chip) : -1;
    onHover(personMarks(photo, view.people[i]?.id));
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
            onclick: async () => { if (await nameFace(f)) onChange(); },
          }, h("img", { src: `/img/${f.crop_key}`, alt: "", loading: "lazy" }), h("span", faceLabel(f))),
          f.status === "detected" ? faceQuickButtons(f, () => { onHover(null); onChange(); }) : null))))
    : !photo.faces_scanned && canScan
      ? h("p.hint", h("button.link", { type: "button", onclick: () => scanAll() }, "Find faces"), " in this and other new photos")
      : null;

  const placeList = `places-${id}`;
  // Coordinates are only saved once they look like coordinates.
  const geoHint = h("small.hint", { hidden: true }, "Not saved until it looks like 39.0968, -120.0324");
  const details = h("details.place-details", { open: !!(photo.city || photo.state || photo.country || photo.lat !== null) },
    h("summary", "Place details"),
    tf("city", { label: "City / town", value: photo.city }),
    tf("state", { label: "State / region", value: photo.state }),
    tf("country", { label: "Country", value: photo.country }),
    tf("geo", { label: "Coordinates", value: fieldText(photo, "geo"), placeholder: "39.0968, -120.0324 (paste from a maps app)", hint: geoHint,
      valid: (v, input) => { const ok = parseGeo(v) !== undefined; const el = hintOf(input); if (el) el.hidden = ok; return ok; } }),
  );
  const placeField = h("div",
    tf("place", { label: "Where", value: photo.place, placeholder: "e.g. Lake Tahoe, Grandma's house", list: placeList }),
    h("datalist", { id: placeList }, state.facets.places.map((p) => h("option", { value: p.v }))),
    details);

  const tagsStatus = saveStatus(id, "tags");
  const tagsField = h(`div.field${photo.provisional.tags ? ".provisional" : ""}`, labelRow("Tags", tagsStatus),
    chipInput({
      values: view.tags.map((t) => ({ id: t, label: t })),
      placeholder: "Add a tag (wedding, christmas, beach…)",
      suggest: (q) => tagSuggest(q, view.tags),
      onAdd: (it) => chipChange("tags", { add: [it.id] }),
      onRemove: (it) => chipChange("tags", { remove: [it.id] }),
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
    otherSizes(photo),
    h("div.tool-group",
      // Changes still waiting are saved first.
      canRotate ? iconButton("rotl", "Rotate left", async () => { await flush(id); if (await rotate(photo, -1)) { onChange(); afterRotate(photo, onChange); } }) : null,
      canRotate ? iconButton("rotr", "Rotate right", async () => { await flush(id); if (await rotate(photo, 1)) { onChange(); afterRotate(photo, onChange); } }) : null,
      photo.deleted_at || photo.delete_flagged_by ? null : iconButton("trash", "Delete", async () => {
        flush(id);
        if (!(await confirmDialog("Delete this photo?", me.status === "trusted" ? `It goes to the trash, where ${state.site.admin} can restore it.` : `It will be flagged for deletion. ${state.site.admin.charAt(0).toUpperCase() + state.site.admin.slice(1)} decides.`, "Delete", true))) return;
        await flush(id);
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
 * Download: [Original] [HD (2048 px)] [SD (1024 px)], each with its file size. JPEGs have the photo's details written in.
 * HD and SD only when they're smaller than the original; SD once the photo has a phone-size copy. Not every original can
 * carry the details, so the buttons say which does:
 *  - a JPEG's original, and a HEIC photo's full-size JPEG, have them;
 *  - a HEIC's own file ("Original (HEIC)") and a PNG, GIF, WebP or AVIF original don't (only the JPEG copies do).
 */
function downloadButtons(photo) {
  const s = photo.sizes || {};
  const btn = (size, label, bytes, primary, title) => h(`button.dl-btn${primary ? ".primary" : ""}`, { type: "button", title, onclick: () => downloadOne(photo.id, size) },
    h("span", label), bytes ? h("small", fmtBytes(bytes)) : null);
  const long = Math.max(photo.width, photo.height), midEdge = photo.mid_edge || 1024;
  const kind = photo.original_ext !== "jpg" ? photo.original_ext.toUpperCase() : null; // the original is a PNG, GIF, WebP or AVIF
  const noDetails = "This file can't hold the date, people and place. They're in the JPEG copies, and in metadata.json in a ZIP.";
  return h("div.dl",
    h("div.dl-head", h("strong", "Download"),
      h("a.link", { href: `/api/photos/${photo.id}/download?${kind ? "size=display&" : ""}inline=1`, target: "_blank", rel: "noopener" }, kind ? "View in a new tab" : "View original in a new tab")),
    h("div.dl-group",
      btn("original", photo.source_ext ? "Full-size JPEG" : kind ? `Original (${kind})` : "Original", s.original, true, kind ? noDetails : undefined),
      photo.source_ext ? btn("source", `Original (${photo.source_ext.toUpperCase()})`, photo.source_bytes, false, noDetails) : null,
      kind || long > 2048 ? btn("display", "HD (2048 px)", s.display) : null,
      photo.mid_key && long > midEdge ? btn("mid", `SD (${midEdge} px)`, s.mid) : null),
    kind || photo.source_ext ? h("small.muted.dl-note", photo.source_ext
      ? `The ${photo.source_ext.toUpperCase()} file is kept exactly as taken, but it can't carry the details (date, people, place). The JPEGs have them written in.`
      : `${kind} can't carry the details (date, people, place), so the original is the file as uploaded. The HD and SD JPEGs have them written in, and so does metadata.json in a ZIP.`) : null);
}

/**
 * Phones: "Other sizes" with three actions, each with the real file size: Download (the original), and View
 * Original / View HD, which open the JPEG in a new tab. (The fuller set of buttons above is for wide screens.)
 * A PNG, GIF, WebP or AVIF original can't be shown by a browser, so only HD can be viewed.
 */
function otherSizes(photo) {
  const s = photo.sizes || {};
  const kind = photo.original_ext !== "jpg" ? photo.original_ext : null;
  const view = (size, label, bytes) => h("a.button.dl-view", { href: `/api/photos/${photo.id}/download?size=${size}&inline=1`, target: "_blank", rel: "noopener" },
    h("span", label), bytes ? h("small", fmtBytes(bytes)) : null);
  return h("div.field.dl-more", h("span.lbl", "Other sizes"),
    h("div.dl-group",
      h("button.dl-btn.primary", { type: "button", onclick: () => downloadOne(photo.id, "original") }, h("span", "Download"), s.original ? h("small", fmtBytes(s.original)) : null),
      kind ? null : view("original", "View Original", s.original),
      s.display && (kind || Math.max(photo.width, photo.height) > 2048) ? view("display", "View HD", s.display) : null));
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
