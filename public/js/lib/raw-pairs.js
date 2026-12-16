// Matching RAW files to photos by file name (docs/plans/attachments-stories-bios.md §5.3): IMG_1234.CR2 belongs with IMG_1234.JPG.
// Pure, so it is tested without a browser. A RAW matches only when exactly one photo has its name (apart from the extension and case):
// two photos called IMG_1234 (a JPG and a PNG) leave it unpaired rather than guessing.
import { FILE_TYPES, fileExt } from "./filetypes.js";

/** Whether a file name is a RAW photo file (CR2, NEF, ARW, DNG …). */
export const isRawName = (name) => FILE_TYPES[fileExt(String(name || ""))]?.kind === "raw";

/** The name without its extension, lower case: what a RAW and its photo share. */
export const stemKey = (name) => String(name || "").split(/[\\/]/).pop().replace(/\.[^.]*$/, "").trim().toLowerCase();

/**
 * `raws` are RAW files ({ name }); `photos` are photos ({ name, ...anything }) from this upload and already on the site.
 * Returns { pairs: [{ raw, photo }], left: [raw] }: each RAW with the one photo it matches, and those that match none or several.
 * A photo takes one RAW: a second RAW with the same name is left over.
 */
export function pairRaws(raws, photos) {
  const byStem = new Map();
  for (const p of photos) { const k = stemKey(p.name); if (k) (byStem.get(k) || byStem.set(k, []).get(k)).push(p); }
  const pairs = [], left = [], used = new Set();
  for (const raw of raws) {
    const found = byStem.get(stemKey(raw.name)) || [];
    if (found.length === 1 && !used.has(found[0])) { used.add(found[0]); pairs.push({ raw, photo: found[0] }); } else left.push(raw);
  }
  return { pairs, left };
}
