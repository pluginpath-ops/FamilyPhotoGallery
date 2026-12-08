// Request access (sign-in screen): ask to be let in without the password, then wait for the admin's answer.
// The server side is src/access.js. A waiting browser holds a cookie that grants nothing; when it is approved this
// page's next check swaps it for a normal one and calls onApproved.
import { api } from "./api.js";
import { h, clear, siteLogo } from "./ui.js";

const CHECK_MS = 15000;

/** The card shown in place of the sign-in form: a short form (name and note, both optional), then the waiting screen. */
export function requestAccessScreen(app, site, { onApproved, onBack, status = null }) {
  let timer = null;
  const stop = () => { clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  const card = (...kids) => { stop(); clear(app, h("div.login", h("div.login-card", h("div.login-logo", siteLogo(site)), h("h1", site.title), ...kids))); };
  const back = () => h("button.link", { type: "button", onclick: () => { stop(); onBack(); } }, "← Back to sign in");

  const check = async () => {
    clearTimeout(timer);
    try {
      const { status } = await api("/api/access/status");
      if (status === "approved") { stop(); return onApproved(); }
      if (status === "denied") return denied();
      if (status === "none") return form();
    } catch { /* offline: try again later */ }
    timer = setTimeout(check, CHECK_MS);
  };
  const onVisible = () => { if (document.visibilityState === "visible") check(); };

  function waiting() {
    card(h("h2.waiting-title", "Waiting for approval"),
      h("p", `Your request has been sent to ${site.admin}. This page checks now and then and lets you in as soon as it's approved, so you can leave it open or come back later on this same phone or computer.`),
      h("p.muted", "You don't need to do anything else."),
      h("button", { type: "button", onclick: check }, "Check now"), back());
    document.addEventListener("visibilitychange", onVisible);
    timer = setTimeout(check, CHECK_MS);
  }
  function denied() {
    card(h("h2.waiting-title", "Not this time"), h("p", `${site.admin} hasn't given this browser access. If you think that's a mistake, ask them directly.`), back());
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
        const { status } = await api("/api/access/request", { method: "POST", body: { name: name.value, note: note.value } });
        status === "denied" ? denied() : waiting();
      } catch (ex) { err.textContent = ex.message; send.disabled = false; }
    } }, name, note, send, err);
    card(h("h2.waiting-title", "Request access"),
      h("p.muted", `No password? Tell ${site.admin} who you are. They'll decide what you can see and do. No email needed.`), f, back());
    name.focus();
  }

  status === "requested" ? waiting() : status === "denied" ? denied() : form();
  return stop;
}

/** On a 401 at start: a browser that already asked goes straight to its waiting screen. Returns false if it hasn't asked. */
export async function pendingRequest() {
  try { const { status } = await api("/api/access/status"); return status === "requested" || status === "denied" ? status : null; } catch { return null; }
}
