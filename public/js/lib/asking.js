// What helps an admin tell who is asking, the same on every row of Admin → Access requests (from src/asking.js), and what the
// person who asks is told about it.
import { plural, fmtDate } from "./words.js";

/** For where someone asks: what admins see besides the device, and for how long. */
export const ASKED_FROM_TOLD = "roughly where you are (the town) and your internet provider. Those two are deleted once they answer, or after 30 days.";

const STANDING = { trusted: "trusted", viewonly: "View only", new: "first seen when it asked" };

/**
 * [["Device", ["Chrome on Mac"]], ["Asked from", […]], ["Here since", […]], ["Has done", […]]]; a line with nothing to say is left out.
 * `r`: { browser, browsers (how many are joined), place, network, since, status ("new": it wasn't here before it asked), edits, uploads }.
 */
export function factLines(r) {
  const mayChange = r.status !== "new" && r.status !== "viewonly"; // the others could not have done anything, so "0 edits" says nothing about them
  return [
    ["Device", [r.browser || "Unknown browser", r.browsers > 1 ? `${r.browsers} joined devices` : null]],
    ["Asked from", [r.place ? `near ${r.place}` : null, r.network ? `on ${r.network}` : null]],
    ["Here since", [r.since ? fmtDate(r.since) : null, STANDING[r.status] || "not trusted yet"]],
    ["Has done", mayChange || r.edits || r.uploads ? [plural(r.edits, "edit"), plural(r.uploads, "upload")] : []],
  ].map(([name, parts]) => [name, parts.filter(Boolean)]).filter(([, parts]) => parts.length);
}
