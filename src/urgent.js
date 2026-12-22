// Quick alerts for admins (alerts plan 4.2a, with the owner's limits): sent at once, for security events and access requests,
// to admins who turned `a_urgent` on and have a confirmed address.
//
//   security: a browser was given admin rights; a burst of wrong passwords; a new browser signed in while the site is in MANUAL
//             trust mode (in auto trust mode a new browser is ordinary news in the digest instead);
//   access:   the first access request goes at once; more within 10 minutes wait for the hourly run, as one message.
//
// Limits: a recipient gets at most 10 quick messages a UTC day (a browser being given admin rights is never held back by this),
// and after one message the next waits 10 minutes (so a burst becomes one message with a count). A site-wide breaker: more than
// 20 quick events in an hour sends ONE summary and then silence until the clock hour ends (admin rights still go through).
// Events that could not be sent are kept and retried by the hourly run; ones older than 24 hours are dropped from quick alerts
// (the Devices and Access requests tabs still show everything). Nothing here can fail or slow a sign-in: sign-in code only calls
// signal(), which does all of its work after the response (waitUntil) inside a try/catch.
import { sendMail, mailConfig } from "./mail.js";
import { alertsKeyOk } from "./alertskey.js";
import { quickMessage, breakerMessage } from "./messages.js";
import { linkTokens, sampleTokens } from "./alertunsub.js";
import { recordEvent, QUICK_KINDS, ALL_QUICK_KINDS, sqlTime, coarseDevice } from "./alertevents.js";
import { ASKING_SQL } from "./nudge.js";
import { recipients, addressOf, enabled as alertsEnabled, dryRun, siteOf, noteSent } from "./alertsend.js";

export const QUICK = { perDay: 10, coalesceMinutes: 10, breakerPerHour: 20, staleHours: 24 };
const kindList = (kinds) => kinds.map((k) => `'${k}'`).join(","); // kinds are from the fixed lists above

/** Record a quick event and send what is due, all after the response. Returns a promise only when there is no ctx (tests, old callers). */
export function signal(env, ctx, request, kind, extra = {}) {
  const work = (async () => {
    try {
      if (!(await alertsEnabled(env))) return;
      await recordEvent(env, kind, extra);
      if (ALL_QUICK_KINDS.includes(kind)) await sendQuick(env, siteOf(env, request));
    } catch { console.error("alerts: quick alert failed"); } // the code only, never the error: it could name an address
  })();
  if (ctx?.waitUntil) { ctx.waitUntil(work); return undefined; }
  return work;
}
export { coarseDevice };

/** { sent, plan: [{ cls, subject, text }], held } — `dry` plans without sending, claiming or moving any cursor. */
export async function sendQuick(env, site, { dry } = {}) {
  const out = { sent: 0, plan: [], held: { capped: 0, waiting: 0, breaker: 0 } };
  if (!(await alertsEnabled(env)) || !mailConfig(env).configured || !alertsKeyOk(env)) return out;
  dry = dry ?? (await dryRun(env));
  const now = Date.now(), nowSql = sqlTime(now), today = nowSql.slice(0, 10);

  // The site-wide breaker.
  const hourly = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM alert_events WHERE kind IN (${kindList(ALL_QUICK_KINDS)}) AND created_at > ?`).bind(sqlTime(now - 3600_000)).first()).n;
  let tripped = false;
  if (hourly > QUICK.breakerPerHour) {
    tripped = true;
    const hourKey = new Date(now).toISOString().slice(0, 13);
    const claimed = dry ? true : await env.DB.prepare(`INSERT INTO settings (key, value) VALUES ('alerts_breaker', ?1)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE settings.value != excluded.value RETURNING key`).bind(hourKey).first();
    if (claimed) for (const r of await recipients(env, "a_urgent", { adminOnly: true })) await deliver(env, site, r, "breaker", null, dry, out);
  }

  for (const r of await recipients(env, "a_urgent", { adminOnly: true })) {
    for (const cls of ["security", "access"]) await oneClass(env, site, r, cls, { dry, now, nowSql, today, tripped }, out);
  }
  return out;
}

async function oneClass(env, site, r, cls, t, out) {
  await env.DB.prepare("INSERT OR IGNORE INTO alert_urgent_state (sync_id, class, cursor) VALUES (?, ?, (SELECT COALESCE(MAX(id), 0) FROM alert_events))").bind(r.sync_id, cls).run();
  const st = await env.DB.prepare("SELECT cursor, last_at, day, count FROM alert_urgent_state WHERE sync_id = ? AND class = ?").bind(r.sync_id, cls).first();
  const { results: all } = await env.DB.prepare(`SELECT id, kind, detail, created_at FROM alert_events WHERE id > ? AND kind IN (${kindList(QUICK_KINDS[cls])}) ORDER BY id`).bind(st.cursor).all();
  if (!all.length) return;
  const newest = all[all.length - 1].id;
  const stale = sqlTime(t.now - QUICK.staleHours * 3600_000);
  let events = all.filter((e) => e.created_at > stale);
  if (t.tripped) { // during a breaker hour only admin rights are sent; the rest of the flood is not replayed afterwards
    events = events.filter((e) => e.kind === "elevate");
    out.held.breaker += all.length - events.length;
  }
  const advance = (to, extra = "", args = []) => t.dry ? null : env.DB.prepare(`UPDATE alert_urgent_state SET cursor = ?${extra} WHERE sync_id = ? AND class = ?`).bind(to, ...args, r.sync_id, cls).run();
  if (!events.length) { await advance(newest); return; }

  let waiting = 0;
  if (cls === "access") {
    waiting = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM devices WHERE ${ASKING_SQL}`).first()).n;
    if (!waiting) { await advance(newest); return; } // approved or denied meanwhile: nothing to tell
  }
  const usedToday = (await env.DB.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM alert_urgent_state WHERE sync_id = ? AND day = ?").bind(r.sync_id, t.today).first()).n;
  if (usedToday >= QUICK.perDay && !events.some((e) => e.kind === "elevate")) { out.held.capped++; return; }

  if (t.dry) { await deliver(env, site, r, cls, { events, waiting }, true, out); return; }
  // Claim the coalescing window with one conditional UPDATE, so two requests can't both send.
  const claimed = await env.DB.prepare("UPDATE alert_urgent_state SET last_at = ? WHERE sync_id = ? AND class = ? AND (last_at IS NULL OR last_at <= ?) RETURNING sync_id")
    .bind(t.nowSql, r.sync_id, cls, sqlTime(t.now - QUICK.coalesceMinutes * 60_000)).first();
  if (!claimed) { out.held.waiting++; return; }
  const ok = await deliver(env, site, r, cls, { events, waiting }, false, out);
  if (ok) {
    await env.DB.prepare("UPDATE alert_urgent_state SET cursor = ?, day = ?, count = ? WHERE sync_id = ? AND class = ?").bind(newest, t.today, (st.day === t.today ? st.count : 0) + 1, r.sync_id, cls).run();
  } else {
    await env.DB.prepare("UPDATE alert_urgent_state SET last_at = ? WHERE sync_id = ? AND class = ?").bind(st.last_at, r.sync_id, cls).run(); // not sent: the next run tries again
  }
}

/** Build and (unless dry) send one message to a recipient. Returns true when it was sent. */
async function deliver(env, site, r, cls, data, dry, out) {
  const links = dry ? sampleTokens() : await linkTokens(env, r.sync_id, r.email_hash);
  const m = cls === "breaker" ? breakerMessage({ site, name: dry ? null : r.name, links }) : quickMessage({ site, name: dry ? null : r.name, cls, events: data.events, waiting: data.waiting, links });
  if (dry) { out.plan.push({ cls, subject: m.subject, text: m.text }); return true; }
  const to = await addressOf(env, r);
  if (!to) return false;
  const res = await sendMail(env, { to, ...m });
  if (res.ok) { out.sent++; await noteSent(env); }
  return res.ok;
}
