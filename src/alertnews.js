// What is new for one sync group in the CLASSES THAT COME FROM EVENTS (alerts plan 4.1 and 4.1a): someone was tagged (me, or someone I
// follow), answers to my questions and requests, and questions and requests on photos I uploaded / I'm in / anywhere. Used by the
// hourly sweep (src/sweep.js). Everything here only COUNTS: it returns { key, n, photoId?, … } for the fixed lines in src/messages.js and
// never a name, caption or note.
//
// Rules, all checked here at send time against the CURRENT state (so something undone drops out):
//   - nothing about the group's own actions (an event made by one of its own browsers);
//   - the photo is live (not in the Trash);
//   - a tag counts only if the person is still on the photo and the photo has no pending (provisional) people edit;
//   - a question or request counts only while it is still open; an answer only while the question is still answered / the request done;
//   - only events after the group's cursor, after its latest visit, and after the moment the class became active (`tags_since` /
//     `asks_since`) or, for a follow, the moment the follow was added.
//   - a question or request is counted in ONE line only, the narrowest audience whose switch is on: uploaded by me, then a photo I'm in,
//     then every one. (So a photo I uploaded and I'm in is one line, not two.)
import { peopleInRule, peopleInGroup, linkIndex } from "./family.js";
import { parseJson, placeholders } from "./util.js";
import { cleanRule, ruleToParams } from "../public/js/lib/group.js";
import { ASK_AUDIENCES, askKey } from "./messages.js";
import { sqlTime } from "./alertevents.js";

export const MAX_FOLLOWS = 20; // per sync group
const SCAN = 2000; // events looked at per group per run; the cursors catch up on the next run
const maxOf = (...v) => v.filter(Boolean).reduce((a, b) => (a > b ? a : b), "");
const SLACK_MS = 3600_000; // margin on the id floors below, so a little clock skew between rows can never hide one
const MINE = "SELECT device_id FROM device_sync_members WHERE sync_id = ?";
const NO_PENDING_TAGS = "json_extract(COALESCE(p.provisional_json, '{}'), '$.people') IS NULL";

/**
 * The highest row id (of alert_events, or photos) written before `time` minus an hour: every row after it still goes through the
 * real time tests, so this only lets a query start there instead of at the group's cursor. Ids and timestamps grow together
 * (both are set when the row is inserted), and the cursors only move when a message is sent, so a quiet group would otherwise
 * re-read every event since its last message on every run. 0 when `time` is not a real time ("0" = never visited).
 */
export async function idFloor(env, table, time) {
  const ms = Date.parse(String(time).replace(" ", "T") + "Z");
  if (!(ms > 0)) return 0;
  const col = table === "photos" ? "uploaded_at" : "created_at";
  const row = await env.DB.prepare(`SELECT id FROM ${table} WHERE ${col} <= ? ORDER BY ${col} DESC, id DESC LIMIT 1`).bind(sqlTime(ms - SLACK_MS)).first();
  return row?.id ?? 0;
}

/** Who a group follows right now: Map(person id -> the earliest moment a follow covering them was added, as SQL time). `ctx.ix` is the link index, read once per run. */
export async function followedPeople(env, syncId, ctx = {}) {
  const { results } = await env.DB.prepare("SELECT kind, ref, created_at FROM alert_follows WHERE sync_id = ?").bind(syncId).all();
  const out = new Map();
  const add = (set, at) => { for (const id of set || []) if (!out.has(id) || out.get(id) > at) out.set(id, at); };
  for (const f of results) {
    if (f.kind === "person") add([Number(f.ref)], f.created_at);
    else if (f.kind === "group") {
      const g = await env.DB.prepare("SELECT rule FROM person_groups WHERE id = ?").bind(Number(f.ref)).first();
      if (!g) continue; // the saved group was deleted: the follow does nothing
      if (cleanRule(parseJson(g.rule, {}))?.branches.length || cleanRule(parseJson(g.rule, {}))?.partners) ctx.ix ||= await linkIndex(env);
      add(await peopleInGroup(env, Number(f.ref), ctx.ix), f.created_at);
    } else {
      const rule = cleanRule(parseJson(f.ref, null));
      if (!rule) continue;
      if (rule.branches.length || rule.partners) ctx.ix ||= await linkIndex(env);
      add(await peopleInRule(env, rule, ctx.ix), f.created_at);
    }
  }
  return out;
}

/**
 * The gallery filter that shows what a group follows (for a line about several photos): one saved group, or the persons and branches
 * of all its follows as one rule ("any part"). null (the home page) when it can't be said in one link: a mix with groups, a mix of
 * "and partners" settings, or more than 12 parts.
 */
export async function followQuery(env, syncId) {
  const { results } = await env.DB.prepare("SELECT kind, ref FROM alert_follows WHERE sync_id = ? ORDER BY id").bind(syncId).all();
  if (!results.length) return null;
  if (results.length === 1 && results[0].kind === "group") return [["group", Number(results[0].ref)]];
  if (results.some((f) => f.kind === "group")) return null;
  const merged = { people: [], branches: [], partners: false, any: true };
  const flags = new Set();
  for (const f of results) {
    if (f.kind === "person") { merged.people.push(Number(f.ref)); flags.add(false); continue; }
    const r = cleanRule(parseJson(f.ref, null));
    if (!r) continue;
    merged.people.push(...r.people); merged.branches.push(...r.branches); flags.add(r.partners);
  }
  if (flags.size > 1 || merged.people.length + merged.branches.length > 12 || !(merged.people.length + merged.branches.length)) return null;
  merged.partners = [...flags][0];
  return ruleToParams(merged);
}

/** The photos (of these ids) that are live and, per photo, the people still on it with no pending tag edit: Set of "photo:person". */
async function stillTagged(env, photoIds) {
  const ok = new Set();
  const ids = [...new Set(photoIds)];
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const { results } = await env.DB.prepare(`SELECT pp.photo_id, pp.person_id FROM photo_people pp JOIN photos p ON p.id = pp.photo_id
        WHERE p.id IN (${placeholders(part.length)}) AND p.deleted_at IS NULL AND ${NO_PENDING_TAGS}`).bind(...part).all();
    for (const r of results) ok.add(`${r.photo_id}:${r.person_id}`);
  }
  return ok;
}

/** [{ key: "tagged_me" | "tagged_follow", n, photoId?, personId? }] */
export async function tagNews(env, g, st, lastSeen, maxEvent, ctx) {
  const meOn = !!(g.a_me_tagged && g.me_person_id);
  const follows = g.a_tags ? await followedPeople(env, g.sync_id, ctx) : new Map();
  if (!meOn && !follows.size) return [];
  const since = maxOf(st.tags_since, st.since);
  const from = Math.max(st.event_cursor, await idFloor(env, "alert_events", maxOf(lastSeen, since)));
  const { results } = await env.DB.prepare(`SELECT id, photo_id, person_id, created_at FROM alert_events
      WHERE kind = 'tag' AND id > ? AND id <= ? AND created_at > ? AND created_at >= ? AND (device_id IS NULL OR device_id NOT IN (${MINE})) ORDER BY id LIMIT ${SCAN}`)
    .bind(from, maxEvent, lastSeen, since, g.sync_id).all();
  const mine = results.filter((e) => meOn && e.person_id === g.me_person_id);
  // A tag of me is counted once, in the "me" line, even when a group I follow includes me.
  const followed = results.filter((e) => follows.has(e.person_id) && e.created_at >= follows.get(e.person_id) && !(meOn && e.person_id === g.me_person_id));
  const ok = await stillTagged(env, [...mine, ...followed].map((e) => e.photo_id));
  const line = (key, list, extra = {}) => {
    const photos = [...new Set(list.filter((e) => ok.has(`${e.photo_id}:${e.person_id}`)).map((e) => e.photo_id))].sort((a, b) => a - b);
    return photos.length ? [{ key, n: photos.length, photoId: photos[0], ...extra }] : [];
  };
  return [...line("tagged_me", mine, { personId: g.me_person_id }), ...line("tagged_follow", followed, { query: followed.length ? await followQuery(env, g.sync_id) : null })];
}

const WHERE_OPEN = `((substr(e.detail, 1, 2) = 'q:' AND EXISTS (SELECT 1 FROM photo_questions q WHERE q.photo_id = e.photo_id AND q.device_id = e.device_id AND q.field = substr(e.detail, 3) AND q.state = 'open'))
  OR (substr(e.detail, 1, 2) = 'r:' AND EXISTS (SELECT 1 FROM photo_requests r WHERE r.photo_id = e.photo_id AND r.device_id = e.device_id AND r.kind = substr(e.detail, 3) AND r.state = 'open')))`;
const WHERE_DONE = `((substr(e.detail, 1, 2) = 'q:' AND EXISTS (SELECT 1 FROM photo_questions q WHERE q.photo_id = e.photo_id AND q.device_id = e.device_id AND q.field = substr(e.detail, 3) AND q.state = 'answered'))
  OR (substr(e.detail, 1, 2) = 'r:' AND EXISTS (SELECT 1 FROM photo_requests r WHERE r.photo_id = e.photo_id AND r.device_id = e.device_id AND r.kind = substr(e.detail, 3) AND r.state = 'done')))`;
const AUDIENCE_SQL = {
  mine: { sql: `COALESCE(p.replaced_by, p.uploaded_by) IN (${MINE})`, arg: (g) => g.sync_id },
  aboutme: { sql: `EXISTS (SELECT 1 FROM photo_people pp WHERE pp.photo_id = p.id AND pp.person_id = ?) AND ${NO_PENDING_TAGS}`, arg: (g) => g.me_person_id },
  all: { sql: "1", arg: () => null },
};

/** [{ key, n, photoId?, field?, what? }]: answers first, then the questions and requests of each audience. */
export async function askNews(env, g, st, lastSeen, maxEvent) {
  const out = [];
  const since = maxOf(st.asks_since, st.since); // a visit cancels what came before it (strictly after); a class floor is "from the moment it came on"
  const from = Math.max(st.event_cursor, await idFloor(env, "alert_events", maxOf(lastSeen, since)));
  if (g.a_answers) {
    const { results } = await env.DB.prepare(`SELECT e.photo_id, e.detail FROM alert_events e JOIN photos p ON p.id = e.photo_id AND p.deleted_at IS NULL
        WHERE e.kind = 'answer' AND e.id > ? AND e.id <= ? AND e.created_at > ? AND e.created_at >= ? AND e.device_id IN (${MINE}) AND ${WHERE_DONE} ORDER BY e.id LIMIT ${SCAN}`)
      .bind(from, maxEvent, lastSeen, since, g.sync_id).all();
    const distinct = new Set(results.map((e) => `${e.photo_id}:${e.detail}`));
    if (distinct.size) {
      const photos = [...new Set(results.map((e) => e.photo_id))].sort((a, b) => a - b);
      out.push({ key: "answers", n: distinct.size, photoId: photos.length === 1 ? photos[0] : undefined, what: results[0].detail.startsWith("r:") ? "r" : "q" });
    }
  }
  const claimed = new Set();
  for (const [aud, sw] of Object.entries(ASK_AUDIENCES)) {
    if (!g[sw] || (aud === "aboutme" && !g.me_person_id)) continue;
    const A = AUDIENCE_SQL[aud];
    const { results } = await env.DB.prepare(`SELECT e.id, e.photo_id, e.detail FROM alert_events e JOIN photos p ON p.id = e.photo_id AND p.deleted_at IS NULL
        WHERE e.kind = 'ask' AND e.id > ? AND e.id <= ? AND e.created_at > ? AND e.created_at >= ? AND e.device_id NOT IN (${MINE}) AND ${WHERE_OPEN} AND ${A.sql} ORDER BY e.id LIMIT ${SCAN}`)
      .bind(from, maxEvent, lastSeen, since, g.sync_id, ...(A.arg(g) === null ? [] : [A.arg(g)])).all();
    const fresh = results.filter((e) => !claimed.has(`${e.photo_id}:${e.detail}`));
    for (const e of fresh) claimed.add(`${e.photo_id}:${e.detail}`);
    for (const [kind, test] of [["help", (d) => d.startsWith("q:")], ["copy", (d) => d.startsWith("r:")]]) {
      const list = fresh.filter((e) => test(e.detail));
      if (!list.length) continue;
      const photos = [...new Set(list.map((e) => e.photo_id))].sort((a, b) => a - b);
      const fields = [...new Set(list.map((e) => e.detail.slice(2)))];
      out.push({ key: askKey(kind, aud), n: photos.length, photoId: photos[0], ...(aud === "aboutme" ? { personId: g.me_person_id } : {}), ...(kind === "help" && fields.length === 1 ? { field: fields[0] } : {}) });
    }
  }
  return out;
}
