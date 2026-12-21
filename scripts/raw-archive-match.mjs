// Which gallery photo(s) each RAW file on disk was made from, for the raw archive (scripts/raw-archive.mjs). Pure, so it is tested
// without a disk or a site. The same rule as pairing RAWs at upload (raw-pairs.js): match only when it is unambiguous.
//   1. The same file name in several folders with different content: every copy is ambiguous (identical copies count once).
//   2. A photo's raw_filename (what Lightroom wrote: the RAW it was exported from) naming this file exactly: all such photos match
//      (several exports of one RAW share it).
//   3. Otherwise, by name without the extension: the photo whose original file name has the RAW's name (IMG_1234.jpg for
//      IMG_1234.CR2), but only a photo with no raw_filename (one that names another file is that file's). Exactly one photo and
//      exactly one RAW of that name (IMG_1234.CR2 and IMG_1234.DNG both on disk is ambiguous), or nothing is matched.
//   4. A photo that already has this RAW archived is skipped ("already"); one that has another RAW archived is never overwritten.
import { stemKey, isRawName } from "../public/js/lib/raw-pairs.js";

const base = (n) => String(n || "").split(/[\\/]/).pop().trim().toLowerCase();
const push = (map, k, v) => (map.get(k) || map.set(k, []).get(k)).push(v);
/** raw/<sha256>.<ext>: content-addressed, so the same file is stored once however often the script runs. */
export const archiveKey = (raw) => `raw/${raw.sha256}.${base(raw.name).split(".").pop()}`;

/**
 * raws: [{ path, name, sha256, bytes }]; photos: [{ id, original_filename, raw_filename, raw_archive: { key } | null }].
 * Returns { matched: [{ raw, key, photos }], already: [{ raw, key, photos }], ambiguous: [{ raw, reason, candidates }],
 * unmatched: [raw], copies: [{ raw, same }] } (copies: identical files found again under the same name, left out).
 */
export function matchArchive(raws, photos) {
  const out = { matched: [], already: [], ambiguous: [], unmatched: [], copies: [] };
  const byName = new Map(), byHint = new Map(), byStem = new Map();
  for (const r of raws) if (isRawName(r.name)) push(byName, base(r.name), r);
  for (const p of photos) {
    if (p.raw_filename) push(byHint, base(p.raw_filename), p);
    else if (p.original_filename && stemKey(p.original_filename)) push(byStem, stemKey(p.original_filename), p);
  }
  const namesPerStem = new Map();
  for (const name of byName.keys()) push(namesPerStem, stemKey(name), name);
  for (const [name, list] of byName) {
    const distinct = new Set(list.map((r) => r.sha256));
    if (distinct.size > 1) {
      for (const r of list) out.ambiguous.push({ raw: r, reason: `same name in ${list.length} places with different content`, candidates: [] });
      continue;
    }
    const raw = list[0];
    for (const r of list.slice(1)) out.copies.push({ raw: r, same: raw });
    let found = byHint.get(name) || [];
    if (!found.length) {
      const stem = byStem.get(stemKey(name)) || [];
      if (stem.length > 1) { out.ambiguous.push({ raw, reason: `${stem.length} photos have this name`, candidates: stem }); continue; }
      const rivals = namesPerStem.get(stemKey(name)).length;
      if (stem.length && rivals > 1) { out.ambiguous.push({ raw, reason: `${rivals} RAW files have this name (other extensions)`, candidates: stem }); continue; }
      found = stem;
    }
    if (!found.length) { out.unmatched.push(raw); continue; }
    const key = archiveKey(raw);
    const other = found.filter((p) => p.raw_archive?.key && p.raw_archive.key !== key);
    if (other.length) { out.ambiguous.push({ raw, reason: "a photo already has another archived RAW", candidates: other }); continue; }
    const todo = found.filter((p) => !p.raw_archive?.key);
    if (todo.length) out.matched.push({ raw, key, photos: todo });
    else out.already.push({ raw, key, photos: found });
  }
  return out;
}
