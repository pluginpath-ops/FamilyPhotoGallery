// Sharing photos from a phone's Share Sheet into the Upload page (see src/share.js for how it fits together):
//   - takes photos shared into the installed app on Android (kept in this browser by public/sw.js), and photos sent by
//     the iPhone Shortcut (a "claim" kept on the server for a while), into the normal upload;
//   - the "Share from your phone" card: install steps for Android, the Shortcut and Share codes for iPhone.
// Shared photos join the current batch, so the album choice, details, duplicate checks and the 50-at-a-time limit on a
// phone work as for photos chosen on the page.
import { api, state } from "./api.js";
import { h, clear, toast, attempt, dialog, confirmDialog } from "./ui.js";
import { countShared, takeShared, clearShared, shortName } from "./lib/sharing.js";
import { plural, fmtDate } from "./lib/words.js";

const ua = navigator.userAgent;
export const isAndroid = /Android/i.test(ua);
// iPadOS presents itself as a Mac; a Mac with a touch screen is an iPad.
export const isIos = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
const installed = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

// Chrome offers its own install prompt when the site is installable; keep it for the Install button.
let installPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; window.dispatchEvent(new CustomEvent("install-ready")); });
window.addEventListener("appinstalled", () => { installPrompt = null; window.dispatchEvent(new CustomEvent("install-ready")); });

// What's on screen now (the Upload page is drawn afresh each time it's opened), for the events below to update.
const redraw = { inbox: null, install: null, codes: null };
window.addEventListener("upload-idle", () => redraw.inbox?.());
window.addEventListener("install-ready", () => redraw.install?.());

const params = () => new URLSearchParams(location.hash.split("?")[1] || "");
/** Take share parameters out of the address, so reloading the page doesn't take the same photos twice. */
function forgetParams(...names) {
  const p = params();
  names.forEach((n) => p.delete(n));
  const qs = p.toString();
  history.replaceState(history.state, "", `#/upload${qs ? `?${qs}` : ""}`);
}

/**
 * Put waiting shared photos into the upload. `enqueue(files)` is the Upload page's; `room()` how many more a phone should
 * take right now (PHONE_MAX minus those already waiting). `noteEl` shows what happened and what's left.
 */
export async function pickUpShared({ enqueue, room, noteEl }) {
  const p = params();
  const notes = [];
  const error = p.get("share_error");
  if (error) { notes.push(h("p.error", error)); forgetParams("share_error"); }
  if (p.get("shared")) forgetParams("shared");
  const claim = p.get("claim");
  if (claim) {
    forgetParams("claim");
    notes.push(await takeClaim(claim, enqueue));
  }
  if ("indexedDB" in window) {
    const takeInbox = async () => {
      const files = await takeShared(Math.max(room(), 0)).catch(() => []);
      if (files.length) { await enqueue(files); toast("Added the photos you shared"); }
      show();
    };
    const show = async () => {
      const left = await countShared().catch(() => 0);
      clear(inboxEl, left ? [
        h("p", `${plural(left, "more shared photo is", "more shared photos are")} waiting. `, room() > 0
          ? h("button", { type: "button", onclick: takeInbox }, `Add ${Math.min(left, room())} now`)
          : "Add them once the ones on their way are done."),
        h("button.link", { type: "button", onclick: async () => {
          if (await confirmDialog("Don't upload them?", "The shared copies are removed from this device. The photos stay on your phone.", "Remove", true)) { await clearShared().catch(() => {}); show(); }
        } }, "Don't upload them"),
      ] : []);
      inboxEl.hidden = !left;
    };
    const inboxEl = h("div.share-inbox", { hidden: true });
    notes.push(inboxEl);
    if (await countShared().catch(() => 0)) await takeInbox();
    redraw.inbox = show;
  }
  clear(noteEl, notes.filter(Boolean));
  noteEl.hidden = false; // shown only while something in it is (see .share-note in app.css)
}

/** Fetch the photos the Shortcut sent (claim `id`) into the upload, then remove them from the server. */
async function takeClaim(id, enqueue) {
  const note = h("p.muted", "Getting the photos you shared…");
  (async () => {
    try {
      const { files } = await api(`/api/share/claims/${id}`);
      const got = [];
      for (const f of files) { // one at a time: a phone's memory, and they are all coming from the same place
        note.textContent = `Getting the photos you shared (${got.length + 1} of ${files.length})…`;
        const res = await api(`/api/share/claims/${id}/${f.n}`, { raw: true });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Couldn't get a shared photo");
        got.push(new File([await res.blob()], f.name, { type: res.headers.get("content-type") || "" }));
      }
      // Once they're in the page, the server's copies go (the originals are still on the phone).
      await api(`/api/share/claims/${id}/done`, { method: "POST", quiet: true }).catch(() => {});
      note.remove();
      await enqueue(got);
      toast("Added the photos you shared");
    } catch (e) {
      clear(note, h("span.error", e.message, " "), h("button.link", { type: "button", onclick: () => note.replaceWith(takeClaim(id, enqueue)) }, "Try again"));
    }
  })();
  return note;
}

// ---------- "Share from your phone" ----------
const HIDE_KEY = "share-card-hidden";
const hidden = () => { try { return localStorage.getItem(HIDE_KEY) === "1"; } catch { return false; } };
const setHidden = (v) => { try { localStorage.setItem(HIDE_KEY, v ? "1" : "0"); } catch {} };

/**
 * A screenshot for a step, from public/help/: loaded only when it's about to scroll into view (and never while the card is
 * closed), so uploading doesn't pull them. Not `hidden` until loaded: a hidden lazy image is never loaded. Until it loads
 * it takes no space; a missing one is removed.
 */
const shot = (name, alt) => h("img.help-shot", { loading: "lazy", decoding: "async", alt: "", "data-alt": alt, src: `/help/${name}`, // loading before src
  onload: (e) => { e.target.alt = e.target.dataset.alt; }, onerror: (e) => e.target.remove() });
const step = (text, picture) => h("li", h("div", text), picture);

function androidSteps() {
  const title = state.site.title, appName = state.site.short_name || shortName(title); // as Android shows it
  const box = h("div");
  const draw = () => clear(box, h("ol.share-steps",
    installed() ? null : step(h("span", installPrompt
      ? h("span", "Install this site as an app: ", h("button.primary", { type: "button", onclick: async () => { installPrompt.prompt(); await installPrompt.userChoice.catch(() => {}); installPrompt = null; draw(); } }, "Install"))
      : h("span", "Install this site as an app: in Chrome, tap the ", h("strong", "⋮"), " menu, then ", h("strong", "Add to Home screen"), " (or ", h("strong", "Install app"), "), then ", h("strong", "Install"), ". Open it once from your home screen.")),
    shot("android-1-install.png", "Chrome's Install app box, with Install")),
    step(h("span", "In Google Photos or Gallery, select photos, tap ", h("strong", "Share"), ", then ", h("strong", appName), ". The first time it may be under ", h("strong", "More"), "."), shot("android-2-share.png", `The Share Sheet with ${appName} in it`)),
    step(h("span", "This page opens with the photos listed. Choose an album if you like, and keep it open until they're done."), shot("android-3-upload.png", "The Upload page with shared photos"))),
    h("p.muted.small", "Works in Chrome. The photos are prepared on your phone like any other upload."));
  draw();
  redraw.install = draw;
  return box;
}

function iosSteps() {
  const title = state.site.title;
  const codeEl = h("div.share-code-box");
  const available = h("p.muted.small");
  api("/api/share/shortcut", { method: "HEAD", raw: true }).then((r) => {
    if (r.status === 404) clear(available, `The Shortcut for this site hasn't been made yet. Ask an admin.`);
  }).catch(() => {});
  return h("div",
    h("ol.share-steps",
      step(h("span", "This uses Apple's free ", h("strong", "Shortcuts"), " app. If it isn't on your phone (it can be deleted), ", h("a", { href: "https://apps.apple.com/app/shortcuts/id915249334", target: "_blank", rel: "noopener noreferrer" }, "get it from the App Store"), " first.")),
      step(h("span", "Make a Share code for this phone, and copy it: ", h("button", { type: "button", onclick: () => makeCode(codeEl) }, "Make a Share code")), codeEl),
      step(h("span", h("a.button", { href: "/api/share/shortcut", download: "" }, "Download the Shortcut"), ", then open it from the ", h("strong", "Files"), " app (Downloads). Tap ", h("strong", "Set Up Shortcut"), ", paste the Share code, and tap ", h("strong", "Add Shortcut"), ". If it then shows the Shortcut's steps, tap ", h("strong", "‹"), " to leave them."), [shot("ios-2-setup.png", "Set Up Shortcut"), shot("ios-2-add.png", "Pasting the Share code, then Add Shortcut")]),
      step(h("span", "In Photos, select photos, tap ", h("strong", "Share"), ", then ", h("strong", state.site.shortcut_name || `Share to ${title}`), " (scroll down: it's near the bottom). The first time, tap ", h("strong", "Always Allow"), ". It sends them here one by one, then opens this page with them."), [shot("ios-3-scroll.png", "Scroll down the Share Sheet"), shot("ios-3-share.png", "The Share Sheet with the Shortcut"), shot("ios-4-allow.png", "Always Allow")])),
    available,
    h("p.muted.small", "The photos wait on the site for up to a day, until this page takes them into the upload. Up to 50 photos at a time."),
    codesList());
}

async function makeCode(box) {
  const labelInput = h("input#share-code-label", { type: "text", placeholder: "Mum's iPhone", maxLength: 60 });
  const r = await dialog("Make a Share code", h("div", h("p", "Name it after the phone, so you know which one to turn off later."), labelInput),
    [{ label: "Cancel", value: false }, { label: "Make code", value: true, primary: true }],
    { focus: labelInput });
  if (!r) return;
  try {
    const { code } = await api("/api/share/codes", { method: "POST", body: { label: labelInput.value.trim() } });
    const input = h("input.share-code", { type: "text", value: code, readOnly: true, onclick: (e) => e.target.select() });
    clear(box, input, h("button", { type: "button", onclick: async () => {
      try { await navigator.clipboard.writeText(code); toast("Copied"); } catch { input.select(); toast("Select it and copy"); }
    } }, "Copy"), h("p.muted.small", "This is shown only once. Anyone with it can send photos to this site's Upload page, so keep it on your phone."));
    redraw.codes?.();
  } catch (e) { toast(e.message, { error: true }); }
}

function codesList() {
  const el = h("div.share-codes");
  const load = async () => {
    try {
      const { codes } = await api("/api/share/codes");
      clear(el, codes.length ? [h("strong", "Share codes made on this device"), h("ul", codes.map((c) => h("li",
        `${c.label || "Share code"}, made ${fmtDate(c.created_at)}${c.last_used ? `, last used ${fmtDate(c.last_used)}` : ", not used yet"} `,
        h("button.link", { type: "button", onclick: async ({ currentTarget: button }) => {
          if (!(await confirmDialog("Turn off this Share code?", "The Shortcut using it will stop working until it's given a new code.", "Turn off", true))) return;
          if (await attempt(() => api(`/api/share/codes/${c.id}/revoke`, { method: "POST" }), { button })) load();
        } }, "Turn off"))))] : []);
    } catch { clear(el); }
  };
  load();
  redraw.codes = load;
  return el;
}

/** The "Share from your phone" card: open on Android and iPhone (unless hidden), folded away on a computer. */
export function shareCard() {
  const phone = isAndroid || isIos;
  const body = h("div.share-card-body",
    isAndroid || !phone ? h("div", !phone ? h("h3", "Android") : null, androidSteps()) : null,
    isIos || !phone ? h("div", !phone ? h("h3", "iPhone and iPad") : null, iosSteps()) : null);
  const det = h("details.card.share-card", { open: phone && !hidden(), ontoggle: () => phone && setHidden(!det.open) },
    h("summary", h("strong", "Share from your phone's photos"), h("small.muted", " — send photos here straight from Photos or Gallery")),
    body);
  return det;
}
