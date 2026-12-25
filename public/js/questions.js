// Questions in a photo's info panel: a small "? Ask" link by When, Who, Where, Caption and Tags asks the family for help
// with that detail (with a note, if you like). Asked details are highlighted, with who asked and why. Filling one in answers it,
// and the asker sees "Answered by …" the next time they look, with "Ask again" if the answer isn't right.
import { api, state } from "./api.js";
import { h, toast, dialog, timeAgo, icon, tickRow } from "./ui.js";
import { Q_FIELDS, Q_LABELS } from "./lib/questions.js";
import { flush, offerUndo } from "./saving.js";
import { word } from "./lib/words.js";

const WHAT = { date: "when it was taken", people: "who's in it", place: "where it was taken", caption: "what's happening", tags: "tags for it" };
const shownAnswers = new Set(); // answers shown on this page visit: they stay until the page is reloaded
const canRemoveAny = () => !!(state.me.is_admin || state.me.can_upload);

/** The questions on `photo` about `field`: { open: [...], answered: [...] (yours, to tell you about) }. */
function questionsAbout(photo, field) {
  const qs = (photo.questions || []).filter((q) => q.field === field);
  return { open: qs.filter((q) => q.state === "open"), answered: qs.filter((q) => q.state === "answered" && (q.unseen || shownAnswers.has(q.id))) };
}

/**
 * Make a detail askable: adds the ? button to the field's label row, highlights the field when it's been asked about,
 * and shows the questions (and your answered ones) under its label. `field` is the element made for that detail.
 */
export function askable(el, photo, key, onChange) {
  const { open, answered } = questionsAbout(photo, key);
  const mine = open.find((q) => q.mine);
  const row = el.querySelector(".lbl-row");
  const tip = mine ? `You asked about ${Q_LABELS[key].toLowerCase()}: change or take back` : open.length ? `Asked about. Add your own question` : `Ask the family for help with ${WHAT[key]}`;
  // Quiet until someone asks: then the field takes the attention tint and this says who ("Mary asked").
  const btn = h(`button.ask-btn${open.length ? ".on" : ""}`, { type: "button", tabindex: -1, "data-tip": tip, "aria-label": tip,
    onclick: async (e) => { e.preventDefault(); e.stopPropagation(); if (await askDialog(photo, [key])) onChange(); } }, icon("help"), open.length ? askers(open) : "Ask");
  row.querySelector(".lbl").after(btn);
  el.dataset.q = key;
  if (open.length) el.classList.add("asked");
  const notes = [
    // Who asked is in the label row; here the when, their note, and Take back.
    ...open.map((q) => h("div.q-note",
      q.note ? h("q", q.note) : null,
      h("span.muted", open.length > 1 ? `${who(q)} asked ${timeAgo(q.created_at)}` : `Asked ${timeAgo(q.created_at)}`),
      q.mine || canRemoveAny() ? h("button.link", { type: "button", onclick: () => withdraw(q, onChange) }, q.mine ? "Take back" : "Remove") : null)),
    ...answered.map((q) => h("div.q-note.answered",
      h("span", h("strong.q-ico.ok", icon("check")), `Your question was answered by ${q.answered_by || "someone"}`, h("small.muted", ` · ${timeAgo(q.answered_at)}`)),
      q.note ? h("q", q.note) : null,
      open.some((o) => o.mine) ? null : h("button.link", { type: "button", onclick: async () => { if (await askDialog(photo, [key], q.note)) onChange(); } }, "Not right? Ask again"))),
  ];
  if (notes.length) row.after(...notes);
  return el;
}

const who = (q) => (q.mine ? "You" : q.author_name || "Someone");
/** "Mary asked", "You asked", "Mary and 2 others asked". */
function askers(open) {
  const first = open.find((q) => q.mine) || open[0];
  return `${who(first)}${open.length > 1 ? ` and ${open.length - 1} ${word(open.length - 1, "other")}` : ""} asked`;
}

/** Tell the server you've seen the answers to your questions on this photo (once per photo per visit). */
export function noteAnswersSeen(photo) {
  const fresh = (photo.questions || []).filter((q) => q.state === "answered" && q.unseen && !shownAnswers.has(q.id));
  if (!fresh.length) return;
  fresh.forEach((q) => shownAnswers.add(q.id));
  api(`/api/photos/${photo.id}/questions/seen`, { method: "POST" })
    .then((r) => { state.me.answered = r.answered; window.dispatchEvent(new Event("news-changed")); }).catch(() => {});
}

async function withdraw(q, onChange) {
  try { await api(`/api/questions/${q.id}/withdraw`, { method: "POST" }); onChange(); } catch (e) { toast(e.message, { error: true }); }
}

/** "Ask about this photo" dialog, with `fields` ticked. Returns true if anything was asked. */
export async function askDialog(photo, fields = [], note = "") {
  const mineOpen = (photo.questions || []).filter((q) => q.state === "open" && q.mine);
  const myNote = mineOpen.find((q) => fields.includes(q.field))?.note;
  const boxes = Q_FIELDS.map((f) => {
    const asked = mineOpen.some((q) => q.field === f);
    return tickRow(h("input", { type: "checkbox", value: f, checked: fields.includes(f) }),
      [h("strong", Q_LABELS[f]), h("small.muted", ` ${WHAT[f]}${asked ? " (you've asked)" : ""}`)], ".touch.q-pick");
  });
  const text = h("textarea", { rows: 3, maxlength: 1000, value: myNote ?? note ?? "", placeholder: "What would help? (\"Is this the lake house?\", \"Who's on the left?\")" });
  const r = await dialog("Ask for help", h("div.q-dialog",
    h("p.muted", "Ask the family about this photo. It goes to the top of Needs info, and you'll be told when someone answers."),
    h("div.q-picks", boxes), h("label.field", h("span.lbl", "Note (optional)"), text)),
  [{ label: "Cancel", value: false }, { label: "Ask", value: true, primary: true }],
  { check: () => (boxes.some((b) => b.querySelector("input").checked) ? null : ["Tick what you'd like to ask about", boxes[0].querySelector("input")]) });
  if (!r) return false;
  const picked = boxes.map((b) => b.querySelector("input")).filter((i) => i.checked).map((i) => i.value);
  try {
    // Details still counting down go first: saved after the question, a guess typed in before asking would answer it.
    await flush(photo.id);
    const r = await api(`/api/photos/${photo.id}/questions`, { method: "POST", body: { fields: picked, note: text.value } });
    // The save pill says so, with Undo: it takes back the questions this just asked (a changed note stays as it is now).
    const fresh = (r.questions || []).filter((q) => q.mine && q.state === "open" && picked.includes(q.field) && !mineOpen.some((m) => m.id === q.id));
    if (fresh.length) offerUndo(photo.id, { label: "Asked for help", icon: "help", run: () => Promise.all(fresh.map((q) => api(`/api/questions/${q.id}/withdraw`, { method: "POST" }))) });
    else toast("Asked. You'll be told when it's answered.");
    return true;
  } catch (e) { toast(e.message, { error: true }); return false; }
}

/** The first asked detail's field in an info panel: bring it into view and flash it. */
export function showAsked(panel, key) {
  const el = (key && panel.querySelector(`[data-q="${key}"]`)) || panel.querySelector(".field.asked") || panel.querySelector(".q-note.answered")?.closest(".field");
  if (!el) return false;
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  el.classList.remove("flash");
  requestAnimationFrame(() => el.classList.add("flash"));
  return true;
}
