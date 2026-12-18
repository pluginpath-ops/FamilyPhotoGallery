import { HttpError, json, rawJson, body, parseJson, cachedJson, cachedRow, cacheTag, tagMatches, cachedResponse, forgetCachedJson } from "./util.js";
import { saveBio } from "./bios.js";
import { MAX_LEN } from "../public/js/lib/markdown.js";
import { createPerson, applyPersonEdit, applyPhotoEdits, bumpRev, editStatus } from "./edits.js";
import { requireTrustedUploader, requireTrusted } from "./auth.js";
import { trustLevel, safeNames } from "./privacy.js";
import { cleanOthers, allNames, foldName } from "../public/js/lib/pnames.js";
import { editPersonFamily, moveLinks } from "./family.js";
import { moveCircles } from "./circles.js";
import { moveAlertPerson } from "./alertprefs.js";
import { VERIFIED_NAMES } from "./sync.js";

/** GET /api/people — everyone with photo counts and a cover thumbnail. */
/**
 * GET /api/people[?fresh=1] — everyone with photo counts and a cover. Kept until something changes it (it scans every
 * photo's people; a safety net expires it after 6 hours). Adding, renaming, merging or removing a person, any photo edit
 * and naming faces clear it, and ?fresh=1 recomputes it.
 */
export async function listPeople(request, env, url, device) {
  const fresh = url?.searchParams.get("fresh") === "1";
  if (device?.viewer) { // view-only visitors get the list without face-crop pictures (see forViewers), under a tag of their own
    const { at, value } = await cachedRow(env, "people", fresh ? 0 : PEOPLE_MS, () => computePeople(env));
    const tag = viewerPeopleTag(at);
    if (tagMatches(request?.headers.get("if-none-match"), tag)) return new Response(null, { status: 304, headers: { etag: tag, "cache-control": "no-store" } });
    return rawJson(peopleForViewers(value), { etag: tag });
  }
  return cachedResponse(request, env, "people", fresh ? 0 : PEOPLE_MS, () => computePeople(env));
}
export const viewerPeopleTag = (at) => cacheTag("people-view", at);
/**
 * The people list as view-only visitors get it: the same, but a person's picture is never a face crop (`f/…`, part of the
 * face tools), only a photo's normal thumbnail (`thumb`) or nothing (their initial is shown), and `thumb` itself is left out.
 */
export function peopleForViewers(value) {
  const rows = parseJson(value, []);
  return JSON.stringify(rows.map(({ thumb, cover, ...rest }) => ({ ...rest, cover: cover && !cover.startsWith("f/") ? cover : thumb || null })));
}
export const PEOPLE_MS = 6 * 60 * 60_000; // a safety net only: the edits that change the list clear it (see forgetPhotoLists in util.js)
export async function computePeople(env) {
  const { results } = await env.DB.prepare(`
    SELECT pe.id, pe.name, pe.aliases, COUNT(p.id) AS n,
      COALESCE(
        (SELECT f.crop_key FROM faces f JOIN photos p4 ON p4.id = f.photo_id AND p4.deleted_at IS NULL
          WHERE f.id = pe.cover_face_id AND f.person_id = pe.id AND f.status = 'named'),
        (SELECT f.crop_key FROM faces f JOIN photos p3 ON p3.id = f.photo_id AND p3.deleted_at IS NULL
          WHERE f.person_id = pe.id AND f.status = 'named' ORDER BY f.score DESC LIMIT 1),
        (SELECT p2.thumb_key FROM photo_people pp2 JOIN photos p2 ON p2.id = pp2.photo_id
          WHERE pp2.person_id = pe.id AND p2.deleted_at IS NULL ORDER BY pp2.pos, p2.date_from LIMIT 1)) AS cover,
      (SELECT p2.thumb_key FROM photo_people pp2 JOIN photos p2 ON p2.id = pp2.photo_id
        WHERE pp2.person_id = pe.id AND p2.deleted_at IS NULL ORDER BY pp2.pos, p2.date_from LIMIT 1) AS thumb
    FROM people pe
    LEFT JOIN photo_people pp ON pp.person_id = pe.id
    LEFT JOIN photos p ON p.id = pp.photo_id AND p.deleted_at IS NULL
    WHERE pe.hidden = 0
    GROUP BY pe.id ORDER BY n DESC, pe.name COLLATE NOCASE`).all();
  return JSON.stringify(results);
}

/** POST /api/people { name } */
export async function addPerson(request, env, device) {
  const { name } = await body(request);
  return json({ id: await createPerson(env, device, name) }, { status: 201 });
}

/**
 * GET /api/people/names — { [id]: { birth_name, others: [{ n, k }] } } for everyone who has any (trusted browsers and the admin only:
 * a maiden or married name is not for a share link or a browser nobody has vouched for; src/privacy.js). Not cached: one small query.
 */
export async function peopleNames(env, device) {
  requireTrusted(device);
  const { results } = await env.DB.prepare("SELECT id, birth_name, other_names FROM people WHERE hidden = 0 AND (birth_name IS NOT NULL OR other_names != '[]')").all();
  return json(Object.fromEntries(results.map((r) => [r.id, safeNames(r, trustLevel(device))])));
}

/** POST /api/people/:id { name?, birth_name?, other_names?, aliases? } */
export async function editPerson(request, env, device, id, ctx = null) {
  const b = await body(request);
  if (b.name !== undefined) await applyPersonEdit(env, device, id, "name", b.name);
  if (b.aliases !== undefined) await applyPersonEdit(env, device, id, "aliases", b.aliases);
  if (b.birth_name !== undefined || b.other_names !== undefined) {
    // An untrusted browser is never shown the names already there, so what it sends can only add: it can't blank or replace
    // a name it can't see (its edit is provisional anyway). Trusted browsers and the admin set the whole lot.
    const trusted = trustLevel(device) === "trusted";
    const p = await env.DB.prepare("SELECT birth_name, other_names FROM people WHERE id = ?").bind(id).first();
    if (!p) throw new HttpError(404, "No such person");
    if (b.birth_name !== undefined && (trusted || !p.birth_name)) await applyPersonEdit(env, device, id, "birth_name", b.birth_name);
    if (b.other_names !== undefined) await applyPersonEdit(env, device, id, "other_names", trusted ? b.other_names : [...cleanOthers(p.other_names), ...cleanOthers(b.other_names)]);
  }
  if (b.cover !== undefined) await applyPersonEdit(env, device, id, "cover", b.cover);
  await editPersonFamily(env, device, id, b, { ctx, request });
  return json({ ok: true });
}

/** GET /api/people/:id/faces — their named faces, oldest photo first, to pick the one shown on the People page. */
export async function personFaces(env, id) {
  const row = await env.DB.prepare(`
    SELECT pe.cover_face_id AS cover, (SELECT json_group_array(json_array(id, crop_key, date_from, date_text)) FROM (
      SELECT f.id, f.crop_key, p.date_from, p.date_text FROM faces f JOIN photos p ON p.id = f.photo_id AND p.deleted_at IS NULL
      WHERE f.person_id = pe.id AND f.status = 'named' AND f.crop_key IS NOT NULL
      ORDER BY p.date_from IS NULL, p.date_from, p.id LIMIT 400)) AS faces
    FROM people pe WHERE pe.id = ?`).bind(id).first();
  if (!row) throw new HttpError(404, "No such person");
  return json({ cover: row.cover, faces: parseJson(row.faces, []) });
}

/** The person facts a merge copies onto the kept person where theirs are empty (and a revert empties again). */
const FILLED = ["born_text", "born_from", "born_to", "died_text", "died_from", "died_to", "sex", "ext_ref"];
const ints = (rows, k) => rows.map((r) => r[k]);

/**
 * POST /api/people/merge { from, into } (also the old address, /api/admin/people/merge) — the admin or a trusted uploader
 * (warm-up makes every trusted browser one), done in chunks: the client calls again while `remaining` > 0.
 * Each photo change is a normal (revertible) edit. The last call writes one more edit, person `from` field `merged`,
 * that records everything moved outside the edit log (faces, points, face groups, saved groups, alert follows, the facts
 * copied over) and the ids of the merge's own edits, so the admin can take the whole merge back by reverting that one row
 * (see unmergePeople). Nothing is deleted: the merged person's row stays, hidden, with `merged_into` set.
 */
export async function mergePeople(request, env, device) {
  requireTrustedUploader(device);
  const { from, into } = await body(request);
  if (!from || !into || from === into) throw new HttpError(400, "Pick two different people");
  const [a, b] = await Promise.all([from, into].map((id) => env.DB.prepare("SELECT * FROM people WHERE id = ?").bind(id).first()));
  if (!a || !b) throw new HttpError(404, "No such person");
  if (a.merged_into || b.merged_into) throw new HttpError(409, "One of them has already been merged into someone else");
  const { results } = await env.DB.prepare("SELECT photo_id FROM photo_people WHERE person_id = ? LIMIT 40").bind(from).all();
  if (results.length) {
    await applyPhotoEdits(env, device, results.map((r) => r.photo_id), { people: { remove: [from], add: [into] } }, { alerts: false }); // a merge moves existing tags: not news
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM photo_people WHERE person_id = ?").bind(from).first();
    if (left.n) return json({ remaining: left.n });
    // The last tags just moved: finish now. (Returning remaining: 0 here used to end the page's loop before the rest ran.)
  }
  const db = env.DB;
  // What moves outside the edit log, read before it moves, so a revert can move exactly that back.
  const [faces, points, faceNot, clusters, groups, tagEdits, mark] = (await db.batch([
    db.prepare("SELECT id FROM faces WHERE person_id = ?").bind(from),
    db.prepare("SELECT id FROM photo_points pt WHERE person_id = ? AND NOT EXISTS (SELECT 1 FROM photo_points o WHERE o.photo_id = pt.photo_id AND o.person_id = ?)").bind(from, into),
    db.prepare("SELECT face_id, EXISTS (SELECT 1 FROM face_not o WHERE o.face_id = n.face_id AND o.person_id = ?) AS had FROM face_not n WHERE person_id = ?").bind(into, from),
    db.prepare("SELECT id FROM face_clusters WHERE person_id = ?").bind(from),
    db.prepare("SELECT group_id, EXISTS (SELECT 1 FROM person_group_members o WHERE o.group_id = m.group_id AND o.person_id = ?) AS had FROM person_group_members m WHERE person_id = ?").bind(into, from),
    // The tag moves the earlier calls made (from → into on a photo, by this browser, still standing).
    db.prepare(`SELECT id FROM edits WHERE device_id = ? AND entity = 'photo' AND field = 'people' AND status != 'reverted' AND created_at > datetime('now', '-1 day')
      AND EXISTS (SELECT 1 FROM json_each(old_value) WHERE value = ?) AND NOT EXISTS (SELECT 1 FROM json_each(new_value) WHERE value = ?)
      AND EXISTS (SELECT 1 FROM json_each(new_value) WHERE value = ?)`).bind(device.id, from, from, into),
    db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM edits"),
  ])).map((r) => r.results);
  const filled = FILLED.filter((k) => b[k] == null && a[k] != null);
  // Every name of theirs goes into the kept person's Other names (nothing lost): their display name and full name at birth as "also
  // known as", their other names with their kinds. A name the kept person already goes by isn't repeated. It is an edit made after
  // `mark`, so a revert of the merge takes it back (recomputePeople).
  const have = new Set(allNames({ name: b.name, birth_name: b.birth_name, other_names: b.other_names }).map(foldName));
  const moved = cleanOthers([...cleanOthers(b.other_names), ...[a.name, a.birth_name].map((n) => ({ n, k: "aka" })), ...cleanOthers(a.other_names), ...cleanOthers(a.aliases ? a.aliases.split(/\s*,\s*/).map((n) => ({ n, k: "aka" })) : [])]
    .filter((o, i) => i < cleanOthers(b.other_names).length || !have.has(foldName(o.n))));
  await applyPersonEdit(env, device, into, "other_names", moved);
  // Their biography goes with them: it becomes the kept person's, or is added to theirs under "From <name>" (an edit after `mark`, so a revert of the merge takes it back).
  if (a.bio?.trim()) {
    const merged = b.bio?.trim() ? `${b.bio.trimEnd()}\n\n## From ${a.name}\n\n${a.bio.trim()}` : a.bio;
    if (merged.length <= MAX_LEN) {
      await saveBio(env, device, into, { body: merged });
    }
  }
  await env.DB.batch([
    env.DB.prepare("UPDATE people SET hidden = 1, merged_into = ? WHERE id = ?").bind(into, from),
    env.DB.prepare("UPDATE faces SET person_id = ? WHERE person_id = ?").bind(into, from),
    // Their points too (where both were marked on one photo, the kept person's point stays).
    env.DB.prepare("UPDATE OR IGNORE photo_points SET person_id = ? WHERE person_id = ?").bind(into, from),
    env.DB.prepare("INSERT OR IGNORE INTO face_not (face_id, person_id, device_id, created_at) SELECT face_id, ?, device_id, created_at FROM face_not WHERE person_id = ?").bind(into, from),
    env.DB.prepare("DELETE FROM face_not WHERE person_id = ?").bind(from),
    env.DB.prepare("UPDATE people SET cover_face_id = ? WHERE id = ? AND cover_face_id IS NULL").bind(a.cover_face_id, into),
    env.DB.prepare("UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'faces_n'"), // regroup around the merged names
    env.DB.prepare("UPDATE face_clusters SET person_id = ? WHERE person_id = ?").bind(into, from),
    env.DB.prepare("INSERT OR IGNORE INTO person_group_members (group_id, person_id) SELECT group_id, ? FROM person_group_members WHERE person_id = ?").bind(into, from),
    env.DB.prepare("DELETE FROM person_group_members WHERE person_id = ?").bind(from),
    env.DB.prepare(`UPDATE people SET born_text = COALESCE(born_text, (SELECT born_text FROM people WHERE id = ?)), born_from = COALESCE(born_from, (SELECT born_from FROM people WHERE id = ?)),
      born_to = COALESCE(born_to, (SELECT born_to FROM people WHERE id = ?)), died_text = COALESCE(died_text, (SELECT died_text FROM people WHERE id = ?)),
      died_from = COALESCE(died_from, (SELECT died_from FROM people WHERE id = ?)), died_to = COALESCE(died_to, (SELECT died_to FROM people WHERE id = ?)),
      sex = COALESCE(sex, (SELECT sex FROM people WHERE id = ?)), ext_ref = COALESCE(ext_ref, (SELECT ext_ref FROM people WHERE id = ?)) WHERE id = ?`).bind(from, from, from, from, from, from, from, from, into),
    forgetCachedJson(env.DB, "family"),
    bumpRev(env.DB),
    forgetCachedJson(env.DB, "people"),
    forgetCachedJson(env.DB, "collections"),
  ]);
  // Whoever follows them (or said "this is me") now follows the kept person, so their news doesn't silently stop (alertprefs.js).
  const alerts = await moveAlertPerson(env, from, into);
  // Their family links move to the kept person as edits, after they're hidden (so their own links no longer count).
  const skipped = await moveLinks(env, device, from, into);
  await moveCircles(env, device, from, into); // and the groups they're in or tied to
  // The merge's own edits since `mark` (the alias change, links and groups moved), plus the earlier calls' tag moves.
  const { results: own } = await db.prepare("SELECT id FROM edits WHERE id > ? AND device_id = ?").bind(mark[0].id, device.id).all();
  const record = {
    into, name: b.name, from_name: a.name, edits: [...ints(tagEdits, "id"), ...ints(own, "id")],
    faces: ints(faces, "id"), points: ints(points, "id"), clusters: ints(clusters, "id"),
    face_not: faceNot.map((r) => [r.face_id, r.had ? 1 : 0]), groups: groups.map((r) => [r.group_id, r.had ? 1 : 0]),
    alerts,
    filled, cover: b.cover_face_id == null && a.cover_face_id != null ? a.cover_face_id : null,
  };
  await db.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('person', ?, 'merged', 'null', ?, ?, ?, ?)")
    .bind(from, JSON.stringify(record), device.id, device.name, editStatus(device)).run();
  return json({ remaining: 0, ...(skipped.length ? { skipped } : {}) });
}

/**
 * Take merges back (edits: rows of `edits` with field 'merged', already marked reverted): the hidden person comes back
 * and gets back what the merge moved to the kept person, where it is still there (anything changed since stays as it
 * is). With `withEdits`, the merge's own edits (tag moves, the alias change, links and groups) are reverted too, through
 * `revert` (admin.js's revertEdits); a device's "Revert all" leaves them out, because it reverts them itself.
 * Faces, points and face groups named or moved after the merge are left with the kept person.
 */
export async function unmergePeople(env, edits, { withEdits = false, revert = null } = {}) {
  const db = env.DB;
  for (const e of edits) {
    const r = parseJson(e.new_value, null);
    if (!r?.into) continue;
    const from = e.entity_id, into = r.into;
    const J = (v) => JSON.stringify(v || []); // id lists go in as one JSON value (D1 limits bound values per statement)
    const back = (table, col, ids) => ids?.length
      ? [db.prepare(`UPDATE ${table} SET ${col} = ? WHERE ${col} = ? AND id IN (SELECT value FROM json_each(?))`).bind(from, into, J(ids))] : [];
    const pairs = (list, had) => J((list || []).filter((x) => !!x[1] === had).map((x) => x[0]));
    const kept = await db.prepare("SELECT * FROM people WHERE id = ?").bind(into).first();
    const fromRow = await db.prepare("SELECT * FROM people WHERE id = ?").bind(from).first();
    await db.batch([
      db.prepare("UPDATE people SET merged_into = NULL WHERE id = ? AND merged_into = ?").bind(from, into),
      ...back("faces", "person_id", r.faces),
      ...back("photo_points", "person_id", r.points),
      ...back("face_clusters", "person_id", r.clusters),
      db.prepare("INSERT OR IGNORE INTO face_not (face_id, person_id) SELECT value, ? FROM json_each(?) WHERE value IN (SELECT id FROM faces)").bind(from, J((r.face_not || []).map((x) => x[0]))),
      db.prepare("DELETE FROM face_not WHERE person_id = ? AND face_id IN (SELECT value FROM json_each(?))").bind(into, pairs(r.face_not, false)),
      db.prepare("INSERT OR IGNORE INTO person_group_members (group_id, person_id) SELECT value, ? FROM json_each(?) WHERE value IN (SELECT id FROM person_groups)").bind(from, J((r.groups || []).map((x) => x[0]))),
      db.prepare("DELETE FROM person_group_members WHERE person_id = ? AND group_id IN (SELECT value FROM json_each(?))").bind(into, pairs(r.groups, false)),
      // Facts copied onto the kept person go again, where they still are what was copied.
      ...(kept && fromRow ? (r.filled || []).filter((k) => FILLED.includes(k) && kept[k] === fromRow[k]).map((k) => db.prepare(`UPDATE people SET ${k} = NULL WHERE id = ?`).bind(into)) : []),
      ...(r.cover != null ? [db.prepare("UPDATE people SET cover_face_id = NULL WHERE id = ? AND cover_face_id = ?").bind(into, r.cover)] : []),
      db.prepare("UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'faces_n'"),
      forgetCachedJson(db, "family"),
      forgetCachedJson(db, "collections"),
    ]);
    if (r.alerts) await moveAlertPerson(env, into, from, r.alerts); // only what this merge moved
    if (withEdits && revert && r.edits?.length) {
      const { results } = await db.prepare("SELECT * FROM edits WHERE status != 'reverted' AND id IN (SELECT value FROM json_each(?))").bind(J(r.edits)).all();
      await revert(env, results);
    }
  }
}

/**
 * POST /api/people/:id/delete — remove the person from every photo, then hide them. Done in chunks:
 * the client calls again while `remaining` > 0. Everything is a normal edit, so reverting the device's
 * edits on the admin page brings the person (and their photo tags) back. Trusted devices and admins only.
 */
export async function deletePerson(env, device, id) {
  if (device.status !== "trusted" && !device.is_admin) throw new HttpError(403, "Only trusted devices can delete people");
  const person = await env.DB.prepare("SELECT * FROM people WHERE id = ? AND hidden = 0").bind(id).first();
  if (!person) throw new HttpError(404, "No such person");
  const { results } = await env.DB.prepare("SELECT photo_id FROM photo_people WHERE person_id = ? LIMIT 40").bind(id).all();
  if (results.length) {
    await applyPhotoEdits(env, device, results.map((r) => r.photo_id), { people: { remove: [id] } });
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM photo_people WHERE person_id = ?").bind(id).first();
    if (left.n) return json({ remaining: left.n });
  }
  await env.DB.batch([
    env.DB.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('person', ?, 'deleted', 'false', 'true', ?, ?, ?)")
      .bind(id, device.id, device.name, editStatus(device)),
    env.DB.prepare("UPDATE people SET hidden = 1 WHERE id = ?").bind(id),
    env.DB.prepare("UPDATE faces SET person_id = NULL, status = 'detected' WHERE person_id = ?").bind(id),
    env.DB.prepare("UPDATE face_clusters SET person_id = NULL WHERE person_id = ?").bind(id),
    bumpRev(env.DB),
    forgetCachedJson(env.DB, "people"),
    forgetCachedJson(env.DB, "collections"),
    forgetCachedJson(env.DB, "family"), // their links drop out of the tree (and come back if the deletion is reverted)
  ]);
  return json({ remaining: 0 });
}

/**
 * GET /api/leaderboard — who has helped most: faces named, details added (dates, places, captions, tags, people typed in),
 * and photos uploaded. Every browser signed in under the same name counts as one person, and so do all the browsers in one device-sync group. Recomputed at most every 10 minutes.
 * Reverted edits don't count, and people added to a photo by naming a face count as the face, not twice. Details that came
 * with an upload (the camera's date and place, and whatever the uploader set for the whole batch) count as the upload, not
 * as details: they're the uploader's own edits made within two minutes of the photo arriving.
 */
export async function leaderboard(env) {
  const value = await cachedJson(env, "leaderboard", 10 * 60_000, async () => {
    // One person per sync group (src/sync.js: a person's own devices, joined with a code, by email or by the admin). An unpaired
    // browser whose name is held by exactly one group with a confirmed email counts as that group (VERIFIED_NAMES); every other
    // browser counts under its typed name, as before (same letters, capitals and end spaces ignored).
    // A group shows as its chosen name, else the name of its most recently active member.
    const eff = "COALESCE(m.sync_id, v.sync_id)";
    const who = `COALESCE('g:' || ${eff}, 'n:' || lower(trim(d.name)))`;
    const shown = `CASE WHEN ${eff} IS NULL THEN MAX(d.name) ELSE COALESCE(NULLIF(trim(s.name), ''),
      (SELECT x.name FROM devices x WHERE trim(COALESCE(x.name, '')) != '' AND x.id IN (SELECT xm.device_id FROM device_sync_members xm WHERE xm.sync_id = ${eff}) ORDER BY x.last_seen DESC LIMIT 1)) END`;
    const top = (sql) => env.DB.prepare(`WITH ${VERIFIED_NAMES} SELECT name, n FROM (SELECT ${shown} AS name, COUNT(*) AS n ${sql} AND (${eff} IS NOT NULL OR trim(COALESCE(d.name, '')) != '') GROUP BY ${who})
      WHERE trim(COALESCE(name, '')) != '' ORDER BY n DESC LIMIT 10`);
    const PERSON = `LEFT JOIN device_sync_members m ON m.device_id = d.id LEFT JOIN vname v ON m.sync_id IS NULL AND v.k = lower(trim(d.name)) LEFT JOIN device_syncs s ON s.id = ${eff}`;
    // A people edit counts as the face's when it came within seconds of naming a face on that photo, or (naming a face in
    // a photo's details leaves its people to be saved with the other waiting details, a countdown that waits while
    // dialogs are open, so that save can come minutes later) when it adds the person a face there was named as.
    const [faces, meta, uploads] = await env.DB.batch([
      top(`FROM edits e JOIN devices d ON d.id = e.device_id ${PERSON} WHERE e.entity = 'face' AND e.status != 'reverted' AND json_extract(e.new_value, '$.s') = 'named'`),
      top(`FROM edits e JOIN devices d ON d.id = e.device_id ${PERSON} WHERE e.entity = 'photo' AND e.status != 'reverted'
        AND e.field IN ('caption', 'date_text', 'place', 'city', 'state', 'country', 'geo', 'people', 'tags')
        AND NOT EXISTS (SELECT 1 FROM photos p WHERE p.id = e.entity_id AND p.uploaded_by = e.device_id AND e.created_at <= datetime(p.uploaded_at, '+2 minutes'))
        AND NOT (e.field = 'people' AND EXISTS (SELECT 1 FROM faces f JOIN edits fe ON fe.entity = 'face' AND fe.entity_id = f.id
          WHERE f.photo_id = e.entity_id AND fe.device_id = e.device_id AND (
            fe.created_at BETWEEN datetime(e.created_at, '-5 seconds') AND datetime(e.created_at, '+5 seconds')
            OR (fe.created_at BETWEEN datetime(e.created_at, '-1 day') AND e.created_at
              AND json_extract(fe.new_value, '$.p') IN (SELECT value FROM json_each(e.new_value))
              AND json_extract(fe.new_value, '$.p') NOT IN (SELECT value FROM json_each(COALESCE(e.old_value, '[]')))))))`),
      top(`FROM photos p JOIN devices d ON d.id = p.uploaded_by ${PERSON} WHERE p.deleted_at IS NULL`),
    ]);
    return JSON.stringify({ faces: faces.results, details: meta.results, uploads: uploads.results });
  });
  return rawJson(value);
}
