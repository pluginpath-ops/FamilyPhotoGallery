// Full-screen viewer: swipe/arrow navigation, double-tap and pinch zoom, info panel with editors.
import { api, state, imgUrl, thumbUrl, personName } from "./api.js";
import { h, clear, icon, iconButton, toast } from "./ui.js";
import { renderInfo, fieldText, notAdded } from "./editor.js";
import { POINTS } from "./lib/scoring.js";
import { awardPoints } from "./provisional.js";
import { flush, pendingFor, onSaved, queueEdit } from "./saving.js";
import { savePill } from "./savepill.js";
import { applyPending } from "./lib/pending.js";
import { showAsked } from "./questions.js";
import { parseAsked } from "./lib/questions.js";
import { formatRange } from "./lib/dates.js";
import { toUpright, pointToUpright, pointFromUpright, viewerToPoint, whoIsIn } from "./lib/faces.js";
import { NO_ONE, NO_ONE_NAME, noOneOffer } from "./lib/noone.js";
import { shareDialog } from "./share.js";
import { setVote } from "./collections.js";

/**
 * Put the newly built panel `fresh` in place of `old`, except for `keep` (a text field in `old` with the focus),
 * which stays where it is, in place of its twin in `fresh` (same tag and data-key). Its ancestors stay too, with their
 * other children swapped for the new ones, so nothing on its way up is ever taken out of the page (which would
 * take the focus away, and close a phone's keyboard). Returns false, changing nothing, if the two don't line up.
 */
function graft(old, fresh, keep) {
  const twin = fresh.querySelector(`${keep.tagName}[data-key="${keep.dataset.key}"]`);
  const up = (el, root) => { const path = []; for (let x = el; x !== root; x = x.parentElement) { if (!x) return null; path.unshift(x); } return path; };
  const a = up(keep, old), b = twin && up(twin, fresh);
  if (!a || !b || a.length !== b.length) return false;
  let into = old, from = fresh;
  old.className = fresh.className;
  for (let i = 0; i < a.length; i++) {
    for (const c of [...into.childNodes]) if (c !== a[i]) c.remove();
    let before = true;
    for (const c of [...from.childNodes]) {
      if (c === b[i]) { before = false; continue; }
      if (before) into.insertBefore(c, a[i]); else into.append(c);
    }
    if (i < a.length - 1) a[i].className = b[i].className;
    into = a[i]; from = b[i];
  }
  return true;
}

export class Lightbox {
  /** opts: { getIds(), getHash(id), onNavigate(id), onClose(), onChanged(id), onSaved(id, answer, changes, before), askedView() } */
  constructor(opts) {
    this.o = opts;
    this.cache = new Map();
    this.id = null;
    this.sessionIds = null;
    // Info panel: on wide screens open by default and remembered per browser; on phones it starts closed, and the
    // bar under the photo (what's known, or "+ When?" "+ Who?" "+ Where?") opens it.
    this.infoOpen = this.phone() ? false : (() => { try { return localStorage.getItem("lb-info") !== "0"; } catch { return true; } })();
    this.el = h("div.lb", { hidden: true, tabindex: "-1", role: "dialog", "aria-modal": "true", "aria-label": "Photo viewer" });
    this.stage = h("div.lb-stage");
    this.thumb = h("img.lb-thumb", { alt: "" });
    this.img = h("img.lb-img", { alt: "" });
    this.faceLayer = h("div.lb-faces");
    this.stage.append(this.thumb, this.img, this.faceLayer);
    this.caption = h("div.lb-caption");
    // The info panel: a side panel on wide screens, a sheet over the lower part of the photo on phones (with a
    // handle and Done, and it can be dragged down to close).
    this.infoBody = h("div.lb-info-body");
    this.sheetPrev = iconButton("left", "Previous photo", () => this.step(-1), ".lb-step-btn");
    this.sheetCount = h("span.lb-step-count");
    this.sheetNext = iconButton("right", "Next photo", () => this.step(1), ".lb-step-btn");
    this.sheetStepper = h("div.lb-sheet-stepper", this.sheetPrev, this.sheetCount, this.sheetNext);
    const sheetHead = h("div.lb-sheet-head", h("span.grab", { "aria-hidden": "true" }), this.sheetStepper,
      h("button.primary.lb-done", { type: "button", onclick: () => this.setInfo(false) }, "Done"));
    // The one save pill for the panel (countdown, Saved, Undo): in the header (placeActions puts it where it belongs).
    this.pill = savePill({ onUndone: (id, server) => {
      if (id !== this.id) return;
      // A field still focused would be kept as typed by the rebuild (see graft): let go of it so it shows what's saved.
      if (this.info.contains(document.activeElement) && document.activeElement.matches("input, textarea")) document.activeElement.blur();
      if (!server) { this.render(id); return; } // only waiting changes were dropped: draw the fields from what's saved
      this.render(id, true).then(() => this.o.onChanged(id));
    } });
    this.info = h("aside.lb-info", sheetHead, this.infoBody);
    this.sheetHead = sheetHead;
    let drag = null;
    sheetHead.addEventListener("pointerdown", (e) => { if (!e.target.closest("button")) drag = e.clientY; });
    sheetHead.addEventListener("pointerup", (e) => { if (drag !== null && e.clientY - drag > 50) this.setInfo(false); drag = null; });
    // The buttons for this photo: over the photo's top right, or, with the panel open on a wide or landscape screen,
    // along the top of the panel (placeActions), next to the thing they go with.
    this.actions = h("div.lb-actions",
      this.starBtn = state.me?.viewer ? null : h("button.lb-star", { type: "button", title: "Star this photo (s)", onclick: () => this.toggleVote("star") }, icon("star"), h("span")),
      this.downBtn = state.me?.viewer ? null : h("button.lb-star.lb-down", { type: "button", title: "Thumbs down: nobody needs this one", onclick: () => this.toggleVote("down") }, icon("down"), h("span")),
      this.shareBtn = iconButton("share", "Share a view-only link to this photo", () => this.id && shareDialog(this.id)),
      h("span.spacer"), // along the top of the panel: the votes and share on the left, HD and Edit/Done on the right
      this.hdBtn = h("button.lb-hd", { type: "button", onclick: () => this.toggleHd() }, "HD"),
      this.infoBtn = h("button.lb-edit", { type: "button", title: "Info and edit (i)", onclick: () => this.toggleInfo() }, icon("edit"), h("span", "Edit")));
    this.stepPrev = iconButton("left", "Previous photo (Alt+←)", () => this.step(-1), ".lb-step-btn");
    this.stepCount = h("span.lb-step-count");
    this.stepNext = iconButton("right", "Next photo (Alt+→)", () => this.step(1), ".lb-step-btn");
    this.stepper = h("div.lb-stepper", this.stepPrev, this.stepCount, this.stepNext);
    this.capPrev = iconButton("left", "Previous photo", () => this.step(-1), ".lb-step-btn");
    this.capCount = h("span.lb-step-count");
    this.capNext = iconButton("right", "Next photo", () => this.step(1), ".lb-step-btn");
    this.capStepper = h("div.lb-cap-stepper", this.capPrev, this.capCount, this.capNext);
    const closeBtn = h("button.lb-close", { type: "button", title: "Back to photos (Esc)", "aria-label": "Back to photos", onclick: () => this.o.onClose() },
      icon("left"), h("span.lb-close-lbl", "Back to photos"));
    const top = this.top = h("div.lb-top",
      closeBtn,
      h("span.spacer"),
      this.stepper,
      h("span.spacer"),
      this.actions,
      // Phones: hides everything but this button and the close button, and brings it all back.
      this.bareBtn = iconButton("eye", "Hide the buttons", () => this.toggleBare(), ".lb-bare-btn"));
    // While marking where someone is: what to do, with Take away / Cancel.
    this.markBar = h("div.lb-mark", { hidden: true, role: "status", "aria-live": "polite" });
    this.el.append(h("div.lb-main", this.stage, top, this.markBar, this.caption), this.info);
    document.body.append(this.el);
    this.el.classList.toggle("info-open", this.infoOpen);
    this.placeActions();
    matchMedia("(max-width: 860px) and (orientation: portrait)").addEventListener("change", () => this.placeActions());
    try { this.hd = localStorage.getItem("lb-hd") === "1"; } catch { this.hd = false; }
    this.showHd();
    this.infoBtn.classList.toggle("on", this.infoOpen);
    this.drawEditBtn();
    new ResizeObserver(() => this.drawFaces()).observe(this.stage);
    this.setupGestures();
    onSaved((id, r, changes) => this.saved(id, r, changes));
    document.addEventListener("keydown", (e) => {
      if (this.el.hidden) return;
      if (e.key === "Tab" && !document.querySelector("dialog[open]")) {
        const focusable = [...this.el.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), summary, [tabindex]:not([tabindex="-1"])')]
          .filter((el) => el.offsetParent !== null && el.tabIndex >= 0);
        if (focusable.length) {
          const first = focusable[0], last = focusable[focusable.length - 1];
          if (e.shiftKey && (document.activeElement === first || document.activeElement === this.el)) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
        return;
      }
      if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.target.closest("dialog")) {
        e.preventDefault();
        this.step(e.key === "ArrowLeft" ? -1 : 1);
        return;
      }
      if (e.target.closest("input, textarea, [contenteditable], dialog")) return;
      if (this.marking && e.key === "Escape") { e.preventDefault(); this.stopMarking(); return; }
      if (e.key === "ArrowLeft") this.step(-1);
      else if (e.key === "ArrowRight") this.step(1);
      else if (e.key === "Escape") this.o.onClose();
      else if (e.key === "i") this.toggleInfo();
      else if (e.key === "s" && this.starBtn) this.toggleVote("star");
    });
  }

  get isOpen() { return !this.el.hidden; }

  /** Phones: show the photo with nothing over it (only ✕ and this button stay), or bring the buttons back. */
  toggleBare(on = !this.el.classList.contains("lb-bare")) {
    this.el.classList.toggle("lb-bare", on);
    this.bareBtn.title = this.bareBtn.ariaLabel = on ? "Show the buttons" : "Hide the buttons";
    this.bareBtn.classList.toggle("on", on);
  }

  toggleInfo() { this.setInfo(!this.infoOpen); }

  setInfo(open) {
    if (!open) this.flushEdits("Saved your changes");
    this.infoOpen = open;
    for (const b of this.el.querySelectorAll(".lb-edit")) b.classList.toggle("on", open);
    // Remembered on wide screens only: on a phone the sheet covers the photo, so each visit starts with it closed.
    if (!this.phone()) try { localStorage.setItem("lb-info", open ? "1" : "0"); } catch {}
    this.el.classList.toggle("info-open", open);
    this.drawEditBtn();
    this.placeActions();
  }

  /**
   * Desktop: discrete "Hide details" / "Edit details" toggle (viewers: "Hide details" / "Show details").
   * Mobile: sheet header has "Done", bottom caption bar has "Edit".
   */
  drawEditBtn() {
    const viewer = !!state.me?.viewer;
    const open = this.infoOpen;
    this.infoBtn.classList.toggle("done", false);
    this.infoBtn.classList.toggle("on", open);
    this.infoBtn.title = open ? "Hide details (i)" : viewer ? "Show details (i)" : "Edit details (i)";
    clear(this.infoBtn, open ? null : icon(viewer ? "info" : "edit"), h("span", open ? "Hide details" : viewer ? "Show details" : "Edit details"));
  }

  /** Star, thumbs down, share, HD and Edit: in the top bar, or along the top of the panel while it's open (not on an upright phone). */
  placeActions() {
    if (this.infoOpen && !this.phone()) { if (this.actions.parentNode !== this.info) this.info.prepend(this.actions); }
    else if (this.actions.parentNode !== this.top) this.top.insertBefore(this.actions, this.bareBtn);
    this.placePill();
  }

  /** The save pill: sits directly under the panel header (never hides mobile prev/next navigation). */
  placePill() {
    const el = this.pill.el;
    if (el.parentNode !== this.info) this.info.insertBefore(el, this.infoBody);
  }

  // A phone held upright (on its side it gets the desktop layout, with the side panel).
  phone() { return matchMedia("(max-width: 860px) and (orientation: portrait)").matches; }

  /** Open the panel at one field ("date_text", "people", "place"), ready to type. */
  editField(key) {
    this.setInfo(true);
    const f = this.info.querySelector(`[data-key="${key}"]`) || this.info.querySelector(`[data-field="${key}"] input`);
    if (!f) return;
    f.focus({ preventScroll: true });
    f.closest(".field")?.scrollIntoView({ block: "nearest" });
  }

  /** Outline just these faces (pointing at a face or a name in the details), or null to stop. */
  highlightFaces(ids) {
    const key = ids?.length ? ids.join(",") : "";
    if (key === (this.hl || "")) return;
    this.hl = key;
    this.drawFaces();
  }

  /**
   * The outline of the face(s) being pointed at in the details, over the contained image, or a small marker for a
   * person marked by a point ("p<person id>"). Nothing else is drawn on the photo: no boxes or names until you point
   * at a face or a name (or are moving someone's point).
   */
  drawFaces() {
    const p = this.photo;
    const hl = new Set((this.hl || "").split(",").filter(Boolean));
    const faces = (p?.faces || []).filter((f) => hl.has(String(f.id)));
    const points = (p?.points || []).filter((pt) => hl.has(`p${pt.person_id}`) || (this.marking?.person.id === pt.person_id && this.marking.photo === p.id));
    if ((!faces.length && !points.length) || this.el.hidden) { clear(this.faceLayer); return; }
    const W = this.stage.clientWidth, H = this.stage.clientHeight;
    const aspect = p.thumb_w / p.thumb_h;
    const rw = W / H > aspect ? H * aspect : W, rh = W / H > aspect ? H : W / aspect;
    const ox = (W - rw) / 2, oy = (H - rh) / 2;
    clear(this.faceLayer, faces.map((f) => {
      const b = toUpright(f, p.orientation);
      return h("span.face-outline", { style: { left: `${ox + b.x * rw}px`, top: `${oy + b.y * rh}px`, width: `${b.w * rw}px`, height: `${b.h * rh}px` } });
    }), points.map((pt) => {
      const u = pointToUpright(pt, p.orientation);
      return h("span.point-marker", { style: { left: `${ox + u.x * rw}px`, top: `${oy + u.y * rh}px` } });
    }));
  }

  // ---------- marking where someone is (when no face was found for them) ----------
  /** Wait for one tap or click on the photo, and put `person`'s point there (`pt`: their point now, to move it). */
  startMarking(person, pt) {
    if (!this.photo) return;
    const reopen = this.phone() && this.infoOpen;
    if (reopen) this.setInfo(false); // on a phone the details cover the photo
    this.marking = { person, photo: this.photo.id, reopen, had: !!pt };
    this.hl = "";
    this.stage.classList.add("marking");
    clear(this.markBar,
      h("span", `${this.phone() ? "Tap" : "Click"} where ${person.name} is`),
      pt ? h("button", { type: "button", onclick: () => this.savePoint(null) }, "Take away") : null,
      h("button", { type: "button", onclick: () => this.stopMarking() }, "Cancel"));
    this.markBar.hidden = false;
    this.drawFaces();
  }

  stopMarking() {
    const m = this.marking;
    if (!m) return;
    this.marking = null;
    this.stage.classList.remove("marking");
    this.markBar.hidden = true;
    clear(this.markBar);
    if (m.reopen && this.id === m.photo) this.setInfo(true);
    this.drawFaces();
  }

  /** A tap at viewer pixel (px, py) while marking. */
  markAt(clientX, clientY) {
    const p = this.photo;
    const r = this.stage.getBoundingClientRect();
    const up = p && viewerToPoint(clientX - r.left, clientY - r.top,
      { W: this.stage.clientWidth, H: this.stage.clientHeight, aspect: p.thumb_w / p.thumb_h, s: this.z.s, tx: this.z.x, ty: this.z.y });
    if (!up) { toast(`${this.phone() ? "Tap" : "Click"} on the photo itself`); return; }
    this.savePoint(pointFromUpright(up, p.orientation));
  }

  /** Save the point being marked (null takes it away), then show it for a moment. */
  async savePoint(pt) {
    const m = this.marking;
    if (!m || m.saving) return;
    m.saving = true;
    try {
      await api(`/api/photos/${m.photo}/points`, { method: "POST", body: pt ? { person: m.person.id, x: pt.x, y: pt.y } : { person: m.person.id, remove: true } });
    } catch (e) {
      m.saving = false;
      toast(e.message, { error: true });
      return;
    }
    const isBounty = !!this.photo?.is_bounty;
    this.stopMarking();
    toast(pt ? `Marked where ${m.person.name} is` : `Took away where ${m.person.name} is`);
    if (pt && !m.had) { // a new pin scores; moving one doesn't
      const mult = isBounty ? POINTS.bountyMultiplier : 1;
      awardPoints(POINTS.name * mult, mult > 1 ? "2× bounty" : "");
    }
    if (this.id !== m.photo) return;
    await this.render(m.photo, true);
    this.o.onChanged(m.photo);
    if (pt && this.id === m.photo) {
      const key = `p${m.person.id}`;
      this.highlightFaces([key]);
      setTimeout(() => { if (this.hl === key) this.highlightFaces(null); }, 1600);
    }
  }

  async load(id, force = false) {
    if (!force && this.cache.has(id)) return this.cache.get(id);
    const p = api(`/api/photos/${id}`);
    this.cache.set(id, p);
    try { return await p; } catch (e) { this.cache.delete(id); throw e; }
  }

  /**
   * Save the changes still waiting on this photo now (the panel closes, or another photo opens), and once they're
   * saved say so with `note` (no toast if nothing was waiting).
   */
  flushEdits(note) {
    if (this.info.contains(document.activeElement)) document.activeElement.blur();
    if (!this.id) return;
    const left = notAdded(this.id), warn = left ? `“${left}” isn't added yet. Open the details to choose.` : null;
    if (warn) toast(warn, { ms: 6000 });
    flush(this.id, { note: note && warn ? `${note}. ${warn}` : note });
  }

  /**
   * A save of this browser's own changes went through (`r`, the server's answer) or was refused (r null). The
   * answer carries the photo's own fields, history and questions: they replace those in the cached copy, which keeps
   * its faces, strips, albums and sizes, so nothing needs loading again.
   */
  async saved(id, r, changes) {
    let before = null;
    if (this.cache.has(id)) try { before = await this.cache.get(id); } catch {}
    if (r?.photo && before) {
      const on = new Set(r.photo.people.map((p) => p.id));
      this.cache.set(id, Promise.resolve({ ...before, ...r.photo, history: r.history, history_count: r.history?.length ?? before.history_count, questions: r.questions, points: (before.points || []).filter((pt) => on.has(pt.person_id)) }));
    } else this.cache.delete(id); // refused (show what the server has), or not loaded here
    if (this.isOpen && this.id === id) this.render(id);
    this.o.onSaved?.(id, r, changes, before);
  }

  show(id) {
    if (this.id !== id) { this.flushEdits(this.id ? "Saved your changes to the last photo" : null); this.stopMarking(); this.askedShown = null; }
    this.shareBtn.hidden = !!state.me?.viewer;
    this.drawEditBtn();
    const wasHidden = this.el.hidden;
    if (wasHidden) {
      this.prevFocus = document.activeElement;
      const live = this.o.getIds();
      this.sessionIds = live.includes(id) ? [...live] : null;
      this.toggleBare(false);
    }
    this.el.hidden = false;
    document.documentElement.classList.add("lb-lock");
    if (this.id === id && !wasHidden) return;
    this.id = id;
    this.pill.show(state.me?.viewer ? null : id);
    this.resetZoom();
    const hash = this.o.getHash(id);
    this.thumb.src = hash ? thumbUrl(hash) : "";
    this.img.classList.remove("ready");
    this.img.removeAttribute("src");
    clear(this.caption);
    this.photo = null;
    this.drawFaces();
    clear(this.infoBody, h("p.muted", "Loading…"));
    this.updateNav();
    this.render(id);
    if (wasHidden) this.el.focus?.();
  }

  async render(id, force = false) {
    const seq = (this.seq = (this.seq || 0) + 1);
    let p;
    try { p = await this.load(id, force); } catch (e) { if (this.id === id) clear(this.infoBody, h("p.error", e.message)); return; }
    if (this.id !== id || seq !== this.seq) return; // a newer render is on its way
    const src = this.srcFor(p);
    if (this.img.getAttribute("src") !== src) {
      this.img.onload = () => {
        this.img.classList.add("ready");
        if (this.photo?.id === p.id && this.wantsFull(p)) this.sharpen(); // big window: the small copy first, then the sharp one
      };
      this.img.src = src;
    }
    if (this.photo?.id !== p.id) this.hl = "";
    this.photo = p;
    this.drawStar();
    this.drawFaces();
    this.drawFacts();
    const editable = !state.me?.viewer;
    const asked = new Set((p.questions || []).filter((q) => q.state === "open").map((q) => q.field));
    // Keep focus (and the caret) on the same field across the re-render. Changes still waiting to be saved are
    // drawn by the editor from saving.js, so they survive it.
    const fields = () => [...this.info.querySelectorAll("input, textarea")];
    const active = document.activeElement;
    const focused = fields().indexOf(active);
    const caret = focused >= 0 ? [active.selectionStart, active.selectionEnd] : null;
    const scroll = this.info.scrollTop;
    const panel = renderInfo(p, {
      // Something saved straight away (naming a face, asking, albums): reload the photo. Details still counting down
      // stay waiting: the editor draws them over the reloaded photo, and they're saved when their countdown ends.
      onChange: async () => { await this.render(id, true); this.o.onChanged(id); },
      onLocal: (rebuild) => (rebuild ? this.render(id) : this.drawFacts()),
      onHover: (ids) => this.highlightFaces(ids),
      onMark: (person, pt) => this.startMarking(person, pt),
      onDeleted: () => {
        this.cache.delete(id);
        if (this.sessionIds) this.sessionIds = this.sessionIds.filter((x) => x !== id);
        this.o.onChanged(id);
        const ids = this.activeIds();
        ids.length > 0 ? this.step(1) || this.step(-1) || this.o.onNavigate(ids[0]) : this.o.onClose();
      },
    });
    // Someone typing in a text field (a save just came back, say): the panel is rebuilt around that very field, so
    // it keeps its text, caret and the phone's keyboard. Otherwise it's simply replaced.
    const kept = focused >= 0 && active.dataset.key && this.infoBody.firstChild && graft(this.infoBody.firstChild, panel, active);
    if (kept) active.setBase?.(fieldText(p, active.dataset.key));
    else clear(this.infoBody, panel);
    this.info.scrollTop = scroll;
    const f = !kept && focused >= 0 ? fields()[focused] : null;
    if (f) {
      f.focus({ preventScroll: true });
      try { if (caret[0] !== null) f.setSelectionRange(caret[0], caret[1]); } catch {}
    }
    // Opened from a questions list: show what's asked (once per photo, not on every re-render after a save).
    if (editable && this.askedShown !== id && this.o.askedView?.() && (asked.size || p.questions?.some((q) => q.unseen))) {
      this.askedShown = id;
      this.setInfo(true);
      requestAnimationFrame(() => showAsked(this.info, parseAsked([...asked].join(","))[0]));
    }
    // Preload neighbours.
    const ids = this.activeIds();
    const i = ids.indexOf(id);
    // Only their pictures, from one light call (the details of a neighbour load when you get there).
    const near = [ids[i + 1], ids[i - 1]].filter((n) => n !== undefined);
    if (near.length) api(`/api/photos/copies?ids=${near.join(",")}`).then((c) => {
      for (const n of near) if (c?.[n]) { const im = new Image(); im.src = this.srcFor({ id: n, display_key: c[n].d, mid_key: c[n].m }); }
    }).catch(() => {});
  }

  /**
   * Under the photo: what's known, each one a button to edit it, and big "+ When?" prompts for what isn't. Changes
   * still waiting to be saved show here at once.
   */
  drawFacts() {
    if (!this.photo) return;
    const p = applyPending(this.photo, pendingFor(this.photo.id), personName);
    const when = p.date_from ? (p.date_text || formatRange(p.date_from, p.date_to)) : null;
    const editable = !state.me?.viewer;
    // Details someone asked about are marked with a question mark here too.
    const asked = new Set((p.questions || []).filter((q) => q.state === "open").map((q) => q.field));
    const Q = { date_text: "date", people: "people", place: "place" };
    const fact = (key, value, prompt) => value
      ? h(`button.lb-fact${key === "date_text" ? ".when" : ""}${asked.has(Q[key]) ? ".asked" : ""}`, { type: "button", onclick: () => this.editField(key) }, asked.has(Q[key]) ? icon("help") : null, value)
      : editable ? h(`button.lb-fact.empty${asked.has(Q[key]) ? ".asked" : ""}`, { type: "button", onclick: () => this.editField(key) }, asked.has(Q[key]) ? [icon("help"), prompt] : `+ ${prompt}`) : null;
    // The face finder looked and found nothing, and nobody is named: ask right here whether there is anyone to name. While
    // that answer is waiting to be saved, the same place takes it back.
    const id = this.photo.id;
    const answered = pendingFor(id).people?.add?.includes(NO_ONE);
    const answer = (change) => { queueEdit(id, "people", change); this.render(id); };
    const ask = !editable || !(answered || noOneOffer(p)?.noneFound) ? null : h("div.lb-suggest",
      h("span", answered ? "Marked" : "No faces found"),
      answered
        ? h("button.lb-fact", { type: "button", onclick: () => answer({ remove: [NO_ONE] }) }, "Undo")
        : h("button.lb-fact", { type: "button", onclick: () => answer({ add: [NO_ONE] }) }, icon("check"), NO_ONE_NAME));
    // On phones the Edit button sits right after the prompts (the one in the top bar is hidden there). If the
    // prompts don't fit on one line they scroll sideways, so the bar never grows taller.
    const row = h("div.lb-caption-row",
        h("div.lb-facts",
          fact("date_text", when, "When?"),
          fact("people", whoIsIn(p, pendingFor(p.id).people?.remove).map((x) => x.name).join(", "), "Who?"),
          fact("place", p.place || [p.city, p.state, p.country].filter(Boolean).join(", "), "Place?")),
        h(`button.lb-edit.lb-edit-cap${this.infoOpen ? ".on" : ""}`, { type: "button", title: this.infoBtn.title, onclick: () => this.toggleInfo() },
          icon(state.me?.viewer ? "info" : "edit"), h("span", state.me?.viewer ? "Info" : "Edit")));
    clear(this.caption, this.capStepper, ask ? h("div.lb-cap-body", ask, row) : row);
  }

  /** Reload the shown photo if it changed elsewhere (unless someone is typing in the panel). */
  refresh(changedIds) {
    for (const id of changedIds) if (id !== this.id) this.cache.delete(id);
    if (this.isOpen && changedIds.includes(this.id) && !this.info.contains(document.activeElement)) this.render(this.id, true);
    else if (changedIds.includes(this.id)) this.cache.delete(this.id);
  }

  /** Pinned photo list for the current viewer session so editing a photo never yanks it out of navigation. */
  activeIds() {
    if (this.sessionIds?.length) return this.sessionIds;
    const live = this.o.getIds();
    if (this.id !== null && live.includes(this.id)) { this.sessionIds = [...live]; return this.sessionIds; }
    return live;
  }

  /** Show or hide the arrows and position counter for where this photo is in the list (also once the list has loaded). */
  updateNav() {
    const ids = this.activeIds();
    const i = ids.indexOf(this.id);
    const hasList = i >= 0 && ids.length > 1;
    const atStart = i <= 0;
    const atEnd = i < 0 || i >= ids.length - 1;
    this.stepper.hidden = !hasList;
    this.capStepper.hidden = !hasList;
    this.sheetPrev.disabled = atStart;
    this.sheetNext.disabled = atEnd;
    this.stepPrev.disabled = atStart;
    this.stepNext.disabled = atEnd;
    this.capPrev.disabled = atStart;
    this.capNext.disabled = atEnd;
    const label = hasList ? `${i + 1} of ${ids.length}` : "Details";
    const short = hasList ? `${i + 1} / ${ids.length}` : "Details";
    this.stepCount.textContent = label;
    this.sheetCount.textContent = short;
    this.capCount.textContent = short;
    this.sheetPrev.hidden = !hasList;
    this.sheetNext.hidden = !hasList;
  }

  step(d) {
    const ids = this.activeIds();
    const i = ids.indexOf(this.id);
    const n = ids[i + d];
    if (n === undefined) return false;
    this.o.onNavigate(n);
    return true;
  }

  hide() {
    this.flushEdits("Saved your changes");
    this.stopMarking();
    this.el.hidden = true;
    this.id = null;
    this.sessionIds = null;
    document.documentElement.classList.remove("lb-lock");
    const prev = this.prevFocus;
    this.prevFocus = null;
    if (prev && prev.isConnected) prev.focus?.({ preventScroll: true });
  }

  // ---------- which copy to show ----------
  // The phone-size copy (about 100 KB) loads first everywhere. The 2048 px display copy replaces it once it has
  // loaded when the photo is zoomed, or shown well beyond the small copy's size on a big screen. The HD button
  // (desktop, remembered per browser) skips the small copy altogether, e.g. for a slideshow on a big screen.
  srcFor(p) {
    const full = imgUrl(p.display_key);
    if (!p.mid_key || (this.hd && !this.phone()) || this.z?.s > 1 || (p.id === this.photo?.id && this.img.getAttribute("src") === full)) return full;
    return imgUrl(p.mid_key);
  }
  /** Shown more than a quarter bigger than the small copy (screen points), on a screen that isn't a phone. */
  wantsFull(p) {
    if (this.phone()) return false;
    const r = this.stage.getBoundingClientRect();
    const aspect = p.thumb_w / p.thumb_h || 1;
    const shownW = Math.min(r.width, r.height * aspect);
    return Math.max(shownW, shownW / aspect) > (p.mid_edge || 1024) * 1.25;
  }
  /** Star and thumbs down in the top bar: filled when you've given one, with how many people have. */
  drawStar() {
    if (!this.starBtn || !this.photo) return;
    const p = this.photo;
    const n = (k) => (k ? String(k) : "");
    this.starBtn.classList.toggle("on", !!p.starred);
    this.starBtn.title = `${p.starred ? "Unstar" : "Star"} this photo (s)${p.stars ? ` · starred by ${p.stars} ${p.stars === 1 ? "person" : "people"}` : ""}`;
    this.starBtn.lastChild.textContent = n(p.stars);
    this.downBtn.classList.toggle("on", !!p.downed);
    this.downBtn.title = `${p.downed ? "Take back your thumbs down" : "Thumbs down: nobody needs this one"}${p.downs ? ` · ${p.downs} ${p.downs === 1 ? "person thinks" : "people think"} so` : ""}`;
    this.downBtn.lastChild.textContent = n(p.downs);
  }
  /** Give or take back your star ("star") or thumbs down ("down"); giving one takes back the other. */
  async toggleVote(kind) {
    const p = this.photo;
    if (!p) return;
    const before = { starred: p.starred, stars: p.stars || 0, downed: p.downed, downs: p.downs || 0 };
    const [mine, count, otherMine, otherCount] = kind === "star" ? ["starred", "stars", "downed", "downs"] : ["downed", "downs", "starred", "stars"];
    const on = !p[mine];
    p[mine] = on; p[count] = Math.max(0, before[count] + (on ? 1 : -1)); // show it at once
    if (on && before[otherMine]) { p[otherMine] = false; p[otherCount] = Math.max(0, before[otherCount] - 1); }
    this.drawStar();
    const r = await setVote(kind, [p.id], on);
    if (r) { p.stars = r.stars[p.id] ?? p.stars; p.downs = r.downs[p.id] ?? p.downs; this.o.onChanged(p.id); }
    else Object.assign(p, before);
    this.cache.set(p.id, Promise.resolve(p));
    if (this.photo === p) this.drawStar();
  }

  toggleHd() {
    this.hd = !this.hd;
    try { localStorage.setItem("lb-hd", this.hd ? "1" : "0"); } catch {}
    this.showHd();
    if (this.hd) this.sharpen();
    toast(this.hd ? "HD on: photos open at full display size on this browser" : "HD off: photos open at the faster, smaller size first");
  }
  showHd() {
    this.hdBtn.classList.toggle("on", this.hd);
    this.hdBtn.title = this.hd ? "HD is on: always the sharpest copy (click for faster loading)" : "Always show the sharpest copy (remembered on this browser)";
    this.hdBtn.setAttribute("aria-pressed", String(this.hd));
  }
  /** Zooming in: swap to the display copy once it has loaded, so the picture never blanks. */
  sharpen() {
    const p = this.photo;
    const full = p && imgUrl(p.display_key);
    if (!p || this.img.getAttribute("src") === full || this.sharpening === full) return;
    this.sharpening = full;
    const im = new Image();
    im.src = full;
    im.decode().then(() => { if (this.photo?.id === p.id) this.img.src = full; }).catch(() => {}).finally(() => (this.sharpening = null));
  }

  // ---------- zoom and swipe ----------
  resetZoom() { this.z = { s: 1, x: 0, y: 0 }; this.applyZoom(); }
  applyZoom() {
    const { s, x, y } = this.z;
    if (s > 1) this.sharpen();
    this.img.style.transform = this.thumb.style.transform = s === 1 ? "" : `translate(${x}px, ${y}px) scale(${s})`;
    this.stage.classList.toggle("zoomed", s > 1);
  }
  zoomAt(cx, cy, s) {
    const r = this.stage.getBoundingClientRect();
    const ox = cx - r.left - r.width / 2, oy = cy - r.top - r.height / 2;
    const k = s / this.z.s;
    this.z = { s, x: ox - (ox - this.z.x) * k, y: oy - (oy - this.z.y) * k };
    if (s <= 1) this.z = { s: 1, x: 0, y: 0 };
    this.applyZoom();
  }

  /** A mouse can't swipe the row of prompts the way a finger does: let it drag the row sideways. */
  dragScrollFacts() {
    let drag = null, moved = false;
    this.caption.addEventListener("pointerdown", (e) => {
      const f = e.target.closest(".lb-facts");
      if (!f || e.pointerType !== "mouse" || e.button !== 0) return;
      drag = { f, x: e.clientX, left: f.scrollLeft }; moved = false;
    });
    window.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      if (Math.abs(dx) > 4) moved = true;
      drag.f.scrollLeft = drag.left - dx;
    });
    window.addEventListener("pointerup", () => { drag = null; });
    this.caption.addEventListener("click", (e) => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true);
  }

  setupGestures() {
    this.dragScrollFacts();
    const pts = new Map();
    let start = null, lastTap = 0, pinch = null;
    const st = this.stage;
    // Mouse double-click. On a touch screen the browser fires this too after a double-tap, which the tap handler
    // below has already zoomed: acting on it again zoomed straight back out.
    let touchZoomAt = 0;
    st.addEventListener("dblclick", (e) => {
      if (Date.now() - touchZoomAt < 800) return;
      this.zoomAt(e.clientX, e.clientY, this.z.s > 1 ? 1 : 2.5);
    });
    st.addEventListener("wheel", (e) => {
      if (!e.ctrlKey && this.z.s === 1) return;
      e.preventDefault();
      this.zoomAt(e.clientX, e.clientY, Math.min(6, Math.max(1, this.z.s * Math.exp(-e.deltaY / 200))));
    }, { passive: false });
    st.addEventListener("pointerdown", (e) => {
      st.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 1) start = { x: e.clientX, y: e.clientY, zx: this.z.x, zy: this.z.y, t: Date.now() };
      if (pts.size === 2) {
        if (start) start.pinched = true;
        const [a, b] = [...pts.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: this.z.s };
      }
    });
    st.addEventListener("pointermove", (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2 && pinch) {
        const [a, b] = [...pts.values()];
        const s = Math.min(6, Math.max(1, pinch.s * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d));
        this.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, s);
      } else if (pts.size === 1 && start) {
        const dx = e.clientX - start.x, dy = e.clientY - start.y;
        if (this.z.s > 1) { this.z.x = start.zx + dx; this.z.y = start.zy + dy; this.applyZoom(); }
        else this.img.style.transform = this.thumb.style.transform = `translateX(${dx}px)`;
      }
    });
    const end = (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = null;
      if (pts.size || !start) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      // Marking where someone is: a tap or click (not a drag, swipe or pinch) puts the point there.
      if (this.marking && Math.abs(dx) < 10 && Math.abs(dy) < 10 && !start.pinched) {
        if (this.z.s === 1) this.img.style.transform = this.thumb.style.transform = "";
        start = null;
        this.markAt(e.clientX, e.clientY);
        return;
      }
      if (this.z.s === 1) {
        this.img.style.transform = this.thumb.style.transform = "";
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) this.step(dx < 0 ? 1 : -1);
        else if (dy > 90 && e.pointerType === "touch") this.infoOpen && this.phone() ? this.setInfo(false) : this.o.onClose();
        else if (dy < -70 && e.pointerType === "touch") this.setInfo(true); // swipe up for the details
      }
      // Double-tap to zoom on touch screens.
      if (e.pointerType === "touch" && Math.abs(dx) < 10 && Math.abs(dy) < 10) {
        if (Date.now() - lastTap < 300) { this.zoomAt(e.clientX, e.clientY, this.z.s > 1 ? 1 : 2.5); lastTap = 0; touchZoomAt = Date.now(); }
        else lastTap = Date.now();
      }
      start = null;
    };
    st.addEventListener("pointerup", end);
    st.addEventListener("pointercancel", end);
  }
}
