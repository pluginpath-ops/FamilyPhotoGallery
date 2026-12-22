// View-only share links: make one (optionally pointing at a photo), copy it, see and turn off your own.
import { api, state } from "./api.js";
import { h, clear, dialog, toast, confirmDialog, timeAgo } from "./ui.js";

export const shareUrl = (link, photoId) => `${location.origin}/s/${link.token}${photoId ? `#/?photo=${photoId}` : ""}`;

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast("Link copied"); return true; }
  catch { return false; }
}

/** Copy, or on phones open the Share sheet. Falls back to selecting the text for a manual copy. */
async function hand(url, input) {
  if (navigator.share && matchMedia("(pointer: coarse)").matches) {
    try { await navigator.share({ title: state.site.title, url }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  if (!(await copy(url))) { input.select(); toast("Press Ctrl+C / ⌘C to copy"); }
}

/** What turning a link off does, for the question before it. On a site open to everyone it hides nothing, so it says so. */
export const turnOffText = (who = "Anyone who has it") => (state.me.view_mode === "public"
  ? "This site is open to everyone right now, so the photos stay visible to anyone who visits, with or without this link. The link itself stops working. This can't be undone, but you can make a new link."
  : `${who} won't be able to see the photos any more. This can't be undone, but you can make a new link.`);

function linkRow(link, photoId, onChange) {
  const url = shareUrl(link, photoId);
  const off = !!link.revoked_at;
  return h(`li.share-link${off ? ".off" : ""}`,
    h("div",
      h("strong", link.label || "View-only link"),
      h("small.muted", off ? ` · turned off ${timeAgo(link.revoked_at)}${link.revoked_by === "admin" ? " by the admin" : ""}`
        : ` · made ${timeAgo(link.created_at)} · ${link.uses ? `opened ${link.uses}×, last ${timeAgo(link.last_used)}` : "not opened yet"}`)),
    off ? null : h("div.actions",
      h("button", { type: "button", onclick: (e) => hand(url, e.target.closest("li").querySelector("input")) }, "Copy"),
      h("button.danger", { type: "button", onclick: async () => {
        if (!(await confirmDialog("Turn off this link?", turnOffText(), "Turn off", true))) return;
        try { await api(`/api/shares/${link.id}/revoke`, { method: "POST" }); toast(state.me.view_mode === "public" ? "Link turned off. The site is still open to everyone" : "Link turned off"); onChange(); } catch (e) { toast(e.message, { error: true }); }
      } }, "Turn off")),
    off ? null : h("input.share-url", { type: "text", readonly: true, value: url, onfocus: (e) => e.target.select() }));
}

/**
 * The form to make a link and the list of your links: the whole of the Share dialog, and what the Share links page
 * (more-page.js) holds. With photoId, new and copied links open straight to that photo.
 */
export function sharePanel(photoId = null) {
  const label = h("input", { type: "text", maxlength: 80, placeholder: "Who is it for? (optional, e.g. “Aunt Sue”)",
    onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); make.click(); } } }); // the button beside it, not the dialog's Close
  const fresh = h("div.share-new");
  let freshId = null; // the link shown in `fresh`, so turning it off takes it away there too
  const list = h("ul.share-list", h("li.muted", "Loading…"));
  const load = async () => {
    try {
      const links = await api("/api/shares");
      clear(list, links.length ? links.map((l) => linkRow(l, photoId, load)) : h("li.muted", "You haven't made any links yet."));
      if (links.some((l) => l.id === freshId && l.revoked_at)) clear(fresh);
    } catch (e) { clear(list, h("li.error", e.message)); }
  };
  const make = h("button.primary", { type: "button", onclick: async () => {
    make.disabled = true;
    try {
      const link = await api("/api/shares", { method: "POST", body: { label: label.value } });
      const url = shareUrl(link, photoId);
      const input = h("input.share-url", { type: "text", readonly: true, value: url, onfocus: (e) => e.target.select() });
      freshId = link.id;
      clear(fresh, h("p", h("strong", "New link: "), "anyone with it can look at and download the photos, but can't change anything."), input,
        h("button.primary", { type: "button", onclick: () => hand(url, input) }, navigator.share && matchMedia("(pointer: coarse)").matches ? "Share…" : "Copy link"));
      label.value = "";
      await hand(url, input);
      load();
    } catch (e) { toast(e.message, { error: true }); }
    make.disabled = false;
  } }, "Make a link");
  load();
  const viewMode = state.me.view_mode === "public"
    ? h("p.hint", "This site is currently open to everyone, so a link isn't needed right now. Links keep working if the admin makes it private again.")
    : null;
  return h("div.share",
    h("p.muted", `A view-only link lets someone see ${photoId ? "this photo and the rest of the archive" : "the archive"} without the family password. ` +
      "It's tied to you, and you or an admin can turn it off at any time."),
    viewMode,
    h("div.share-make", label, make), fresh,
    h("h3", "Your links"), list);
}

/** The Share dialog, from the circle's menu and a photo's Share button. */
export async function shareDialog(photoId = null) {
  await dialog(photoId ? "Share this photo" : "Share the photos", sharePanel(photoId), [{ label: "Close", value: true }]);
}
