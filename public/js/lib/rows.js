// The shapes every admin setting and tool takes (docs/design.md, "Patterns"): a row with a name, one line of explanation
// (longer text behind "More about this"), and its control on the right (under it on a phone). Two or three choices are a
// segmented control or a switch, not a dropdown. Tool rows put a status, coloured by role, beside their button.
// Used by the Admin pages, and by everything else that has a choice or a switch.
import { h, icon } from "../ui.js";

let ids = 0;
const nextId = (p) => `${p}-${++ids}`;

/** A card of rows, with an optional heading. */
export const rowsCard = (title, ...rows) => h("section.set-card", title ? h("h2", title) : null, rows);

/**
 * One setting or tool: { name, hint, more, control, key }. `more` (text or nodes) folds behind "More about this".
 * `control` is a node or a function given the name's id (so a switch or segmented control can be labelled by it).
 * `key` names the row (data-row), so an address can scroll to it.
 */
export function settingRow({ name, hint, more, control, key }) {
  const nameId = nextId("set"), hintId = nextId("hint");
  const ctl = typeof control === "function" ? control({ nameId, hintId }) : control;
  return h("div.set-row", { "data-row": key },
    h("div.set-text",
      h("strong.set-name", { id: nameId }, name),
      hint ? h("span.set-hint", { id: hintId }, hint) : null,
      more ? h("details.set-more", h("summary", "More about this"), h("div.set-more-body", more)) : null),
    ctl ? h("div.set-ctl", ctl) : null);
}

/**
 * Two or three choices side by side: options [[value, label, shortLabel?]] (the short label is used on phones).
 * `onChange(value)` saves; if it throws or returns false, the old choice comes back. Arrow keys move between choices.
 */
export function segmented({ options, value, onChange, labelledBy, label }) {
  let current = value;
  const group = h("div.seg", { role: "radiogroup", "aria-labelledby": labelledBy, "aria-label": labelledBy ? null : label });
  const buttons = options.map(([v, long, short]) => h("button", {
    type: "button", role: "radio", "data-value": v, "aria-label": short ? long : null,
    onclick: () => pick(v), onkeydown: (e) => move(e, v),
  }, short ? [h("span.seg-long", long), h("span.seg-short", { "aria-hidden": "true" }, short)] : long));
  const show = (v) => buttons.forEach((b) => {
    const on = b.dataset.value === v;
    b.setAttribute("aria-checked", String(on));
    b.tabIndex = on || (!options.some(([x]) => x === v) && b === buttons[0]) ? 0 : -1;
  });
  const pick = async (v) => {
    if (v === current || group.dataset.busy) return;
    const was = current;
    current = v; show(v);
    group.dataset.busy = "1";
    let ok = true;
    try { ok = (await onChange(v)) !== false; } catch { ok = false; }
    delete group.dataset.busy;
    if (!ok) { current = was; show(was); }
  };
  const move = (e, v) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const i = (options.findIndex(([x]) => x === v) + step + options.length) % options.length;
    buttons[i].focus();
    pick(options[i][0]);
  };
  show(current);
  group.append(...buttons);
  group.set = (v) => { current = v; show(v); };
  return group;
}

/**
 * An on/off switch, written out as "Off [switch] On" so it's clear which state it's in: the word for the current state is
 * in full text and bold, the other faded. Tapping either word sets that state; tapping the switch flips it.
 * `onChange(on)` saves; if it throws or returns false, it flips back. Returns the whole group; `.button` is the switch.
 */
export function toggleSwitch({ checked, onChange, labelledBy, describedBy, label }) {
  const sw = h("button.switch", { type: "button", role: "switch", "aria-checked": String(!!checked), "aria-labelledby": labelledBy, "aria-describedby": describedBy, "aria-label": labelledBy ? null : label },
    h("span.switch-knob", { "aria-hidden": "true" }));
  const isOn = () => sw.getAttribute("aria-checked") === "true";
  const set = async (on) => {
    if (sw.disabled || sw.dataset.busy || on === isOn()) return;
    sw.setAttribute("aria-checked", String(on));
    sw.dataset.busy = "1";
    let ok = true;
    try { ok = (await onChange(on)) !== false; } catch { ok = false; }
    delete sw.dataset.busy;
    if (!ok) sw.setAttribute("aria-checked", String(!on));
  };
  sw.addEventListener("click", () => set(!isOn()));
  // The words repeat what the switch already says to a screen reader (its aria-checked), so they're hidden from it.
  const word = (text, on) => h(`span.switch-word.${on ? "is-on" : "is-off"}`, { "aria-hidden": "true", onclick: () => set(on) }, text);
  const group = h("span.switch-group", word("Off", false), sw, word("On", true));
  group.button = sw;
  group.set = (on) => sw.setAttribute("aria-checked", String(!!on)); // shows it, saves nothing
  Object.defineProperty(group, "disabled", { get: () => sw.disabled, set: (v) => { sw.disabled = !!v; } });
  return group;
}

/**
 * Something that is on or off and saves as soon as it is changed, as a row outside the admin cards: a name, a grey line and the switch.
 * (A tick box is for a form with a Save button.) `row.toggle` is the switch, with .set(on) and .disabled.
 */
export function switchRow({ name, hint = null, checked, onChange }) {
  let toggle = null;
  const row = settingRow({ name, hint, control: ({ nameId, hintId }) => (toggle = toggleSwitch({ checked, onChange, labelledBy: nameId, describedBy: hint ? hintId : null })) });
  row.classList.add("switch-row");
  row.toggle = toggle;
  return row;
}

/** A status beside a tool's button, coloured by role: "attention" (waiting for you), "success" (done), "neutral" (nothing to do). */
export function statusChip(text, role = "neutral") {
  return h(`span.status-chip.${role}`, role === "success" ? icon("check") : null, h("span", text));
}

/** A tool: { name, hint, more, status: [text, role], actions: [buttons], key }. */
export function statusRow({ name, hint, more, status, actions = [], key }) {
  const s = status ? (status instanceof Node ? status : statusChip(...status)) : null;
  return settingRow({ name, hint, more, key, control: [s, ...actions].filter(Boolean) });
}
