// Alerts (your menu → Alerts): add an email address, confirm it with the link we send, delete it, choose what to hear about
// and send yourself a test. Everything is off until you do something here, and the address is optional. Also the pages the
// messages link to (#/alerts/confirm, #/alerts/never and #/alerts/unsub), which work without signing in.
import { api, state } from "./api.js";
import { h, clear, toast, confirmDialog, dialog, timeAgo } from "./ui.js";

const junkNote = (sender) => h("div.junk-note", { role: "note" },
  h("strong", "Check your junk folder."),
  h("p", "The message comes from ", sender ? h("strong", sender) : "this site",
    ". Some mail systems, school and work ones especially, put a new sender in Junk or Spam. If you don't see it within a few minutes, look there, open it, choose ",
    h("strong", "Not junk"), " (or ", h("strong", "Mark as safe"), "), and add the sender to your contacts so later messages arrive in your inbox."));

/** Draws into `body` (the More page's Alerts tab). */
export async function drawAlerts(body) {
  const redraw = () => draw(body);
  window.addEventListener("focus", redraw, { once: true }); // back from the mailbox: show the new state
  await draw(body);
}

async function draw(body) {
  if (!body.isConnected) return;
  let a;
  try { a = await api("/api/alerts"); } catch (e) { clear(body, h("p.error", e.message)); return; }
  const again = () => draw(body);
  const run = async (fn, done) => { try { await fn(); if (done) toast(done); again(); } catch (e) { toast(e.message, { error: true }); } };
  clear(body,
    h("section.card.not-newsletter", h("h2", "This isn't a newsletter."),
      h("p", "Everything is off until you turn it on, and an email address is optional. Your address is kept encrypted and used only to send messages you chose and to check it's you when you add another device. Nobody can see it: not other family, and not the admin. You can delete it any time.")),
    emailCard(a, run, again),
    whatCard(a, run),
    h("section.card", h("h2", "More than one device?"),
      h("p.muted", "Your email can also bring a new phone or computer together with your others: add the same address there and use the link. Or use a code from "), h("a", { href: "#/devices" }, "My devices"), "."));
}

// What to hear about. Every switch starts off, and none can be turned on until an address is confirmed.
const SWITCHES = [
  ["a_photos", "New photos", "One message when new photos have been added since you last visited."],
  ["a_admin", "Other admin news", "Photos flagged for deletion, access requests waiting more than 7 days, and new browsers (when new browsers are trusted automatically). Admins only.", true],
  ["a_urgent", "Quick alerts", "At once: a browser given admin rights, a burst of wrong passwords, a new browser waiting for you (when the site approves new browsers by hand), and the first access request. Admins only.", true],
];
function whatCard(a, run) {
  const p = a.prefs || {};
  const confirmed = a.email.state === "confirmed";
  if (!a.available) return h("section.card", h("h2", "What you'll hear about"), h("p.muted", "Not available on this site right now."));
  if (!confirmed) return h("section.card", h("h2", "What you'll hear about"), h("p.muted", "Add and confirm your email first. Nothing is sent until you choose something here."));
  const save = (body) => run(() => api("/api/alerts/prefs", { method: "POST", body }));
  const rows = SWITCHES.filter(([, , , adminOnly]) => !adminOnly || p.is_admin).map(([key, title, line]) =>
    h("label.switch-row", h("input", { type: "checkbox", checked: !!p[key], disabled: !p.email_on, onchange: (e) => save({ [key]: e.target.checked }) }), h("span", h("strong", title), h("small.muted", line))));
  const any = ["a_photos", "a_admin", "a_urgent"].some((k) => p[k]);
  return h("section.card", h("h2", "What you'll hear about"),
    h("label.switch-row", h("input", { type: "checkbox", checked: !!p.email_on, onchange: (e) => save({ email_on: e.target.checked }) }), h("span", h("strong", "Email"), h("small.muted", "The master switch. Off means nothing is emailed, and your choices below are kept."))),
    ...rows,
    p.email_on && !any ? h("p.muted", "Nothing selected yet: you won't get anything until you choose.") : null,
    h("p.muted", `After a message you get no more until you visit again, or ${p.debounce_days || 7} days pass.`),
    h("button", { type: "button", disabled: !p.email_on, onclick: async () => {
      try { await api("/api/alerts/test", { method: "POST" }); toast("Test sent. Check your inbox, and your junk folder."); } catch (e) { toast(e.message, { error: true }); }
    } }, "Send me a test"));
}

function emailCard(a, run, again) {
  const e = a.email;
  if (!a.available) return h("section.card", h("h2", "Email"), h("p.muted", `${a.why || "Email isn't available on this site."} Ask ${state.site.admin || "the admin"} if you'd like it.`));
  if (e.state === "confirmed" && !e.pending) {
    return h("section.card", h("h2", "Email"),
      h("p.confirmed", h("span.tick", { "aria-hidden": "true" }, "✓"), " ", h("strong", "Confirmed"), ` ${e.hint || "your address"}`),
      h("p.muted", "To use a different address, delete this one and add the new one."),
      h("button.danger", { type: "button", onclick: async () => {
        if (!(await confirmDialog("Delete your email?", "Your address is removed from the site. It is shared by your other devices too. You can add it again later.", "Delete", true))) return;
        run(() => api("/api/alerts/email/delete", { method: "POST" }), "Your email was deleted");
      } }, "Delete my email"));
  }
  if (e.state === "waiting" || e.pending) {
    const p = e.pending;
    return h("section.card", h("h2", "Email"),
      h("p.waiting", h("strong", "Not confirmed yet."), ` We sent a link to ${p?.hint || "your address"}. Open it and tap the button to confirm. Until then nothing counts and nothing else is sent.`),
      h("p.muted", `The link works once and for ${a.hours} hours.`),
      junkNote(a.sender),
      h("div.sync-row",
        h("button", { type: "button", onclick: () => run(() => api("/api/alerts/email/cancel", { method: "POST" }), "Cancelled") }, "Cancel and use a different address")));
  }
  return addForm(a, run);
}

function addForm(a, run) {
  const input = h("input", { type: "email", inputmode: "email", autocomplete: "email", maxlength: "254", placeholder: "you@example.com", required: true, "aria-label": "Your email address" });
  const err = h("p.error", { role: "alert" });
  return h("section.card", h("h2", "Add your email (optional)"),
    h("p.muted", "We'll send one message with a link. Your address counts only after you open the link and tap Confirm."),
    junkNote(a.sender),
    h("form.sync-row", { onsubmit: async (ev) => {
      ev.preventDefault();
      err.textContent = "";
      const btn = ev.target.querySelector("button");
      btn.disabled = true;
      try {
        await api("/api/alerts/email", { method: "POST", body: { address: input.value } });
        run(async () => {}, "Link sent. Check your inbox, and your junk folder.");
      } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
    } }, input, h("button.primary", "Send me the link")), err);
}

// ---------- the pages the message links to (#/alerts/confirm?t=…, #/alerts/never?t=…) ----------
/** Works signed in or not: the one-use link is the credential. The button does it, never the page load, so a mail scanner changes nothing. */
export function renderEmailLink(root, kind, params, { signedIn = false } = {}) {
  const t = params.get("t") || "";
  const out = h("div.emaillink-out");
  const home = h("p", h("a", { href: signedIn ? "#/alerts" : "#/" }, signedIn ? "Go to Alerts" : "Open the site"));
  const wrap = (...kids) => clear(root, h("div.page.emaillink", h("h1", state.site?.title || "Family Photos"), ...kids));
  const fail = (msg) => wrap(h("section.card", h("h2", "That didn't work"), h("p.error", msg), home));
  if (kind === "unsub") {
    const go = async (what) => {
      try {
        const r = await api("/api/alerts/public/unsub", { method: "POST", body: { t } });
        wrap(h("section.card", h("h2", "Done"), h("p", r.purpose === "remove" ? "Your email address and alert settings were deleted from the site." : r.purpose === "all" ? "We've stopped emailing you. Your address is still kept, and you can turn email back on from the Alerts page." : `Turned off: ${r.what}. You'll still get anything else you chose.`), home));
      } catch (e) { fail(e.message); }
    };
    wrap(h("section.card", h("h2", "Checking the link…"), out));
    api("/api/alerts/public/unsub", { method: "POST", body: { t, peek: true } }).then((r) => {
      const [title, line, button] = r.purpose === "remove"
        ? ["Remove your details?", "This deletes your email address and your alert settings from the site. Nothing else changes, and you can add an address again later.", "Delete my email and alert settings"]
        : r.purpose === "all"
          ? ["Unsubscribe from all email?", "We'll stop emailing you. Your address stays on the site (it helps you join another device), and you can turn email back on from the Alerts page.", "Unsubscribe from all email"]
          : [`Turn off “${r.what}”?`, "You won't get this kind of message any more. Anything else you chose stays on.", "Turn this off"];
      wrap(h("section.card", h("h2", title), h("p", line), h("button.primary", { type: "button", onclick: () => go() }, button), h("p", h("a", { href: signedIn ? "#/alerts" : "#/" }, "No, leave things as they are")), out));
    }, (e) => fail(e.message));
    return;
  }
  if (kind === "never") {
    const go = async () => {
      try { await api("/api/alerts/public/never", { method: "POST", body: { t } }); wrap(h("section.card", h("h2", "Done"), h("p", "We won't email that address. If it was ever confirmed here, it's been removed."), home)); }
      catch (e) { fail(e.message); }
    };
    wrap(h("section.card", h("h2", "Never email this address?"),
      h("p", "Use this if you didn't ask for email from this site. Nothing was sent to you except the one confirmation message, and nothing more will be."),
      h("button.primary", { type: "button", onclick: go }, "Never email this address"), out));
    return;
  }
  const ago = (r) => (r.asked_at ? ` ${timeAgo(r.asked_at)}` : "");
  const confirm = async (join = false) => {
    try {
      const r = await api("/api/alerts/public/confirm", { method: "POST", body: { t, join } });
      if (r.state === "join") return askJoin(r);
      wrap(h("section.card", h("h2", "Confirmed"),
        h("p.confirmed", h("span.tick", { "aria-hidden": "true" }, "✓"), " ", h("strong", "Confirmed"), r.hint ? ` ${r.hint}` : ""),
        r.joined ? h("p", "The browser that asked now shares those alerts and that name. You can close this page.") : h("p", "That's all. Nothing is sent to this address yet; choosing what to hear about comes later, and it's always your choice."), home));
    } catch (e) { fail(e.message); }
  };
  const notMe = h("p.muted", "Not you? Don't confirm: nothing will be sent to this address. You can also use “Never email this address” at the bottom of the message.");
  const askJoin = (r) => wrap(h("section.card", h("h2", "This address is already in use"),
    h("p", `It already belongs to alerts on a ${r.device}${r.last_seen ? ` (last seen ${timeAgo(r.last_seen)})` : ""}. A ${r.asker} asked${ago(r)} to join them. If that was you, join: that browser will use their name and alert settings, and its own settings are replaced.`),
    h("div.sync-row", h("button.primary", { type: "button", onclick: () => confirm(true) }, "Join them"), h("a.button", { href: signedIn ? "#/alerts" : "#/" }, "No, leave things as they are")), notMe));
  const showAsk = (r) => wrap(h("section.card", h("h2", "Confirm your email"),
    h("p", `A ${r.asker} asked${ago(r)} to add this address. Was that you? Tap the button to confirm that this address is yours. Nothing is confirmed until you do.`),
    h("button.primary", { type: "button", onclick: () => confirm() }, "Yes, confirm my email address"), notMe, out));
  wrap(h("section.card", h("h2", "Confirm your email"), h("p.muted", "Checking the link…"), out));
  api("/api/alerts/public/confirm", { method: "POST", body: { t, peek: true } }).then((r) => (r.state === "join" ? askJoin(r) : showAsk(r)), (e) => fail(e.message));
}

/** After someone types a name that a person with a verified email already uses (shown, never blocking). */
export async function nameTakenNotice(name) {
  const go = await dialog("That name is already used", h("p", `Someone with a verified email already uses “${name}”. If that's you, join them: open Alerts and add the same email address. If it isn't, pick another name, or what you do here will count as theirs.`),
    [{ label: "Keep this name", value: false }, { label: "Go to Alerts", value: true, primary: true }]);
  if (go) location.hash = "#/alerts";
}
