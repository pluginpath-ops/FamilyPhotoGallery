// More → My devices: put your own browsers together (Device sync, see src/sync.js).
// A group counts as ONE person, with ONE name, on the leaderboard and in "added since my last edit". It shares nothing
// else: every browser keeps its own permissions.
import { api, state } from "./api.js";
import { h, clear, toast, confirmDialog, dialog, timeAgo, $ } from "./ui.js";
import { nameTakenNotice } from "./alerts-page.js";

/** Choose one of the names in play (the first is pre-selected) or type a new one. Resolves to the name, or null if cancelled. */
export async function pickName(title, options, preselect, note, okLabel) {
  const group = `name-${Math.random().toString(36).slice(2)}`;
  let useText = !options.includes(preselect), value = preselect;
  const text = h("input", { type: "text", maxlength: "60", placeholder: "Type a new name", "aria-label": "Type a new name" });
  const radios = options.map((n) => h("label.sync-opt", h("input", { type: "radio", name: group, value: n, checked: n === preselect, onchange: () => { useText = false; value = n; } }), h("span", n)));
  const other = h("input", { type: "radio", name: group, checked: useText, onchange: () => { useText = true; text.focus(); } });
  text.addEventListener("input", () => { useText = true; other.checked = true; });
  const ok = await dialog(title, h("div", h("p.muted", note), radios, h("label.sync-opt", other, text)),
    [{ label: "Cancel", value: false }, { label: okLabel, value: true, primary: true }], { onOpen: () => { if (useText) text.focus(); } });
  if (!ok) return null;
  return (useText ? text.value : value).trim() || null;
}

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
  const intro = h("p.muted", "Use this if you sign in on more than one phone or computer. Together they count as one person on the leaderboard and in “added since my last edit”. They use one name, and share nothing else: each browser keeps its own permissions.");
  if (!g) {
    clear(body, intro,
      h("section.card", h("h2", "This browser"),
        h("p", h("strong", state.me.name || "(no name yet)"), h("span.tag", "this browser")),
        h("p.muted", "It isn't together with any other browser yet.")),
      addDeviceCard(body, data, run),
      codeCard(run));
    return;
  }
  clear(body, intro,
    g.forced ? h("section.card.sync-forced", h("h2", "Put together by the admin"),
      h("p", `${state.site.admin ? cap(state.site.admin) : "The admin"} has put this browser together with ${g.members.length - 1} other${g.members.length === 2 ? "" : "s"}. They all use the name “${g.name}” and count as one person on the leaderboard. Each keeps its own permissions.`),
      h("p.muted", "You can leave any time with the button at the bottom.")) : null,
    nameCard(g),
    h("section.card", h("h2", `Together (${g.members.length})`),
      h("ul.sync-members", g.members.map((m) => h("li", h("span.who", h("strong", m.device || "A browser"), m.this ? h("span.tag", "this browser") : null), h("small.muted", m.this ? "using it now" : `last seen ${timeAgo(m.last_seen)}`))))),
    addDeviceCard(body, data, run, g),
    h("section.card", h("h2", "Leave"),
      h("p.muted", `This browser stays called “${g.name}” until you change it, and no longer counts with the others. Nothing is deleted.`),
      h("button.danger", { type: "button", onclick: async () => {
        if (!(await confirmDialog("Leave this group?", "This browser will count as its own person again. You can rejoin with a new code from one of the others.", "Leave", true))) return;
        run(() => api("/api/sync/leave", { method: "POST" }), "You left the group");
      } }, "Leave")));
}

const cap = (s) => s[0].toUpperCase() + s.slice(1);

function nameCard(g) {
  const input = h("input", { type: "text", maxlength: "60", value: g.name, required: true, "aria-label": "Your name" });
  return h("section.card", h("h2", "Your name"),
    h("p.muted", "Every browser in the group uses this one name. Changing it changes it on all of them, for what is done from now on; what was done before keeps the name it had."),
    h("form.sync-row", { onsubmit: async (e) => {
      e.preventDefault();
      const name = input.value.trim();
      if (!name || name === g.name) return;
      try {
        const saved = await api("/api/me", { method: "POST", body: { name } });
        state.me.name = name;
        const btn = $(".me"); if (btn) btn.textContent = name[0].toUpperCase();
        toast("Renamed on all of them");
        if (saved?.taken) nameTakenNotice(name);
      } catch (ex) { toast(ex.message, { error: true }); }
    } }, input, h("button.primary", "Save")));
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
      try {
        // First ask what the group is called (the code isn't used up). If this browser has a different name, choose one.
        const { name: groupName, mine } = await api("/api/sync/pair/join", { method: "POST", body: { code: input.value, check: true } });
        const same = !mine || mine.trim().toLowerCase() === groupName.trim().toLowerCase();
        let name = groupName;
        if (same) {
          if (!(await confirmDialog("Join this group?", `This browser will be called “${groupName}”.`, "Join"))) return;
        } else {
          const picked = await pickName("Which name should they all use?", [groupName, mine], groupName,
            "Everyone in the group will be called this. What was done before keeps the name it was made under.", "Join");
          if (!picked) return;
          name = picked;
        }
        await api("/api/sync/pair/join", { method: "POST", body: { code: input.value, name } });
        state.me.name = name;
        const btn = $(".me"); if (btn) btn.textContent = name[0].toUpperCase();
        toast("Together now");
        run(async () => {});
      } catch (ex) { err.textContent = ex.message; input.select(); }
    } }, input, h("button.primary", "Join")), err);
}
