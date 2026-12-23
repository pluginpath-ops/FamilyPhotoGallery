// Unsent edits to one photo, held for a few seconds and sent together as one POST /api/photos/:id/edit body
// ({ field: { value } | { add, remove } }). Pure functions, shared by the browser and the tests.
import { parseDate } from "./dates.js";
import { NO_ONE } from "./noone.js";

/** Fields that take { add, remove } lists. Every other field takes { value }. */
export const LIST_FIELDS = new Set(["people", "tags"]);

/** How two list items are compared: people by id (or, for a new person, { name }, by name), tags ignoring case. */
export function itemKey(field, x) {
  if (field === "tags") return `t:${String(x).trim().replace(/\s+/g, " ").toLowerCase()}`;
  if (x && typeof x === "object") return `n:${String(x.name).trim().replace(/\s+/g, " ").toLowerCase()}`;
  return `p:${Number(x)}`;
}

/**
 * Add one change to a set of pending changes (returns a new object). A value replaces the field's earlier value.
 * List changes are combined in order, the way the server would apply them one after another: adding someone and
 * then taking them off again (or the other way round) cancels out, and a field with nothing left to do is dropped.
 */
export function mergeChange(changes, field, change) {
  const out = { ...changes };
  if (!LIST_FIELDS.has(field) || change.value !== undefined) {
    out[field] = { value: change.value };
    return out;
  }
  const add = [...(changes[field]?.add || [])], remove = [...(changes[field]?.remove || [])];
  const has = (list, k) => list.findIndex((x) => itemKey(field, x) === k);
  // The server applies a change's removals before its additions.
  for (const x of change.remove || []) {
    const k = itemKey(field, x), i = has(add, k);
    if (i >= 0) add.splice(i, 1);
    else if (has(remove, k) < 0) remove.push(x);
  }
  for (const x of change.add || []) {
    const k = itemKey(field, x), i = has(remove, k);
    if (i >= 0) remove.splice(i, 1);
    else if (has(add, k) < 0) add.push(x);
  }
  if (!add.length && !remove.length) delete out[field];
  else out[field] = { ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) };
  return out;
}

/** `newer` on top of `older`: what sending both, one after the other, would do, as one set of changes. */
export function combine(older, newer) {
  let out = { ...(older || {}) };
  for (const [f, c] of Object.entries(newer || {})) {
    // A whole new list replaces whatever was pending for that field.
    if (LIST_FIELDS.has(f) && c.value !== undefined) out = { ...out, [f]: c };
    else out = mergeChange(out, f, c);
  }
  return out;
}

export const isEmpty = (changes) => !changes || !Object.keys(changes).length;

/** How many separate changes are pending: one per text field, one per person or tag added or taken off. */
export function countChanges(changes) {
  let n = 0;
  for (const [f, c] of Object.entries(changes || {})) n += LIST_FIELDS.has(f) && c.value === undefined ? (c.add?.length || 0) + (c.remove?.length || 0) : 1;
  return n;
}

/** "39.0968, -120.0324" → { lat, lng }, "" → null, anything else → undefined (not coordinates). Same rule as the server. */
export function parseGeo(s) {
  if (s === null || s === undefined || String(s).trim() === "") return null;
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(String(s));
  if (!m) return undefined;
  const lat = Number(m[1]), lng = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : undefined;
}

/**
 * The photo as it will be once the pending changes are saved (for showing them at once). `photo` is shaped like
 * GET /api/photos/:id; `nameOf(id)` gives a person's name. New people (added by name) get their { name } as id.
 */
export function applyPending(photo, changes, nameOf = (id) => `#${id}`) {
  if (isEmpty(changes)) return photo;
  const p = { ...photo };
  for (const [f, c] of Object.entries(changes)) {
    if (f === "people") {
      if (c.value !== undefined) { p.people = c.value.map((id) => ({ id, name: nameOf(id) })); continue; }
      const rm = new Set((c.remove || []).map((x) => itemKey(f, x)));
      p.people = (photo.people || []).filter((x) => !rm.has(itemKey(f, x.id)));
      for (const x of c.add || []) if (!p.people.some((y) => itemKey(f, y.id) === itemKey(f, x))) p.people.push(typeof x === "object" ? { id: x, name: x.name } : { id: x, name: nameOf(x) });
      if (p.people.length > 1) p.people = p.people.filter((x) => x.id !== NO_ONE); // "No one to name" stays only alone, as the server does it
    } else if (f === "tags") {
      if (c.value !== undefined) { p.tags = [...c.value]; continue; }
      const rm = new Set((c.remove || []).map((x) => itemKey(f, x)));
      p.tags = (photo.tags || []).filter((t) => !rm.has(itemKey(f, t)));
      for (const t of c.add || []) if (!p.tags.some((y) => itemKey(f, y) === itemKey(f, t))) p.tags.push(t);
    } else if (f === "date_text") {
      const d = c.value ? parseDate(c.value) : null;
      Object.assign(p, { date_text: c.value || null, date_from: d?.from ?? null, date_to: d?.to ?? null });
    } else if (f === "geo") {
      const g = typeof c.value === "string" ? parseGeo(c.value) : c.value;
      if (g !== undefined) Object.assign(p, { lat: g?.lat ?? null, lng: g?.lng ?? null });
    } else if (f in p || ["caption", "place", "city", "state", "country"].includes(f)) p[f] = c.value ?? null;
  }
  return p;
}

// ---------- the search chips' counts ----------
// Positions in the compact list row (see ROW in src/photos.js).
const ROW_FROM = 4, ROW_FLAGS = 7, ROW_PEOPLE = 10, ROW_ASKED = 11;

/** What the "need info" and "questions" counts see in a compact list row. */
export function rowFacts(r) {
  if (!r) return null;
  return { live: !(r[ROW_FLAGS] & 4), dated: r[ROW_FROM] !== null && r[ROW_FROM] !== undefined, people: r[ROW_PEOPLE] || 0, asked: !!r[ROW_ASKED] };
}

/** The same, from a photo shaped like GET /api/photos/:id. */
export function photoFacts(p) {
  if (!p) return null;
  return { live: !p.deleted_at, dated: !!p.date_from, people: p.people?.length || 0, asked: (p.questions || []).some((q) => q.state === "open") };
}

/** How the counts move from `before` to `after` (either from rowFacts or photoFacts): { needs, questions }, each -1, 0 or 1. */
export function countsDelta(before, after) {
  const needs = (f) => (f?.live && (!f.dated || !f.people || f.asked) ? 1 : 0);
  const asked = (f) => (f?.live && f.asked ? 1 : 0);
  if (!before || !after) return { needs: 0, questions: 0 };
  return { needs: needs(after) - needs(before), questions: asked(after) - asked(before) };
}
