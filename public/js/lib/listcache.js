// The shortcut counts, people and albums, kept in this browser (localStorage) so the page can show them straight away
// on the next visit and then check with the server whether they changed. Pure helpers: `storage` is localStorage
// (or anything with getItem / setItem / removeItem), so they can be tested.
export const STORE_KEY = "photos.lists.v1";
export const LIST_NAMES = ["people", "facets", "collections"];

/** Who a copy belongs to: a signed-in browser (its device and trust level), or a view-only visitor. null when unknown. */
export function whoIs(me) {
  if (!me) return null;
  if (me.viewer) return `viewer:${me.via || ""}:${me.shared_by || ""}`;
  if (!me.id) return null;
  const role = me.is_admin ? "a" : me.status === "trusted" ? "t" : "u";
  return `device:${me.id}:${role}`;
}

/** What's stored: { who, site, me, lists: { name: { tag, data } } }, or null if nothing usable is. */
export function readStored(storage) {
  try {
    const v = JSON.parse(storage.getItem(STORE_KEY));
    if (!v || typeof v.who !== "string" || !v.me || typeof v.me !== "object" || whoIs(v.me) !== v.who) return null;
    const lists = {};
    for (const n of LIST_NAMES) {
      const l = v.lists?.[n];
      if (l && typeof l.tag === "string" && l.data !== undefined && l.data !== null) lists[n] = { tag: l.tag, data: l.data };
    }
    const out = { who: v.who, site: v.site && typeof v.site === "object" ? v.site : null, me: v.me, lists };
    if (Number.isInteger(v.listFormat) && v.listFormat > 0) out.listFormat = v.listFormat;
    return out;
  } catch { return null; }
}
export function writeStored(storage, { who, site, me, lists, listFormat }) {
  try {
    if (!who) return;
    const payload = { who, site, me, lists };
    if (Number.isInteger(listFormat) && listFormat > 0) payload.listFormat = listFormat;
    storage.setItem(STORE_KEY, JSON.stringify(payload));
  } catch {}
}
export function clearStored(storage) {
  try { storage.removeItem(STORE_KEY); } catch {}
}

/** The query string for GET /api/boot: the version tag of each list this browser holds. */
export function bootQuery(lists) {
  const q = new URLSearchParams();
  for (const n of LIST_NAMES) if (lists?.[n]?.tag) q.set(n, lists[n].tag);
  return q.toString();
}

/**
 * The lists after a boot answer: each is the answer's own, or (when the server said null: "you have this version")
 * the one held. `missing` names lists the server left out that aren't held either (ask again without tags).
 */
export function listsFromBoot(held, answer) {
  const lists = {}, missing = [];
  for (const n of LIST_NAMES) {
    if (answer[n] !== null && answer[n] !== undefined) lists[n] = { tag: answer.tags?.[n] || "", data: answer[n] };
    else if (held?.[n] && answer.tags?.[n] === held[n].tag) lists[n] = held[n];
    else missing.push(n);
  }
  return { lists, missing };
}

/** The parts of "me" the page's menus are built from: when these change, the shell is drawn again. */
export const shellOf = (me) => JSON.stringify([!!me?.viewer, !!me?.is_admin, !!me?.can_upload, me?.name || "", me?.person_id || 0, me?.show_face ?? null, me?.access || null]);
