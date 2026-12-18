// What a person chooses to hear about (alert_prefs, per sync group) and "Send me a test". Everything is off until switched on, and
// nothing can be switched on without a confirmed address. Turning a switch on never brings a backlog: it starts from now.
import { HttpError, json, body } from "./util.js";
import { requireMember, requireTrusted } from "./auth.js";
import { membership, ensureGroup } from "./sync.js";
import { signal } from "./urgent.js";
import { mailConfig, sendMail, MAIL_UNAVAILABLE } from "./mail.js";
import { myTestMessage } from "./messages.js";
import { linkTokens, SWITCHES } from "./alertunsub.js";
import { siteOf, addressOf, readSetting, debounceDays } from "./alertsend.js";
import { sqlTime } from "./alertevents.js";
import { MAX_FOLLOWS } from "./alertnews.js";
import { cleanRule, branchLabel } from "../public/js/lib/group.js";
import { parseJson } from "./util.js";
import { pendingLink } from "./alertme.js";

const ADMIN_SWITCHES = ["a_admin", "a_urgent"];
const NEEDS_ME = ["a_me_tagged", "a_about_me"]; // "I'm newly tagged" and "on photos I'm in" need a chosen person
const TAG_CLASS = ["a_tags", "a_me_tagged"];
const ASK_CLASS = ["a_answers", "a_about_me", "a_mine", "a_all_asks"];
const FLAGS = "email_on, a_photos, a_tags, a_me_tagged, a_answers, a_about_me, a_mine, a_all_asks, a_admin, a_urgent";
const nowSec = () => Math.floor(Date.now() / 1000);

const hasAdmin = async (env, syncId) => !!(await env.DB.prepare("SELECT 1 AS x FROM device_sync_members m JOIN devices d ON d.id = m.device_id WHERE m.sync_id = ? AND d.is_admin = 1 AND d.status = 'trusted'").bind(syncId).first());

/**
 * Every switch (all off when there is no row), is_admin, debounce_days, `me` ({ id, name } or null: "this is me") and `follows`
 * ([{ id, kind, label }], the label worked out now so a renamed person or group shows its new name; `max_follows` is the cap).
 */
export async function readPrefs(env, syncId) {
  const [p, admin, days] = await Promise.all([
    env.DB.prepare(`SELECT ${FLAGS}, me_person_id FROM alert_prefs WHERE sync_id = ?`).bind(syncId).first(),
    hasAdmin(env, syncId),
    debounceDays(env),
  ]);
  const out = { is_admin: admin, debounce_days: days, max_follows: MAX_FOLLOWS };
  for (const k of FLAGS.split(", ")) out[k] = !!p?.[k];
  const me = p?.me_person_id ? await env.DB.prepare("SELECT id, name FROM people WHERE id = ? AND hidden = 0").bind(p.me_person_id).first() : null;
  out.me = me ? { id: me.id, name: me.name } : null;
  out.follows = await readFollows(env, syncId);
  out.me_request = await pendingLink(env, syncId); // { person_id, name } while an admin has yet to answer, else null
  return out;
}

/** [{ id, kind, label }] for a group. Labels are for its own screen only; they never go into a message. */
async function readFollows(env, syncId) {
  const { results } = await env.DB.prepare("SELECT id, kind, ref FROM alert_follows WHERE sync_id = ? ORDER BY id").bind(syncId).all();
  const names = new Map((await env.DB.prepare("SELECT id, name FROM people WHERE hidden = 0").all()).results.map((r) => [r.id, r.name]));
  const name = (id) => names.get(id) || "someone";
  const out = [];
  for (const f of results) {
    let label = null;
    if (f.kind === "person") label = names.get(Number(f.ref)) || null;
    else if (f.kind === "group") label = (await env.DB.prepare("SELECT name FROM person_groups WHERE id = ?").bind(Number(f.ref)).first())?.name || null;
    else {
      const r = cleanRule(parseJson(f.ref, null));
      if (r) label = [...r.people.map(name), ...r.branches.map((b) => branchLabel(b, name))].slice(0, 6).join(", ") + (r.partners ? " and partners" : "");
    }
    out.push({ id: f.id, kind: f.kind, label: label || "(no longer there)" });
  }
  return out;
}

/** POST /api/alerts/prefs { email_on?, a_photos?, a_tags?, a_me_tagged?, a_answers?, a_about_me?, a_mine?, a_all_asks?, a_admin?, a_urgent? } — booleans; anything else is refused. */
export async function putPrefs(request, env, device) {
  requireMember(device);
  const b = await body(request);
  const keys = Object.keys(b);
  const allowed = ["email_on", ...SWITCHES];
  if (!keys.length || keys.some((k) => !allowed.includes(k) || typeof b[k] !== "boolean")) throw new HttpError(400, "Those choices aren't valid.");
  const syncId = await ensureGroup(env, device.id);
  const mine = await env.DB.prepare("SELECT 1 AS x FROM alert_email WHERE sync_id = ?").bind(syncId).first();
  const turningOn = keys.some((k) => b[k]);
  if (turningOn && !mine) throw new HttpError(409, "Add and confirm your email address first.");
  if (keys.some((k) => b[k] && ADMIN_SWITCHES.includes(k)) && !(await hasAdmin(env, syncId))) throw new HttpError(403, "That one is for admins.");

  if (keys.some((k) => b[k] && NEEDS_ME.includes(k))) {
    const me = await env.DB.prepare("SELECT me_person_id FROM alert_prefs WHERE sync_id = ?").bind(syncId).first();
    if (!me?.me_person_id) throw new HttpError(409, "Choose who you are first.");
  }
  const before = await env.DB.prepare(`SELECT ${FLAGS} FROM alert_prefs WHERE sync_id = ?`).bind(syncId).first();
  const was = (k) => !!before?.[k];
  await env.DB.prepare("INSERT OR IGNORE INTO alert_prefs (sync_id) VALUES (?)").bind(syncId).run();
  for (const k of keys) await env.DB.prepare(`UPDATE alert_prefs SET ${k} = ?, updated_at = datetime('now') WHERE sync_id = ?`).bind(b[k] ? 1 : 0, syncId).run(); // k is from the fixed list above

  // Start from now: a switch turned on picks up only what happens after it.
  const nowSql = sqlTime(Date.now());
  await env.DB.prepare(`INSERT OR IGNORE INTO alert_state (sync_id, event_cursor, photo_cursor, since)
      VALUES (?, (SELECT COALESCE(MAX(id), 0) FROM alert_events), (SELECT COALESCE(MAX(id), 0) FROM photos), ?)`).bind(syncId, nowSql).run();
  // The first switch of the tag class or the question class to come on sets that class's floor to now (no backlog). A second one doesn't move it,
  // so it never drops what the first was holding.
  for (const [cls, col] of [[TAG_CLASS, "tags_since"], [ASK_CLASS, "asks_since"]]) {
    if (cls.some((k) => b[k]) && !cls.some((k) => was(k))) await env.DB.prepare(`UPDATE alert_state SET ${col} = ? WHERE sync_id = ?`).bind(nowSql, syncId).run(); // col is from the fixed list above
  }
  if (b.a_photos && !was("a_photos")) await env.DB.prepare("UPDATE alert_state SET photo_cursor = (SELECT COALESCE(MAX(id), 0) FROM photos) WHERE sync_id = ?").bind(syncId).run();
  if (b.a_admin && !was("a_admin")) await env.DB.prepare("UPDATE alert_state SET event_cursor = (SELECT COALESCE(MAX(id), 0) FROM alert_events), since = ? WHERE sync_id = ?").bind(nowSql, syncId).run();
  if (b.a_urgent && !was("a_urgent")) {
    for (const cls of ["security", "access"]) {
      await env.DB.prepare("INSERT INTO alert_urgent_state (sync_id, class, cursor) VALUES (?, ?, (SELECT COALESCE(MAX(id), 0) FROM alert_events)) ON CONFLICT(sync_id, class) DO UPDATE SET cursor = excluded.cursor").bind(syncId, cls).run();
    }
  }
  return json({ ok: true, prefs: await readPrefs(env, syncId) });
}

/** POST /api/alerts/me { person_id } — "this is me": one person from the family list (trusted browsers with a confirmed address only), or null to clear. */
export async function putMe(request, env, device, ctx = null) {
  requireMember(device);
  const { person_id } = await body(request);
  const syncId = await ensureGroup(env, device.id);
  // Claiming a person is for trusted browsers with a confirmed address (untrusted browsers ask an admin instead). Clearing is always allowed.
  if (person_id !== null) {
    requireTrusted(device);
    if (!(await env.DB.prepare("SELECT 1 AS x FROM alert_email WHERE sync_id = ?").bind(syncId).first())) throw new HttpError(409, "Without a confirmed email, ask an admin to link you to a person instead.");
  }
  const prev = await env.DB.prepare("SELECT me_person_id FROM alert_prefs WHERE sync_id = ?").bind(syncId).first();
  await env.DB.prepare("INSERT OR IGNORE INTO alert_prefs (sync_id) VALUES (?)").bind(syncId).run();
  if (person_id === null) {
    await env.DB.prepare("UPDATE alert_prefs SET me_person_id = NULL, a_me_tagged = 0, a_about_me = 0, updated_at = datetime('now') WHERE sync_id = ?").bind(syncId).run();
  } else {
    if (!Number.isInteger(person_id) || !(await env.DB.prepare("SELECT 1 AS x FROM people WHERE id = ? AND hidden = 0").bind(person_id).first())) throw new HttpError(400, "That person isn't in the family list.");
    await env.DB.batch([
      env.DB.prepare("UPDATE alert_prefs SET me_person_id = ?, updated_at = datetime('now') WHERE sync_id = ?").bind(person_id, syncId),
      env.DB.prepare("DELETE FROM alert_me_requests WHERE sync_id = ?").bind(syncId), // a waiting request is settled
    ]);
    if (!device.is_admin && prev?.me_person_id !== person_id) await signal(env, ctx, request, "claimme", { deviceId: device.id });
  }
  return json({ ok: true, prefs: await readPrefs(env, syncId) });
}

/**
 * POST /api/alerts/follows { add: { kind: "person", id } | { kind: "group", id } | { kind: "rule", rule }, remove: <follow id> } — who to hear about.
 * At most MAX_FOLLOWS per person. A follow is a person, a saved group, or a rule (the Family page's "and descendants", "whole family"…),
 * worked out again at every sweep with the same code the gallery uses, so people added to the tree later are included.
 */
export async function putFollows(request, env, device) {
  requireMember(device);
  const b = await body(request);
  const syncId = await ensureGroup(env, device.id);
  if (b.remove !== undefined) {
    if (!Number.isInteger(b.remove)) throw new HttpError(400, "Which one?");
    await env.DB.prepare("DELETE FROM alert_follows WHERE id = ? AND sync_id = ?").bind(b.remove, syncId).run();
  } else if (b.add && typeof b.add === "object") {
    const a = b.add;
    let kind, ref;
    if (a.kind === "person" && Number.isInteger(a.id) && (await env.DB.prepare("SELECT 1 AS x FROM people WHERE id = ? AND hidden = 0").bind(a.id).first())) { kind = "person"; ref = String(a.id); }
    else if (a.kind === "group" && Number.isInteger(a.id)) {
      const g = await env.DB.prepare("SELECT rule FROM person_groups WHERE id = ?").bind(a.id).first();
      if (g) {
        if (g.rule) requireTrusted(device); // a saved group built from a family branch is a relation
        kind = "group"; ref = String(a.id);
      }
    }
    else if (a.kind === "rule") {
      requireTrusted(device); // a branch of the family is a relation
      const rule = cleanRule(a.rule);
      if (rule) { kind = "rule"; ref = JSON.stringify(rule); }
      if (ref && ref.length > 2000) throw new HttpError(400, "That's too big to follow. Pick a smaller group.");
    }
    if (!kind) throw new HttpError(400, "That can't be followed.");
    const have = await env.DB.prepare("SELECT kind, ref FROM alert_follows WHERE sync_id = ?").bind(syncId).all();
    if (!have.results.some((f) => f.kind === kind && f.ref === ref)) {
      if (have.results.length >= MAX_FOLLOWS) throw new HttpError(409, `You can follow up to ${MAX_FOLLOWS}. Remove one first.`);
      await env.DB.prepare("INSERT INTO alert_follows (sync_id, kind, ref) VALUES (?, ?, ?)").bind(syncId, kind, ref).run();
    }
  } else throw new HttpError(400, "Add or remove a follow.");
  return json({ ok: true, prefs: await readPrefs(env, syncId) });
}

const TEST_LIMITS = [[86400, 3]]; // [window in seconds, allowed] per browser

/** POST /api/alerts/test — one test message to this group's own confirmed address. Skips the debounce, not the confirmation. */
export async function sendMyTest(request, env, device) {
  requireMember(device);
  const m = await membership(env, device.id);
  const row = m && (await env.DB.prepare("SELECT email_enc, email_hash FROM alert_email WHERE sync_id = ?").bind(m.sync_id).first());
  if (!row) throw new HttpError(409, "Add and confirm your email address first.");
  if (!mailConfig(env).configured || (await readSetting(env, "alerts_enabled", "off")) !== "on") throw new HttpError(409, "Email alerts aren't available on this site right now.");
  const key = `alerts-mytest:${device.id}`;
  for (const [secs, max] of TEST_LIMITS) {
    const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND at > ?").bind(key, nowSec() - secs).first()).n;
    if (n >= max) throw new HttpError(429, "That's enough tests for today. Try again tomorrow.");
  }
  await env.DB.prepare("INSERT INTO login_attempts (ip, at) VALUES (?, ?)").bind(key, nowSec()).run();
  const to = await addressOf(env, row);
  if (!to) throw new HttpError(503, MAIL_UNAVAILABLE);
  const r = await sendMail(env, { to, ...myTestMessage({ site: siteOf(env, request), name: m.name, links: await linkTokens(env, m.sync_id, row.email_hash) }) });
  if (!r.ok) throw new HttpError(503, MAIL_UNAVAILABLE); // never the cause
  return json({ ok: true });
}

/**
 * POST /api/visit — the page calls this when it is opened or its tab comes back to the front: a real visit, the only thing that
 * cancels an alert about what the person already saw. (devices.last_seen can't be used: any request refreshes it, including a
 * tab left open in the background.) At most one write every 5 minutes per browser. Viewers have no browser row, so they are refused.
 */
export async function noteVisit(env, device) {
  requireMember(device);
  await env.DB.prepare(`INSERT INTO device_visits (device_id, at) VALUES (?1, datetime('now'))
      ON CONFLICT(device_id) DO UPDATE SET at = excluded.at WHERE device_visits.at <= datetime('now', '-5 minutes')`).bind(device.id).run();
  return json({ ok: true });
}

/**
 * A merge (people.js) moves alert interest from one person to another: follows of the person, "this is me", and a pending
 * "link me to this person" request. Returns what it moved ({ follows, prefs, asks }: ids), so a revert can call this again
 * the other way round with `only` set and move back exactly those (anything made since stays as it is).
 */
export async function moveAlertPerson(env, from, into, only = null) {
  const db = env.DB;
  const pick = (k) => (only ? JSON.stringify(only[k] || []) : null);
  const [follows, prefs, asks] = (await db.batch([
    db.prepare("SELECT id FROM alert_follows WHERE kind = 'person' AND ref = ? AND (? IS NULL OR id IN (SELECT value FROM json_each(?)))").bind(String(from), pick("follows"), pick("follows")),
    db.prepare("SELECT sync_id FROM alert_prefs WHERE me_person_id = ? AND (? IS NULL OR sync_id IN (SELECT value FROM json_each(?)))").bind(from, pick("prefs"), pick("prefs")),
    db.prepare("SELECT id FROM alert_me_requests WHERE person_id = ? AND (? IS NULL OR id IN (SELECT value FROM json_each(?)))").bind(from, pick("asks"), pick("asks")),
  ])).map((r) => r.results);
  const moved = { follows: follows.map((r) => r.id), prefs: prefs.map((r) => r.sync_id), asks: asks.map((r) => r.id) };
  await db.batch([
    db.prepare("UPDATE alert_follows SET ref = ? WHERE id IN (SELECT value FROM json_each(?))").bind(String(into), JSON.stringify(moved.follows)),
    db.prepare("UPDATE alert_prefs SET me_person_id = ? WHERE sync_id IN (SELECT value FROM json_each(?))").bind(into, JSON.stringify(moved.prefs)),
    db.prepare("UPDATE alert_me_requests SET person_id = ? WHERE id IN (SELECT value FROM json_each(?))").bind(into, JSON.stringify(moved.asks)),
  ]);
  return moved;
}
