// "This is me" on Profile & Theme: which person in the family this browser's owner is. It decides what "about me" alerts mean and lets that
// person agree to their biography being shown on view-only links. With a confirmed email you choose for yourself (src/alertprefs.js putMe);
// without one you ask an admin, who answers under Admin → Access requests (src/alertme.js). Works whether or not email alerts are on.
import { api, state, loadPeople } from "./api.js";
import { h, clear, toast, combobox, personOption } from "./ui.js";

/** The card, filled in from the server and redrawn after each change. */
export function meCard() {
  const card = h("section.card.me-card", h("h2", "Who you are"), h("p.muted", "Loading…"));
  const draw = async () => {
    let r;
    try { [r] = await Promise.all([api("/api/me/person"), loadPeople()]); } catch (e) { clear(card, h("h2", "Who you are"), h("p.error", e.message)); return; }
    const post = async (path, body, done) => { try { await api(path, { method: "POST", body }); toast(done); draw(); } catch (e) { toast(e.message, { error: true }); } };
    const why = h("p.muted", "Private to you. It is what the “I'm newly tagged” and “photos I'm in” alerts mean.");
    if (r.me) {
      clear(card, h("h2", "Who you are"), h("p", `You're ${r.me.name}.`), why,
        h("button", { type: "button", onclick: () => post("/api/alerts/me", { person_id: null }, "Cleared") }, "This isn't me"));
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
      r.can_choose ? null : h("p.muted", "An admin confirms who you are before it counts (trusted browsers with a confirmed email can choose directly)."),
      h("div.sync-row", who, go));
  };
  draw();
  return card;
}
