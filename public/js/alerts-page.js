// Alerts (your menu → Alerts): add an email address, confirm it with the link we send, delete it, choose what to hear about
// and send yourself a test. Everything is off until you do something here, and the address is optional. Also the pages the
// messages link to (#/alerts/confirm, #/alerts/never and #/alerts/unsub), which work without signing in.
import { api, state, loadPeople, loadCollections } from "./api.js";
import { h, clear, toast, confirmDialog, dialog, timeAgo, icon } from "./ui.js";
import { createSerial, createGuard, createSaveQueue } from "./lib/savequeue.js";

// Everything this page sends goes one request at a time, in order; the page redraws from the newest answer only; and the switches
// remember what was last chosen, so a redraw that started before a save finished never shows an older value.
const serial = createSerial();
const drawGuard = createGuard();
const prefQueue = createSaveQueue({ send: (body) => serial.run(() => api("/api/alerts/prefs", { method: "POST", body })) });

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
  const ticket = drawGuard.next();
  let a;
  try { a = await api("/api/alerts"); await Promise.all([loadPeople(), loadCollections()]); } catch (e) { if (drawGuard.isCurrent(ticket)) clear(body, h("p.error", e.message)); return; }
  if (!drawGuard.isCurrent(ticket) || !body.isConnected) return; // a newer draw is on its way: this answer may be older than a change
  if (a.prefs) Object.assign(a.prefs, prefQueue.intent()); // switches chosen a moment ago, whose save may not show in this answer yet
  const again = () => draw(body);
  const run = (fn, done) => serial.run(async () => { try { await fn(); if (done) toast(done); again(); } catch (e) { toast(e.message, { error: true }); } });
  clear(body,
    h("section.card.not-newsletter", h("h2", "This isn't a newsletter."),
      h("p", "Everything is off until you turn it on, and an email address is optional. Your address is kept encrypted and used only to send messages you chose and to check it's you when you add another device. Nobody can see it: not other family, and not the admin. You can delete it any time.")),
    emailCard(a, run, again),
    whatCard(a, run),
    aboutCard(a, run),
    h("section.card", h("h2", "More than one device?"),
      h("p.muted", "Your email can also bring a new phone or computer together with your others: add the same address there and use the link. Or use a code from "), h("a", { href: "#/devices" }, "My devices"), "."));
}

// What to hear about. Every switch starts off, and none can be turned on until an address is confirmed.
// [key, title, one plain line, group]: group "admin" = admins only; "me" = needs "this is me".
const SWITCHES = [
  ["a_photos", "New photos", "One message when new photos have been added since you last visited."],
  ["a_me_tagged", "I'm newly tagged in a photo", "When someone tags you in a photo (not a guess or a suggestion: only a tag that has been added or accepted).", "me"],
  ["a_tags", "Someone I follow is tagged", "When someone you follow (below) is tagged in a photo. Nothing is sent for a person who was already tagged before you followed them."],
  ["a_answers", "Answers to my questions and requests", "When a question you asked has been answered, or a request you made is done."],
  ["a_mine", "Questions and requests on photos I uploaded", "When someone asks for help with a detail of a photo you put on the site, or asks for a better copy."],
  ["a_about_me", "Questions and requests on photos I'm in", "The same, for photos you're tagged in.", "me"],
  ["a_all_asks", "Every new question and request", "Any question or request on any photo. It can be a lot in a busy family."],
  ["a_admin", "Other admin news", "Photos flagged for deletion, access requests waiting more than 7 days, and new browsers (when new browsers are trusted automatically). Admins only.", "admin"],
  ["a_urgent", "Quick alerts", "At once: a browser given admin rights, a burst of wrong passwords, a new browser waiting for you (when the site approves new browsers by hand), and the first access request. Admins only.", "admin"],
];
function whatCard(a, run) {
  const p = a.prefs || {};
  const confirmed = a.email.state === "confirmed";
  if (!a.available) return h("section.card", h("h2", "What you'll hear about"), h("p.muted", "Not available on this site right now."));
  if (!confirmed) return h("section.card", h("h2", "What you'll hear about"), h("p.muted", "Add and confirm your email first. Nothing is sent until you choose something here."));
  const note = h("p.muted.save-note", { role: "status" });
  const inputs = [];
  const sw = (key, title, line, g) => {
    const input = h("input", { type: "checkbox", checked: !!p[key], onchange: () => { p[key] = input.checked; prefQueue.set(key, input.checked, !input.checked); show(); } });
    inputs.push({ key, g, input });
    return h("label.switch-row", input, h("span", h("strong", title), h("small.muted", line), g === "me" && !p.me ? h("small.muted", "Choose who you are below first.") : null));
  };
  const master = sw("email_on", "Email", "The master switch. Off means nothing is emailed, and your choices below are kept.");
  const rows = SWITCHES.filter(([, , , g]) => g !== "admin" || p.is_admin).map(([key, title, line, g]) => sw(key, title, line, g));
  const none = h("p.muted", "Nothing selected yet: you won't get anything until you choose.");
  const test = h("button", { type: "button", onclick: async () => {
    try { await api("/api/alerts/test", { method: "POST" }); toast("Test sent. Check your inbox, and your junk folder."); } catch (e) { toast(e.message, { error: true }); }
  } }, "Send me a test");
  // Only the switches change on screen: no redraw, so nothing else on the page moves or is re-read while you click.
  function show() {
    for (const { key, g, input } of inputs) {
      input.checked = !!p[key];
      if (key !== "email_on") input.disabled = !p.email_on || (g === "me" && !p.me);
    }
    none.hidden = !(p.email_on && !SWITCHES.some(([k]) => p[k]));
    test.disabled = !p.email_on;
  }
  let quiet;
  prefQueue.subscribe((ev) => {
    clearTimeout(quiet);
    if (ev.type === "saving") note.textContent = "Saving…";
    else if (ev.type === "saved") { note.textContent = "Saved"; quiet = setTimeout(() => { note.textContent = ""; }, 2500); }
    else {
      Object.assign(p, ev.reverted); show();
      note.textContent = "";
      toast(ev.error?.message || "That didn't save.", { error: true });
    }
  });
  show();
  return h("section.card", h("h2", "What you'll hear about"), master, ...rows, note, none,
    h("p.muted", `After a message you get no more until you visit again, or ${p.debounce_days || 7} days pass.`), test);
}

const sortedPeople = () => [...state.people].sort((x, y) => x.name.localeCompare(y.name));
const pick = (label, options) => h("select", { "aria-label": label }, h("option", { value: "" }, label), options);
const personOptions = () => sortedPeople().map((x) => h("option", { value: x.id }, x.name));

/** Without a confirmed email nobody can pick who they are themselves: they ask an admin to link them to a person. */
function linkCard(p, post) {
  if (p.me) return h("section.card", h("h2", "About you"), h("p", `You're linked to ${p.me.name}.`), h("button", { type: "button", onclick: () => post("/api/alerts/me", { person_id: null }, "Link removed") }, "Remove the link"));
  if (p.me_request) {
    return h("section.card", h("h2", "About you"),
      h("p.waiting", `Waiting for an admin to link you to ${p.me_request.name}.`),
      h("button", { type: "button", onclick: () => post("/api/alerts/me/request/cancel", {}, "Request cancelled") }, "Cancel the request"));
  }
  const who = pick("Choose who you are…", personOptions());
  const go = h("button", { type: "button", onclick: () => who.value && post("/api/alerts/me/request", { person_id: Number(who.value) }, "Asked. An admin will answer.") }, "Ask an admin to link me to this person");
  return h("section.card", h("h2", "About you"),
    h("p.muted", "With a confirmed email you can choose who you are yourself. Without one, ask an admin to link you to a person in the family list. Until they approve it, nothing about “me” is set."),
    h("div.sync-row", who, go));
}

/** "This is me" (one person; needs a confirmed address) and who to follow. */
function aboutCard(a, run) {
  const p = a.prefs || {};
  if (!a.available) return null;
  const post = (path, body, done) => run(() => api(path, { method: "POST", body }), done);
  if (a.email.state !== "confirmed") return linkCard(p, post); // no confirmed email: ask an admin instead
  const me = pick("Choose who you are…", personOptions());
  if (p.me) me.value = String(p.me.id);
  me.addEventListener("change", () => post("/api/alerts/me", { person_id: me.value ? Number(me.value) : null }, "Saved"));

  const chips = (p.follows || []).map((f) => h("li.chip", h("span", f.label), " ",
    h("button.link", { type: "button", "aria-label": `Stop following ${f.label}`, onclick: () => post("/api/alerts/follows", { remove: f.id }) }, icon("close"))));
  const max = p.max_follows || 20;
  const full = (p.follows || []).length >= max;
  // Three ways to follow, one shape: a label, the choice, and an Add button. Nothing is added until Add is pressed.
  const adder = (title, hint, controls, add, ready, shown = controls) => {
    const btn = h("button.primary", { type: "button", disabled: true }, "Add");
    const sync = () => { btn.disabled = full || !ready(); };
    controls.forEach((c) => { c.disabled = full; c.addEventListener("change", sync); });
    btn.addEventListener("click", () => { btn.disabled = true; post("/api/alerts/follows", { add: add() }); });
    sync();
    return h("div.follow-add", h("h4.lbl", title), hint ? h("p.muted", hint) : null, h("div.follow-row", ...shown, btn));
  };
  const person = pick("Choose a person…", personOptions());
  const groups = state.collections.groups || [];
  const group = pick("Choose a saved group…", groups.map((g) => h("option", { value: g.id }, g.name)));
  const base = pick("Choose a person…", personOptions());
  base.setAttribute("aria-label", "Person to base the lineage on");
  const kind = h("select", { "aria-label": "Branches to follow" }, [["descendants", "Descendants"], ["tree", "Whole family"], ["siblings", "Brothers and sisters"], ["ancestors", "Ancestors"]].map(([v, t]) => h("option", { value: v }, t)));
  return h("section.card.follow-card", h("h2", "About you and who you follow"),
    h("label.field", h("span.lbl", "This is me"), me),
    h("p.muted", "Needed for “I'm newly tagged” and “photos I'm in”. Only you see this choice."),
    h("h3", "Who you follow"),
    chips.length ? h("ul.chips", chips) : h("p.muted", "No one yet. “Someone I follow is tagged” stays quiet until you add someone."),
    full ? h("p.follow-full", { role: "status" }, `You're following ${max} already, which is the most. Stop following someone above to add another.`) : null,
    adder("Add a person", null, [person], () => ({ kind: "person", id: Number(person.value) }), () => !!person.value),
    adder("Add a saved group", groups.length ? null : "There are no saved groups yet. People → Select can save one.", [group], () => ({ kind: "group", id: Number(group.value) }), () => !!group.value),
    adder("Add a lineage", "Pick a person, then which of their relatives to follow. For example “Jill” and “Descendants” follows Jill and her descendants.", [base, kind],
      () => ({ kind: "rule", rule: { branches: [{ k: kind.value, of: Number(base.value) }] } }), () => !!base.value,
      [h("label.follow-field", h("span.lbl", "Person to base on"), base), h("label.follow-field", h("span.lbl", "Branches to follow"), kind)]),
    h("p.muted", `A lineage follows those people now and later: children added to the family tree afterwards are included. You can follow up to ${max}.`));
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
