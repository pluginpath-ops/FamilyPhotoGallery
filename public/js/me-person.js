// "This is me" on Profile & Theme: which person in the family this browser's owner is. It decides what "about me" alerts mean and lets that
// person agree to their biography being shown on view-only links. With a confirmed email you choose for yourself (src/alertprefs.js putMe);
// without one you ask an admin, who answers under Admin → Access requests (src/alertme.js). Works whether or not email alerts are on.
import { api, state, loadPeople, remember } from "./api.js";
import { h, clear, toast, combobox, personOption } from "./ui.js";
import { toggleSwitch } from "./lib/rows.js";
import { askFace } from "./lib/marks.js";
import { circlePreview, myPerson } from "./circle.js";

/** Who you are changed, or the answer about the face: the circle follows at once, and so does the copy kept for the next visit. */
function setMine(fields) {
  Object.assign(state.me, fields);
  remember();
  window.dispatchEvent(new CustomEvent("news-changed"));
}

/** The face is offered, never assumed (docs/design.md): two equal buttons until it is answered, then a switch. Nothing while the person has no face picture. */
function faceChoice(draw) {
  const answer = async (on) => {
    try { setMine({ show_face: (await api("/api/me/face", { method: "POST", body: { on }, quiet: true })).show_face }); } catch (e) { toast(e.message, { error: true }); return false; }
  };
  const person = myPerson();
  if (askFace(state.me, person)) {
    const pick = (on) => async (e) => {
      const both = e.currentTarget.parentElement.querySelectorAll("button");
      both.forEach((b) => { b.disabled = true; });
      if ((await answer(on)) === false) both.forEach((b) => { b.disabled = false; });
      else await draw(".switch");
    };
    return h("div.face-offer", { role: "group", "aria-labelledby": "face-q" }, h("h3", { id: "face-q" }, "Show your face on your circle?"),
      h("p.muted", "Only you see it, on your own devices. You can change it here any time."),
      h("div.face-choices", h("button", { type: "button", onclick: pick(true) }, circlePreview(true), "Use my face"),
        h("button", { type: "button", onclick: pick(false) }, circlePreview(false), "Keep my initial")));
  }
  if (!person?.cover) return null;
  return h("div.face-set", h("div", h("strong", { id: "face-set" }, "Show my face on my circle"), h("small.muted", { id: "face-hint" }, "On all your joined devices. Off shows your initial.")),
    toggleSwitch({ checked: state.me.show_face === 1, onChange: answer, labelledBy: "face-set", describedBy: "face-hint" }));
}

/** The card, filled in from the server and redrawn after each change. */
export function meCard() {
  const card = h("section.card.me-card", h("h2", "Who you are"), h("p.muted", "Loading…"));
  const draw = async (focus = null) => {
    let r;
    try { [r] = await Promise.all([api("/api/me/person"), loadPeople()]); } catch (e) { clear(card, h("h2", "Who you are"), h("p.error", e.message)); return; }
    if ((state.me.person_id || null) !== (r.me?.id ?? null) || (state.me.show_face ?? null) !== r.show_face) setMine({ person_id: r.me?.id ?? null, show_face: r.show_face });
    const post = async (path, body, done) => { try { await api(path, { method: "POST", body }); toast(done); draw(); } catch (e) { toast(e.message, { error: true }); } };
    const why = h("p.muted", "Private to you. It is what the “I'm newly tagged” and “photos I'm in” alerts mean.");
    if (r.me) {
      clear(card, h("h2", "Who you are"), h("p", `You're ${r.me.name}.`), why, faceChoice(draw),
        h("button", { type: "button", onclick: () => post("/api/alerts/me", { person_id: null }, "Cleared") }, "This isn't me"));
      if (focus) card.querySelector(focus)?.focus(); // the button that was pressed is gone
      return;
    }
    if (r.request) {
      clear(card, h("h2", "Who you are"), h("p.waiting", `Waiting for an admin to say you are ${r.request.name}.`),
        h("button", { type: "button", onclick: () => post("/api/alerts/me/request/cancel", {}, "Request cancelled") }, "Cancel the request"));
      return;
    }
    const who = combobox({
      options: [...state.people].sort((a, b) => a.name.localeCompare(b.name)).map(personOption),
      emptyLabel: "Choose who you are…",
      ariaLabel: "Choose who you are",
    });
    const go = h("button.primary", { type: "button", disabled: true, onclick: () => (r.can_choose
      ? post("/api/alerts/me", { person_id: Number(who.value) }, "Saved")
      : post("/api/alerts/me/request", { person_id: Number(who.value) }, "Asked. An admin will answer.")) }, r.can_choose ? "This is me" : "Ask an admin to confirm");
    who.addEventListener("change", () => { go.disabled = !who.value; });
    clear(card, h("h2", "Who you are"), why,
      r.can_choose ? null : h("p.muted", "An admin confirms who you are before it counts (trusted browsers with a confirmed email can choose directly). To check it's you, admins see this device, what you've done here, roughly where you are (the town) and your internet provider. That is deleted once they answer."),
      h("div.sync-row", who, go));
  };
  draw();
  return card;
}
