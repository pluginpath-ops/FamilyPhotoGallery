// The one save pill for a details pane (the side panel on wide screens, the sheet on phones). It sits in the pane's
// header (lightbox.js places the dock: a band under the buttons, or two lines in the phone sheet's header), in space that
// is always reserved, so it never moves or covers the fields. Action-colour tint while it counts down, success tint
// once saved, danger tint on error (see app.css). Every state uses the same slot and size:
//   counting  "Saving 2 changes in 7 · Undo · Save now", with a ring draining over the countdown
//   saving    "Saving…"
//   saved     "✓ Saved · Undo" for about 10 s, then gone
//   offer     after a one-tap action that saved at once: "Named Clover · Undo", "Face dismissed · Undo"…
//   error     "Not saved · Retry", in the danger colour
//   undone    "Undone", for a moment
// What it shows and what Undo does come from saving.js (pillState, undo). Screen readers hear each state once
// ("Saving in 10 seconds", "Named Clover. Undo available"), not every second.
import { h, clear, icon } from "./ui.js";
import { pillState, undo, flush, onStatus, DELAY } from "./saving.js";

const NS = "http://www.w3.org/2000/svg";
const R = 6, LEN = 2 * Math.PI * R; // the ring: a 16 px circle

function ringSvg() {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", "sp-ring");
  svg.setAttribute("aria-hidden", "true");
  const circle = (cls) => {
    const c = document.createElementNS(NS, "circle");
    for (const [k, v] of Object.entries({ cx: 8, cy: 8, r: R, class: cls })) c.setAttribute(k, v);
    svg.append(c);
    return c;
  };
  circle("sp-track");
  const bar = circle("sp-bar");
  bar.style.strokeDasharray = `${LEN}`;
  return { svg, bar };
}

/**
 * Make the pill. `onUndone(id, server)`: Undo worked for photo `id`; `server` says whether the server changed (the
 * photo should be loaded again) or only waiting changes were dropped (draw the pane again from what's saved).
 * Returns { el, show(id) }: put `el` last in the scrolling pane; show(id) follows that photo (null: none).
 */
export function savePill({ onUndone }) {
  let id = null, shownSig = "", lastFrac = 1;
  const ring = ringSvg();
  const ic = h("span.sp-ic");
  const text = h("span.sp-text");
  const undoBtn = h("button.sp-undo", { type: "button", onclick: async () => {
    const pid = id;
    const r = await undo(pid);
    if (r) onUndone(pid, r.server);
  } }, "Undo");
  const nowBtn = h("button.sp-now", { type: "button", onclick: () => { if (id !== null) flush(id); } });
  const pill = h("div.save-pill", { hidden: true }, h("span.sp-main", ic, text), h("span.sp-acts", undoBtn, nowBtn));
  // Read out once per state (the visible pill isn't a live region: its countdown changes every second).
  const live = h("span.sr-only", { role: "status", "aria-live": "polite" });
  const el = h("div.save-dock", { hidden: true }, pill, live);

  const say = (msg) => { live.textContent = msg; };
  const setIcon = (node) => { if (ic.firstChild !== node) clear(ic, node); };

  function drain(s) {
    // How much of the countdown is left once this second is over: the ring eases there over the second (CSS).
    const frac = Math.max(0, (s.paused ? s.left : s.left - 1) / (DELAY / 1000));
    ring.bar.style.transition = frac > lastFrac ? "none" : ""; // started again: jump back to full
    ring.bar.style.strokeDashoffset = `${LEN * (1 - frac)}`;
    lastFrac = frac;
  }

  function paint() {
    const s = id === null ? null : pillState(id);
    const st = s?.state || "idle";
    pill.hidden = !s;
    pill.className = `save-pill ${st}`;
    const sig = `${id}:${st}:${s?.label || ""}`;
    const fresh = sig !== shownSig;
    shownSig = sig;
    undoBtn.hidden = nowBtn.hidden = true;
    nowBtn.removeAttribute("title");
    if (st === "counting") {
      if (fresh) { setIcon(ring.svg); lastFrac = 1; say(`Saving in ${s.left} seconds`); }
      drain(s);
      text.textContent = `Saving ${s.n} change${s.n === 1 ? "" : "s"} in ${s.left}`;
      undoBtn.hidden = nowBtn.hidden = false;
      if (fresh) nowBtn.textContent = "Save now";
    } else if (st === "saving" || st === "undoing") {
      if (fresh) setIcon(h("span.spinner"));
      text.textContent = st === "saving" ? "Saving…" : "Undoing…";
    } else if (st === "saved") {
      if (fresh) { setIcon(icon("check")); say(s.undo ? "Saved. Undo available" : "Saved"); }
      text.textContent = "Saved";
      undoBtn.hidden = !s.undo;
    } else if (st === "offer") {
      if (fresh) { setIcon(s.icon ? icon(s.icon) : h("span")); say(`${s.label}. Undo available`); }
      text.textContent = s.label;
      undoBtn.hidden = false;
    } else if (st === "error") {
      if (fresh) { setIcon(icon("close")); say("Not saved"); }
      text.textContent = "Not saved";
      nowBtn.hidden = false;
      if (fresh) nowBtn.textContent = "Retry";
      if (s.message) nowBtn.title = s.message;
    } else if (st === "undone") {
      if (fresh) { setIcon(icon("check")); say("Undone"); }
      text.textContent = "Undone";
    }
    text.title = text.textContent; // shown in full on hover if it's cut short
  }

  onStatus((pid) => { if (pid === id) paint(); });
  return { el, show(pid) { el.hidden = pid === null; if (pid !== id) { id = pid; paint(); } } };
}
