// Request access (sign-in screen): ask to be let in without the password, then wait for the admin's answer.
// The server side is src/access.js. A waiting browser holds a cookie that grants nothing; when it is approved this
// page's next check swaps it for a normal one and calls onApproved.
import { api } from "./api.js";
import { h, clear, siteLogo, backLink } from "./ui.js";
import { ASKED_FROM_TOLD } from "./lib/asking.js";

const CHECK_MS = 15000;

/**
 * The card shown in place of the sign-in form: a short form (name and note, both optional), then the waiting screen.
 * `status`: where this browser's request stands already ("requested", "denied", "view": it may look, and can ask to do more).
 * `onStatus(status)` hears each answer. `onBack` goes back to where it came from (`back` says where); `onPassword`, for someone looking at the photos, to the password box.
 */
export function requestAccessScreen(app, site, { onApproved, onBack, back = "Back to sign in", onPassword = null, onStatus = () => {}, status = null }) {
  let timer = null;
  let looking = status === "view"; // let in to look already: asks to do more, and can go on looking whatever the answer
  const stop = () => { clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  const card = (...kids) => { stop(); clear(app, h("div.login", h("div.login-card", h("div.login-logo", siteLogo(site)), h("h1", site.title), ...kids, password(), wayBack()))); };
  const link = (label, go) => h("button.link", { type: "button", onclick: () => { stop(); go(); } }, label);
  const wayBack = () => backLink(() => { stop(); onBack(); }, back);
  const password = () => (onPassword ? link("I have the family password", onPassword) : null);

  const check = async () => {
    clearTimeout(timer);
    try {
      const { status: now } = await api("/api/access/status");
      onStatus(now);
      if (now === "approved") { stop(); return onApproved(); }
      if (now === "denied") return denied();
      if (now === "none" || now === "view") { looking = now === "view"; return form(); }
    } catch { /* offline: try again later */ }
    timer = setTimeout(check, CHECK_MS);
  };
  const onVisible = () => { if (document.visibilityState === "visible") check(); };

  function waiting() {
    card(h("h2.waiting-title", "Waiting for approval"),
      h("p", `Your request has been sent to an admin. ${onPassword ? "You can go on looking at the photos meanwhile; this page lets you do more as soon as it's approved."
        : "This page checks now and then and lets you in as soon as it's approved, so you can leave it open or come back later on this same phone or computer."}`),
      h("p.muted", "You don't need to do anything else."),
      h("button", { type: "button", onclick: check }, "Check now"));
    document.addEventListener("visibilitychange", onVisible);
    timer = setTimeout(check, CHECK_MS);
  }
  function denied() {
    card(h("h2.waiting-title", "Not this time"), h("p", `An admin hasn't given this device ${looking || onPassword ? "more access" : "access"}. If you think that's a mistake, ask someone in the family.`));
  }
  function form() {
    const name = h("input", { type: "text", placeholder: "Your name (optional)", autocomplete: "name", maxlength: 60 });
    const note = h("textarea", { placeholder: "A short note, like how you know the family (optional)", maxlength: 200, rows: 3 });
    const err = h("p.error");
    const send = h("button.primary", "Send request");
    const f = h("form", { class: "request-form", onsubmit: async (e) => {
      e.preventDefault();
      send.disabled = true;
      try {
        const { status: now } = await api("/api/access/request", { method: "POST", body: { name: name.value, note: note.value } });
        onStatus(now);
        if (now === "approved") { stop(); return onApproved(); }
        now === "denied" ? denied() : waiting();
      } catch (ex) { err.textContent = ex.message; send.disabled = false; }
    } }, name, note, h("small.muted", `To check who's asking, admins see this device, ${ASKED_FROM_TOLD}`), send, err);
    card(h("h2.waiting-title", looking ? "You can look at everything" : "Request access"),
      h("p.muted", looking ? "This device can see the photos but not change anything. To add names, dates and places too, ask an admin."
        : "No password? Tell us who you are. An admin decides what you can see and do. No email needed."), site.request_access ? f : null);
    if (site.request_access) name.focus();
  }

  status === "requested" ? waiting() : status === "denied" ? denied() : form();
  return stop;
}

/** Where this browser's own request stands: "requested", "denied", "view", "approved" or null (it hasn't asked, or can't tell). */
export async function pendingRequest() {
  try { const { status } = await api("/api/access/status"); return status === "none" ? null : status; } catch { return null; }
}
