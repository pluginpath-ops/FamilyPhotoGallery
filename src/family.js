// Family tree (issue #20): links between people (parent, partner, friend), life dates, and GEDCOM imports.
//
// Every change is an edit like the rest of the site: entity 'relation' (field 'link', value { s, l, st, en } or null for
// "not linked") or entity 'person' (fields 'born', 'died', 'sex', 'in_tree'). Reverting an edit, a browser's edits or a
// whole import recomputes the rows from the log (recomputeRelations here, recomputePeople in edits.js).
// Anyone who can tag can change links; imports are for the admin.
import { HttpError, json, body, placeholders, parseJson, cachedResponse, forgetCachedJson, runBatches } from "./util.js";
import { bumpRev, editStatus, checkRate, recomputePeople } from "./edits.js";
import { isNoOneName } from "../public/js/lib/noone.js";
import { requireAdmin, requireTrusted } from "./auth.js";
import { indexLinks, parentLinkProblem, orderPair, KINDS, SUBTYPES, lifeDate } from "../public/js/lib/family.js";
import { resolveRule, ruleClauses, cleanRule } from "../public/js/lib/group.js";
import { akaText, othersFromAliases } from "../public/js/lib/pnames.js";
import { safeBorn, safeNames, trustLevel, ownDates } from "./privacy.js";
import { familyCircles, recomputeCircles, CIRCLE_ENTITIES } from "./circles.js";
import { signal } from "./urgent.js";
import { cleanNewPeople, makePeople } from "./newpeople.js";

export const FAMILY_MS = 5 * 60_000;
const PERSON_FIELDS = ["born", "died", "sex", "in_tree"];
const MAX_IMPORT = 50;

const editStmt = (db, device, entity, id, field, old, next, batch = null) =>
  db.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, batch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(entity, id, field, JSON.stringify(old), JSON.stringify(next), device.id, device.name, editStatus(device), batch);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * GET /api/family — { links: [[id, kind, a, b, subtype, label, start, end]], people: [[id, born, died, sex, in_tree]],
 * dismissed: [[a, b]], circles, members, ties }: every live link between visible people, the people with any family
 * detail set, the pairs answered "Not related" to a suggestion, and the groups of friends and neighbours
 * (circles.js familyCircles). Cached like the people list. Trusted browsers and the admin only (requireTrusted): relations
 * between living people are not sent to a view-only visitor or an untrusted browser, so there is no trimmed copy of this
 * answer and nothing cached that could reach them.
 */
export async function getFamily(request, env, device) {
  requireTrusted(device);
  return cachedResponse(request, env, "family", FAMILY_MS, () => computeFamily(env));
}
/**
 * GET /api/people/:id/life — { born, died, sex, in_tree } of one person, for the Edit person dialog (no relations in it).
 * Born is cut to the year for a living person unless the caller is trusted or it is their own (privacy.js).
 */
export async function getLife(env, device, id) {
  const p = await env.DB.prepare("SELECT born_text, born_from, died_text, died_from, sex, in_tree, birth_name, other_names FROM people WHERE id = ? AND hidden = 0").bind(id).first();
  if (!p) throw new HttpError(404, "No such person");
  const level = trustLevel(device);
  const exempt = level === "untrusted" && (await ownDates(env, device)).has(id);
  return json({ born: safeBorn(p, level, exempt), died: p.died_text ?? null, sex: p.sex ?? null, in_tree: p.in_tree, ...(safeNames(p, level) || {}) });
}
export async function computeFamily(env) {
  const [{ results: links }, { results: people }, { results: dismissed }, groups] = await Promise.all([
    env.DB.prepare(`SELECT r.id, r.kind, r.a, r.b, r.subtype, r.label, r.start_text, r.end_text FROM relations r
      JOIN people pa ON pa.id = r.a AND pa.hidden = 0 JOIN people pb ON pb.id = r.b AND pb.hidden = 0
      WHERE r.live = 1 ORDER BY r.id`).all(),
    env.DB.prepare(`SELECT id, born_text, died_text, sex, in_tree FROM people
      WHERE hidden = 0 AND (born_text IS NOT NULL OR died_text IS NOT NULL OR sex IS NOT NULL OR in_tree = 0)`).all(),
    env.DB.prepare("SELECT a, b FROM family_dismissals WHERE live = 1 ORDER BY id").all(),
    familyCircles(env.DB),
  ]);
  return JSON.stringify({
    links: links.map((r) => [r.id, r.kind, r.a, r.b, r.subtype, r.label, r.start_text, r.end_text]),
    people: people.map((p) => [p.id, p.born_text, p.died_text, p.sex, p.in_tree]),
    dismissed: dismissed.map((r) => [r.a, r.b]), // suggested pairs answered "Not related" (lib/suggest.js)
    ...groups,
  });
}

// ---------- links ----------
const valueOf = (row) => ({ s: row.subtype ?? null, l: row.label ?? null, st: row.start_text ?? null, en: row.end_text ?? null });
const text = (v, max) => { const s = String(v ?? "").trim().replace(/\s+/g, " ").slice(0, max); return s || null; };

/** A link from a request or an import: { kind, a, b, value } with the pair ordered, or an HttpError. */
export function cleanLink(l) {
  if (!KINDS.includes(l?.kind)) throw new HttpError(400, "kind must be parent, partner or friend");
  let a = Number(l.a), b = Number(l.b);
  if (!Number.isInteger(a) || !Number.isInteger(b)) throw new HttpError(400, "Who? a and b must be people");
  if (a === b) throw new HttpError(400, "Pick two different people");
  [a, b] = orderPair(l.kind, a, b);
  if (l.remove) return { kind: l.kind, a, b, value: null };
  const subs = SUBTYPES[l.kind];
  const s = subs.length ? (subs.includes(l.subtype) ? l.subtype : subs[0]) : null;
  return {
    kind: l.kind, a, b,
    value: { s, l: l.kind === "friend" ? text(l.label, 60) : null, st: l.kind === "partner" ? text(l.start, 80) : null, en: l.kind === "partner" ? text(l.end, 80) : null },
  };
}

/**
 * Make each link (cleanLink's shape) what it says, as edits. A parent link that breaks the rules (a third parent, a
 * loop) fails the call when it's the only one, and is skipped with a reason in an import. With `atomic` (a set saved
 * from the family editor) any problem fails the whole call and the edits are written in one transaction: all or none.
 * Removals count first, so a set can swap one parent for another. `fresh` (newpeople.js): people named for the first time in this
 * save, whose stand-in ids are in `list`; they are made once everything has been checked.
 * Returns { changed, skipped: [{ kind, a, b, why }], ids: [relation ids, in order] }.
 */
export async function applyLinks(env, device, list, { batch = null, rateLimit = true, skipBad = false, atomic = false, fresh = new Map() } = {}) {
  const db = env.DB;
  if (!list.length) return { changed: 0, skipped: [], ids: [] };
  let pids = [...new Set(list.flatMap((l) => [l.a, l.b]))];
  const [{ results: found }, { results: parents }, { results: existing }] = await Promise.all([
    db.prepare(`SELECT id FROM people WHERE hidden = 0 AND id IN (${placeholders(pids.length)})`).bind(...pids).all(),
    db.prepare(`SELECT r.id, r.a, r.b FROM relations r JOIN people pa ON pa.id = r.a AND pa.hidden = 0 JOIN people pb ON pb.id = r.b AND pb.hidden = 0
      WHERE r.kind = 'parent' AND r.live = 1`).all(),
    db.prepare(`SELECT * FROM relations WHERE a IN (${placeholders(pids.length)}) AND b IN (${placeholders(pids.length)})`).bind(...pids, ...pids).all(),
  ]);
  const ok = new Set([...found.map((r) => r.id), ...fresh.keys()]);
  const ix = indexLinks(parents.map((r) => [r.id, "parent", r.a, r.b]));
  const key = (l) => `${l.kind}:${l.a}:${l.b}`;
  const rows = new Map(existing.map((r) => [key(r), r]));
  for (const l of list) {
    if (l.kind !== "parent" || l.value || !rows.get(key(l))?.live) continue;
    for (const [map, k, v] of [[ix.parents, l.b, l.a], [ix.children, l.a, l.b]]) if (map.has(k)) map.set(k, map.get(k).filter((x) => x.id !== v));
  }
  const skipped = [], todo = [];
  for (const l of list) {
    const why = !ok.has(l.a) || !ok.has(l.b) ? "No such person"
      : l.value && l.kind === "parent" && !(rows.get(key(l))?.live) ? parentLinkProblem(ix, l.a, l.b) : null;
    if (why) {
      if ((list.length === 1 || atomic) && !skipBad) throw new HttpError(why === "No such person" ? 404 : 409, atomic ? `${await names(db, [l.a, l.b], fresh)}: ${why}` : why);
      skipped.push({ kind: l.kind, a: l.a, b: l.b, why });
      continue;
    }
    const row = rows.get(key(l));
    const old = row?.live ? valueOf(row) : null;
    if (same(old, l.value)) { todo.push({ l, row, old, noop: true }); continue; }
    if (l.kind === "parent" && l.value && !old) {
      // Later links in this call are checked against this one too.
      for (const [map, k, v] of [[ix.parents, l.b, l.a], [ix.children, l.a, l.b]]) { if (!map.has(k)) map.set(k, []); map.get(k).push({ id: v }); }
    }
    todo.push({ l, row, old });
  }
  const changes = todo.filter((t) => !t.noop);
  if (changes.length) {
    const refs = [...new Set(changes.flatMap(({ l }) => [l.a, l.b]).filter((x) => fresh.has(x)))];
    if (rateLimit) await checkRate(env, device, changes.length + refs.length);
    if (refs.length) {
      const made = await makePeople(env, device, fresh, refs, batch), at = (x) => made.get(x) ?? x;
      for (const t of changes) { const [a, b] = orderPair(t.l.kind, at(t.l.a), at(t.l.b)); t.l = { ...t.l, a, b }; }
      pids = [...new Set(pids.map(at))];
    }
    const missing = changes.filter((t) => !t.row);
    if (missing.length) {
      await runBatches(db, missing.map((t) => db.prepare("INSERT OR IGNORE INTO relations (kind, a, b, live, created_by) VALUES (?, ?, ?, 0, ?)").bind(t.l.kind, t.l.a, t.l.b, device.id)));
      const { results: made } = await db.prepare(`SELECT * FROM relations WHERE a IN (${placeholders(pids.length)}) AND b IN (${placeholders(pids.length)})`).bind(...pids, ...pids).all();
      for (const r of made) rows.set(key(r), r);
      for (const t of missing) t.row = rows.get(key(t.l));
    }
    const stmts = changes.flatMap(({ l, row, old }) => [
      editStmt(db, device, "relation", row.id, "link", old, l.value, batch),
      db.prepare("UPDATE relations SET live = ?, subtype = ?, label = ?, start_text = ?, end_text = ? WHERE id = ?")
        .bind(l.value ? 1 : 0, l.value?.s ?? row.subtype ?? null, l.value?.l ?? null, l.value?.st ?? null, l.value?.en ?? null, row.id),
    ]);
    const all = [...stmts, bumpRev(db), forgetCachedJson(db, "family"), forgetCachedJson(db, "together")];
    if (atomic) await db.batch(all); else await runBatches(db, all, 50);
  }
  return { changed: changes.length, skipped, ids: todo.map((t) => t.row?.id ?? rows.get(key(t.l))?.id ?? null) };
}

/**
 * After merging `from` into `into`: each of from's live links becomes the same link on `into`, as an edit (a removed
 * link of into's is brought back, not blocked by). A link into already has keeps into's details; one between the two
 * of them is dropped; a parent link that would break the rules (a third parent, a loop) is skipped. Returns the
 * skipped ones: [{ kind, a, b, why }].
 */
export async function moveLinks(env, device, from, into) {
  const db = env.DB;
  const { results } = await db.prepare("SELECT * FROM relations WHERE live = 1 AND (a = ? OR b = ?)").bind(from, from).all();
  const { results: mine } = await db.prepare("SELECT kind, a, b FROM relations WHERE live = 1 AND (a = ? OR b = ?)").bind(into, into).all();
  const has = new Set(mine.map((r) => `${r.kind}:${r.a}:${r.b}`));
  const list = [];
  for (const r of results) {
    const other = r.a === from ? r.b : r.a;
    if (other === into) continue;
    const [a, b] = orderPair(r.kind, r.a === from ? into : other, r.b === from ? into : other);
    if (has.has(`${r.kind}:${a}:${b}`)) continue;
    list.push({ kind: r.kind, a, b, value: valueOf(r) });
  }
  if (!list.length) return [];
  const r = await applyLinks(env, device, list, { rateLimit: false, skipBad: true });
  return r.skipped;
}

const names = async (db, ids, fresh = new Map()) => {
  const { results } = await db.prepare(`SELECT id, name FROM people WHERE id IN (${placeholders(ids.length)})`).bind(...ids).all();
  return ids.map((id) => fresh.get(id) || results.find((r) => r.id === id)?.name || `#${id}`).join(" and ");
};
export const MAX_LINK_SET = 50;

/**
 * POST /api/family/links { kind, a, b, subtype?, label?, start?, end?, remove? } — add, change or remove one link; or
 * { links: [those], people?: [{ ref, name }] } — the family editor's whole set, with anyone it names for the first time (newpeople.js),
 * saved together (all or none) as one batch in the edit log.
 */
export async function setLink(request, env, device) {
  requireTrusted(device);
  const b = await body(request);
  if (!Array.isArray(b.links)) {
    const r = await applyLinks(env, device, [cleanLink(b)]);
    return json({ ok: true, changed: r.changed > 0, id: r.ids[0] });
  }
  if (b.links.length > MAX_LINK_SET) throw new HttpError(400, `At most ${MAX_LINK_SET} changes at once`);
  const list = [...new Map(b.links.map(cleanLink).map((l) => [`${l.kind}:${l.a}:${l.b}`, l])).values()]; // the last word on each pair
  const batch = `fam-${crypto.randomUUID()}`;
  const r = await applyLinks(env, device, list, { batch, atomic: true, fresh: cleanNewPeople(b.people) });
  return json({ ok: true, changed: r.changed, batch: r.changed ? batch : null });
}

/** Recompute links from their edit history (after a revert): the latest edit not reverted, else the first one's old value. */
export async function recomputeRelations(env, ids) {
  if (!ids.length) return;
  const db = env.DB;
  const { results } = await db.prepare(`SELECT entity_id, old_value, new_value, status FROM edits WHERE entity = 'relation' AND entity_id IN (${placeholders(ids.length)}) ORDER BY id`).bind(...ids).all();
  const state = new Map();
  for (const e of results) {
    const s = state.get(e.entity_id) || { first: e, last: null };
    if (e.status !== "reverted") s.last = e;
    state.set(e.entity_id, s);
  }
  const stmts = [];
  for (const [id, s] of state) {
    const v = parseJson(s.last ? s.last.new_value : s.first.old_value, null);
    stmts.push(v
      ? db.prepare("UPDATE relations SET live = 1, subtype = ?, label = ?, start_text = ?, end_text = ? WHERE id = ?").bind(v.s ?? null, v.l ?? null, v.st ?? null, v.en ?? null, id)
      : db.prepare("UPDATE relations SET live = 0 WHERE id = ?").bind(id));
  }
  await runBatches(db, [...stmts, bumpRev(db), forgetCachedJson(db, "family"), forgetCachedJson(db, "together")], 50);
}

// ---------- suggestions (lib/suggest.js works them out in the browser) ----------
// A safety net only: tagging (forgetPhotoLists) and link changes clear it, so a list worked out before people were tagged
// together (an empty one, on a new site) never hides their suggestion for hours.
export const TOGETHER_MS = 6 * 60 * 60_000;
const TOGETHER_MAX_TAGGED = 10; // a photo with more people tagged (a class, a reunion) says little about any one pair
const TOGETHER_MAX_PAIRS = 5000;

/**
 * GET /api/family/together — [[a, b, n]] (a < b): pairs of visible people tagged together in at least 2 photos (not in
 * the trash, at most 10 people tagged), where at least one of the two has no link at all (a friend link counts: lib/suggest.js).
 * Strongest first, at most 5,000. One aggregation, kept until tags or links change (forgetPhotoLists, applyLinks);
 * dismissals are filtered in the browser from /api/family.
 */
export async function getTogether(request, env, device) {
  requireTrusted(device);
  return cachedResponse(request, env, "together", TOGETHER_MS, () => computeTogether(env));
}
export async function computeTogether(env) {
  const { results } = await env.DB.prepare(`
    WITH placed AS (SELECT a AS id FROM relations WHERE live = 1 UNION SELECT b FROM relations WHERE live = 1),
    small AS (SELECT pp.photo_id FROM photo_people pp JOIN photos p ON p.id = pp.photo_id AND p.deleted_at IS NULL
      GROUP BY pp.photo_id HAVING COUNT(*) BETWEEN 2 AND ?1)
    SELECT x.person_id AS a, y.person_id AS b, COUNT(*) AS n
    FROM small s JOIN photo_people x ON x.photo_id = s.photo_id JOIN photo_people y ON y.photo_id = s.photo_id AND y.person_id > x.person_id
    JOIN people pa ON pa.id = x.person_id AND pa.hidden = 0 AND pa.in_tree = 1
    JOIN people pb ON pb.id = y.person_id AND pb.hidden = 0 AND pb.in_tree = 1
    WHERE x.person_id NOT IN (SELECT id FROM placed) OR y.person_id NOT IN (SELECT id FROM placed)
    GROUP BY x.person_id, y.person_id HAVING COUNT(*) >= 2
    ORDER BY n DESC, a, b LIMIT ?2`).bind(TOGETHER_MAX_TAGGED, TOGETHER_MAX_PAIRS).all();
  return JSON.stringify(results.map((r) => [r.a, r.b, r.n]));
}

/**
 * POST /api/family/dismiss { a, b, undo? } — answer a suggestion "Not related" (or take that back: the toast's Undo), for
 * everyone on the site. One edit (entity 'dismissal', field 'dismissed', true or null) on a row kept for the pair, so
 * the Edit log shows it and Revert brings the suggestion back. Anyone who can tag, as with links.
 */
export async function dismissSuggestion(request, env, device) {
  requireTrusted(device);
  const b = await body(request);
  let x = Number(b.a), y = Number(b.b);
  if (!Number.isInteger(x) || !Number.isInteger(y) || x === y) throw new HttpError(400, "Pick two different people");
  if (x > y) [x, y] = [y, x];
  const db = env.DB;
  const { results: found } = await db.prepare("SELECT id FROM people WHERE hidden = 0 AND id IN (?, ?)").bind(x, y).all();
  if (found.length !== 2) throw new HttpError(404, "No such person");
  const next = b.undo ? null : true;
  let row = await db.prepare("SELECT * FROM family_dismissals WHERE a = ? AND b = ?").bind(x, y).first();
  const old = row?.live ? true : null;
  if (old === next) return json({ ok: true, changed: false });
  await checkRate(env, device, 1);
  if (!row) row = await db.prepare("INSERT INTO family_dismissals (a, b, live, created_by) VALUES (?, ?, 0, ?) ON CONFLICT (a, b) DO UPDATE SET a = a RETURNING *").bind(x, y, device.id).first();
  const [edit] = await db.batch([
    db.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('dismissal', ?, 'dismissed', ?, ?, ?, ?, ?) RETURNING id")
      .bind(row.id, JSON.stringify(old), JSON.stringify(next), device.id, device.name, editStatus(device)),
    db.prepare("UPDATE family_dismissals SET live = ? WHERE id = ?").bind(next ? 1 : 0, row.id),
    bumpRev(db), forgetCachedJson(db, "family"),
  ]);
  return json({ ok: true, changed: true, edit: edit.results[0]?.id ?? null });
}

/** After a revert: each dismissal is what its latest edit not reverted says, else what its first edit found. */
export async function recomputeDismissals(env, ids) {
  if (!ids.length) return;
  const db = env.DB;
  const { results } = await db.prepare(`SELECT entity_id, old_value, new_value, status FROM edits WHERE entity = 'dismissal' AND entity_id IN (${placeholders(ids.length)}) ORDER BY id`).bind(...ids).all();
  const state = new Map();
  for (const e of results) {
    const s = state.get(e.entity_id) || { first: e, last: null };
    if (e.status !== "reverted") s.last = e;
    state.set(e.entity_id, s);
  }
  const stmts = [...state].map(([id, s]) => db.prepare("UPDATE family_dismissals SET live = ? WHERE id = ?").bind(parseJson(s.last ? s.last.new_value : s.first.old_value, null) ? 1 : 0, id));
  await runBatches(db, [...stmts, bumpRev(db), forgetCachedJson(db, "family")], 50);
}

// ---------- people ----------
/** The stored value of a person's family field, as its edits record it. */
function personValue(p, field) {
  if (field === "born" || field === "died") return p[`${field}_text`] ?? null;
  if (field === "sex") return p.sex ?? null;
  return !!p.in_tree;
}
function cleanPersonValue(field, v) {
  if (field === "born" || field === "died") return lifeDate(v)?.text ?? null;
  if (field === "sex") return /^f/i.test(String(v ?? "")) ? "F" : /^m/i.test(String(v ?? "")) ? "M" : null;
  return v !== false && v !== 0 && v !== "0";
}
/** Columns a person's family field sets, from its value. */
export function personColumns(field, v) {
  if (field === "born" || field === "died") {
    const d = lifeDate(v);
    return { [`${field}_text`]: d?.text ?? null, [`${field}_from`]: d?.from ?? null, [`${field}_to`]: d?.to ?? null };
  }
  if (field === "sex") return { sex: v ?? null };
  return { in_tree: v === false ? 0 : 1 };
}

/** Statements that set one family field of person `p` (a people row), or [] when it's unchanged. */
function personFieldStatements(db, device, p, field, raw, batch) {
  const old = personValue(p, field), next = cleanPersonValue(field, raw);
  if (same(old, next)) return [];
  const cols = personColumns(field, next);
  return [
    editStmt(db, device, "person", p.id, field, old, next, batch),
    db.prepare(`UPDATE people SET ${Object.keys(cols).map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).bind(...Object.values(cols), p.id),
  ];
}

/** POST /api/people/:id with born / died / sex / in_tree (the rest of that route is in people.js). Birth and death dates are trusted-only. */
export async function editPersonFamily(env, device, id, b, { ctx = null, request = null } = {}) {
  const fields = PERSON_FIELDS.filter((f) => b[f] !== undefined);
  if (!fields.length) return 0;
  if (fields.includes("born") || fields.includes("died")) requireTrusted(device);
  const p = await env.DB.prepare("SELECT * FROM people WHERE id = ? AND hidden = 0").bind(id).first();
  if (!p) throw new HttpError(404, "No such person");
  const bornStmts = fields.includes("born") ? personFieldStatements(env.DB, device, p, "born", b.born, null) : [];
  const otherStmts = fields.filter((f) => f !== "born").flatMap((f) => personFieldStatements(env.DB, device, p, f, b[f], null));
  const stmts = [...bornStmts, ...otherStmts];
  if (!stmts.length) return 0;
  await checkRate(env, device, stmts.length / 2);
  await env.DB.batch([...stmts, bumpRev(env.DB), forgetCachedJson(env.DB, "family")]);
  if (bornStmts.length && !device.is_admin) await signal(env, ctx, request, "birthdate", { deviceId: device.id });
  return stmts.length / 2;
}

// ---------- GEDCOM import (the file is read in the browser: public/js/lib/gedcom.js) ----------
const cleanBatch = (b) => { const s = String(b ?? ""); if (!/^(ged|fam)-[0-9a-z-]{6,60}$/.test(s)) throw new HttpError(400, "Bad import id"); return s; };
const cleanTag = (t) => String(t ?? "").replace(/[^\w.-]/g, "").slice(0, 40) || "ged";

/**
 * POST /api/admin/family/import/people { batch, tag, people: [{ ref, id?, name?, aliases?, born?, died?, sex? }] }
 * Each person is matched (id), found again from an earlier import of the same file (ref), or added with no photo.
 * Their dates and sex are filled in only where the site has none: what the family typed here wins.
 * Returns { ids: { ref: person id } }.
 */
export async function importPeople(request, env, device) {
  requireAdmin(device);
  const b = await body(request);
  const batch = cleanBatch(b.batch), tag = cleanTag(b.tag);
  const list = Array.isArray(b.people) ? b.people : [];
  if (list.length > MAX_IMPORT) throw new HttpError(400, `At most ${MAX_IMPORT} people per request`);
  const db = env.DB;
  const refOf = (p) => `${tag}:${String(p.ref ?? "").slice(0, 80)}`;
  const wanted = list.filter((p) => Number.isInteger(p.id)).map((p) => p.id);
  const refs = list.map(refOf);
  const [{ results: byId }, { results: byRef }] = await Promise.all([
    wanted.length ? db.prepare(`SELECT * FROM people WHERE hidden = 0 AND id IN (${placeholders(wanted.length)})`).bind(...wanted).all() : { results: [] },
    refs.length ? db.prepare(`SELECT * FROM people WHERE hidden = 0 AND ext_ref IN (${placeholders(refs.length)})`).bind(...refs).all() : { results: [] },
  ]);
  const rowById = new Map(byId.map((r) => [r.id, r])), rowByRef = new Map(byRef.map((r) => [r.ext_ref, r]));
  const ids = {}, stmts = [];
  let created = 0;
  for (const p of list) {
    const ref = refOf(p);
    let row = Number.isInteger(p.id) ? rowById.get(p.id) : rowByRef.get(ref);
    if (Number.isInteger(p.id) && !row) throw new HttpError(404, `No such person: ${p.id}`);
    if (!row) {
      const name = text(p.name, 100);
      if (!name) throw new HttpError(400, "Name required");
      if (isNoOneName(name)) throw new HttpError(400, "That name is kept for photos with nobody to name");
      // The person and their "create" edit go in together, so undoing the import always finds everyone it added.
      const [made] = await db.batch([
        db.prepare("INSERT INTO people (name, aliases, other_names, created_by, ext_ref) VALUES (?, ?, ?, ?, ?) RETURNING *").bind(name, akaText(othersFromAliases(p.aliases)), JSON.stringify(othersFromAliases(p.aliases)), device.id, ref),
        db.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, batch) VALUES ('person', last_insert_rowid(), 'create', ?, ?, ?, ?, ?, ?)")
          .bind(JSON.stringify(null), JSON.stringify(name), device.id, device.name, editStatus(device), batch),
      ]);
      row = made.results[0];
      created++;
    } else if (!row.ext_ref) {
      // An edit like any other, so undoing the import forgets the match too (and a re-import asks afresh).
      stmts.push(editStmt(db, device, "person", row.id, "ext_ref", null, ref, batch),
        db.prepare("UPDATE people SET ext_ref = ? WHERE id = ? AND ext_ref IS NULL").bind(ref, row.id));
    }
    ids[String(p.ref)] = row.id;
    for (const f of ["born", "died", "sex"]) if (p[f] && personValue(row, f) === null) stmts.push(...personFieldStatements(db, device, row, f, p[f], batch));
  }
  await runBatches(db, [...stmts, bumpRev(db), forgetCachedJson(db, "family"), forgetCachedJson(db, "people")], 50);
  return json({ ids, created });
}

/** POST /api/admin/family/import/links { batch, links: [{ kind, a, b, subtype?, label?, start?, end? }] } (person ids). */
export async function importLinks(request, env, device) {
  requireAdmin(device);
  const b = await body(request);
  const batch = cleanBatch(b.batch);
  const list = Array.isArray(b.links) ? b.links : [];
  if (list.length > MAX_IMPORT) throw new HttpError(400, `At most ${MAX_IMPORT} links per request`);
  const clean = [], skipped = [];
  for (const l of list) { try { clean.push(cleanLink(l)); } catch (e) { skipped.push({ ...l, why: e.message }); } }
  const r = await applyLinks(env, device, clean, { batch, rateLimit: false });
  return json({ changed: r.changed, skipped: [...skipped, ...r.skipped] });
}

/** GET /api/admin/family/refs — [[person id, ext_ref]] for everyone imported before, to match them again. */
export async function importedRefs(env, device) {
  requireAdmin(device);
  const { results } = await env.DB.prepare("SELECT id, ext_ref FROM people WHERE hidden = 0 AND ext_ref IS NOT NULL").all();
  return json(results.map((r) => [r.id, r.ext_ref]));
}

/** GET /api/admin/family/imports — each import: when, by whom, people added, links made, and whether it was undone. */
export async function listImports(env, device) {
  requireAdmin(device);
  const { results } = await env.DB.prepare(`SELECT batch, MIN(created_at) AS at, MIN(author_name) AS who,
      SUM(entity = 'person' AND field = 'create') AS people, SUM(entity = 'relation') AS links,
      SUM(status != 'reverted') AS live FROM edits WHERE batch LIKE 'ged-%' GROUP BY batch ORDER BY at DESC LIMIT 50`).all();
  return json(results);
}

/** POST /api/admin/family/import/undo { batch } — revert a whole import (or one save of the family editor), in chunks: call again while `remaining` > 0. */
export async function undoImport(request, env, device) {
  requireAdmin(device);
  const batch = cleanBatch((await body(request)).batch);
  const db = env.DB;
  const { results } = await db.prepare("SELECT DISTINCT entity, entity_id FROM edits WHERE batch = ? AND status != 'reverted' LIMIT 200").bind(batch).all();
  const people = results.filter((r) => r.entity === "person").map((r) => r.entity_id), links = results.filter((r) => r.entity === "relation").map((r) => r.entity_id);
  const stmts = [];
  if (people.length) stmts.push(db.prepare(`UPDATE edits SET status = 'reverted' WHERE batch = ? AND entity = 'person' AND entity_id IN (${placeholders(people.length)})`).bind(batch, ...people));
  if (links.length) stmts.push(db.prepare(`UPDATE edits SET status = 'reverted' WHERE batch = ? AND entity = 'relation' AND entity_id IN (${placeholders(links.length)})`).bind(batch, ...links));
  const circles = CIRCLE_ENTITIES.map((entity) => [entity, results.filter((r) => r.entity === entity).map((r) => r.entity_id)]).filter(([, ids]) => ids.length);
  for (const [entity, ids] of circles) stmts.push(db.prepare(`UPDATE edits SET status = 'reverted' WHERE batch = ? AND entity = ? AND entity_id IN (${placeholders(ids.length)})`).bind(batch, entity, ...ids));
  if (stmts.length) await db.batch(stmts);
  await recomputeRelations(env, links);
  for (const [entity, ids] of circles) await recomputeCircles(env, entity, ids);
  await recomputePeople(env, people);
  const left = await db.prepare("SELECT COUNT(*) AS n FROM edits WHERE batch = ? AND status != 'reverted'").bind(batch).first();
  return json({ remaining: left.n });
}

// ---------- groups as rules (issue #20; the same groups serve alerts, issue #6) ----------
/** The live parent, partner and friend links as an index, for working out a rule. One query. */
export async function linkIndex(env) {
  const { results } = await env.DB.prepare(`SELECT r.id, r.kind, r.a, r.b FROM relations r
    JOIN people pa ON pa.id = r.a AND pa.hidden = 0 JOIN people pb ON pb.id = r.b AND pb.hidden = 0 WHERE r.live = 1`).all();
  return indexLinks(results.map((r) => [r.id, r.kind, r.a, r.b]));
}

/** Everyone a rule stands for right now: a Set of person ids (resolveRule, with the links read from the database, or from `ix` when the caller already has them: the alerts sweep reads them once per run). */
export async function peopleInRule(env, rule, ix) {
  const r = cleanRule(rule);
  return r ? resolveRule(r.branches.length || r.partners ? ix || (await linkIndex(env)) : indexLinks([]), r) : new Set();
}

/** A rule as its separate parts (one Set per person and per branch), for "all together". */
export async function peopleClauses(env, rule) {
  const r = cleanRule(rule);
  return r ? ruleClauses(await linkIndex(env), r) : [];
}

/** Everyone in a saved people group: its hand-picked people plus whatever its rule stands for. null if there is no such group. */
export async function peopleInGroup(env, groupId, ix) {
  const g = await env.DB.prepare("SELECT rule FROM person_groups WHERE id = ?").bind(groupId).first();
  if (!g) return null;
  const { results } = await env.DB.prepare("SELECT person_id FROM person_group_members WHERE group_id = ?").bind(groupId).all();
  return peopleInRule(env, { ...parseJson(g.rule, {}), people: results.map((r) => r.person_id) }, ix);
}
