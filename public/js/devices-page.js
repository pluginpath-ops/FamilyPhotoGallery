// More → My devices: put your own browsers together (Device sync, see src/sync.js).
// A group counts as ONE person on the leaderboard and in "added since my last edit". It shares nothing else:
// every browser keeps its own permissions and the name it typed.
import { api, state } from "./api.js";
import { h, clear, toast, confirmDialog, timeAgo } from "./ui.js";

export async function renderMyDevices(root) {
  const body = h("div.sync-body", h("p.muted", "Loading…"));
  clear(root, h("div.page", h("h1", "My devices"), body));
  await draw(body);
}

async function draw(body) {
  let data;
  try { data = await api("/api/sync"); } catch (e) { clear(body, h("p.error", e.message)); return; }
  const again = () => draw(body);
  const run = async (fn, done) => {
    try { await fn(); if (done) toast(done); again(); } catch (e) { toast(e.message, { error: true }); }
  };
  const g = data.group;
  const intro = h("p.muted", "Use this if you sign in on more than one phone or computer. Together they count as one person on the leaderboard and in “added since my last edit”. They share nothing else: each browser keeps its own permissions and the name it typed.");
  if (!g) {
    clear(body, intro,
      h("section.card", h("h2", "This browser"),
        h("p", h("strong", state.me.name || "(no name yet)"), h("span.tag", "this browser")),
        h("p.muted", "It isn't together with any other browser yet.")),
      addDeviceCard(body, data, run),
      codeCard(run));
    return;
  }
  const others = g.members.filter((m) => !m.this);
  clear(body, intro,
    g.forced ? h("section.card.sync-forced", h("h2", "Put together by the admin"),
      h("p", `${state.site.admin ? cap(state.site.admin) : "The admin"} has put this browser together with ${others.length ? others.map((m) => m.name || "another browser").join(", ") : "another browser"} for the leaderboard. They keep their own permissions and names.`),
      h("p.muted", "You can leave any time with the button at the bottom.")) : null,
    h("section.card", h("h2", `Together (${g.members.length})`),
      h("ul.sync-members", g.members.map((m) => h("li", h("span.who", h("strong", m.name || "(no name yet)"), m.this ? h("span.tag", "this browser") : null), h("small.muted", m.this ? "using it now" : `last seen ${timeAgo(m.last_seen)}`))))),
    nameCard(g, run),
    addDeviceCard(body, data, run, g),
    h("section.card", h("h2", "Leave"),
      h("p.muted", "This browser goes back to counting under its own name. Nothing is deleted. The other browsers stay together."),
      h("button.danger", { type: "button", onclick: async () => {
        if (!(await confirmDialog("Leave this group?", "This browser will count under its own name again. You can rejoin with a new code from one of the others.", "Leave", true))) return;
        run(() => api("/api/sync/leave", { method: "POST" }), "You left the group");
      } }, "Leave")));
}

const cap = (s) => s[0].toUpperCase() + s.slice(1);

function nameCard(g, run) {
  const input = h("input", { type: "text", maxlength: "40", value: g.name, placeholder: "Most recently used name", "aria-label": "Name on the leaderboard" });
  return h("section.card", h("h2", "Name on the leaderboard"),
    h("p.muted", "One row for all of these browsers. Optional."),
    h("form.sync-row", { onsubmit: (e) => { e.preventDefault(); run(() => api("/api/sync/name", { method: "POST", body: { name: input.value } }), "Saved (the leaderboard updates within a few minutes)"); } },
      input, h("button.primary", "Save")));
}

function addDeviceCard(body, data, run, g) {
  const out = h("div.sync-out");
  const full = g && g.members.length >= data.max;
  const show = async () => {
    try {
      const r = await api("/api/sync/pair/start", { method: "POST" });
      const note = h("p.muted", `Works for ${r.minutes} minutes, and once.`);
      clear(out, h("div.sync-code", { "aria-label": `Code ${r.code}` }, r.code),
        h("p", "On your other device, sign in, then open ", h("strong", "More → My devices → I have a code"), " and type it."), note);
      // When it has run out, say so instead of leaving a dead code on the screen.
      setTimeout(() => { if (out.isConnected) clear(out, h("p.muted", "That code has run out. Make a new one if you still need it.")); }, r.minutes * 60_000);
    } catch (e) { toast(e.message, { error: true }); }
  };
  return h("section.card", h("h2", "Add another device"),
    h("p.muted", g ? `Up to ${data.max} browsers can be together.` : "Make a code here, then type it on your other phone or computer."),
    full ? h("p.error", `This group already has ${data.max} browsers.`) : h("button.primary", { type: "button", onclick: show }, "Make a code"), out);
}

function codeCard(run) {
  const input = h("input", { type: "text", maxlength: "8", autocomplete: "off", autocapitalize: "characters", spellcheck: false, placeholder: "e.g. K7Q-2M9", "aria-label": "Code from your other device", class: "sync-code-input" });
  const err = h("p.error");
  return h("section.card", h("h2", "I have a code"),
    h("p.muted", "On your other device, open My devices and tap Make a code. Type it here within 5 minutes."),
    h("form.sync-row", { onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = "";
      try { await api("/api/sync/pair/join", { method: "POST", body: { code: input.value } }); toast("Together now"); run(async () => {}); }
      catch (ex) { err.textContent = ex.message; input.select(); }
    } }, input, h("button.primary", "Join")), err);
}
