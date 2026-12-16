// The admin's "Show on view-only links" switch for a story, a biography or a file. Nothing is shown to people with a view-only link
// (share link, public site, view-only approval) until the admin turns this on for that item. Server: stories.js, bios.js, files.js.
import { h, toast } from "./ui.js";

/**
 * A labelled checkbox that saves as soon as it is changed: `save(on)` returns a promise; if it fails the box goes back and says why.
 * `hint` is one grey line on its own line under the label (what turning it on means for this item).
 */
export function viewersToggle({ checked, save, label = "Show on view-only links", hint = "" }) {
  const box = h("input", { type: "checkbox", checked: !!checked, onchange: async () => {
    const on = box.checked;
    box.disabled = true;
    try { await save(on); toast(on ? "Now shown on view-only links" : "No longer shown on view-only links"); }
    catch (e) { box.checked = !on; toast(e.message, { error: true }); }
    finally { box.disabled = false; }
  } });
  // The same row as the Alerts switches (.switch-row): the box, then the label with its grey line on the next line under it.
  return h("label.switch-row.viewers-toggle", box, h("span", h("strong", label), hint ? h("small.muted", hint) : null));
}
