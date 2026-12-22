// The questions asked before editing many photos would replace what some of them already say (lib/conflicts.js).
import { imgUrl } from "./api.js";
import { h, dialog } from "./ui.js";
import { REPLACES, conflictKey, countConflicts } from "./lib/conflicts.js";

const photos = (n) => `${n} photo${n === 1 ? "" : "s"}`;
// The keyboard starts on the dialog itself, not on a button, so an Enter pressed twice (or held) answers nothing.
const atRest = (d) => { d.tabIndex = -1; d.focus(); };

/**
 * `conflicts` from findConflicts(), `total`: how many photos are being edited, `note`: a line about what goes on every photo anyway.
 * Resolves to the Set of conflictKey()s to leave as they are, or null: cancel, change nothing at all.
 */
export async function askConflicts(conflicts, { total, note = null }) {
  const { fields, photos: n } = countConflicts(conflicts);
  const how = await dialog("Replace what’s already there?", h("div.bulk",
    h("p", `${n} of these ${photos(total)} already ${n === 1 ? "says" : "say"} something different:`),
    h("ul.conflict-list", fields.map(([f, k]) => h("li", h("strong", REPLACES[f]), `: ${photos(k)}`))),
    note ? h("p.muted", note) : null),
  [{ label: "Only fill blanks", value: "blank", primary: true, row: 0, center: true }, { label: "Replace all", value: "all", danger: true, row: 0 },
    { label: "Go one by one", value: "each", row: 1, center: true }, { label: "Cancel all", value: false, row: 1 }],
  { enter: false, onOpen: atRest });
  if (how === "all") return new Set();
  if (how === "blank") return new Set(conflicts.map(conflictKey));
  return how === "each" ? oneByOne(conflicts) : null;
}

/** Each conflict in turn. Nothing is changed until the last answer: Cancel all (or Escape) at any point leaves every photo as it was. */
async function oneByOne(conflicts) {
  const keep = new Set(), done = new Set();
  for (const [i, c] of conflicts.entries()) {
    if (done.has(c.field)) continue;
    const rest = conflicts.slice(i + 1).filter((x) => x.field === c.field);
    const all = h("input", { type: "checkbox" });
    const value = (label, text) => [h("dt", label), h("dd", text)];
    const answer = await dialog(`${REPLACES[c.field]}: ${i + 1} of ${conflicts.length}`, h("div.bulk",
      c.thumb ? h("img.conflict-photo", { src: imgUrl(c.thumb), alt: `Photo ${c.id}` }) : null,
      h("dl.conflict-values", value("Now", c.old), value("New", c.next)),
      rest.length ? h("label.opt-check", all, ` Do the same for the other ${rest.length === 1 ? `${REPLACES[c.field]} conflict` : `${rest.length} ${REPLACES[c.field]} conflicts`}`) : null),
    [{ label: "Replace", value: "replace", danger: true, row: 0, center: true }, { label: "Keep", value: "keep", primary: true, row: 0 },
      { label: "Cancel all", value: false, row: 1, center: true }],
    { enter: false, backdropClose: false, onOpen: atRest });
    if (!answer) return null;
    const same = all.checked ? [c, ...rest] : [c];
    if (answer === "keep") same.forEach((x) => keep.add(conflictKey(x)));
    if (all.checked) done.add(c.field);
  }
  return keep;
}
