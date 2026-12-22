// Admin → Site → Alerts & email: the site-wide switch, the mail status in plain words, and "Send a test". No family member is emailed from here.
import { api, state, imgUrl } from "./api.js";
import { h, clear, toast, attempt, timeAgo, icon, dotted } from "./ui.js";
import { rowsCard, settingRow, toggleSwitch, statusRow } from "./lib/rows.js";

// For the preview line "who would hear what": a plain name per kind of line (numbers are people, never names).
const REASON_NAMES = { photos: "new photos", flagged: "flagged for deletion", overdue: "overdue requests", newbrowsers: "new browsers", answers: "answers", tagged_me: "tagged me", tagged_follow: "followed tagged",
  help_mine: "help on my uploads", help_aboutme: "help on photos I'm in", help_all: "help anywhere", copy_mine: "requests on my uploads", copy_aboutme: "requests on photos I'm in", copy_all: "requests anywhere" };
const SAVED_KEY = "alerts-test-address"; // the admin's own address, remembered in this browser only (never sent anywhere but the test)
const remembered = () => { try { return localStorage.getItem(SAVED_KEY) || ""; } catch { return ""; } };
const remember = (v) => { try { localStorage.setItem(SAVED_KEY, v); } catch { /* private mode: fine */ } };

/** Draw the page into `body`; `onEnabled(on)` hears whether alerts are on (the Admin list shows it). */
export async function renderAlertsAdmin(body, onEnabled) {
  const a = await api("/api/admin/alerts");
  onEnabled?.(a.enabled);
  const again = () => renderAlertsAdmin(body, onEnabled).catch((e) => clear(body, h("p.error", e.message)));
  const post = async (payload, done) => {
    try { await api("/api/admin/alerts", { method: "POST", body: payload }); toast(done); return true; } catch (e) { toast(e.message, { error: true }); return false; }
  };

  const enabled = ({ nameId, hintId }) => toggleSwitch({ labelledBy: nameId, describedBy: hintId, checked: a.enabled, onChange: async (on) => {
    if (!(await post({ enabled: on }, "Saved (takes up to a minute everywhere)"))) return false;
    again();
  } });

  const days = h("input", { type: "number", min: "1", max: "30", step: "1", value: String(a.debounce_days), "aria-label": "Days between messages (1 to 30)" });
  days.addEventListener("change", async () => { if (!(await post({ debounce_days: Number(days.value) }, "Saved"))) again(); });

  const dry = ({ nameId, hintId }) => toggleSwitch({ labelledBy: nameId, describedBy: hintId, checked: a.dry_run, onChange: async (on) => {
    if (!(await post({ dry_run: on }, on ? "Dry run on: nothing will be sent" : "Dry run off: messages will be sent"))) return false;
    again();
  } });

  const previewOut = h("div.alert-preview", { role: "status", "aria-live": "polite" });
  const previewBtn = h("button", { type: "button" }, "Preview");
  previewBtn.addEventListener("click", async () => {
    previewBtn.disabled = true;
    clear(previewOut, h("p.muted", "Working it out…"));
    try {
      const r = await api("/api/admin/alerts/preview");
      if (!r.ok) clear(previewOut, h("p.error", r.message));
      else if (!r.enabled) clear(previewOut, h("p.muted", "Alerts are off, so nothing would be sent."));
      else clear(previewOut,
        r.problem === "no_site_url" ? h("p.error", "SITE_URL isn't set, so the hourly run can't build links and sends nothing. Add it to the Wrangler vars.") : null,
        h("p", h("strong", `${r.would_send} digest${r.would_send === 1 ? "" : "s"}`), ` and ${r.quick.would_send} quick alert${r.quick.would_send === 1 ? "" : "s"} would go out now.`),
        Object.keys(r.reasons || {}).length ? h("p.muted", "Who would hear what: " + Object.entries(r.reasons).map(([k, n]) => `${REASON_NAMES[k] || k} ${n}`).join(", ") + ".") : null,
        h("p.muted", `Held back: ${r.held.debounce} waiting out the days between messages, ${r.held.nothing} with nothing new, ${r.held.gave_up} that stopped after four unread messages, ${r.held.capped} over the limits. Nothing was sent or changed.`),
        ...r.samples.map((s) => h("div", h("strong", s.subject), h("pre", s.text))));
    } catch (e) { clear(previewOut, h("p.error", e.message)); }
    previewBtn.disabled = false;
  });
  const lr = a.last_run;

  const input = h("input", { type: "email", inputmode: "email", autocomplete: "email", placeholder: "you@example.com", value: remembered(), "aria-label": "Send the test to this address" });
  const result = h("p.mail-test-result", { role: "status", "aria-live": "polite" });
  const send = h("button", { type: "button" }, "Send");
  let status = statusBox(a.status);
  const run = async () => {
    const to = input.value.trim();
    if (!to) { input.focus(); return; }
    send.disabled = true;
    result.className = "mail-test-result";
    result.textContent = "Sending…";
    try {
      const r = await api("/api/admin/alerts/test", { method: "POST", body: { to } });
      if (r.ok) remember(to);
      result.className = "mail-test-result " + (r.ok ? "ok" : "bad");
      result.textContent = r.message;
      const fresh = await api("/api/admin/alerts");
      const next = statusBox(fresh.status);
      status.replaceWith(next);
      status = next;
    } catch (e) { result.className = "mail-test-result bad"; result.textContent = e.message; }
    send.disabled = false;
  };
  send.addEventListener("click", run);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") run(); });

  const fact = (name, value, missing) => settingRow({ name, hint: value || h("span.muted", missing) });
  clear(body,
    rowsCard("Alerts",
      settingRow({ name: "Email alerts", hint: a.enabled ? "On. Messages go out from the hourly run." : "Off (the default). Nobody can add an address and nothing is sent.",
        more: "Email alerts for family members, always off until each person turns them on. With this on, people can add an email address (Alerts, under their initial), confirm it with a link, and choose what to hear about: new photos, and for admins, other admin news and quick alerts.",
        control: enabled }),
      settingRow({ name: "Days between messages", hint: "After one message a person gets no more until they visit again, or this many days pass. Default 7.", control: days }),
      statusRow({ name: "Addresses", hint: "Only numbers: nobody, not even you, can see an address.", status: [`${a.counts.confirmed} confirmed, ${a.counts.waiting} waiting`, "neutral"] })),
    rowsCard("Before real mail goes out",
      settingRow({ name: "Dry run", hint: "Nothing is emailed to family while this is on; quick alerts wait too.",
        more: "The hourly run itself sends nothing (and moves nothing) until you turn it off.", control: dry }),
      settingRow({ name: "Preview the next run", hint: "What the next hourly run would send right now. Sends nothing.", control: previewBtn }),
      h("div.set-extra", previewOut,
        !a.site_url_set ? h("p.error", "SITE_URL isn't set. The hourly run has no web address to take links from, so it sends nothing until you add SITE_URL to the Wrangler vars (README, “Email alerts: what to do by hand”).") : null,
        h("p.muted", lr ? `Last hourly run ${timeAgo(lr.at.replace(" ", "T") + "Z")}: ${lr.dry ? "dry run, would have sent" : "sent"} ${lr.dry ? lr.would_send : lr.sent} of ${lr.groups} people due, ${lr.held.debounce} waiting, ${lr.held.nothing} nothing new.` : "The hourly run hasn't done anything yet (it needs the cron line from the README)."))),
    rowsCard("Email",
      h("div.set-extra", status),
      fact("Sent through", providerLabel(a.provider)),
      fact("From address", a.from, "not set (MAIL_FROM)"),
      fact("Secret key", a.key_set ? "set (ALERTS_KEY)" : null, "not set (ALERTS_KEY). Needed before addresses can be stored."),
      settingRow({ name: "Send a test", hint: "One clearly labelled message to an address you own. The address is kept only in this browser.",
        more: "Setup steps are in the README, under “Email alerts: what to do by hand”.", control: [input, send] }),
      h("div.set-extra", result)));
}

function statusBox(st) {
  const good = st.code === "ok";
  return h("div.mail-status" + (good ? ".ok" : st.code ? ".bad" : ""), { role: "status" },
    h("strong", good ? "Email is working" : st.code ? "Email needs attention" : "Email not tried yet"),
    h("p", st.message),
    st.at ? h("small.muted", `Last result ${timeAgo(st.at)}`) : null);
}

const providerLabel = (p) => ({ cloudflare: "Cloudflare Email Service", resend: "Resend", fake: "Nothing (local development: messages are kept in memory)", unknown: "an unknown provider (check MAIL_PROVIDER)" }[p] || p);

/** People without a confirmed email who asked to be linked to a person ("this is me"): approve or deny. Nothing here is an address. Shown on Admin → Access requests (People). */
export async function linkRequests(again) {
  const { requests } = await api("/api/admin/alerts/links");
  window.dispatchEvent(new CustomEvent("admin-waiting", { detail: { links: requests.length } })); // the Admin button's count and Alerts & email's follow this list
  if (!requests.length) return null;
  const decide = async (e, r, action) => { if (await attempt(() => api(`/api/admin/alerts/links/${r.id}`, { method: "POST", body: { action } }), { done: action === "approve" ? `Linked to ${r.person}` : "Not linked", button: e.currentTarget })) again(); };
  const n = (count, one) => `${count} ${one}${count === 1 ? "" : "s"}`;
  // What helps to tell whether it is really them; a line with nothing to say is left out.
  const facts = (r) => [
    ["Device", [r.browser, r.browsers > 1 ? `${r.browsers} joined devices` : null]],
    ["Asked from", [r.place ? `near ${r.place}` : null, r.network ? `on ${r.network}` : null]],
    ["Here since", [r.since ? new Date(`${r.since.replace(" ", "T")}Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : null, r.status === "trusted" ? "trusted" : "not trusted yet"]],
    ["Has done", [n(r.edits, "edit"), n(r.uploads, "upload")]]].map(([name, parts]) => [name, parts.filter(Boolean)]).filter(([, parts]) => parts.length);
  return h("section.card.asks-card", h("h2", `Which person are they? (${requests.length})`),
    h("p.muted", "They have no confirmed email, so an admin says who they are. Yes sets “This is me” on all their devices, for alerts about that person and their picture."),
    h("ul.access-list", requests.map((r) => {
      const p = state.people.find((x) => x.id === r.person_id);
      return h("li.access-card.ask-who", { "aria-label": `${r.who || "Someone with no name yet"} says they are ${r.person}` },
        h("a.avatar", { href: `#/?person=${r.person_id}`, title: `See photos of ${r.person}` }, p?.cover ? h("img", { src: imgUrl(p.cover), alt: "" }) : h("span", r.person[0])),
        h("div.ask-main",
          h("p.ask-line", h("b", r.who ? `“${r.who}”` : "Someone with no name yet"), " says they are ", h("strong", r.person)),
          h("small.muted", `Asked ${timeAgo(r.created_at)}${p ? ` · ${r.person} is in ${n(p.n, "photo")}` : ""}`),
          r.taken ? h("p.ask-taken", icon("info"), `${r.taken_by ? `“${r.taken_by}”` : "Someone else"} is already linked to ${r.person}.`) : null),
        h("dl.ask-facts", facts(r).map(([name, parts]) => [h("dt", name), h("dd", dotted(parts))])),
        h("div.access-actions", h("button.primary", { type: "button", onclick: (e) => decide(e, r, "approve") }, `Yes, this is ${r.person}`), h("button", { type: "button", onclick: (e) => decide(e, r, "deny") }, "No")));
    })),
    h("small.muted", "Where they asked from and whose internet they used are only a guide (a phone or a VPN can be far off). Only admins see them, and they are deleted when you answer, or after 30 days."));
}
