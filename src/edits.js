// The edit log is the source of truth for metadata. Each edit records one field's old and new value.
// The current value of a field is its latest non-reverted edit (or, if every edit was reverted,
// the value from before the first edit). Current values are kept on the photos row for speed.
import { parseDate, dateSearchTerms } from "../public/js/lib/dates.js";
import { requireTrustedUploader } from "./auth.js";
import { HttpError, parseJson, placeholders, cleanMidSpec, forgetCachedJson, forgetPhotoLists } from "./util.js";
import { answerStatements } from "./questions.js";
import { photoEvent } from "./alertevents.js";
import { lifeDate } from "../public/js/lib/family.js";
import { plainText } from "../public/js/lib/markdown.js";
import { NO_ONE, isNoOneName, keepNoOneAlone } from "../public/js/lib/noone.js";
import { parseAsked } from "../public/js/lib/questions.js";
import { cleanBirth, cleanOthers, akaText, othersFromAliases, allNames } from "../public/js/lib/pnames.js";

export const FIELDS = {
  caption: { kind: "text", max: 5000 },
  date_text: { kind: "text", max: 120 },
  place: { kind: "text", max: 200 },
  city: { kind: "text", max: 100 },
  state: { kind: "text", max: 100 },
  country: { kind: "text", max: 100 },
  geo: { kind: "geo" },
  people: { kind: "list" },
  tags: { kind: "list" },
  rotation: { kind: "rotation", uploader: true },
  deleted: { kind: "bool" },
};

const RATE = { hour: 1000, day: 5000 };
const MAX_LIST = 60; // people, or tags, on one photo
const PERSON_TOKEN = (id) => (id < 0 ? `qqpm${-id}` : `qqp${id}`); // people are indexed by id, so renames need no re-indexing (a "-" would split the word)

// ---------- values ----------
export function currentValue(p, field) {
  switch (field) {
    case "geo": return p.lat === null || p.lat === undefined ? null : { lat: p.lat, lng: p.lng };
    case "people": return parseJson(p.people_json, []);
    case "tags": return parseJson(p.tags_json, []);
    case "rotation": return { o: p.orientation, t: p.thumb_key, d: p.display_key, m: p.mid_key ?? null, me: p.mid_edge ?? null, mq: p.mid_quality ?? null, tw: p.thumb_w, th: p.thumb_h };
    case "deleted": return !!(p.deleted_at || p.delete_flagged_by);
    default: return p[field] ?? null;
  }
}

function normalize(field, v) {
  const f = FIELDS[field];
  if (f.kind === "text") {
    if (v === null || v === undefined) return null;
    const s = String(v).replace(/\s+$/g, "").replace(/^\s+/g, "");
    if (s.length > f.max) throw new HttpError(400, `${field} is too long (max ${f.max} characters)`);
    return s || null;
  }
  if (f.kind === "geo") {
    if (v === null || v === undefined || v === "") return null;
    let lat, lng;
    if (typeof v === "string") {
      const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(v);
      if (!m) throw new HttpError(400, "Coordinates should look like: 39.0968, -120.0324");
      [lat, lng] = [Number(m[1]), Number(m[2])];
    } else ({ lat, lng } = v);
    if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) throw new HttpError(400, "Coordinates out of range");
    return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
  }
  if (f.kind === "bool") return !!v;
  if (f.kind === "rotation") {
    const ok = v && Number.isInteger(v.o) && v.o >= 1 && v.o <= 8 && /^t\/[0-9a-f]{20}\.jpg$/.test(v.t) && /^d\/[0-9a-f]{20}\.jpg$/.test(v.d) && v.tw > 0 && v.th > 0
      && (v.m === undefined || v.m === null || /^m\/[0-9a-f]{20}\.jpg$/.test(v.m));
    if (!ok) throw new HttpError(400, "Invalid rotation");
    const ms = v.m ? cleanMidSpec(v.me, v.mq) : { edge: null, quality: null };
    return { o: v.o, t: v.t, d: v.d, m: v.m || null, me: ms.edge, mq: ms.quality, tw: v.tw | 0, th: v.th | 0 };
  }
  throw new HttpError(400, `Can't set ${field} directly`);
}

function cleanTag(t) {
  const s = String(t ?? "").trim().replace(/\s+/g, " ").slice(0, 50);
  return s;
}

/** Compute a field's new value from its old value and a change: { value } or, for lists, { add, remove }. */
function computeNew(field, old, change) {
  if (field === "people" || field === "tags") {
    if (change.value !== undefined) {
      const list = Array.isArray(change.value) ? change.value : [];
      return field === "people" ? [...new Set(list.map(Number).filter(Number.isInteger))] : dedupeTags(list.map(cleanTag).filter(Boolean));
    }
    let list = [...old];
    if (field === "people") {
      const rm = new Set((change.remove || []).map(Number));
      list = list.filter((id) => !rm.has(id));
      for (const id of (change.add || []).map(Number)) if (Number.isInteger(id) && !list.includes(id)) list.push(id);
    } else {
      const rm = new Set((change.remove || []).map((t) => cleanTag(t).toLowerCase()));
      list = list.filter((t) => !rm.has(t.toLowerCase()));
      list = dedupeTags([...list, ...(change.add || []).map(cleanTag).filter(Boolean)]);
    }
    if (list.length > MAX_LIST) throw new HttpError(400, `Too many ${field}`);
    return list;
  }
  return normalize(field, change.value);
}

function dedupeTags(list) {
  const seen = new Set();
  return list.filter((t) => { const k = t.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------- materialising current values onto the photos row ----------
/** Column values for a field state. */
function columns(field, value, status, author) {
  switch (field) {
    case "date_text": {
      const d = parseDate(value);
      return { date_text: value, date_from: d?.from ?? null, date_to: d?.to ?? null, date_precision: d?.precision ?? null, date_iso: d?.iso ?? null };
    }
    case "geo": return { lat: value?.lat ?? null, lng: value?.lng ?? null };
    case "people": return { people_json: JSON.stringify(value || []) };
    case "tags": return { tags_json: JSON.stringify(value || []) };
    case "rotation": return { orientation: value.o, thumb_key: value.t, display_key: value.d, mid_key: value.m || null, mid_edge: value.m ? value.me ?? null : null, mid_quality: value.m ? value.mq ?? null : null, thumb_w: value.tw, thumb_h: value.th };
    case "deleted":
      if (!value) return { deleted_at: null, delete_flagged_by: null };
      return status === "provisional" ? { deleted_at: null, delete_flagged_by: author || "someone" } : { deleted_at: new Date().toISOString(), delete_flagged_by: null };
    default: return { [field]: value };
  }
}

export function ftsBody(p) {
  const tags = parseJson(p.tags_json, []);
  const people = parseJson(p.people_json, []);
  return [p.caption, p.place, p.city, p.state, p.country, p.date_text, ...tags, dateSearchTerms(p.date_from, p.date_to), ...people.map(PERSON_TOKEN)]
    .filter(Boolean).join(" ");
}

/**
 * Statements that write `states` ({ field: { value, status, author } }) onto photo `p`.
 * `prov` is the provisional map to start from. Also rebuilds join tables and the search document.
 */
function materialize(db, p, states, prov) {
  const cols = {};
  prov = { ...prov };
  for (const [field, s] of Object.entries(states)) {
    Object.assign(cols, columns(field, s.value, s.status, s.author));
    if (s.status === "provisional") prov[field] = s.author || "someone";
    else delete prov[field];
  }
  cols.provisional_json = JSON.stringify(prov);
  if (p.vouches_json !== undefined) {
    const vouches = parseJson(p.vouches_json, {});
    let cleared = false;
    for (const field of Object.keys(states)) {
      if (vouches[field]) { delete vouches[field]; cleared = true; }
    }
    if (cleared) cols.vouches_json = JSON.stringify(vouches);
  }
  const merged = { ...p, ...cols };
  const keys = Object.keys(cols);
  const stmts = [
    db.prepare(`UPDATE photos SET ${keys.map((k) => `${k} = ?`).join(", ")}, rev = (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'rev'), updated_at = datetime('now') WHERE id = ?`)
      .bind(...keys.map((k) => cols[k]), p.id),
  ];
  if (states.people) {
    const ids = parseJson(merged.people_json, []);
    stmts.push(db.prepare("DELETE FROM photo_people WHERE photo_id = ?").bind(p.id));
    if (ids.length) stmts.push(db.prepare(`INSERT OR IGNORE INTO photo_people (photo_id, person_id, pos) VALUES ${ids.map(() => "(?, ?, ?)").join(", ")}`).bind(...ids.flatMap((id, i) => [p.id, id, i])));
  }
  if (states.tags) {
    const tags = parseJson(merged.tags_json, []);
    stmts.push(db.prepare("DELETE FROM photo_tags WHERE photo_id = ?").bind(p.id));
    if (tags.length) stmts.push(db.prepare(`INSERT OR IGNORE INTO photo_tags (photo_id, tag) VALUES ${tags.map(() => "(?, ?)").join(", ")}`).bind(...tags.flatMap((t) => [p.id, t])));
  }
  stmts.push(...ftsStatements(db, merged));
  return stmts;
}

export function ftsStatements(db, p) {
  return [
    db.prepare("DELETE FROM photos_fts WHERE rowid = ?").bind(p.id),
    db.prepare("INSERT INTO photos_fts (rowid, body) VALUES (?, ?)").bind(p.id, ftsBody(p)),
  ];
}

export const bumpRev = (db) => db.prepare("UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'rev'");

/**
 * Run groups of statements, packing whole groups into D1 batches (each batch is a transaction). Returns each
 * statement's result, in the order the statements came (all the groups' statements one after another).
 */
async function runGroups(db, groups, max = 80) {
  let batch = [];
  const out = [];
  for (const g of groups) {
    if (batch.length && batch.length + g.length > max) { out.push(...(await db.batch(batch))); batch = []; }
    batch.push(...g);
  }
  if (batch.length) out.push(...(await db.batch(batch)));
  return out;
}

// ---------- applying edits ----------
export async function checkRate(env, device, n) {
  if (device.is_admin || device.warmup) return;
  const r = await env.DB.prepare(
    "SELECT SUM(created_at > datetime('now', '-1 hour')) AS hour, COUNT(*) AS day FROM edits WHERE device_id = ? AND created_at > datetime('now', '-1 day')"
  ).bind(device.id).first();
  if ((r.hour || 0) + n > RATE.hour || (r.day || 0) + n > RATE.day) throw new HttpError(429, "Too many edits from this browser for now. Please try again later.");
}

export const IN_TRASH = "This photo is in the trash";

export const editStatus = (device) => (device.status === "trusted" ? "accepted" : "provisional");

/** Create people named in `add` lists ({ name }) and return their ids. */
export async function resolveNewPeople(env, device, change) {
  if (!change?.add) return change;
  if (change.add.length > MAX_LIST) throw new HttpError(400, "Too many people"); // before any of them is made
  const add = [];
  for (const item of change.add) {
    if (item && typeof item === "object" && item.name) add.push(await createPerson(env, device, item.name));
    else add.push(Number(item));
  }
  return { ...change, add };
}

export async function createPerson(env, device, rawName) {
  const name = String(rawName).trim().replace(/\s+/g, " ").slice(0, 100);
  if (!name) throw new HttpError(400, "Name required");
  if (isNoOneName(name)) return NO_ONE; // the reserved name is the built-in entry, never a second person
  const existing = await env.DB.prepare("SELECT id FROM people WHERE hidden = 0 AND name = ? COLLATE NOCASE").bind(name).first();
  if (existing) return existing.id;
  await checkRate(env, device, 1);
  const row = await env.DB.prepare("INSERT INTO people (name, created_by) VALUES (?, ?) RETURNING id").bind(name, device.id).first();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('person', ?, 'create', NULL, ?, ?, ?, ?)")
      .bind(row.id, JSON.stringify(name), device.id, device.name, editStatus(device)),
    bumpRev(env.DB),
    forgetCachedJson(env.DB, "people"),
  ]);
  return row.id;
}

/**
 * "No one to name" stays only while it is alone, and isn't put on a photo where someone is asking who is in it: only a
 * name answers that.
 */
function settleNoOne(next, old, asked) {
  const list = keepNoOneAlone(next);
  return !old.includes(NO_ONE) && parseAsked(asked).includes("people") ? list.filter((id) => id !== NO_ONE) : list;
}

/**
 * Apply `changes` ({ field: { value } | { add, remove } }) to each photo in `ids`.
 * Returns the number of edits recorded. `logged`, if given, gets { photo, field, id } for each edit recorded (the save
 * pill's Undo takes them back: see undoOwnEdits in admin.js). `liveOnly`: refuse a photo that is in the trash.
 */
export async function applyPhotoEdits(env, device, ids, changes, { rateLimit = true, alerts = true, logged = null, liveOnly = false } = {}) {
  const fields = Object.keys(changes);
  if (!fields.length) return 0;
  for (const f of fields) {
    if (!FIELDS[f]) throw new HttpError(400, `Unknown field: ${f}`);
    if (FIELDS[f].uploader && !device.is_admin && !device.can_upload) throw new HttpError(403, "Only uploaders can rotate photos");
  }
  if (ids.length > 100) throw new HttpError(400, "At most 100 photos per request");
  // Un-deleting (restoring a deleted photo, or clearing a deletion flag) is never provisional, so it is held to the same rule on
  // every route that can do it: a trusted uploader may bring a deleted photo back; a flag is for the admin to review.
  const undeleting = "deleted" in changes && !normalize("deleted", changes.deleted.value);
  if (undeleting) requireTrustedUploader(device);
  if (rateLimit) await checkRate(env, device, ids.length * fields.length);
  if (changes.people) changes = { ...changes, people: await resolveNewPeople(env, device, changes.people) };

  const { results: photos } = await env.DB.prepare(`SELECT * FROM photos WHERE id IN (${placeholders(ids.length)})`).bind(...ids).all();
  if (liveOnly && photos.some((p) => p.deleted_at)) throw new HttpError(404, IN_TRASH);
  if (undeleting) for (const p of photos) if (p.delete_flagged_by && !p.deleted_at && !device.is_admin) throw new HttpError(403, "Admin only: a photo flagged for deletion is for the admin to review.");
  const status = editStatus(device);
  const groups = [], changed = new Set(), where = []; // where: [statement position, photo, field] of each edit row
  let count = 0, at = 0;
  for (const p of photos) {
    const states = {};
    const stmts = [];
    for (const f of fields) {
      const old = currentValue(p, f);
      let next = computeNew(f, old, changes[f]);
      if (f === "people") next = settleNoOne(next, old, p.asked);
      if (same(old, next)) continue;
      states[f] = { value: next, status, author: device.name };
      changed.add(f);
      stmts.push(env.DB.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('photo', ?, ?, ?, ?, ?, ?, ?) RETURNING id")
        .bind(p.id, f, JSON.stringify(old), JSON.stringify(next), device.id, device.name, status));
      count++;
    }
    if (!stmts.length) continue;
    // Filling in a detail someone asked about answers their question.
    const saved = Object.fromEntries(Object.entries(states).map(([f, s]) => [f, s.value]));
    // Alerts: "someone was tagged" fires only for a tag that is ACCEPTED now (a trusted browser, or a person created as the tag), never for a
    // provisional edit (the admin's accept fires it later, see admin.js) and never when `alerts` is false (a merge moves existing tags).
    const tagged = alerts && states.people?.status === "accepted"
      ? (states.people.value || []).filter((id) => id !== NO_ONE && !parseJson(p.people_json, []).includes(id)).map((personId) => photoEvent(env.DB, "tag", { photoId: p.id, personId, deviceId: device.id }))
      : [];
    const group = [bumpRev(env.DB), ...stmts, ...materialize(env.DB, p, states, parseJson(p.provisional_json, {})), ...answerStatements(env.DB, device, p, saved), ...tagged];
    Object.keys(states).forEach((f, i) => where.push([at + 1 + i, p.id, f])); // the edit rows come right after bumpRev, one per field in `states`
    at += group.length;
    groups.push(group);
  }
  // The lists built from photos (search chips and their counts, people and their photo counts, albums, the admin's "flagged for
  // deletion" count): the ones these fields are part of are cleared with the last photo, in the same transaction, so nobody is given
  // the new rev with an old list. The next visit rebuilds them; otherwise they are kept for hours.
  groups.at(-1)?.push(...forgetPhotoLists(env.DB, changed));
  const res = await runGroups(env.DB, groups);
  if (logged) for (const [i, photo, field] of where) { const id = res[i]?.results?.[0]?.id; if (id) logged.push({ photo, field, id }); }
  return count;
}

// ---------- recomputing after reverts and trust changes ----------
export async function recomputePhotos(env, ids) {
  if (!ids.length) return;
  const db = env.DB;
  const [{ results: photos }, { results: edits }] = await db.batch([
    db.prepare(`SELECT * FROM photos WHERE id IN (${placeholders(ids.length)})`).bind(...ids),
    db.prepare(`SELECT entity_id, field, old_value, new_value, status, author_name FROM edits WHERE entity = 'photo' AND entity_id IN (${placeholders(ids.length)}) ORDER BY id`).bind(...ids),
  ]);
  const byPhoto = new Map();
  for (const e of edits) {
    const fields = byPhoto.get(e.entity_id) || new Map();
    byPhoto.set(e.entity_id, fields);
    const f = fields.get(e.field) || { first: e, last: null };
    if (e.status !== "reverted") f.last = e;
    fields.set(e.field, f);
  }
  const groups = [], changed = new Set();
  for (const p of photos) {
    const fields = byPhoto.get(p.id);
    if (!fields) continue;
    const states = {};
    for (const [field, { first, last }] of fields) {
      if (!FIELDS[field]) continue;
      changed.add(field);
      states[field] = last
        ? { value: parseJson(last.new_value, null), status: last.status, author: last.author_name }
        : { value: parseJson(first.old_value, null), status: "accepted", author: null };
    }
    groups.push([bumpRev(db), ...materialize(db, p, states, {})]);
  }
  groups.at(-1)?.push(...forgetPhotoLists(db, changed)); // with the last photo, as in applyPhotoEdits
  await runGroups(db, groups);
}

export async function recomputePeople(env, ids) {
  if (!ids.length) return;
  const db = env.DB;
  const { results: edits } = await db.prepare(`SELECT entity_id, field, old_value, new_value, status FROM edits WHERE entity = 'person' AND entity_id IN (${placeholders(ids.length)}) ORDER BY id`).bind(...ids).all();
  const state = new Map();
  for (const e of edits) {
    const s = state.get(e.entity_id) || {};
    state.set(e.entity_id, s);
    const f = s[e.field] || { first: e, last: null };
    if (e.status !== "reverted") f.last = e;
    s[e.field] = f;
  }
  const stmts = [], bios = [];
  const { results: cur } = await db.prepare(`SELECT id, other_names FROM people WHERE id IN (${placeholders(ids.length)})`).bind(...ids).all();
  const curOthers = new Map(cur.map((r) => [r.id, r.other_names]));
  for (const [id, s] of state) {
    const val = (f) => (f.last ? parseJson(f.last.new_value, null) : parseJson(f.first.old_value, null));
    const createdName = s.create ? parseJson(s.create.first.new_value, null) : null;
    const hidden = (s.create && !s.create.last) || (s.deleted && val(s.deleted) === true) ? 1 : 0;
    const name = s.name ? val(s.name) : createdName;
    const sets = ["hidden = CASE WHEN merged_into IS NULL THEN ? ELSE 1 END"], binds = [hidden];
    if (name) { sets.push("name = ?"); binds.push(name); }
    if (s.other_names) { const o = cleanOthers(val(s.other_names)); sets.push("other_names = ?", "aliases = ?"); binds.push(JSON.stringify(o), akaText(o)); }
    else if (s.aliases) { // an older edit of the "also known as" text: it is the aka entries, the other kinds stay
      const o = cleanOthers([...cleanOthers(curOthers.get(id)).filter((x) => x.k !== "aka"), ...othersFromAliases(val(s.aliases) || "")]);
      sets.push("other_names = ?", "aliases = ?"); binds.push(JSON.stringify(o), akaText(o));
    }
    if (s.birth_name) { sets.push("birth_name = ?"); binds.push(cleanBirth(val(s.birth_name))); }
    if (s.cover) { sets.push("cover_face_id = ?"); binds.push(Number.isInteger(val(s.cover)) ? val(s.cover) : null); }
    for (const f of ["born", "died"]) if (s[f]) { const d = lifeDate(val(s[f])); sets.push(`${f}_text = ?`, `${f}_from = ?`, `${f}_to = ?`); binds.push(d?.text ?? null, d?.from ?? null, d?.to ?? null); }
    if (s.sex) { sets.push("sex = ?"); binds.push(val(s.sex)); }
    if (s.ext_ref) { sets.push("ext_ref = ?"); binds.push(val(s.ext_ref)); }
    if (s.in_tree) { sets.push("in_tree = ?"); binds.push(val(s.in_tree) === false ? 0 : 1); }
    if (s.bio_optin) { sets.push("bio_optin = ?"); binds.push(val(s.bio_optin) ? 1 : 0); }
    // A biography: the text is what its latest edit not reverted says. Its version moves only when the text did, so an unrelated person edit doesn't make an open editor think someone else changed it.
    if (s.bio) { const text = val(s.bio); sets.push("bio_ver = bio_ver + CASE WHEN COALESCE(bio, '') != ? THEN 1 ELSE 0 END", "bio = ?"); binds.push(typeof text === "string" ? text : "", typeof text === "string" && text.trim() ? text : null); bios.push(id); }
    stmts.push(db.prepare(`UPDATE people SET ${sets.join(", ")} WHERE id = ?`).bind(...binds, id));
  }
  stmts.push(bumpRev(db), forgetCachedJson(db, "people"), forgetCachedJson(db, "family"));
  await db.batch(stmts);
  if (bios.length) await refreshBioIndex(env, bios);
}

/** The search document of each person's biography (bios_fts, rowid = person id): the words of the text and the names of the people it links to. */
export async function refreshBioIndex(env, ids) {
  const db = env.DB;
  const stmts = [];
  for (const id of [...new Set(ids)].filter(Number.isInteger)) {
    const p = await db.prepare("SELECT bio, hidden FROM people WHERE id = ?").bind(id).first();
    stmts.push(db.prepare("DELETE FROM bios_fts WHERE rowid = ?").bind(id));
    if (!p || p.hidden || !p.bio?.trim()) continue;
    const { results: names } = await db.prepare(`SELECT pe.name, pe.aliases FROM text_links l JOIN people pe ON pe.id = l.target_id AND pe.hidden = 0
      WHERE l.src_kind = 'person' AND l.src_id = ? AND l.target_kind = 'person' AND l.live = 1`).bind(id).all();
    stmts.push(db.prepare("INSERT INTO bios_fts (rowid, body) VALUES (?, ?)").bind(id, [plainText(p.bio), ...names.map((n) => `${n.name} ${n.aliases || ""}`)].join("\n").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()));
  }
  if (stmts.length) await db.batch(stmts);
}

/**
 * Apply a person field edit: name, birth_name (the full name at birth), other_names (a list of { n, k }), aliases (the old
 * "also known as" text: it sets the aka entries and leaves the other kinds), or cover (one of their named faces; null = automatic).
 * Every one is an edit-log row, so an untrusted browser's change is provisional and Undo and Revert work.
 */
export async function applyPersonEdit(env, device, id, field, value) {
  if (!["name", "aliases", "birth_name", "other_names", "cover"].includes(field)) throw new HttpError(400, "Unknown field");
  const person = await env.DB.prepare("SELECT * FROM people WHERE id = ?").bind(id).first();
  if (!person) throw new HttpError(404, "No such person");
  if (field === "cover") {
    const face = Number.isInteger(value) ? value : null;
    if (face !== null && !(await env.DB.prepare("SELECT 1 FROM faces WHERE id = ? AND person_id = ? AND status = 'named'").bind(face, id).first()))
      throw new HttpError(400, "That face isn't named as this person");
    if (face === person.cover_face_id) return;
    await checkRate(env, device, 1);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('person', ?, 'cover', ?, ?, ?, ?, ?)")
        .bind(id, JSON.stringify(person.cover_face_id), JSON.stringify(face), device.id, device.name, editStatus(device)),
      env.DB.prepare("UPDATE people SET cover_face_id = ? WHERE id = ?").bind(face, id),
      bumpRev(env.DB),
      forgetCachedJson(env.DB, "people"),
    ]);
    return;
  }
  if (field === "birth_name" || field === "other_names" || field === "aliases") {
    const oldOthers = cleanOthers(person.other_names);
    let log = field, old, next, sets;
    if (field === "birth_name") {
      old = person.birth_name ?? null; next = cleanBirth(value);
      sets = { birth_name: next };
    } else {
      log = "other_names";
      old = oldOthers;
      next = field === "aliases" ? cleanOthers([...oldOthers.filter((x) => x.k !== "aka"), ...othersFromAliases(value)]) : cleanOthers(value);
      sets = { other_names: JSON.stringify(next), aliases: akaText(next) };
    }
    if (JSON.stringify(next) === JSON.stringify(old)) return;
    await checkRate(env, device, 1);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('person', ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, log, JSON.stringify(old), JSON.stringify(next), device.id, device.name, editStatus(device)),
      env.DB.prepare(`UPDATE people SET ${Object.keys(sets).map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).bind(...Object.values(sets), id),
      bumpRev(env.DB),
      forgetCachedJson(env.DB, "people"),
    ]);
    return;
  }
  const next = String(value ?? "").trim().replace(/\s+/g, " ").slice(0, 100);
  if (!next) throw new HttpError(400, "Name required");
  if (next === person.name) return;
  if (isNoOneName(next)) throw new HttpError(400, "That name is kept for photos with nobody to name");
  await checkRate(env, device, 1);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('person', ?, 'name', ?, ?, ?, ?, ?)")
      .bind(id, JSON.stringify(person.name), JSON.stringify(next), device.id, device.name, editStatus(device)),
    env.DB.prepare("UPDATE people SET name = ? WHERE id = ?").bind(next, id),
    bumpRev(env.DB),
    forgetCachedJson(env.DB, "people"),
  ]);
}

// ---------- search ----------
const fold = (s) => String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Build an FTS5 MATCH expression: every term must match as a prefix; names and aliases also match people. */
export function buildFtsQuery(q, people) {
  const terms = fold(q).split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 8);
  if (!terms.length) return null;
  const words = people.map((p) => ({ id: p.id, words: fold(allNames({ name: p.name, aliases: p.aliases, birth_name: p.birth_name, other_names: p.other_names }).join(" ")).split(/[^\p{L}\p{N}]+/u).filter(Boolean) }));
  const match = terms.map((t) => {
    const ids = words.filter((p) => p.words.some((w) => w.startsWith(t))).map((p) => p.id).slice(0, 50);
    return `("${t}"*${ids.map((id) => ` OR ${PERSON_TOKEN(id)}`).join("")})`;
  }).join(" AND ");
  // "No one (to name)" finds the photos marked so. Only those words in full: "one" or "name" alone would bring them all.
  const all = terms.join(" ");
  return all === "no one" || all === "no one to name" ? `(${match}) OR ${PERSON_TOKEN(NO_ONE)}` : match;
}
