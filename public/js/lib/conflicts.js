// Editing many photos at once: which values that are already there would be replaced, and what to send to the server for
// the answers given. Only fields that replace a value can conflict; people and tags are added to what is there, never taken off.

/** The fields that replace a value, in the order they are asked about. */
export const REPLACES = { date_text: "When", place: "Where", caption: "Caption" };

export const conflictKey = (c) => `${c.field}:${c.id}`;

/** The replacing fields these changes set. */
export const replacing = (changes) => Object.keys(REPLACES).filter((f) => changes[f]);

/**
 * `current`: Map of id → { date_text, place, caption, thumb }, for the photos that say something already.
 * A conflict is a photo whose field is filled in with something else: [{ id, field, old, next, thumb }], a field at a time.
 */
export function findConflicts(ids, changes, current) {
  return replacing(changes).flatMap((field) => ids.flatMap((id) => {
    const p = current.get(id), old = p?.[field], next = changes[field].value;
    return old && old !== next ? [{ id, field, old, next, thumb: p.thumb }] : [];
  }));
}

/** How many conflicts each field has, and how many photos have any: { fields: [[field, n]], photos }. */
export function countConflicts(conflicts) {
  const fields = Object.keys(REPLACES).map((f) => [f, conflicts.filter((c) => c.field === f).length]).filter(([, n]) => n);
  return { fields, photos: new Set(conflicts.map((c) => c.id)).size };
}

/**
 * What to send: [{ ids, changes }], photos that get the same changes together. `keep`: the conflictKey()s of the values that
 * stay as they are. A photo left with nothing to change isn't sent.
 */
export function planEdits(ids, changes, keep = new Set()) {
  const groups = new Map();
  for (const id of ids) {
    const fields = Object.keys(changes).filter((field) => !keep.has(conflictKey({ field, id })));
    if (!fields.length) continue;
    const sig = fields.join();
    if (!groups.has(sig)) groups.set(sig, { ids: [], changes: Object.fromEntries(fields.map((f) => [f, changes[f]])) });
    groups.get(sig).ids.push(id);
  }
  return [...groups.values()];
}
