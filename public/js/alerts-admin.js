// Admin → Site settings → Alerts: the site-wide switch, the mail status in plain words, and "Send a test". No family member is emailed from here.
import { api } from "./api.js";
import { h, clear, toast, timeAgo } from "./ui.js";

// For the preview line "who would hear what": a plain name per kind of line (numbers are people, never names).
const REASON_NAMES = { photos: "new photos", flagged: "flagged for deletion", overdue: "overdue requests", newbrowsers: "new browsers", answers: "answers", tagged_me: "tagged me", tagged_follow: "followed tagged",
  help_mine: "help on my uploads", help_aboutme: "help on photos I'm in", help_all: "help anywhere", copy_mine: "requests on my uploads", copy_aboutme: "requests on photos I'm in", copy_all: "requests anywhere" };
const SAVED_KEY = "alerts-test-address"; // the admin's own address, remembered in this browser only (never sent anywhere but the test)
const remembered = () => { try { return localStorage.getItem(SAVED_KEY) || ""; } catch { return ""; } };
const remember = (v) => { try { localStorage.setItem(SAVED_KEY, v); } catch { /* private mode: fine */ } };

export async function renderAlertsAdmin(body) {
  const a = await api("/api/admin/alerts");
  const again = () => renderAlertsAdmin(body);

  const toggle = h("select", { "aria-label": "Alerts on or off" }, [["off", "Off"], ["on", "On"]].map(([v, label]) => h("option", { value: v, selected: (a.enabled ? "on" : "off") === v }, label)));
  toggle.addEventListener("change", async () => {
    try { await api("/api/admin/alerts", { method: "POST", body: { enabled: toggle.value === "on" } }); toast("Saved (takes up to a minute everywhere)"); again(); } catch (e) { toast(e.message, { error: true }); }
  });

  let status = statusBox(a.status);

  const input = h("input", { type: "email", inputmode: "email", autocomplete: "email", placeholder: "you@example.com", value: remembered(), "aria-label": "Send the test to this address" });
  const result = h("p.mail-test-result", { role: "status", "aria-live": "polite" });
  const send = h("button.primary", { type: "button" }, "Send a test");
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

  const days = h("input", { type: "number", min: "1", max: "30", step: "1", value: String(a.debounce_days), "aria-label": "Days between messages" });
  days.addEventListener("change", async () => {
    try { await api("/api/admin/alerts", { method: "POST", body: { debounce_days: Number(days.value) } }); toast("Saved"); } catch (e) { toast(e.message, { error: true }); again(); }
  });
  const dry = h("input", { type: "checkbox", checked: a.dry_run, "aria-label": "Dry run" });
  dry.addEventListener("change", async () => {
    try { await api("/api/admin/alerts", { method: "POST", body: { dry_run: dry.checked } }); toast(dry.checked ? "Dry run on: nothing will be sent" : "Dry run off: messages will be sent"); again(); } catch (e) { toast(e.message, { error: true }); }
  });
  const previewOut = h("div.alert-preview", { role: "status", "aria-live": "polite" });
  const previewBtn = h("button", { type: "button" }, "Preview the next run");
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

  const links = await linkRequests(again);
  clear(body,
    links,
    h("section.card", h("h2", "Alerts"),
      h("p.muted", "Email alerts for family members, always off until each person turns them on. With the switch on, people can add an email address (Alerts, under their initial), confirm it with a link, and choose what to hear about: new photos, and for admins, other admin news and quick alerts."),
      h("label.field", h("span.lbl", "Alerts"), toggle),
      h("p.muted", a.enabled ? "On. Messages go out from the hourly run (see below)." : "Off (the default). Nobody can add an address and nothing is sent."),
      h("label.field", h("span.lbl", "Days between messages (1 to 30)"), days),
      h("p.muted", "After one message a person gets no more until they visit the site again, or this many days pass. Default 7."),
      h("p.muted", `Addresses: ${a.counts.confirmed} confirmed, ${a.counts.waiting} waiting for their link. (Only numbers: nobody, not even you, can see an address.)`)),
    h("section.card", h("h2", "Dry run and preview"),
      h("p.muted", "Use these before real mail goes out. Preview shows what the next hourly run would send, right now, and sends nothing. Dry run makes the hourly run itself send nothing (and move nothing) until you turn it off; quick alerts wait too."),
      h("label.switch-row", dry, h("span", h("strong", "Dry run"), h("small.muted", "Nothing is emailed to family while this is on."))),
      previewBtn, previewOut,
      !a.site_url_set ? h("p.error", "SITE_URL isn't set. The hourly run has no web address to take links from, so it sends nothing until you add SITE_URL to the Wrangler vars (README, “Email alerts: what to do by hand”).") : null,
      lr ? h("p.muted", `Last hourly run ${timeAgo(lr.at.replace(" ", "T") + "Z")}: ${lr.dry ? "dry run, would have sent" : "sent"} ${lr.dry ? lr.would_send : lr.sent} of ${lr.groups} people due, ${lr.held.debounce} waiting, ${lr.held.nothing} nothing new.`) : h("p.muted", "The hourly run hasn't done anything yet (it needs the cron line from the README).")),
    h("section.card", h("h2", "Email"),
      status,
      h("dl.mail-facts",
        h("dt", "Sent through"), h("dd", providerLabel(a.provider)),
        h("dt", "From address"), h("dd", a.from || h("span.muted", "not set (MAIL_FROM)")),
        h("dt", "Secret key"), h("dd", a.key_set ? "set (ALERTS_KEY)" : h("span.muted", "not set (ALERTS_KEY). Needed before addresses can be stored."))),
      h("p.muted", "Setup steps are in the README, under “Email alerts: what to do by hand”.")),
    h("section.card", h("h2", "Send a test"),
      h("p.muted", "Sends one clearly labelled test message to an address you own. The address is used once: it isn't saved on the site, only in this browser so you needn't retype it."),
      h("label.field", h("span.lbl", "Address"), input), send, result));
}

function statusBox(st) {
  const good = st.code === "ok";
  return h("div.mail-status" + (good ? ".ok" : st.code ? ".bad" : ""), { role: "status" },
    h("strong", good ? "Email is working" : st.code ? "Email needs attention" : "Email not tried yet"),
    h("p", st.message),
    st.at ? h("small.muted", `Last result ${timeAgo(st.at)}`) : null);
}

const providerLabel = (p) => ({ cloudflare: "Cloudflare Email Service", resend: "Resend", fake: "Nothing (local development: messages are kept in memory)", unknown: "an unknown provider (check MAIL_PROVIDER)" }[p] || p);

/** People without a confirmed email who asked to be linked to a person ("this is me"): approve or deny. Nothing here is an address. */
async function linkRequests(again) {
  const { requests } = await api("/api/admin/alerts/links");
  window.dispatchEvent(new CustomEvent("admin-waiting", { detail: { links: requests.length } })); // the red badge and the Alerts tab follow this list
  if (!requests.length) return null;
  const decide = async (r, action) => { try { await api(`/api/admin/alerts/links/${r.id}`, { method: "POST", body: { action } }); toast(action === "approve" ? "Linked" : "Denied"); again(); } catch (e) { toast(e.message, { error: true }); } };
  return h("section.card", h("h2", `Waiting to be linked to a person (${requests.length})`),
    h("p.muted", "These people have no confirmed email, so they can't choose who they are themselves. Approving sets “This is me” for all their browsers, which lets them be told when that person is tagged or asked about."),
    h("ul.access-list", requests.map((r) => h("li.access-card",
      h("div.access-head", h("strong", r.who || "A browser"), h("small.muted", ` asks to be ${r.person}`), h("small.muted", ` · ${timeAgo(r.created_at.replace(" ", "T") + "Z")}`)),
      r.taken ? h("p.muted", "Someone else is already linked to this person.") : null,
      h("div.access-actions", h("button.primary", { type: "button", onclick: () => decide(r, "approve") }, "Link them"), h("button", { type: "button", onclick: () => decide(r, "deny") }, "Deny"))))));
}
