// Admin → Alerts: the site-wide switch, the mail status in plain words, and "Send a test". No family member is emailed from here.
import { api } from "./api.js";
import { h, clear, toast, timeAgo } from "./ui.js";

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

  clear(body,
    h("section.card", h("h2", "Alerts"),
      h("p.muted", "Email and phone alerts for family members are being built in steps. This page is for setting up email and checking that it works. With the switch on, family members can add an email address (Alerts, under their initial) and confirm it with a link. Nothing else is sent to them yet."),
      h("label.field", h("span.lbl", "Alerts"), toggle),
      h("p.muted", a.enabled ? "On. Family members can add and confirm an address. They can't choose any alerts yet." : "Off (the default). Nobody can add an address."),
      h("p.muted", `Addresses: ${a.counts.confirmed} confirmed, ${a.counts.waiting} waiting for their link. (Only numbers: nobody, not even you, can see an address.)`)),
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
