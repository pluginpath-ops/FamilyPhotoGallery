// The hourly sweep (alerts plan 4.2): who is due an ordinary digest, and sending it. Runs from the hourly cron (src/index.js),
// retries quick alerts that could not be sent (src/urgent.js), and does nothing unless the admin turned Alerts on.
//
// Per sync group (a person's browsers): eligible = email channel on, a CONFIRMED address, not on the do-not-send list, at least one
// browser that can still use the site, and at least one "what" switch on. Then:
//   - quiet period: photos uploaded in the last 30 minutes are left for the next run (a long upload isn't announced half-way);
//   - a visit cancels what was seen: anything before the group's latest REAL visit (device_visits: the page opened, or its tab
//     brought to the front; never background polling, which only refreshes devices.last_seen) is not mailed;
//   - debounce: nothing unless the group was never alerted, or visited since the last alert, or the debounce days (default 7) passed;
//   - after 4 alerts in a row with no visit in between, the 4th says it is the last and nothing more is sent until a visit;
//   - cursors (alert_state) only move when a message was sent, so held news is folded into the next one, never lost.
// The message lists REASONS with counts, never names or photos (src/messages.js). Dry run (setting, or the admin's Preview) works out
// all of this and sends nothing and moves nothing.
import { sendMail, mailConfig } from "./mail.js";
import { alertsKeyOk } from "./alertskey.js";
import { digestMessage } from "./messages.js";
import { linkTokens, sampleTokens } from "./alertunsub.js";
import { sqlTime } from "./alertevents.js";
import { sendQuick } from "./urgent.js";
import { ASKING_SQL } from "./nudge.js";
import { tagNews, askNews, idFloor } from "./alertnews.js";
import { enabled, dryRun, debounceDays, intSetting, digestRecipients, addressOf, noteSent, sentToday, readSetting, writeSetting, siteOf } from "./alertsend.js";

export const QUIET_MINUTES = 30;
export const GIVE_UP_AFTER = 4;
const OVERDUE_DAYS = 7;
const DAY = 86400_000;
const maxOf = (...v) => v.filter(Boolean).reduce((a, b) => (a > b ? a : b), "");

/** The groups to look at: one row each with its prefs. (Addresses stay encrypted until a send.) A switch counts only when it can work: admin news needs an admin browser, "about me" needs a chosen person. */
async function eligible(env) {
  return (await digestRecipients(env)).map((r) => ({
    ...r,
    photos: !!r.a_photos,
    admin: !!(r.a_admin && r.has_admin),
    a_me_tagged: !!(r.a_me_tagged && r.me_person_id), a_about_me: !!(r.a_about_me && r.me_person_id),
  })).filter((g) => g.photos || g.admin || g.a_tags || g.a_me_tagged || g.a_answers || g.a_about_me || g.a_mine || g.a_all_asks);
}

/** What is new for one group: [{ key, n, photoId? }] plus the cursors to move to if a message goes out. */
async function newsFor(env, g, st, lastSeen, now, ctx) {
  const reasons = [];
  const quiet = sqlTime(now - QUIET_MINUTES * 60_000);
  const { maxEvent, examined } = ctx.marks ||= { // the same for every group, so read once per run
    maxEvent: (await env.DB.prepare("SELECT COALESCE(MAX(id), 0) AS m FROM alert_events").first()).m,
    examined: (await env.DB.prepare("SELECT COALESCE(MAX(id), 0) AS m FROM photos WHERE uploaded_at <= ?").bind(quiet).first()).m,
  };
  // Tags and questions come first (answers, then tags, then asks, then photos): what concerns this person most.
  const asks = await askNews(env, g, st, lastSeen, maxEvent);
  const lead = [...asks.filter((r) => r.key === "answers"), ...(await tagNews(env, g, st, lastSeen, maxEvent, ctx)), ...asks.filter((r) => r.key !== "answers")];
  if (g.photos) {
    const row = await env.DB.prepare(`SELECT COUNT(*) AS n, MIN(id) AS first FROM photos
        WHERE id > ? AND deleted_at IS NULL AND uploaded_at <= ? AND uploaded_at > ?
          AND (uploaded_by IS NULL OR uploaded_by NOT IN (SELECT device_id FROM device_sync_members WHERE sync_id = ?))`).bind(Math.max(st.photo_cursor, await idFloor(env, "photos", lastSeen)), quiet, lastSeen, g.sync_id).first();
    if (row.n) reasons.push({ key: "photos", n: row.n, photoId: row.first });
  }
  if (g.admin) {
    const floor = maxOf(st.since, st.last_alert_at, lastSeen);
    const nb = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM alert_events WHERE kind = 'admin' AND detail = 'newbrowser' AND id > ? AND created_at > ?
        AND (device_id IS NULL OR device_id NOT IN (SELECT device_id FROM device_sync_members WHERE sync_id = ?))`).bind(st.event_cursor, lastSeen, g.sync_id).first()).n;
    const flagged = (await env.DB.prepare("SELECT COUNT(*) AS n FROM photos WHERE delete_flagged_by IS NOT NULL AND deleted_at IS NULL AND updated_at > ?").bind(floor || "0").first()).n;
    // "Waiting more than 7 days" counts the requests that crossed that line since the floor, so it is said once, not every week.
    const overdue = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM (SELECT CASE WHEN status = 'viewonly' THEN more_at ELSE created_at END AS at FROM devices WHERE ${ASKING_SQL}) WHERE at <= ? AND at > ?`).bind(sqlTime(now - OVERDUE_DAYS * DAY), sqlTime(Date.parse((floor || "1970-01-01 00:00:00").replace(" ", "T") + "Z") - OVERDUE_DAYS * DAY)).first()).n;
    if (overdue) reasons.push({ key: "overdue", n: overdue });
    if (flagged) reasons.push({ key: "flagged", n: flagged });
    if (nb) reasons.push({ key: "newbrowsers", n: nb });
  }
  return { reasons: [...lead, ...reasons], photo_cursor: Math.max(st.photo_cursor, examined), event_cursor: Math.max(st.event_cursor, maxEvent) };
}

/**
 * The hourly run. `dry` (default: the site's dry-run setting) plans without sending or moving anything.
 * → { dry, sent, would_send, held: { debounce, nothing, gave_up, capped }, groups, samples: [{ subject, text }] } (numbers and fixed wording only).
 */
export async function sweep(env, { dry, site, now = Date.now(), record = true } = {}) {
  const out = { dry: false, sent: 0, would_send: 0, held: { debounce: 0, nothing: 0, gave_up: 0, capped: 0 }, groups: 0, quick: { sent: 0, would_send: 0 }, reasons: {}, samples: [] };
  if (!(await enabled(env)) || !mailConfig(env).configured || !alertsKeyOk(env)) return out;
  dry = dry ?? (await dryRun(env));
  out.dry = dry;
  try { site = site || siteOf(env); } catch { console.error("alerts: SITE_URL is not set, so the hourly run can't build links"); out.problem = "no_site_url"; return out; }

  const days = await debounceDays(env);
  const perRun = await intSetting(env, "alerts_max_per_run", 100, 1, 1000);
  const perDay = await intSetting(env, "alerts_max_per_day", 300, 1, 10000);
  let todays = await sentToday(env);
  const groups = await eligible(env);
  out.groups = groups.length;
  const seen = new Set();
  const ctx = {}; // the family links, read once per run (follows resolve with them)

  for (const g of groups) {
    const lastSeenRow = await env.DB.prepare("SELECT MAX(v.at) AS s FROM device_sync_members m JOIN device_visits v ON v.device_id = m.device_id WHERE m.sync_id = ?").bind(g.sync_id).first();
    const lastSeen = lastSeenRow?.s || "0";
    let st = await env.DB.prepare("SELECT event_cursor, photo_cursor, last_alert_at, consecutive, since, tags_since, asks_since FROM alert_state WHERE sync_id = ?").bind(g.sync_id).first();
    if (!st) { // first time seen (switch turned on before this existed, or the row was lost): start from now, so no backlog is announced
      st = { event_cursor: (await env.DB.prepare("SELECT COALESCE(MAX(id), 0) AS m FROM alert_events").first()).m, photo_cursor: (await env.DB.prepare("SELECT COALESCE(MAX(id), 0) AS m FROM photos").first()).m, last_alert_at: null, consecutive: 0, since: sqlTime(now), tags_since: sqlTime(now), asks_since: sqlTime(now) };
      if (!dry) await env.DB.prepare("INSERT OR IGNORE INTO alert_state (sync_id, event_cursor, photo_cursor, since, tags_since, asks_since) VALUES (?, ?, ?, ?, ?, ?)").bind(g.sync_id, st.event_cursor, st.photo_cursor, st.since, st.tags_since, st.asks_since).run();
    }
    const visited = !!st.last_alert_at && lastSeen > st.last_alert_at;
    const consecutive = visited ? 0 : st.consecutive;
    const dueByTime = !st.last_alert_at || now - Date.parse(st.last_alert_at.replace(" ", "T") + "Z") >= days * DAY;
    if (!(visited || dueByTime || !st.last_alert_at)) { out.held.debounce++; continue; }
    if (consecutive >= GIVE_UP_AFTER) { out.held.gave_up++; continue; }

    const news = await newsFor(env, g, st, lastSeen, now, ctx);
    if (!news.reasons.length) { out.held.nothing++; continue; }
    if (out.sent + out.would_send >= perRun || todays + out.sent >= perDay) { out.held.capped++; if (out.held.capped === 1) console.error("alerts: send limit reached, the rest waits for the next run"); continue; }

    const last = consecutive + 1 >= GIVE_UP_AFTER;
    const links = dry ? sampleTokens() : await linkTokens(env, g.sync_id, g.email_hash);
    const m = digestMessage({ site, name: dry ? null : g.name, reasons: news.reasons, last, links });
    if (dry) {
      out.would_send++;
      for (const r of news.reasons) out.reasons[r.key] = (out.reasons[r.key] || 0) + 1; // how many people would hear each kind of line
      if (!seen.has(m.text) && out.samples.length < 5) { seen.add(m.text); out.samples.push({ subject: m.subject, text: m.text }); }
      continue;
    }
    const to = await addressOf(env, g);
    if (!to) continue;
    const res = await sendMail(env, { to, ...m });
    if (!res.ok) continue; // nothing moves: the next run tries again
    out.sent++;
    await noteSent(env);
    await env.DB.prepare(`INSERT INTO alert_state (sync_id, event_cursor, photo_cursor, last_alert_at, consecutive, since) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
        ON CONFLICT(sync_id) DO UPDATE SET event_cursor = excluded.event_cursor, photo_cursor = excluded.photo_cursor, last_alert_at = excluded.last_alert_at, consecutive = excluded.consecutive`)
      .bind(g.sync_id, news.event_cursor, news.photo_cursor, sqlTime(now), consecutive + 1, st.since).run();
  }

  // Quick alerts that were held (coalescing window, a failed send) go out now.
  const q = await sendQuick(env, site, { dry });
  out.quick = { sent: q.sent, would_send: q.plan.length };
  if (dry) out.samples.push(...q.plan.slice(0, 3).map((p) => ({ subject: p.subject, text: p.text })));
  if (record) await writeSetting(env, "alerts_last_run", JSON.stringify({ at: sqlTime(now), dry, sent: out.sent, would_send: out.would_send, held: out.held, quick: out.quick, groups: out.groups }));
  return out;
}

/** The last run, as numbers (for Admin → Site settings → Alerts). */
export async function lastRun(env) {
  try { return JSON.parse(await readSetting(env, "alerts_last_run", "null")); } catch { return null; }
}

/** Daily: events older than 60 days, and the send counters older than a day. */
export async function cleanup(env) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM alert_events WHERE created_at < datetime('now', '-60 days')"),
    env.DB.prepare("DELETE FROM login_attempts WHERE ip = 'alertsent:all' AND at < ?").bind(Math.floor(Date.now() / 1000) - 86400),
  ]);
}
