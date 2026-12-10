// Alerts (your menu → Alerts): add an email address, confirm it with the link we send, delete it. For now that is all:
// choosing what to hear about arrives in a later step, and nothing is sent besides the confirmation link. Everything is off
// until you do something here, and the address is optional. Also the two pages the confirmation message links to
// (#/alerts/confirm and #/alerts/never), which work without signing in.
import { api, state } from "./api.js";
import { h, clear, toast, confirmDialog, dialog, timeAgo } from "./ui.js";

const junkNote = (sender) => h("div.junk-note", { role: "note" },
  h("strong", "Check your junk folder."),
  h("p", "The message comes from ", sender ? h("strong", sender) : "this site",
    ". Some mail systems, school and work ones especially, put a new sender in Junk or Spam. If you don't see it within a few minutes, look there, open it, choose ",
    h("strong", "Not junk"), " (or ", h("strong", "Mark as safe"), "), and add the sender to your contacts so later messages arrive in your inbox."));

export async function renderAlerts(root) {
  const body = h("div.alerts-body", h("p.muted", "Loading…"));
  clear(root, h("div.page", h("h1", "Alerts"), body));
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
    h("section.card", h("h2", "What you'll hear about"),
      h("p.muted", "Nothing yet. Choosing what to be told about (new photos, tags, answers to your questions) comes in a later update. Until then the only message that is ever sent is the one with the link to confirm your address.")),
    h("section.card", h("h2", "More than one device?"),
      h("p.muted", "Your email can also bring a new phone or computer together with your others: add the same address there and use the link. Or use a code from "), h("a", { href: "#/devices" }, "My devices"), "."));
}

function emailCard(a, run, again) {
  const e = a.email;
  if (!a.available) return h("section.card", h("h2", "Email"), h("p.muted", `${a.why || "Email isn't available on this site."} Ask ${state.site.admin || "the admin"} if you'd like it.`));
  if (e.state === "confirmed" && !e.pending) {
    return h("section.card", h("h2", "Email"),
      h("p.confirmed", h("span.tick", { "aria-hidden": "true" }, "✓"), " ", h("strong", "Confirmed"), ` ${e.hint || "your address"}`),
      h("p.muted", "It's confirmed, but nothing is sent to it yet. To use a different address, delete this one and add the new one."),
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
