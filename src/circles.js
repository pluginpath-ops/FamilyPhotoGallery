// Groups of people who aren't blood or marriage family: "The Smiths" · neighbours (issue #20,
// docs/plans/non-tree-relations.md). "Circle" is the code's name; on screen they are "connections".
//
// A group, each membership and each tie is its own row, and every change is an edit:
//   entity 'circle'        field 'circle'  { n: name, l: label } | null (the group ended)
//   entity 'circle_member' field 'member'  { r: role } | null (out of the group)
//   entity 'circle_tie'    field 'tie'     { h: household? } | null (untied)
// Rows are never deleted, so a revert (recomputeCircles) can bring anything back. Ending a group or a membership never
// touches the people, their photos or their tags. Anyone who can tag can change groups, as with links.
import { HttpError, json, body, placeholders, parseJson, forgetCachedJson, runBatches } from "./util.js";
import { bumpRev, editStatus, checkRate } from "./edits.js";
import { applyLinks, cleanLink } from "./family.js";
import { requireTrusted } from "./auth.js";
import { cleanNewPeople, makePeople } from "./newpeople.js";

export const MAX_CIRCLE_SET = 60;
const text = (v, max) => { const s = String(v ?? "").trim().replace(/\s+/g, " ").slice(0, max); return s || null; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const editStmt = (db, device, entity, id, field, old, next, batch) =>
  db.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, batch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(entity, id, field, JSON.stringify(old), JSON.stringify(next), device.id, device.name, editStatus(device), batch);

/**
 * The live groups for GET /api/family: circles [[id, name, label]], members [[id, circle, person, role]],
 * ties [[id, circle, member | null, person, household 0/1]]. Hidden people drop out; so does a group nobody visible is
 * in, and a tie from a member who has left.
 */
export async function familyCircles(db) {
  const [{ results: circles }, { results: members }, { results: ties }] = await Promise.all([
    db.prepare(`SELECT c.id, c.name, c.label FROM circles c WHERE c.live = 1 AND EXISTS (SELECT 1 FROM circle_members m
      JOIN people p ON p.id = m.person_id AND p.hidden = 0 WHERE m.circle_id = c.id AND m.live = 1) ORDER BY c.id`).all(),
    db.prepare(`SELECT m.id, m.circle_id, m.person_id, m.role FROM circle_members m JOIN circles c ON c.id = m.circle_id AND c.live = 1
      JOIN people p ON p.id = m.person_id AND p.hidden = 0 WHERE m.live = 1 ORDER BY m.id`).all(),
    db.prepare(`SELECT t.id, t.circle_id, t.member_id, t.person_id, t.household FROM circle_ties t JOIN circles c ON c.id = t.circle_id AND c.live = 1
      JOIN people p ON p.id = t.person_id AND p.hidden = 0 WHERE t.live = 1 AND (t.member_id IS NULL OR EXISTS (SELECT 1 FROM circle_members m
      JOIN people q ON q.id = m.person_id AND q.hidden = 0 WHERE m.circle_id = t.circle_id AND m.person_id = t.member_id AND m.live = 1)) ORDER BY t.id`).all(),
  ]);
  return {
    circles: circles.map((r) => [r.id, r.name, r.label]),
    members: members.map((r) => [r.id, r.circle_id, r.person_id, r.role]),
    ties: ties.map((r) => [r.id, r.circle_id, r.member_id, r.person_id, r.household ? 1 : 0]),
  };
}

/**
 * A save from a request: { circle: { id?, name?, label?, remove? }, members: [{ person, role?, remove? }],
 * ties: [{ member?, person, household?, remove? }] } → { id, circle (value, or undefined when untouched), members, ties }.
 */
export function cleanCircleSet(b) {
  const c = b?.circle || {};
  const id = c.id === undefined || c.id === null ? null : Number(c.id);
  if (id !== null && !Number.isInteger(id)) throw new HttpError(400, "Which connection?");
  const touched = id === null || c.remove || c.name !== undefined || c.label !== undefined;
  const circle = !touched ? undefined : c.remove ? null : { n: text(c.name, 80), l: text(c.label, 40) };
  if (circle === null && id === null) throw new HttpError(400, "Which connection?");
  if (circle && !circle.n && !circle.l) throw new HttpError(400, "Give the connection a name, or say what it is (neighbours, church…)");
  const who = (v) => { const n = Number(v); if (!Number.isInteger(n)) throw new HttpError(400, "Who? Pick people already here"); return n; };
  const list = (v) => (Array.isArray(v) ? v : []);
  // The last word on each person, and on each tie.
  const members = [...new Map(list(b?.members).map((m) => [who(m?.person), { person: who(m?.person), value: m.remove ? null : { r: text(m.role, 40) } }])).values()];
  const ties = [...new Map(list(b?.ties).map((t) => {
    const member = t?.member === undefined || t?.member === null ? null : who(t.member), person = who(t?.person);
    if (member === person) throw new HttpError(400, "Pick two different people");
    return [`${member ?? 0}:${person}`, { member, person, value: t.remove ? null : { h: !!t.household } }];
  })).values()];
  if (members.length + ties.length + 1 > MAX_CIRCLE_SET) throw new HttpError(400, `At most ${MAX_CIRCLE_SET} changes at once`);
  return { id, circle, members, ties };
}

const memberValue = (r) => (r?.live ? { r: r.role ?? null } : null);
const tieValue = (r) => (r?.live ? { h: !!r.household } : null);
const tieKey = (member, person) => `${member ?? 0}:${person}`;

/**
 * Make one group's set (cleanCircleSet's shape) what it says, all or none, as edits sharing `batch`.
 * A group that's still live keeps at least one person; a member's own tie needs them in the group.
 * `fresh` (newpeople.js): people named for the first time in this save, made once everything has been checked.
 * Returns { id, changed }.
 */
export async function applyCircleSet(env, device, set, { batch = null, rateLimit = true, fresh = new Map() } = {}) {
  const db = env.DB;
  let row = set.id !== null ? await db.prepare("SELECT * FROM circles WHERE id = ?").bind(set.id).first() : null;
  if (set.id !== null && !row) throw new HttpError(404, "No such connection");
  if (row && !row.live && !set.circle) throw new HttpError(409, "That connection was removed");
  const pids = [...new Set([...set.members.map((m) => m.person), ...set.ties.flatMap((t) => [t.person, t.member]).filter((x) => x !== null)])];
  const { results: found } = pids.length
    ? await db.prepare(`SELECT id, name FROM people WHERE hidden = 0 AND id IN (${placeholders(pids.length)})`).bind(...pids).all() : { results: [] };
  const visible = new Map([...found.map((r) => [r.id, r.name]), ...fresh]);
  if (pids.some((p) => !visible.has(p))) throw new HttpError(404, "No such person");
  const [{ results: memberRows }, { results: tieRows }] = row ? await Promise.all([
    db.prepare(`SELECT m.*, p.hidden FROM circle_members m JOIN people p ON p.id = m.person_id WHERE m.circle_id = ?`).bind(row.id).all(),
    db.prepare("SELECT * FROM circle_ties WHERE circle_id = ?").bind(row.id).all(),
  ]) : [{ results: [] }, { results: [] }];
  const members = new Map(memberRows.map((r) => [r.person_id, r])), ties = new Map(tieRows.map((r) => [tieKey(r.member_id, r.person_id), r]));

  // What the group will be after this save.
  const oldCircle = row?.live ? { n: row.name ?? null, l: row.label ?? null } : null;
  const nextCircle = set.circle === undefined ? oldCircle : set.circle;
  const inAfter = new Set(memberRows.filter((r) => r.live && !r.hidden).map((r) => r.person_id));
  for (const m of set.members) m.value ? inAfter.add(m.person) : inAfter.delete(m.person);
  if (nextCircle && !inAfter.size) throw new HttpError(400, "A connection needs at least one person. To end it, use Remove connection.");
  for (const t of set.ties) if (t.value && t.member !== null && !inAfter.has(t.member)) throw new HttpError(400, `${visible.get(t.member)} isn't in the connection`);

  const changes = [];
  if (!same(oldCircle, nextCircle)) changes.push({ entity: "circle", field: "circle", old: oldCircle, next: nextCircle });
  for (const m of set.members) {
    const old = memberValue(members.get(m.person));
    if (!same(old, m.value)) changes.push({ entity: "circle_member", field: "member", old, next: m.value, m });
  }
  for (const t of set.ties) {
    const old = tieValue(ties.get(tieKey(t.member, t.person)));
    if (!same(old, t.value)) changes.push({ entity: "circle_tie", field: "tie", old, next: t.value, t });
  }
  if (!changes.length) return { id: row?.id ?? null, changed: 0 };
  const refs = [...new Set(changes.flatMap((c) => (c.m ? [c.m.person] : c.t ? [c.t.member, c.t.person] : [])).filter((x) => fresh.has(x)))];
  if (rateLimit) await checkRate(env, device, changes.length + refs.length);
  if (refs.length) {
    const made = await makePeople(env, device, fresh, refs, batch), at = (x) => made.get(x) ?? x;
    for (const c of changes) { if (c.m) c.m = { ...c.m, person: at(c.m.person) }; if (c.t) c.t = { ...c.t, member: at(c.t.member), person: at(c.t.person) }; }
  }

  // Rows to hang the edits on: made not live, and set live by the same batch as their edit.
  if (!row) row = await db.prepare("INSERT INTO circles (live, created_by) VALUES (0, ?) RETURNING *").bind(device.id).first();
  const newMembers = changes.filter((c) => c.m && !members.has(c.m.person)), newTies = changes.filter((c) => c.t && !ties.has(tieKey(c.t.member, c.t.person)));
  if (newMembers.length || newTies.length) {
    await runBatches(db, [
      ...newMembers.map((c) => db.prepare("INSERT OR IGNORE INTO circle_members (circle_id, person_id, live, created_by) VALUES (?, ?, 0, ?)").bind(row.id, c.m.person, device.id)),
      ...newTies.map((c) => db.prepare("INSERT OR IGNORE INTO circle_ties (circle_id, member_id, person_id, live, created_by) VALUES (?, ?, ?, 0, ?)").bind(row.id, c.t.member, c.t.person, device.id)),
    ]);
    const [{ results: m2 }, { results: t2 }] = await Promise.all([
      db.prepare("SELECT * FROM circle_members WHERE circle_id = ?").bind(row.id).all(),
      db.prepare("SELECT * FROM circle_ties WHERE circle_id = ?").bind(row.id).all(),
    ]);
    for (const r of m2) members.set(r.person_id, r);
    for (const r of t2) ties.set(tieKey(r.member_id, r.person_id), r);
  }
  const stmts = changes.flatMap((c) => {
    if (c.entity === "circle") return [editStmt(db, device, "circle", row.id, "circle", c.old, c.next, batch), ...circleUpdate(db, row.id, c.next)];
    if (c.m) { const id = members.get(c.m.person).id; return [editStmt(db, device, "circle_member", id, "member", c.old, c.next, batch), ...memberUpdate(db, id, c.next)]; }
    const id = ties.get(tieKey(c.t.member, c.t.person)).id;
    return [editStmt(db, device, "circle_tie", id, "tie", c.old, c.next, batch), ...tieUpdate(db, id, c.next)];
  });
  await db.batch([...stmts, bumpRev(db), forgetCachedJson(db, "family")]);
  return { id: row.id, changed: changes.length };
}

// How each value sets its row (also used after a revert).
const circleUpdate = (db, id, v) => [v ? db.prepare("UPDATE circles SET live = 1, name = ?, label = ? WHERE id = ?").bind(v.n ?? null, v.l ?? null, id) : db.prepare("UPDATE circles SET live = 0 WHERE id = ?").bind(id)];
const memberUpdate = (db, id, v) => [v ? db.prepare("UPDATE circle_members SET live = 1, role = ? WHERE id = ?").bind(v.r ?? null, id) : db.prepare("UPDATE circle_members SET live = 0 WHERE id = ?").bind(id)];
const tieUpdate = (db, id, v) => [v ? db.prepare("UPDATE circle_ties SET live = 1, household = ? WHERE id = ?").bind(v.h ? 1 : 0, id) : db.prepare("UPDATE circle_ties SET live = 0 WHERE id = ?").bind(id)];
const UPDATES = { circle: circleUpdate, circle_member: memberUpdate, circle_tie: tieUpdate };
/** The edit-log entities groups write, for revert and undo. */
export const CIRCLE_ENTITIES = Object.keys(UPDATES);

/**
 * POST /api/family/circle — one group's changes (cleanCircleSet), with anyone it names for the first time (people: newpeople.js), saved together as one batch in the edit log; with
 * unfriend: [[a, b]], the friend links the connection replaces ("Make a connection…" from someone's friends) are removed in the
 * same batch, so "Undo this save" takes back both. The group goes first: if it is refused, no link is touched.
 */
export async function saveCircle(request, env, device) {
  requireTrusted(device);
  const b = await body(request);
  const set = cleanCircleSet(b);
  const unfriend = (Array.isArray(b.unfriend) ? b.unfriend : []).slice(0, MAX_CIRCLE_SET).map((pair) => cleanLink({ kind: "friend", a: pair?.[0], b: pair?.[1], remove: true }));
  const batch = `fam-${crypto.randomUUID()}`;
  const r = await applyCircleSet(env, device, set, { batch, fresh: cleanNewPeople(b.people) });
  const l = unfriend.length ? await applyLinks(env, device, unfriend, { batch, skipBad: true }) : { changed: 0 };
  const changed = r.changed + l.changed;
  return json({ ok: true, id: r.id, changed, batch: changed ? batch : null });
}

/** After a revert: each row is what its latest edit not reverted says, else what its first edit found. */
export async function recomputeCircles(env, entity, ids) {
  if (!ids.length || !UPDATES[entity]) return;
  const db = env.DB;
  const { results } = await db.prepare(`SELECT entity_id, old_value, new_value, status FROM edits WHERE entity = ? AND entity_id IN (${placeholders(ids.length)}) ORDER BY id`).bind(entity, ...ids).all();
  const state = new Map();
  for (const e of results) {
    const s = state.get(e.entity_id) || { first: e, last: null };
    if (e.status !== "reverted") s.last = e;
    state.set(e.entity_id, s);
  }
  const stmts = [...state].flatMap(([id, s]) => UPDATES[entity](db, id, parseJson(s.last ? s.last.new_value : s.first.old_value, null)));
  await runBatches(db, [...stmts, bumpRev(db), forgetCachedJson(db, "family")], 50);
}

/**
 * After merging `from` into `into` (from is hidden by then): into joins each group from was in (with from's role, unless
 * already in it), and takes over from's ties, as edits. Returns how many groups changed.
 */
export async function moveCircles(env, device, from, into) {
  const db = env.DB;
  const [{ results: mem }, { results: tie }] = await Promise.all([
    db.prepare("SELECT m.* FROM circle_members m JOIN circles c ON c.id = m.circle_id AND c.live = 1 WHERE m.live = 1 AND m.person_id = ?").bind(from).all(),
    db.prepare(`SELECT t.*, pm.hidden AS mh, pp.hidden AS ph FROM circle_ties t JOIN circles c ON c.id = t.circle_id AND c.live = 1
      LEFT JOIN people pm ON pm.id = t.member_id JOIN people pp ON pp.id = t.person_id WHERE t.live = 1 AND (t.member_id = ? OR t.person_id = ?)`).bind(from, from).all(),
  ]);
  const sets = new Map();
  const setOf = (c) => { if (!sets.has(c)) sets.set(c, { id: c, circle: undefined, members: [], ties: [] }); return sets.get(c); };
  for (const m of mem) setOf(m.circle_id).members.push({ person: into, value: { r: m.role ?? null } });
  for (const t of tie) {
    const member = t.member_id === from ? into : t.member_id, person = t.person_id === from ? into : t.person_id;
    if (member === person || (member !== null && member !== into && t.mh) || (person !== into && t.ph)) continue;
    setOf(t.circle_id).ties.push({ member, person, value: { h: !!t.household } });
  }
  let n = 0;
  for (const set of sets.values()) {
    // Someone already in the group keeps their own role.
    if (set.members.length) {
      const had = await db.prepare("SELECT live, role FROM circle_members WHERE circle_id = ? AND person_id = ?").bind(set.id, into).first();
      if (had?.live) set.members = [];
    }
    const r = await applyCircleSet(env, device, set, { rateLimit: false }).catch(() => ({ changed: 0 }));
    if (r.changed) n++;
  }
  return n;
}
