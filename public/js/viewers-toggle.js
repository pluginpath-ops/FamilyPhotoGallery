// The admin's "Show on view-only links" switch for a story, a biography or a file. Nothing is shown to people with a view-only link
// (share link, public site, view-only approval) until the admin turns this on for that item. Server: stories.js, bios.js, files.js.
import { toast } from "./ui.js";
import { switchRow } from "./lib/rows.js";

/**
 * A switch that saves as soon as it is changed: `save(on)` returns a promise; if it fails the switch goes back and says why.
 * `hint` is one grey line under the label (what turning it on means for this item).
 */
export function viewersToggle({ checked, save, label = "Show on view-only links", hint = null }) {
  const row = switchRow({ name: label, hint: hint || null, checked, onChange: async (on) => {
    try { await save(on); toast(on ? "Now shown on view-only links" : "No longer shown on view-only links"); }
    catch (e) { toast(e.message, { error: true }); return false; }
  } });
  row.classList.add("viewers-toggle");
  return row;
}
