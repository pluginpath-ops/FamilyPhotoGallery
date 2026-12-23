// Info panel: inline metadata editors for one photo, plus the bulk-edit dialog.
import { api, state, imgUrl, thumbUrl, personSuggestions, loadPeople, loadCollections, noteFacet, personName } from "./api.js";
import { h, clear, chipInput, chipList, pickerField, suggestText, toast, dialog, confirmDialog, icon, iconButton, moreRow, timeAgo, fmtBytes } from "./ui.js";
import { textSuggestions } from "./lib/combobox.js";
import { parseDate, formatRange } from "./lib/dates.js";
import { applyPending, parseGeo } from "./lib/pending.js";
import { queueEdit, dropField, flush, pendingFor, fieldStatus, isSending, onSaved, onStatus, offerUndo } from "./saving.js";
import { rawField } from "./files.js";
import { faceLabel, needsRecheck, whoIsIn } from "./lib/faces.js";
import { NO_ONE, NO_ONE_NAME, noOneOffer } from "./lib/noone.js";
import { addToAlbumDialog } from "./collections.js";
import { requestRows } from "./requests.js";
import { canFix } from "./lib/manage-tabs.js";
import { askable, noteAnswersSeen } from "./questions.js";
import { POINTS } from "./lib/scoring.js";
import { awardPoints } from "./provisional.js";
import { conflictKey, stoppedMessage, replacing, findConflicts, planEdits } from "./lib/conflicts.js";
import { askConflicts, oneByOne } from "./conflicts.js";

/** Whether the edit pane's Downloads fold is open: kept while the viewer moves between photos and the pane is rebuilt. */
let downloadsOpen = false;

// Heavy action-only modules (face scanning, JPEG rotation, downloads) load on first use.
const facesMod = () => import("./faces.js");
const downloadMod = () => import("./download.js");
const rotateMod = () => Promise.all([import("./lib/jpeg.js"), import("./imaging.js")]);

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
 * A small dot by a field's label while its change waits to be saved (or is on its way, or failed). The countdown,
 * Save now and Undo are in the one save pill for the whole pane (savepill.js). Found again by photo and field whenever
 * that changes, so it keeps up after the panel is rebuilt.
 */
function saveDot(photoId, key) {
  const el = h("span.save-dot", { "aria-hidden": "true", title: "Changed, not saved yet", "data-photo": photoId, "data-save": key });
  paintDot(el);
  return el;
}

function paintDot(el) {
  const s = fieldStatus(Number(el.dataset.photo), el.dataset.save)?.state;
  el.hidden = !["counting", "saving", "error"].includes(s);
  el.classList.toggle("error", s === "error");
}
onStatus((id) => document.querySelectorAll(`.save-dot[data-photo="${id}"]`).forEach(paintDot));
// The photos whose details were shown (their saved values and bounty flag), so a save's "+# pts" can follow the server's
// rules: 6 for a detail that was empty, 1 for one that changed, once per photo and detail (`awarded`), nothing for clearing.
const shownPhotos = new Map();
const awarded = new Set();
const hasValue = (v) => (Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined && String(v).trim() !== "");

// Tags and places used in a save are suggested at once (the server's counts catch up later).
onSaved((id, r, changes) => {
  if (!r) return;
  for (const t of changes.tags?.add || []) noteFacet("tags", t);
  if (changes.place?.value) noteFacet("places", changes.place.value);
  // The points this save earns, shown at once (the server's board catches up within a few minutes).
  const shown = shownPhotos.get(id);
  const mult = shown?.is_bounty ? POINTS.bountyMultiplier : 1;
  let pts = 0;
  for (const k of ["caption", "date_text", "place", "city", "state", "country", "geo", "tags"]) {
    const adds = k === "tags" ? changes.tags?.add?.length > 0 : hasValue(changes[k]?.value);
    if (!adds || awarded.has(`${id}:${k}`)) continue;
    awarded.add(`${id}:${k}`);
    pts += (hasValue(shown?.[k === "geo" ? "lat" : k]) ? POINTS.correct : POINTS.detail) * mult;
  }
  if (pts > 0) awardPoints(pts, mult > 1 ? "2× bounty" : "");
});

/** Inline "Looks right" / "✓ Verified" pill beside a populated photo detail field. */
function vouchPill(photo, field) {
  if (state.me.viewer || !field) return null;
  const vouched = !!photo.vouches?.[field];
  if (!vouched && !photo.vouchable?.[field]) return null;
  const btn = h(`button.vouch-pill${vouched ? ".verified" : ""}`, {
    type: "button",
    tabindex: -1,
    disabled: vouched,
    title: vouched ? "Confirmed by another family member" : "Confirm this looks right (+1 pt)",
    onclick: async (e) => {
      e.preventDefault();
      e.stopPropagation();
      btn.disabled = true;
      try {
        const res = await api(`/api/photos/${photo.id}/vouch`, { method: "POST", body: { field } });
        photo.vouches = res.vouches || { ...(photo.vouches || {}), [field]: true };
        if (photo.vouchable) delete photo.vouchable[field];
        btn.classList.add("verified");
        btn.textContent = "✓ Verified";
        btn.title = "Confirmed by another family member";
        if (res.awarded) awardPoints(res.awarded, "verified");
      } catch (err) {
        btn.disabled = false;
        toast(err.message, { error: true });
      }
    },
  }, vouched ? "✓ Verified" : "Looks right");
  return btn;
}

// The label row is a div with a <label> in it (not the whole field in a <label>), so the Ask/Vouch button in the row doesn't
// become what tapping the label activates. `dot`: the field's "not saved yet" dot, right after the label's text.
function labelRow(label, dot, forId, extra = null) { return h("span.lbl-row", forId ? h("label.lbl", { for: forId }, label, dot) : h("span.lbl", label, dot), extra); }

/** A text field's saved value as its input shows it. */
export function fieldText(photo, key) {
  if (key === "geo") return photo.lat !== null && photo.lat !== undefined ? `${photo.lat}, ${photo.lng}` : "";
  return photo[key] || "";
}

const MAX = { caption: 5000, date_text: 120, place: 200, city: 100, state: 100, country: 100, geo: 60 };

/** Move focus to the next visible editable input/textarea inside the details panel (or flush and blur at the end). */
function focusNextField(el, photoId) {
  const pane = el.closest(".info");
  if (!pane) { flush(photoId); el.blur(); return; }
  const all = [...pane.querySelectorAll("input[type='text'], textarea")].filter((x) => {
    const det = x.closest("details");
    return (!det || det.open) && !x.disabled && x.offsetParent !== null;
  });
  const i = all.indexOf(el);
  if (i >= 0 && i < all.length - 1) { all[i + 1].focus(); return; }
  flush(photoId);
  el.blur();
}

/**
 * A text field. Each keystroke queues the change (saving.js saves it a few seconds after the last one); Enter moves
 * to the next field (or saves on the last field), Escape puts back what's saved. `value` is the saved value; a change
 * still waiting is shown instead.
 */
function textField({ photo, photoId, key, label, value, placeholder, multiline, prov, hint, suggest, onLocal, valid = () => true }) {
  const waiting = pendingFor(photoId)[key];
  const shown = waiting ? waiting.value ?? "" : value || "";
  const input = multiline
    ? h("textarea", { rows: 2, placeholder, value: shown, maxlength: MAX[key] })
    : h("input", { type: "text", placeholder, value: shown, enterkeyhint: "next", maxlength: MAX[key] });
  if (suggest) suggestText(input, suggest); // before the keys below: Enter and Escape are the open list's first
  input.dataset.key = key;
  input.id = `f-${photoId}-${key}`;
  const dot = saveDot(photoId, key);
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
    if (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) { e.preventDefault(); focusNextField(input, photoId); }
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
  return h(`div.field${prov ? ".provisional" : ""}`, labelRow(label, dot, input.id, photo ? vouchPill(photo, key) : null), input, hint || null, prov);
}

/** Places already used on the site, for a Place field. */
const placeSuggest = (q) => textSuggestions(state.facets.places, q);

function datePreview(text) {
  if (!text) return "e.g. “summer 1978”, “c. 1965”, “early 70s”, “4 July 1976”";
  const d = parseDate(text);
  return d ? `→ ${d.label}` : "Not recognised as a date (kept as written; the photo stays “undated”)";
}

function tagSuggest(q, current) {
  const t = q.trim().toLowerCase();
  const have = new Set(current.map((x) => x.toLowerCase()));
  const out = state.facets.tags.filter((x) => x.v.toLowerCase().includes(t) && !have.has(x.v.toLowerCase())).slice(0, 8).map((x) => ({ id: x.v, label: x.v, hint: `${x.n}` }));
  if (!out.some((x) => x.label.toLowerCase() === t)) out.push({ id: q.trim(), label: `Add tag “${q.trim()}”` });
  return out;
}

// A name or tag typed in a photo's details and not chosen yet: the pane is made again after every save, and the text must survive that.
const halfTyped = new Map();
const draftOf = (key) => ({ get: () => halfTyped.get(key), set: (v) => { if (v) halfTyped.set(key, v); else halfTyped.delete(key); } });
/** What is typed but not added in a photo's Who or Tags, or null (said when the pane is left; see lightbox.js). */
export const notAdded = (photoId) => halfTyped.get(`${photoId}:people`) || halfTyped.get(`${photoId}:tags`) || null;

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
async function loadHistory(photo) {
  if (Array.isArray(photo.history)) return photo.history;
  const r = await api(`/api/photos/${photo.id}/history`);
  photo.history = r.history || [];
  photo.history_count = photo.history.length;
  return photo.history;
}

async function rotate(photo, delta, { quiet = false } = {}) {
  try {
    const [{ rotateOrientation }, { renderTurned }] = await rotateMod();
    const o = rotateOrientation(photo.orientation, delta);
    const hist = await loadHistory(photo).catch(() => []);
    const before = hist.filter((e) => e.field === "rotation" && e.status !== "reverted")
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
  if (photo.faces?.length && (await (await facesMod()).fixCrops())) onChange();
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
  if (done) facesMod().then((m) => m.fixCrops()); // their face crops, in the background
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
  shownPhotos.set(id, photo);
  const tf = (field, opts) => textField({ photo, photoId: id, key: field, prov: provNote(photo, field), onLocal: () => onLocal(false), ...opts });
  const dateHint = h("small.hint", datePreview(view.date_text));

  const dateField = tf("date_text", { label: "When", value: photo.date_text, placeholder: "Add a date, even a rough one", hint: dateHint });
  // (Found from the field each time: after a save the panel is rebuilt around a field being typed in.)
  const hintOf = (input) => input.closest(".field")?.querySelector(".hint");
  dateField.querySelector("input").addEventListener("input", (e) => { const el = hintOf(e.target); if (el) el.textContent = datePreview(e.target.value); });

  // People and tags: each add or remove is queued (and shown at once); they're saved together a few seconds later.
  const chipChange = (field, change) => { queueEdit(id, field, change); onLocal(true); };
  const peopleDot = saveDot(id, "people");
  // Someone the face finder missed (back of a head, a profile, a baby): a pin on their chip marks where they are.
  // Only for people already saved on the photo.
  const pinFor = (v) => {
    if (!onMark || typeof v.id !== "number" || v.id === NO_ONE || !photo.people.some((p) => p.id === v.id) || namedFace(photo, v.id)) return null;
    const pt = pointOf(photo, v.id);
    const tip = pt ? `Move or take away where ${v.label} is` : `Mark where ${v.label} is in the photo`;
    return h(`button.chip-pin${pt ? ".set" : ""}`, { type: "button", "data-tip": tip, "aria-label": tip,
      onclick: (e) => { e.stopPropagation(); onHover(null); onMark({ id: v.id, name: v.label }, pt); } }, icon("pin"));
  };
  const peopleInputId = `f-${id}-people`;
  const who = whoIsIn(view, pendingFor(id).people?.remove); // everyone, also those with a face circle below
  const peopleField = h(`div.field${photo.provisional.people ? ".provisional" : ""}`, labelRow("Who", peopleDot, peopleInputId, vouchPill(photo, "people")),
    chipInput({
      id: peopleInputId,
      draft: draftOf(`${id}:people`),
      values: who.map((p) => ({ id: p.id, label: p.name })),
      placeholder: who.length ? "Add someone" : "Who's in this photo?",
      suggest: (q) => personSuggestions(q, { without: view.people.map((p) => p.id), create: true }),
      onAdd: (it) => chipChange("people", { add: [it.create ? { name: it.create } : it.id] }),
      onRemove: async (it) => {
        if (!namedFace(photo, it.id)) chipChange("people", { remove: [it.id] });
        else if (await (await facesMod()).takeOffPhoto(photo, it, view.people.some((p) => p.id === it.id))) onChange();
      },
      onEnterEmpty: (inp) => focusNextField(inp, id),
      extra: pinFor,
    }), provNote(photo, "people"));
  peopleField.dataset.field = "people";
  // Pointing at a name outlines that person's face on the photo (when their face is named there), or shows a small
  // marker where someone marked them.
  const hoverPerson = (e) => {
    const chip = e.target.closest?.(".chip");
    const i = chip ? [...chip.parentElement.querySelectorAll(":scope > .chip")].indexOf(chip) : -1;
    onHover(personMarks(photo, who[i]?.id));
  };
  peopleField.addEventListener("mouseover", hoverPerson);
  peopleField.addEventListener("mouseleave", () => onHover(null));

  // Nobody on the photo and no name to confirm: one tap says there is nobody to name, so it stops needing info.
  const noOne = noOneRow(noOneOffer(view), id, () => chipChange("people", { add: [NO_ONE] }), onChange);

  // Faces found in the photo: tap one to name it (or confirm a suggestion).
  const canScan = me.can_upload || me.is_admin;
  const facesRow = photo.faces.length
    ? h("div.faces-field",
        h("div.face-row", photo.faces.map((f) => h("div.face-wrap", {
            // Pointing at a face outlines it on the photo.
            onmouseenter: () => onHover([f.id]), onmouseleave: () => onHover(null), onfocusin: () => onHover([f.id]), onfocusout: () => onHover(null) },
          h(`button.face-chip.${f.status === "named" ? "named" : f.suggest_name ? "suggested" : "unknown"}`, {
            type: "button", "data-tip": "Edit", "aria-label": f.status === "named" ? `${f.name}: edit` : "Who is this? Edit",
            onclick: async () => { if (await (await facesMod()).nameFace(f, id)) onChange(); },
          }, h("img", { src: `/img/${f.crop_key}`, alt: "", loading: "lazy" }), h("span", faceLabel(f))),
          f.status === "detected" ? faceQuickButtons(f, () => { onHover(null); onChange(); }, id) : null))),
        photo.faces.some((f) => f.status !== "named") ? h("small.hint", "Tap a face to name it") : null)
    : !photo.faces_scanned && canScan
      ? h("p.hint", h("button.link", { type: "button", onclick: () => facesMod().then((m) => m.scanAll()) }, "Find faces"), " in this and other new photos")
      : null;
  // Look again (after turning the photo, or when faces were missed) and bring back faces marked “Not a face”.
  const turned = needsRecheck(photo);
  const facesAgain = canFix(me) ? h("p.hint",
    turned ? h("span", "Turned since faces were found, so checking again is a good idea. ") : null,
    h("button.link", { type: "button", title: "Adds faces that were missed and refreshes the rest. Names stay as they are.", onclick: async () => { if (await (await facesMod()).redetect([id])) onChange(); } }, turned ? "Re-check faces" : "Look for faces again"),
    turned ? h("small.muted", " (about a minute the first time)") : null,
    " · ", h("button.link", { type: "button", onclick: async () => { if (await (await facesMod()).setAsideDialog(id)) onChange(); } }, "See dismissed detections")) : null;

  // Coordinates are only saved once they look like coordinates.
  const geoHint = h("small.hint", { hidden: true }, "Not saved until it looks like 39.0968, -120.0324");
  const placeSet = [view.city, view.state, view.country].filter(Boolean).join(", ");
  const geoSet = view.lat !== null && view.lat !== undefined ? "map pin" : "";
  const details = h("details.place-details", { open: placeOpen.has(id), ontoggle: (e) => { if (e.target.open) placeOpen.add(id); else placeOpen.delete(id); } },
    h("summary", [placeSet, geoSet].filter(Boolean).join(" · ") || "Town, region, country, map pin"),
    tf("city", { label: "City / town", value: photo.city }),
    tf("state", { label: "State / region", value: photo.state }),
    tf("country", { label: "Country", value: photo.country }),
    tf("geo", { label: "Coordinates", value: fieldText(photo, "geo"), placeholder: "39.0968, -120.0324 (paste from a maps app)", hint: geoHint,
      valid: (v, input) => { const ok = parseGeo(v) !== undefined; const el = hintOf(input); if (el) el.hidden = ok; return ok; } }),
  );
  const placeField = h("div",
    tf("place", { label: "Place", value: photo.place, placeholder: "e.g. Lake Tahoe, Grandma's house", suggest: placeSuggest }),
    details);

  const tagsInputId = `f-${id}-tags`;
  const tagsField = h(`div.field${photo.provisional.tags ? ".provisional" : ""}`, labelRow("Tags", saveDot(id, "tags"), tagsInputId, vouchPill(photo, "tags")),
    chipInput({
      id: tagsInputId,
      draft: draftOf(`${id}:tags`),
      values: view.tags.map((t) => ({ id: t, label: t })),
      placeholder: "Add a tag…",
      suggest: (q) => tagSuggest(q, view.tags),
      onAdd: (it) => chipChange("tags", { add: [it.id] }),
      onRemove: (it) => chipChange("tags", { remove: [it.id] }),
      onEnterEmpty: (inp) => focusNextField(inp, id),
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
  const albumsField = h("div.field", h("span.lbl-row", h("span.lbl", "Albums")),
    h("div.album-chips",
      (photo.albums || []).map((a) => h("span.chip", h("a", { href: `#/?album=${a.id}` }, a.name),
        h("button", { type: "button", "aria-label": `Take out of ${a.name}`, onclick: () => takeOut(id, a.name, "album", (body) => api(`/api/albums/${a.id}/photos`, { method: "POST", body: { [body]: [id] } }), onChange) }, icon("close")))),
      h("button.chip.add-album", { type: "button", onclick: () => addToAlbum(photo, onChange) }, "+ Add to album")));

  // Stories this photo is in: tap one to read it, × to take the photo out, or add it to a story (or start one).
  const canStory = !me.viewer && (me.is_admin || me.can_upload || me.status === "trusted");
  const storiesField = canStory || photo.stories?.length ? h("div.field", h("span.lbl-row", h("span.lbl", "Stories")),
    h("div.album-chips",
      (photo.stories || []).map((x) => h("span.chip", h("a", { href: `#/story/${x.id}` }, x.draft ? `${x.title} (draft)` : x.title),
        canStory ? h("button", { type: "button", "aria-label": `Take out of ${x.title}`, onclick: () => takeOut(id, x.title, "book", (body) => api(`/api/stories/${x.id}`, { method: "POST", body: { [body]: [{ kind: "photo", id }] } }), onChange) }, icon("close")) : null)),
      canStory ? h("button.chip.add-album", { type: "button", onclick: () => addToStory(photo, onChange) }, "+ Add to story") : null)) : null;

  // This photo: turn it, delete it, the copies to download or open.
  const canRotate = me.can_upload || me.is_admin;
  const turn = (delta) => async () => { await flush(id); if (await rotate(photo, delta)) { onChange(); afterRotate(photo, onChange); } }; // changes still waiting are saved first
  const del = photo.deleted_at || photo.delete_flagged_by ? null : h("button.danger.del-btn", { type: "button", onclick: async () => {
    flush(id);
    if (!(await confirmDialog("Delete this photo?", me.status === "trusted" ? "It goes to the trash, where an admin can restore it." : "It will be flagged for deletion. An admin decides.", "Delete", true))) return;
    await flush(id);
    if (await save(id, { deleted: { value: true } })) { toast(me.status === "trusted" ? "Moved to trash" : "Flagged for deletion"); onDeleted(); }
  } }, icon("trash"), "Delete");
  const dupes = photo.dupes?.length ? h("p.hint.dupe-hint", "Possibly the same photo as ",
    photo.dupes.map((d, i) => [i ? ", " : "", h("a", { href: `#/?photo=${d.id}` }, `#${d.id}`)]), me.is_admin || me.can_upload ? [" (", h("a", { href: "#/manage/dupes" }, "sort it out"), ")"] : null) : null;
  const thisPhoto = h("section.info-group", h("h3.lbl", "This photo"),
    canRotate || del ? h("div.photo-tools",
      canRotate ? [h("span.tool-lbl", "Rotate"), iconButton("rotl", "Turn left", turn(-1), ".tool-btn"), iconButton("rotr", "Turn right", turn(1), ".tool-btn")] : null,
      h("span.spacer"), del) : null,
    dupes);

  const strips = nearbyStrip(photo).filter(Boolean);
  const around = strips.length ? h("section.info-group", strips) : null;

  // More: rarely used, so one list of rows. Requests, history, and the file's own details.
  const extra = me.is_admin ? [
    photo.original_filename ? h("span", photo.original_filename) : null,
    photo.raw_filename ? h("span", { title: "The raw file this was exported from (only you see this)" }, `from ${photo.raw_filename}`) : null,
    photo.scanned_at ? h("span", `scanned ${photo.scanned_at.replace("T", " ")}`) : null].filter(Boolean) : [];
  const fileLabel = `File: ${photo.width} × ${photo.height} · ${fmtBytes(photo.bytes)} · #${id}`;
  const fold = (name, label, body) => h("details.more-fold", h("summary.more-row", icon(name), h("span.more-label", label), icon("right")), body);
  const histCount = Array.isArray(photo.history) ? photo.history.length : (photo.history_count || 0);
  const renderHistoryList = (rows) => h("ul.history.more-sub", rows.map((e) => h(`li.${e.status}`, describeEdit(e), h("small", ` · ${timeAgo(e.created_at)}${e.status !== "accepted" ? ` · ${e.status}` : ""}`))));
  let historyFold = null;
  if (histCount) {
    const body = h("div.more-sub-wrap", Array.isArray(photo.history) ? renderHistoryList(photo.history) : h("p.muted.more-sub", "Loading…"));
    historyFold = fold("clock", `History (${histCount})`, body);
    if (!Array.isArray(photo.history)) {
      let loading = false;
      historyFold.addEventListener("toggle", async () => {
        if (!historyFold.open || loading || Array.isArray(photo.history)) return;
        loading = true;
        try { clear(body, renderHistoryList(await loadHistory(photo))); }
        catch { clear(body, h("p.muted.more-sub", "Couldn't load history.")); loading = false; }
      });
    }
  }
  // Downloads: the photo's other sizes and its RAW, folded away like History (rarely used, and tall). It stays open across the
  // panel's rebuilds (after a save, or attaching a RAW) once opened, until the viewer closes it.
  const raw = rawField(photo, { canAttach: !me.viewer && (me.can_upload || me.is_admin), canRemove: !me.viewer && (me.can_upload || me.is_admin || me.status === "trusted"), onChange });
  const hasRaw = !!(photo.raw || photo.raw_archive);
  const downloads = fold("download", hasRaw ? "Downloads · with RAW" : "Downloads", h("div.dl-fold", otherSizes(photo), raw));
  downloads.open = downloadsOpen;
  downloads.addEventListener("toggle", () => { downloadsOpen = downloads.open; });
  const more = h("section.info-group.more-list",
    downloads,
    requestRows(photo, onChange),
    historyFold,
    extra.length ? fold("info", fileLabel, h("p.meta.more-sub", extra.map((x, i) => [i ? " · " : "", x]))) : moreRow("info", fileLabel));

  const banner = photo.deleted_at ? h("p.banner", "In the trash") : photo.delete_flagged_by ? h("p.banner", `Flagged for deletion by ${photo.delete_flagged_by}`) : null;
  return h("div.info", banner,
    // The details you fill in…
    dateField, h("div.who-block", peopleField, noOne, facesRow, facesAgain), placeField, caption, tagsField, albumsField, storiesField,
    // …then this photo, around then, and more.
    thisPhoto, around, more);
}

/**
 * The "No one to name" button under Who (`offer`: noOneOffer()). With unnamed faces on the photo it marks them all "Not a
 * face" (and says so before the tap), which is what gives the answer then; with none, `add` puts it on the photo.
 */
function noOneRow(offer, photoId, add, onChange) {
  if (!offer) return null;
  const n = offer.faces.length;
  const tap = async (e) => {
    const btn = e.currentTarget;
    if (!n) return add();
    btn.disabled = true;
    await flush(photoId); // a change still waiting (someone taken off) is saved first, so the server sees who is really left
    if (await (await facesMod()).dismissFaces(offer.faces, photoId)) onChange(); else btn.disabled = false;
  };
  const hint = n ? (n === 1 ? "Also marks the face below “Not a face”." : `Also marks the ${n} faces below “Not a face”.`)
    : offer.noneFound ? "No faces found. Scenery, or only strangers?" : null;
  return h("div.no-one", h("div.album-chips", h("button.chip.add-album", { type: "button", onclick: tap }, NO_ONE_NAME)), hint ? h("small.hint", hint) : null);
}

/** "+ Add to album": then "Added to Summer 1998 · Undo" in the save pill (Undo takes the photo out again). */
async function addToAlbum(photo, onChange) {
  const a = await addToAlbumDialog([photo.id], { quiet: true });
  if (!a) return;
  const already = (photo.albums || []).some((x) => x.id === a.id);
  if (!already) offerUndo(photo.id, { label: `Added to ${a.name}`, icon: "album",
    run: async () => { await api(`/api/albums/${a.id}/photos`, { method: "POST", body: { remove: [photo.id] } }); loadCollections().catch(() => {}); } });
  onChange();
}

/** "+ Add to story", the same way (a new story opens its editor instead, with the photo waiting in it). */
async function addToStory(photo, onChange) {
  const r = await (await import("./stories-page.js")).addToStoryDialog([photo.id], { quiet: true });
  if (!r || r.made) return;
  if (!(photo.stories || []).some((x) => x.id === r.id)) offerUndo(photo.id, { label: `Added to ${r.title}`, icon: "book",
    run: () => api(`/api/stories/${r.id}`, { method: "POST", body: { remove: [{ kind: "photo", id: photo.id }] } }) });
  onChange();
}

/** The ✕ on an album or a story: takes the photo out and offers Undo in the save pill, like adding does. `send("remove" | "add")` does either. */
async function takeOut(photoId, name, iconName, send, onChange) {
  try { await send("remove"); } catch (e) { toast(e.message, { error: true }); return; }
  offerUndo(photoId, { label: `Taken out of ${name}`, icon: iconName, run: async () => { await send("add"); loadCollections().catch(() => {}); } });
  loadCollections().catch(() => {}); // the album's count
  onChange();
}

const placeOpen = new Set(); // photos whose place details are unfolded, so a rebuilt pane keeps them open

const namedFace = (photo, pid) => photo.faces.some((f) => f.status === "named" && f.person_id === pid);
const pointOf = (photo, pid) => (photo.points || []).find((p) => p.person_id === pid) || null;
/** What to show on the photo for a person: their named faces' ids, else "p<id>" for their point, else null. */
function personMarks(photo, pid) {
  if (!pid) return null;
  const ids = photo.faces.filter((f) => (f.status ?? "named") === "named" && f.person_id === pid).map((f) => f.id);
  return ids.length ? ids : pointOf(photo, pid) ? [`p${pid}`] : null;
}

/**
 * ✓ (yes, it's the suggested person) and ✕ (dismiss) on an unconfirmed face, so neither needs the dialog.
 * `done` runs after either one worked; with `photoId` the save pill then offers Undo.
 */
export function faceQuickButtons(f, done, photoId = null) {
  const run = (fn) => async (e) => {
    e.stopPropagation();
    const btns = e.currentTarget.parentElement.querySelectorAll("button.face-yes, button.face-no");
    btns.forEach((b) => (b.disabled = true));
    if (await fn(f)) done(); else btns.forEach((b) => (b.disabled = false));
  };
  return h("span.face-quick",
    // data-tip, not title: the browser's own tooltip waits a second or more; this one shows at once (see ui.js).
    f.suggest_name ? h("button.face-yes", { type: "button", "data-tip": `Yes, this is ${f.suggest_name}`, "aria-label": `Yes, this is ${f.suggest_name}`, onclick: run(async (x) => (await facesMod()).acceptSuggestion(x, photoId)) }, icon("check")) : null,
    h("button.face-no", { type: "button", "data-tip": "Not a face", "aria-label": "Not a face", onclick: run(async (x) => (await facesMod()).rejectFace(x, photoId)) }, icon("close")));
}

/**
 * Taken / uploaded around the same time: thumbnails of the photos just before and after this one in date order or in
 * upload order. Tapping one opens it in a list of everything from around then, in that order, so the arrows walk on.
 */
function nearbyStrip(photo) {
  return [
    aroundStrip(photo, photo.taken, "dnear", "Taken around then"),
    aroundStrip(photo, photo.nearby, "near", "Uploaded around then", photo.batch_id ? h("a", { href: `#/?batch=${encodeURIComponent(photo.batch_id)}` }, "Same upload") : null),
  ];
}

function aroundStrip(photo, rows, param, label, extra = null) {
  if (!rows || rows.length < 2) return null;
  const link = (more = "") => `#/?${param}=${photo.id}${more}`;
  return h("div.field.nearby",
    h("span.lbl-row", h("span.lbl", label), h("span.lbl-links", extra, h("a", { href: link() }, "See all"))),
    h("div.nearby-strip", rows.map((r) => h(`a.nearby-tile${r[0] === photo.id ? ".current" : ""}`, {
      href: r[0] === photo.id ? link() : link(`&photo=${r[0]}`), title: `#${r[0]}`, "aria-label": r[0] === photo.id ? "This photo" : `Photo ${r[0]}`,
      style: { aspectRatio: `${r[2]} / ${r[3]}` },
    }, h("img", { src: thumbUrl(r[1]), alt: "", loading: "lazy" })))));
}

/**
 * The copies, the same on every screen: three actions, each with the real file size: Download (the original), and
 * Full / HD, which open the JPEG in a new tab (Full is the original JPEG, full size). A RAW is downloaded from the RAW file section. Download is the view's action colour only where it's the main thing
 * to do (`primary`, the read-only view); while editing that's Done. HD only when it's smaller than the original. A PNG, GIF,
 * WebP or AVIF original can't be shown by a browser, so only HD can be viewed. JPEGs have the photo's details written
 * in; not every original can carry them, so a note says which doesn't:
 *  - a JPEG's original, and a HEIC photo's full-size JPEG, have them;
 *  - a HEIC's own file and a PNG, GIF, WebP or AVIF original don't (only the JPEG copies do).
 * A HEIC photo also gets a link to its own file, kept exactly as taken.
 */
function otherSizes(photo, { primary = false } = {}) {
  const s = photo.sizes || {};
  const kind = photo.original_ext !== "jpg" ? photo.original_ext : null;
  const view = (size, label, bytes) => h("a.button.dl-view", { href: `/api/photos/${photo.id}/download?size=${size}&inline=1`, target: "_blank", rel: "noopener", title: `Open the ${label === "HD" ? "HD copy" : "full-size JPEG"} in a new tab` },
    h("span", label), bytes ? h("small", fmtBytes(bytes)) : null);
  return h("div.field.dl-more", h("span.lbl", "Other sizes"),
    h("div.dl-group",
      h(`button.dl-btn${primary ? ".primary" : ""}`, { type: "button", onclick: () => downloadMod().then((m) => m.downloadOne(photo.id, "original")) }, h("span", icon("download"), "Download"), s.original ? h("small", fmtBytes(s.original)) : null),
      kind ? null : view("original", "Full", s.original),
      s.display && (kind || Math.max(photo.width, photo.height) > 2048) ? view("display", "HD", s.display) : null),
    photo.source_ext ? h("small.muted.dl-note",
      `The ${photo.source_ext.toUpperCase()} file is kept exactly as taken, but it can't carry the details (date, people, place); the JPEGs have them written in. `,
      h("button.link", { type: "button", onclick: () => downloadMod().then((m) => m.downloadOne(photo.id, "source")) }, `Download the ${photo.source_ext.toUpperCase()}${photo.source_bytes ? ` (${fmtBytes(photo.source_bytes)})` : ""}`))
    : kind ? h("small.muted.dl-note", `${kind.toUpperCase()} can't carry the details (date, people, place), so the original is the file as uploaded. The JPEGs have them written in, and so does metadata.json in a ZIP.`) : null);
}

/** What a view-only visitor sees: the information, as text, and the sizes to download. */
function renderReadOnly(photo, onHover = () => {}) {
  const row = (label, ...value) => value.some(Boolean) ? h("div.field.ro", h("span.lbl", label), h("div.ro-val", ...value)) : null;
  const when = photo.date_text ? [photo.date_text, photo.date_from && formatRange(photo.date_from, photo.date_to) !== photo.date_text ? h("small.muted", ` (${formatRange(photo.date_from, photo.date_to)})`) : null] : [];
  const where = [photo.place, [photo.city, photo.state, photo.country].filter(Boolean).join(", ")].filter(Boolean);
  const who = whoIsIn(photo);
  return h("div.info.read-only",
    row("When", ...when),
    row("Who", who.length ? h("div.ro-chips", who.map((p) => h("a.chip", { href: `#/?person=${p.id}`,
      onmouseenter: () => onHover(personMarks(photo, p.id)), onmouseleave: () => onHover(null) }, p.name))) : null),
    row("Where", where.length ? where.join(" · ") : null),
    row("Caption", photo.caption ? h("p.ro-caption", photo.caption) : null),
    row("Tags", photo.tags.length ? h("div.ro-chips", photo.tags.map((t) => h("a.chip", { href: `#/?tag=${encodeURIComponent(t)}` }, t))) : null),
    row("Albums", photo.albums?.length ? h("div.ro-chips", photo.albums.map((a) => h("a.chip", { href: `#/?album=${a.id}` }, a.name))) : null),
    !photo.date_text && !who.length && !photo.place && !photo.caption ? h("p.muted", "Nothing is known about this photo yet.") : null,
    nearbyStrip(photo),
    h("div.info-actions", otherSizes(photo, { primary: true }), rawField(photo, { canAttach: false, canRemove: false, onChange() {} })),
    h("p.meta", `${photo.width} × ${photo.height} · ${fmtBytes(photo.bytes)} · #${photo.id}`));
}

/**
 * The details form used for a selection and for an upload batch: set date/place/caption, add people/tags.
 * `values` prefills it (from a previous call). Returns { changes, values } with new people already created, or null.
 * `later: true`: they aren't created yet, for a caller that may still be cancelled; it gets `create()` to do it, and
 * `changes.people` only once that has run.
 */
export async function detailsDialog(title, values = {}, { intro = null, applyLabel = "Apply", fileDates = false, enter = true, later = false } = {}) {
  const people = [...(values.people || [])], tags = (values.tags || []).map((t) => ({ id: t, label: t }));
  const date = h("input", { type: "text", value: values.date || "", placeholder: "Leave empty to keep each photo's date" });
  const dateHint = h("small.hint", values.date ? datePreview(values.date) : "");
  date.addEventListener("input", () => (dateHint.textContent = date.value ? datePreview(date.value) : ""));
  const place = suggestText(h("input", { type: "text", value: values.place || "", placeholder: "Leave empty to keep" }), placeSuggest);
  const caption = h("textarea", { rows: 2, value: values.caption || "", placeholder: "Leave empty to keep each photo's caption" });
  const peopleBox = chipList(people, { placeholder: "Add people to all", toItem: (it) => (it.create ? { create: it.create, label: it.create } : it),
    suggest: (q) => personSuggestions(q, { without: people.map((p) => p.id), create: true }) });
  const tagsBox = chipList(tags, { placeholder: "Add tags to all", toItem: (it) => ({ id: it.id, label: it.id }), suggest: (q) => tagSuggest(q, tags.map((t) => t.id)) });
  const ok = await dialog(title, h("div.bulk",
    intro ? h("p.muted", intro) : null,
    h("label.field", h("span.lbl", "When"), date, dateHint),
    h("label.field", h("span.lbl", "Where"), place),
    pickerField("Add people", peopleBox),
    pickerField("Add tags", tagsBox),
    h("label.field", h("span.lbl", "Caption"), caption)),
    [{ label: "Cancel", value: false }, ...(fileDates ? [{ label: "Use file dates…", value: "filedates" }] : []), { label: applyLabel, value: true, primary: true }],
    { enter, onOpen: () => (values.date || values.place ? null : date.focus()) });
  if (ok === "filedates") return { fileDates: true };
  if (!ok) return null;
  const changes = {};
  if (date.value.trim()) changes.date_text = { value: date.value.trim() };
  if (place.value.trim()) changes.place = { value: place.value.trim() };
  if (caption.value.trim()) changes.caption = { value: caption.value.trim() };
  const tagNames = tags.map((t) => t.id);
  if (tags.length) changes.tags = { add: tagNames };
  // Create new people once, then reuse their ids everywhere.
  const create = async () => {
    try {
      for (const p of people) if (p.create && !p.id) { p.id = (await api("/api/people", { method: "POST", body: { name: p.create } })).id; p.label = p.create; delete p.create; }
      if (people.length) await loadPeople();
    } catch (e) { toast(e.message, { error: true }); return false; }
    if (people.length) changes.people = { add: people.map((p) => p.id) };
    return true;
  };
  if (!later && !(await create())) return null;
  return { changes, create, people: people.length, values: { date: date.value.trim(), place: place.value.trim(), caption: caption.value.trim(), people, tags: tagNames } };
}

/** One line describing a set of details, e.g. "summer 1985 · Alaska · Bob, Sue · #roll 12". */
export function describeDetails(v) {
  if (!v) return "";
  return [v.date, v.place, v.people?.map((p) => p.label).join(", "), v.tags?.map((t) => `#${t}`).join(" "), v.caption && `“${v.caption.slice(0, 40)}${v.caption.length > 40 ? "…" : ""}”`].filter(Boolean).join(" · ");
}

/** Apply details to photos in chunks of 100. Returns true if all went through. */
export function applyDetails(ids, changes, { quiet = false } = {}) {
  return applyPlan(ids.length && Object.keys(changes).length ? [{ ids, changes }] : [], { quiet });
}

/** The same where photos get different changes: [{ ids, changes }] (planEdits). */
async function applyPlan(plan, { quiet = false } = {}) {
  const total = plan.reduce((n, g) => n + g.ids.length, 0);
  if (!total) return true;
  try {
    await sendPlan(plan, { onChunk: quiet ? null : (sent) => toast(`Saving ${sent} of ${total}…`) });
    if (!quiet) toast(`Updated ${total} photo${total === 1 ? "" : "s"}`);
    return true;
  } catch (e) {
    toast(e.message, { error: true });
    return false;
  }
}

/**
 * Send a plan in chunks of 100, throwing at the first that doesn't go through. `onSaved(ids, changes)` after each that does.
 * `options()` go to api(), asked for afresh for each request.
 */
async function sendPlan(plan, { onChunk = null, onSaved = null, options = () => ({}) } = {}) {
  const total = plan.reduce((n, g) => n + g.ids.length, 0);
  let sent = 0;
  for (const { ids, changes } of plan) {
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      sent += chunk.length;
      onChunk?.(sent, total);
      await api("/api/edit", { method: "POST", body: { ids: chunk, changes }, ...options() });
      onSaved?.(chunk, changes);
    }
    for (const t of changes.tags?.add || []) noteFacet("tags", t); // so they're suggested at once (the server's counts catch up within minutes)
    if (changes.place?.value) noteFacet("places", changes.place.value);
  }
}

// One answer of "Compare each conflict": not the page's refresh (that waits for the end), and a lost connection gives up in time to retry.
const oneAnswer = () => ({ quiet: true, signal: AbortSignal.timeout(30000) });

/**
 * "Compare each conflict" stopped with questions unanswered: says how far it got (stoppedMessage). { left } is what to leave
 * selected: the photos still to be answered, or all of them (`all`) where even what didn't conflict isn't saved.
 */
function stopped(unanswered, counts, all = null) {
  toast(stoppedMessage({ ...counts, open: unanswered.length, saved: !all }), { ms: 10000 });
  return { left: all || [...new Set(unanswered.map((c) => c.id))] };
}

/** What these photos already say in the fields about to be set, all in one request: Map of id → { date_text, place, caption, thumb }. */
async function currentValues(ids, fields) {
  const { photos, gone } = await api("/api/edit/current", { method: "POST", body: { ids, fields }, quiet: true });
  return { current: new Map(photos.map((p) => [p.id, p])), gone: new Set(gone) };
}

/**
 * Bulk edit for a selection. It can replace what many photos already say, so only the Apply button applies it, not Enter, and
 * where some already say something else it asks first (conflicts.js). Cancelling that first question changes nothing, new
 * people included; "Compare each conflict" saves as it goes, and stopping it returns { left: [ids still to answer] }.
 */
export async function bulkEdit(ids) {
  const canFile = !!(state.me.is_admin || state.me.can_upload);
  const r = await detailsDialog(`Edit ${ids.length} photo${ids.length === 1 ? "" : "s"}`, {}, { fileDates: canFile, enter: false, later: true });
  if (r?.fileDates) return useFileDates(ids);
  if (!r || (!Object.keys(r.changes).length && !r.people)) return false;
  let keep = new Set(), edit = ids, conflicts = [], now = null;
  const fields = replacing(r.changes);
  if (fields.length) {
    try { now = await currentValues(ids, fields); } catch (e) { toast(e.message, { error: true }); return false; }
    conflicts = findConflicts(ids, r.changes, now.current);
    if (conflicts.length) {
      const adds = [r.people && "people", r.changes.tags && "tags"].filter(Boolean).join(" and ");
      keep = await askConflicts(conflicts, { total: ids.length, note: adds ? `The ${adds} you added go on every photo whichever you choose.` : null });
      if (!keep) return false;
      edit = ids.filter((id) => !now.gone.has(id)); // in the trash since they were ticked, and not ours to see: left alone
    }
  }
  if (keep === "each") return editOneByOne(edit, r, conflicts, now.current);
  if (!(await r.create())) return false;
  const plan = planEdits(edit, r.changes, keep);
  if (!plan.length) { toast("Nothing was changed"); return false; }
  return applyPlan(plan);
}

/** "Compare each conflict" for a bulk edit: everything that doesn't conflict at once, then each new value as it is chosen. */
async function editOneByOne(ids, r, conflicts, current) {
  const saved = new Set(), sent = new Set(); // photos changed, and conflictKey()s whose new value is in
  const save = (plan) => sendPlan(plan, { options: oneAnswer, onChunk: (sent, total) => total > 100 && toast(`Saving ${sent} of ${total}…`), onSaved: (chunk, changes) => chunk.forEach((id) => {
    saved.add(id);
    for (const field of Object.keys(changes)) sent.add(conflictKey({ field, id }));
  }) });
  let filled = false; // what doesn't conflict is in
  toast("Saving…");
  const left = await oneByOne(conflicts, {
    first: async () => {
      if (!(await r.create())) throw new Error("New people couldn’t be added");
      await save(planEdits(ids, r.changes, new Set(conflicts.map(conflictKey))));
      filled = true;
    },
    replace: (same) => save([{ ids: same.map((c) => c.id), changes: { [same[0].field]: r.changes[same[0].field] } }]),
  });
  const unanswered = left.filter((c) => !sent.has(conflictKey(c)));
  if (unanswered.length) {
    // What went in without a question: blanks in the fields being set, and people and tags, which go on every photo.
    const blank = (id) => replacing(r.changes).some((f) => !current.get(id)?.[f]);
    const also = [ids.some(blank) && "blank fields", r.people && "people", r.changes.tags && "tags"].filter(Boolean);
    return stopped(unanswered, {
      total: conflicts.length, changed: conflicts.filter((c) => sent.has(conflictKey(c))).length,
      also: also.length > 1 ? `${also.slice(0, -1).join(", ")} and ${also.at(-1)}` : also[0],
      alsoPhotos: r.people || r.changes.tags ? ids.length : ids.filter(blank).length,
    }, filled ? null : ids);
  }
  if (!saved.size) { toast("Nothing was changed"); return false; }
  toast(`Updated ${saved.size} photo${saved.size === 1 ? "" : "s"}`);
  return true;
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
      usable: a.usable + p.usable, conflicts: [...a.conflicts, ...p.conflicts],
      from: [a.from, p.from].filter(Boolean).sort()[0] || null, to: [a.to, p.to].filter(Boolean).sort().at(-1) || null,
      without_when: a.without_when + p.without_when,
      years: Object.entries(p.years).reduce((y, [k, n]) => ({ ...y, [k]: (y[k] || 0) + n }), a.years),
    }), { usable: 0, without_when: 0, conflicts: [], from: null, to: null, years: {} });
  } catch (e) { toast(e.message, { error: true }); return false; }
  const n = ids.length;
  if (!sum.usable) {
    await dialog("No file dates", h("p", state.me.is_admin ? "None of these photos has a file date." : "None of these photos has a file date you can use (only the photos you uploaded yourself)."));
    return false;
  }
  const years = Object.entries(sum.years).sort(([a], [b]) => a.localeCompare(b));
  const ok = await dialog("Use the files' dates?", h("div.bulk",
    h("p", `${sum.usable === n ? (n === 1 ? "This photo's file" : `All ${n} files`) : `${sum.usable} of these ${n} files`} ${sum.from === sum.to ? `say ${fmtDay(sum.from)}` : `range from ${fmtDay(sum.from)} to ${fmtDay(sum.to)}`}.`),
    years.length > 1 ? h("p.muted", years.map(([y, k]) => `${y}: ${k}`).join(" · ")) : null,
    h("p.muted", "That's the date the camera recorded or, if the file doesn't say, when the file was last changed. For scans it's the scan date, so check the years look right."),
    h("p.muted", "Each change shows in the photo's history and can be undone.")),
  [{ label: "Cancel", value: false }, { label: "Set When", value: true, primary: true }], { enter: false });
  if (!ok) return false;
  // Every blank one is filled; a When that says something else is replaced only where the answer was "replace".
  const conflicts = sum.conflicts.map((c) => ({ id: c.id, field: "date_text", old: c.old, next: c.value, thumb: c.thumb }));
  let keep = new Set();
  if (conflicts.length) {
    keep = await askConflicts(conflicts, { total: n });
    if (!keep) return false;
  }
  let changed = 0;
  const date = async (list, replace, options = () => ({})) => { changed += (await api("/api/photos/file-dates", { method: "POST", body: { ids: list, apply: true, replace }, ...options() })).changed; };
  const fillBlanks = async (options) => {
    for (const [i, c] of chunks.entries()) {
      if (chunks.length > 1) toast(`Setting dates… ${i * 100} of ${n}`, { ms: 60000 });
      await date(c, false, options);
    }
  };
  if (keep === "each") {
    // Counted by photo, not by the server's answers: a retry is told 0 for what had already got there.
    let blanks = 0, filled = false;
    const replaced = new Set();
    toast("Saving…");
    const left = await oneByOne(conflicts, {
      first: async () => { await fillBlanks(oneAnswer); blanks = sum.without_when; filled = true; },
      replace: async (same) => {
        for (let i = 0; i < same.length; i += 100) {
          const list = same.slice(i, i + 100).map((c) => c.id);
          await date(list, true, oneAnswer);
          list.forEach((id) => replaced.add(id));
        }
      },
    });
    const unanswered = left.filter((c) => !replaced.has(c.id));
    if (unanswered.length) return stopped(unanswered, { total: conflicts.length, changed: replaced.size, also: "blank dates", alsoPhotos: blanks }, filled ? null : ids);
    changed = blanks + replaced.size;
  } else {
    const replaced = conflicts.filter((c) => !keep.has(conflictKey(c))).map((c) => c.id);
    try {
      await fillBlanks();
      for (let i = 0; i < replaced.length; i += 100) await date(replaced.slice(i, i + 100), true);
    } catch (e) { toast(e.message, { error: true }); }
  }
  toast(`Set the When on ${changed} photo${changed === 1 ? "" : "s"}`);
  return changed > 0;
}
