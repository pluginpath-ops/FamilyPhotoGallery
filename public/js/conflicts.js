// The questions asked before editing many photos would replace what some of them already say (lib/conflicts.js).
import { imgUrl, ApiError } from "./api.js";
import { h, dialog, tickRow } from "./ui.js";
import { REPLACES, conflictKey, countConflicts } from "./lib/conflicts.js";
import { plural } from "./lib/words.js";

const photos = (n) => plural(n, "photo");
// The keyboard starts on the dialog itself, not on a button, so an Enter pressed twice (or held) answers nothing.
const atRest = (d) => { d.tabIndex = -1; d.focus(); };

/**
 * `conflicts` from findConflicts(), `total`: how many photos are being edited, `note`: a line about what goes on every photo anyway.
 * Resolves to the Set of conflictKey()s to leave as they are, "each" (go on to oneByOne()), or null: cancel, change nothing at all.
 */
export async function askConflicts(conflicts, { total, note = null }) {
  const { fields, photos: n } = countConflicts(conflicts);
  const how = await dialog("Replace what’s already there?", h("div.bulk",
    h("p", `${n} of these ${photos(total)} already ${n === 1 ? "says" : "say"} something different:`),
    h("ul.conflict-list", fields.map(([f, k]) => h("li", h("strong", REPLACES[f]), `: ${photos(k)}`))),
    note ? h("p.muted", note) : null),
  [{ label: "Only fill blanks", value: "blank", primary: true, row: 0, center: true }, { label: "Replace all", value: "all", danger: true, row: 0 },
    { label: "Compare each conflict", value: "each", row: 1, center: true }, { label: "Cancel all", value: false, row: 2, center: true }],
  { enter: false, onOpen: atRest });
  if (how === "all") return new Set();
  if (how === "blank") return new Set(conflicts.map(conflictKey));
  return how === "each" ? "each" : null;
}

// A save that fails keeps its question on the screen: what went wrong, or null when it went through.
const failed = async (save) => {
  try { await save(); return null; } catch (e) { return e instanceof ApiError ? e.message : "Can\u2019t reach the site."; }
};
const errorLine = () => h("p.error", { role: "alert", hidden: true });
const say = (line, text) => { line.textContent = `${text} It may not have been saved. What was saved before this stays.`; line.hidden = false; };

/**
 * Each conflict in turn, saving each answer as it is given, so leaving part-way (Stop, Escape, closing the page) keeps what
 * was answered. `first()`: saves what doesn't conflict, before the first question. `replace(conflicts)`: saves those new
 * values. Both throw when they don't go through, and may be run again: the server skips what it already has.
 * Resolves to the conflicts not answered (empty when all were).
 */
export async function oneByOne(conflicts, { first, replace }) {
  const open = new Set(conflicts);
  let saving = null; // the save under way, waited for if the dialog is closed over it
  const run = async (save, then) => {
    const error = await failed(save);
    if (!error) then?.();
    return error;
  };
  let error = await run(first);
  if (error) {
    const line = errorLine();
    say(line, error);
    const again = await dialog("Not saved yet", h("div.bulk", line),
      [{ label: "Stop", value: false }, { label: "Try again", value: true, primary: true }],
      { enter: false, backdropClose: false, onOpen: atRest, beforeClose: async (v) => {
        if (!v) return true;
        line.hidden = true;
        const e = await (saving = run(first));
        if (e) say(line, e);
        return !e;
      } });
    if (!again) {
      await saving;
      return [...open];
    }
  }
  for (const [i, c] of conflicts.entries()) {
    if (!open.has(c)) continue;
    const rest = conflicts.slice(i + 1).filter((x) => x.field === c.field && open.has(x));
    const all = h("input", { type: "checkbox" });
    const value = (label, text) => [h("dt", label), h("dd", text)];
    const line = errorLine();
    let keepButton = null;
    const answer = await dialog(`${REPLACES[c.field]}: ${i + 1} of ${conflicts.length}`, h("div.bulk",
      c.thumb ? h("img.conflict-photo", { src: imgUrl(c.thumb), alt: `Photo ${c.id}` }) : null,
      h("dl.conflict-values", value("Existing", c.old), value("New", c.next)),
      rest.length ? tickRow(all, `Do the same for the other ${rest.length === 1 ? `${REPLACES[c.field]} conflict` : `${rest.length} ${REPLACES[c.field]} conflicts`}`) : null,
      line),
    [{ label: "Use new", value: "replace", danger: true, row: 0, center: true }, { label: "Keep existing", value: "keep", primary: true, row: 0 },
      { label: "Stop", value: false, row: 1, center: true }],
    { enter: false, backdropClose: false, onOpen: (d) => { atRest(d); keepButton = d.querySelector('button[value="keep"]'); }, beforeClose: async (v) => {
      if (!v) return true;
      const same = all.checked ? [c, ...rest] : [c];
      const answered = () => same.forEach((x) => open.delete(x));
      if (v === "keep") { answered(); return true; }
      line.hidden = true;
      const e = await (saving = run(() => replace(same), answered));
      // The new value may have got there with only the answer lost, so "Keep existing" can no longer be promised.
      if (e) { say(line, e); keepButton.hidden = true; }
      return !e;
    } });
    if (!answer) {
      await saving;
      break;
    }
  }
  return [...open];
}
