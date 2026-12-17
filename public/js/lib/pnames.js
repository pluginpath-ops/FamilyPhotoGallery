// Structured person names (issue #112), pure and shared by the Worker and the pages.
// A person has a display name (people.name), an optional full name at birth (one free-text box) and a short list of other
// names, each free text plus a kind. Everything here is forgiving: no required parts, no format rules.

/** The kinds of other name, in the order the picker shows them. `aka` ("Also known as") is what the old aliases became. */
export const KINDS = [
  ["married", "Married name"], ["nickname", "Nickname"], ["spelled", "Also spelled"], ["legal", "Legal change"], ["aka", "Also known as"],
];
export const KIND_LABEL = Object.fromEntries(KINDS);
export const MAX_OTHERS = 20;
const squash = (s) => String(s ?? "").trim().replace(/\s+/g, " ");
export const foldName = (s) => String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
const wordsOf = (s) => foldName(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** A free-text full name at birth: trimmed, spaces squashed, or null. */
export const cleanBirth = (v) => squash(v).slice(0, 100) || null;

/** A list of other names (an array, or its JSON) as [{ n, k }]: empty and repeated entries dropped, unknown kinds become "aka". */
export function cleanOthers(v) {
  let list = v;
  if (typeof v === "string") { try { list = JSON.parse(v); } catch { list = []; } }
  if (!Array.isArray(list)) return [];
  const seen = new Set(), out = [];
  for (const x of list) {
    const n = squash(x?.n).replace(/,/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
    const k = KIND_LABEL[x?.k] ? x.k : "aka";
    const key = `${k}:${foldName(n)}`;
    if (!n || seen.has(key)) continue;
    seen.add(key);
    out.push({ n, k });
    if (out.length >= MAX_OTHERS) break;
  }
  return out;
}

/** The comma-separated "Also known as" names (people.aliases): the entries of kind aka, the only kind everyone is sent. */
export const akaText = (others) => cleanOthers(others).filter((o) => o.k === "aka").map((o) => o.n).join(", ").slice(0, 500);

/** Old "a, b" aliases text as aka entries. */
export const othersFromAliases = (text) => cleanOthers(String(text || "").split(/\s*,\s*/).map((n) => ({ n, k: "aka" })));

/** Every name a person goes by, display name first: their name, full name at birth and the text of each other name. */
export function allNames(p) {
  const out = [p?.name, p?.birth_name, ...cleanOthers(p?.others ?? p?.other_names).map((o) => o.n), ...String(p?.aliases || "").split(/\s*,\s*/)];
  const seen = new Set();
  return out.map(squash).filter((n) => n && !seen.has(foldName(n)) && seen.add(foldName(n)));
}
/** The words of every name, folded: accents and case ignored. Used for search and the pickers. */
export const nameWords = (p) => allNames(p).flatMap(wordsOf);
/** One lowercase accent-free string of every name, for "includes" filters. */
export const nameHaystack = (p) => allNames(p).map(foldName).join(" ");

/** The last word of a full name ("Susan B. Palmer" → "Palmer"), or "". */
export const surnameOf = (full) => { const w = squash(full).replace(/\(.*?\)/g, " ").split(/[^\p{L}'’-]+/u).filter(Boolean); return w.at(-1) || ""; };

/**
 * The quiet line under a name: "Born Susan B. Palmer · also Johnson (married), Dick". "Born" only when it differs from the display
 * name; the other names say their kind, except a nickname and "also known as". "" when there is nothing to say.
 */
export function nameLine(p) {
  const born = squash(p?.birth_name);
  const parts = [];
  if (born && foldName(born) !== foldName(p?.name)) parts.push(`Born ${born}`);
  const SUFFIX = { married: " (married)", spelled: " (spelling)", legal: " (legal)" };
  const others = cleanOthers(p?.others ?? p?.other_names).filter((o) => foldName(o.n) !== foldName(p?.name));
  if (others.length) parts.push(`also ${others.map((o) => `${o.n}${SUFFIX[o.k] || ""}`).join(", ")}`);
  return parts.join(" · ");
}
