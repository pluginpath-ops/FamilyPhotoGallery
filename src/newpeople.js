// People named for the first time in the family editor or a group: they come with the save, as people: [{ ref, name }], where `ref` is a
// negative number that stands in for their id in the links beside them. They are made only once that save has passed every check, in
// its batch of the edit log, so a cancelled or refused save leaves nobody behind and "Undo this save" takes them back too.
import { HttpError, forgetCachedJson } from "./util.js";
import { bumpRev, editStatus } from "./edits.js";
import { isNoOneName } from "../public/js/lib/noone.js";

export const MAX_NEW_PEOPLE = 20;

/** The new people in a request, as a Map of ref -> name. */
export function cleanNewPeople(list) {
  const out = new Map();
  for (const p of Array.isArray(list) ? list : []) {
    const ref = Number(p?.ref), name = String(p?.name ?? "").trim().replace(/\s+/g, " ").slice(0, 100);
    if (!Number.isInteger(ref) || ref >= 0) throw new HttpError(400, "Bad new person");
    if (!name) throw new HttpError(400, "Name required");
    if (isNoOneName(name)) throw new HttpError(400, "That name is kept for photos with nobody to name");
    out.set(ref, name);
  }
  if (out.size > MAX_NEW_PEOPLE) throw new HttpError(400, `At most ${MAX_NEW_PEOPLE} new people at once`);
  return out;
}

/** Make the people `refs` stand for. Someone added under that very name meanwhile is used instead, as everywhere. Resolves a Map of ref -> id. */
export async function makePeople(env, device, fresh, refs, batch) {
  const db = env.DB, ids = new Map();
  for (const ref of refs) {
    const name = fresh.get(ref);
    const there = await db.prepare("SELECT id FROM people WHERE hidden = 0 AND name = ? COLLATE NOCASE").bind(name).first();
    if (there) { ids.set(ref, there.id); continue; }
    const [made] = await db.batch([ // the person and their "create" edit together, so undoing the save always finds them
      db.prepare("INSERT INTO people (name, created_by) VALUES (?, ?) RETURNING id").bind(name, device.id),
      db.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, batch) VALUES ('person', last_insert_rowid(), 'create', NULL, ?, ?, ?, ?, ?)")
        .bind(JSON.stringify(name), device.id, device.name, editStatus(device), batch),
      bumpRev(db), forgetCachedJson(db, "people"), forgetCachedJson(db, "family"),
    ]);
    ids.set(ref, made.results[0].id);
  }
  return ids;
}
