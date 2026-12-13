// Alerts PR 4: the hourly sweep (digest of new photos and admin news), the debounce, the quick alerts for admins, the footer links,
// the dry run, and the privacy rules of every message. No real mail: a fake `send_email` binding records what would be sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { HttpError } from "../src/util.js";
import { login, elevate } from "../src/auth.js";
import * as access from "../src/access.js";
import { encryptText, addressHash } from "../src/alertskey.js";
import { sweep, QUIET_MINUTES } from "../src/sweep.js";
import { sendQuick, QUICK } from "../src/urgent.js";
import { putPrefs, sendMyTest } from "../src/alertprefs.js";
import { unsubRoute, oneClickRoute, oneClickPage, makeToken, linkTokens } from "../src/alertunsub.js";
import { WORDING, digestMessage, quickMessage, breakerMessage, myTestMessage, reasonText } from "../src/messages.js";
import { coarseDevice, DEVICE_WORDS, sqlTime } from "../src/alertevents.js";
import { putAlerts, getAlerts, preview } from "../src/alerts.js";
import { runCron, CRON_JOBS } from "../src/index.js";

const KEY = Buffer.alloc(32, 7).toString("base64");
const BASE = "https://photos.example.com";
const T0 = Date.parse("2026-12-10T12:00:00Z");
const HOUR = 3600_000, DAY = 86400_000;
const at = (ms) => sqlTime(ms);
const err = async (p) => { try { await p; return 200; } catch (e) { assert.ok(e instanceof HttpError, e); return e.status; } };

function setup(extra = {}) {
  const sent = [];
  const env = {
    DB: testDb(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), SITE_TITLE: "Test Photos", SITE_URL: BASE,
    MAIL_FROM: "alerts@mail.example.com", ALERTS_KEY: KEY,
    EMAIL: { send: async (m) => { sent.push(m); return { messageId: "x" }; } },
    ...extra,
  };
  env.sent = sent;
  env.DB.raw.prepare("INSERT INTO settings (key, value) VALUES ('alerts_enabled', 'on') ON CONFLICT(key) DO UPDATE SET value = 'on'").run();
  return env;
}
const db = (env) => env.DB.raw;
const setSetting = (env, k, v) => db(env).prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);

/** A person: a browser, a sync group, a confirmed address (<id>@example.com), prefs. */
async function person(env, id, { admin = false, status = "trusted", seen = at(T0 - 30 * DAY), flags = {}, confirmed = true, name = null } = {}) {
  db(env).prepare("INSERT INTO devices (id, name, status, can_upload, is_admin, last_seen, ua) VALUES (?, ?, ?, 1, ?, ?, 'UA-UNIQUE-STRING')").run(id, name || id, status, admin ? 1 : 0, seen);
  db(env).prepare("INSERT INTO device_visits (device_id, at) VALUES (?, ?)").run(id, seen); // a real visit at that time
  const sync = `${id}`.padEnd(32, "0").slice(0, 32).replace(/[^0-9a-f]/g, "a");
  db(env).prepare("INSERT INTO device_syncs (id, name) VALUES (?, ?)").run(sync, name || id);
  db(env).prepare("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES (?, ?, 'first')").run(id, sync);
  const addr = `${id}@example.com`;
  if (confirmed) db(env).prepare("INSERT INTO alert_email (sync_id, email_enc, email_hash) VALUES (?, ?, ?)").run(sync, await encryptText(env, addr), await addressHash(env, addr));
  const f = { email_on: 1, a_photos: 0, a_admin: 0, a_urgent: 0, ...flags };
  db(env).prepare("INSERT INTO alert_prefs (sync_id, email_on, a_photos, a_admin, a_urgent) VALUES (?, ?, ?, ?, ?)").run(sync, f.email_on, f.a_photos, f.a_admin, f.a_urgent);
  db(env).prepare("INSERT INTO alert_state (sync_id, event_cursor, photo_cursor, since) VALUES (?, 0, 0, ?)").run(sync, at(T0 - 60 * DAY));
  return { id, sync, addr };
}
let sha = 0;
const photo = (env, whenMs, extra = {}) => {
  db(env).prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_at, uploaded_by, caption, deleted_at, delete_flagged_by, updated_at) VALUES (?, 'o', 'd', 't', 1, 1, 1, 1, 1, ?, ?, ?, ?, ?, ?)")
    .run(`sha${++sha}`, at(whenMs), extra.by ?? null, extra.caption ?? null, extra.deleted ?? null, extra.flagged ?? null, at(extra.updated ?? whenMs));
  return db(env).prepare("SELECT MAX(id) AS m FROM photos").get().m;
};
const photos = (env, n, whenMs) => Array.from({ length: n }, () => photo(env, whenMs));
const visit = (env, id, when) => db(env).prepare("INSERT INTO device_visits (device_id, at) VALUES (?, ?) ON CONFLICT(device_id) DO UPDATE SET at = excluded.at").run(id, when);
const state = (env, sync) => db(env).prepare("SELECT * FROM alert_state WHERE sync_id = ?").get(sync);
const mail = (env) => env.sent.map((m) => ({ to: m.to, subject: m.subject, text: m.text, html: m.html, headers: m.headers }));
const run = (env, now = T0, extra = {}) => sweep(env, { now, ...extra });

// ---------- off by default, and only confirmed addresses ----------
test("off by default: nothing is sent and nothing is looked at", async () => {
  const env = setup();
  setSetting(env, "alerts_enabled", "off");
  const p = await person(env, "ann", { flags: { a_photos: 1 } });
  photos(env, 3, T0 - 3 * HOUR);
  const r = await run(env);
  assert.equal(r.sent, 0); assert.equal(r.groups, 0);
  assert.equal(env.sent.length, 0);
  assert.equal(state(env, p.sync).last_alert_at, null);
});

test("only a confirmed address, with the channel on, not suppressed, and a browser that can use the site, is ever mailed", async () => {
  const env = setup();
  await person(env, "unconf", { confirmed: false, flags: { a_photos: 1 } }); // no confirmed row (a pending one never counts)
  db(env).prepare("INSERT INTO alert_email_pending (sync_id, device_id, email_enc, email_hash, token_hash, expires_at) VALUES (?, 'unconf', 'x', 'h', 't', datetime('now', '+1 day'))").run(db(env).prepare("SELECT id FROM device_syncs").get().id === undefined ? "" : "unconf".padEnd(32, "0").slice(0, 32).replace(/[^0-9a-f]/g, "a"));
  await person(env, "off", { flags: { a_photos: 1, email_on: 0 } });
  const sup = await person(env, "sup", { flags: { a_photos: 1 } });
  db(env).prepare("INSERT INTO alert_suppressed (email_hash, reason) VALUES (?, 'never')").run(await addressHash(env, sup.addr));
  await person(env, "blocked", { status: "blocked", flags: { a_photos: 1 } });
  await person(env, "viewonly", { status: "viewonly", flags: { a_photos: 1 } });
  await person(env, "noswitch", { flags: {} });
  photos(env, 5, T0 - 3 * HOUR);
  const r = await run(env);
  assert.equal(r.groups, 0);
  assert.equal(env.sent.length, 0);
  // and the one that qualifies gets exactly one message
  await person(env, "ok", { flags: { a_photos: 1 } });
  assert.equal((await run(env)).sent, 1);
  assert.equal(env.sent.length, 1);
  assert.equal(env.sent[0].to, "ok@example.com");
});

// ---------- the digest of new photos ----------
test("40 photos uploaded at once are ONE message, and nothing more until there is something new", async () => {
  const env = setup();
  const ann = await person(env, "ann", { flags: { a_photos: 1 } });
  photos(env, 40, T0 - 3 * HOUR);
  const r = await run(env);
  assert.equal(r.sent, 1);
  const m = mail(env)[0];
  assert.equal(m.subject, "Test Photos: something new");
  assert.match(m.text, /40 new photos/);
  assert.equal(state(env, ann.sync).photo_cursor, 40);
  assert.equal(state(env, ann.sync).consecutive, 1);
  assert.equal((await run(env, T0 + HOUR)).sent, 0); // nothing new, and debounced anyway
  photos(env, 2, T0 + HOUR / 2);
  assert.equal((await run(env, T0 + 2 * HOUR)).sent, 0); // new, but she was told an hour ago and has not visited: held
  assert.equal(env.sent.length, 1);
});

test("a single new photo links straight to it; several link to the home page", async () => {
  const env = setup();
  await person(env, "ann", { flags: { a_photos: 1 } });
  const id = photo(env, T0 - 2 * HOUR);
  await run(env);
  assert.match(mail(env)[0].text, new RegExp(`1 new photo\\n  ${BASE}/#/\\?photo=${id}\\n`));
  const env2 = setup();
  await person(env2, "ann", { flags: { a_photos: 1 } });
  photos(env2, 3, T0 - 2 * HOUR);
  await run(env2);
  assert.match(mail(env2)[0].text, new RegExp(`3 new photos\\n  ${BASE}/\\n`));
});

test("the quiet period: photos from the last 30 minutes wait for the next run, which then counts them", async () => {
  const env = setup();
  const ann = await person(env, "ann", { flags: { a_photos: 1 } });
  photos(env, 4, T0 - 10 * 60_000);
  assert.equal((await run(env)).sent, 0);
  assert.equal(state(env, ann.sync).photo_cursor, 0); // not moved
  assert.equal((await run(env, T0 + (QUIET_MINUTES + 1) * 60_000)).sent, 1);
  assert.match(mail(env)[0].text, /4 new photos/);
});

test("a visit cancels what was seen: an upload before the visit is not mailed, one after it is", async () => {
  const env = setup();
  await person(env, "ann", { seen: at(T0 - 1 * HOUR), flags: { a_photos: 1 } });
  photos(env, 40, T0 - 3 * HOUR); // before her visit
  assert.equal((await run(env)).sent, 0);
  photos(env, 5, T0 - 50 * 60_000); // after her visit, older than the quiet period
  assert.equal((await run(env)).sent, 1);
  assert.match(mail(env)[0].text, /5 new photos/);
  assert.doesNotMatch(mail(env)[0].text, /\b(40|45) new/);
});

test("your own uploads are not announced to you", async () => {
  const env = setup();
  await person(env, "ann", { flags: { a_photos: 1 } });
  photos(env, 3, T0 - 3 * HOUR).forEach(() => {});
  db(env).prepare("UPDATE photos SET uploaded_by = 'ann'").run();
  assert.equal((await run(env)).sent, 0);
  photo(env, T0 - 3 * HOUR, { by: null });
  assert.equal((await run(env)).sent, 1);
  assert.match(mail(env)[0].text, /1 new photo/);
});

test("photos in the Trash are not counted", async () => {
  const env = setup();
  await person(env, "ann", { flags: { a_photos: 1 } });
  photo(env, T0 - 3 * HOUR, { deleted: at(T0 - 2 * HOUR) });
  assert.equal((await run(env)).sent, 0);
});

// ---------- debounce ----------
test("debounce: held until she visits or the days pass; held news is folded into the next message", async () => {
  const env = setup();
  const ann = await person(env, "ann", { flags: { a_photos: 1 } });
  photos(env, 2, T0 - 3 * HOUR);
  await run(env); // first message
  assert.equal(env.sent.length, 1);
  const after = (days) => T0 + days * DAY;
  photos(env, 3, after(1) - 2 * HOUR);
  assert.equal((await run(env, after(1))).sent, 0);
  assert.equal((await run(env, after(6))).sent, 0);
  assert.equal(state(env, ann.sync).photo_cursor, 2); // nothing moved while held
  photos(env, 1, after(6));
  assert.equal((await run(env, after(7) + HOUR)).sent, 1); // 7 days: one message for everything missed
  assert.match(mail(env)[1].text, /4 new photos/);
  // a visit opens it early
  photos(env, 2, after(7) + 2 * HOUR);
  visit(env, "ann", at(after(7) + 3 * HOUR));
  photos(env, 2, after(7) + 4 * HOUR);
  assert.equal((await run(env, after(7) + 6 * HOUR)).sent, 1);
  assert.match(mail(env)[2].text, /2 new photos/); // only what came after the visit
  assert.equal(state(env, ann.sync).consecutive, 1); // the visit reset the count
});

test("the admin's debounce days setting is used (1 to 30)", async () => {
  const env = setup();
  await person(env, "ann", { flags: { a_photos: 1 } });
  setSetting(env, "alerts_debounce_days", "1");
  photos(env, 1, T0 - 3 * HOUR);
  await run(env);
  photos(env, 1, T0 + 12 * HOUR);
  assert.equal((await run(env, T0 + 18 * HOUR)).sent, 0);
  assert.equal((await run(env, T0 + 1 * DAY + 2 * HOUR)).sent, 1);
  setSetting(env, "alerts_debounce_days", "banana");
  photos(env, 1, T0 + 2 * DAY);
  assert.equal((await run(env, T0 + 9 * DAY)).sent, 1); // not a number: the default 7
});

test("the 4th message in a row says it is the last, and the 5th is never sent without a visit", async () => {
  const env = setup();
  const ann = await person(env, "ann", { flags: { a_photos: 1 } });
  let now = T0;
  for (let i = 1; i <= 5; i++) {
    photo(env, now - 2 * HOUR);
    await run(env, now);
    now += 8 * DAY;
  }
  assert.equal(env.sent.length, 4);
  assert.doesNotMatch(mail(env)[2].text, /last one/);
  assert.match(mail(env)[3].text, /this is the last one for now/);
  assert.equal(state(env, ann.sync).consecutive, 4);
  visit(env, "ann", at(now - HOUR));
  photo(env, now - 30 * 60_000 - 1000);
  assert.equal((await run(env, now)).sent, 1); // a visit starts it over
  assert.doesNotMatch(mail(env)[4].text, /last one/);
  assert.equal(state(env, ann.sync).consecutive, 1);
});

test("a failed send moves nothing, so the next run tries again", async () => {
  const env = setup();
  const ann = await person(env, "ann", { flags: { a_photos: 1 } });
  photos(env, 3, T0 - 3 * HOUR);
  const good = env.EMAIL;
  env.EMAIL = { send: async () => { throw Object.assign(new Error("x"), { code: "E_DAILY_LIMIT_EXCEEDED" }); } };
  const r = await run(env);
  assert.equal(r.sent, 0);
  assert.deepEqual([state(env, ann.sync).photo_cursor, state(env, ann.sync).last_alert_at, state(env, ann.sync).consecutive], [0, null, 0]);
  env.EMAIL = good;
  assert.equal((await run(env, T0 + HOUR)).sent, 1);
});

test("caps: at most alerts_max_per_run messages in a run, and alerts_max_per_day a day", async () => {
  const env = setup();
  for (const id of ["a1", "a2", "a3"]) await person(env, id, { flags: { a_photos: 1 } });
  photos(env, 2, T0 - 3 * HOUR);
  setSetting(env, "alerts_max_per_run", "2");
  const r = await run(env);
  assert.equal(r.sent, 2); assert.equal(r.held.capped, 1);
  setSetting(env, "alerts_max_per_run", "100"); setSetting(env, "alerts_max_per_day", "2");
  assert.equal((await run(env, T0 + HOUR)).sent, 0); // the day's two are used
});

// ---------- admin news ----------
test("admin news: flagged photos, requests waiting over 7 days, new browsers in auto trust mode; only for admins", async () => {
  const env = setup();
  const adm = await person(env, "boss", { admin: true, flags: { a_admin: 1 } });
  const notAdmin = await person(env, "cousin", { flags: { a_admin: 1 } }); // set directly: the screen would refuse it
  db(env).prepare("UPDATE alert_state SET since = ?").run(at(T0 - 4 * DAY)); // the switches went on 4 days ago
  photo(env, T0 - 3 * HOUR, { flagged: "Pat", updated: T0 - 2 * HOUR }); // flagged after the switch: news
  photo(env, T0 - 10 * DAY, { flagged: "Pat", updated: T0 - 5 * DAY }); // flagged before it: not news
  db(env).prepare("INSERT INTO devices (id, status, created_at) VALUES ('req1', 'requested', ?)").run(at(T0 - 8 * DAY)); // passed 7 days a day ago
  db(env).prepare("INSERT INTO devices (id, status, created_at) VALUES ('req2', 'requested', ?)").run(at(T0 - 1 * DAY)); // not yet
  db(env).prepare("INSERT INTO devices (id, status, created_at) VALUES ('req3', 'requested', ?)").run(at(T0 - 20 * DAY)); // passed it before the switch: not news
  db(env).prepare("INSERT INTO alert_events (kind, detail, device_id, created_at) VALUES ('admin', 'newbrowser', 'x1', ?)").run(at(T0 - 2 * HOUR));
  let r = await run(env);
  assert.equal(r.sent, 1);
  const text = mail(env)[0].text;
  assert.equal(env.sent[0].to, "boss@example.com");
  assert.match(text, /1 photo is flagged for deletion/);
  assert.match(text, /1 new browser signed in/);
  assert.match(text, /1 access request has been waiting more than 7 days/);
  assert.match(text, new RegExp(`${BASE}/#/admin/tools\\?open=trash`));
  assert.match(text, new RegExp(`${BASE}/#/admin/access`));
  assert.equal(db(env).prepare("SELECT last_alert_at FROM alert_state WHERE sync_id = ?").get(notAdmin.sync).last_alert_at, null); // not an admin: nothing
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM alert_state WHERE last_alert_at IS NOT NULL").get().n, 1);
  assert.ok(adm);
});

// ---------- the messages ----------
test("every digest message: fixed wording only, the site's own links, the footer and the one-click header", async () => {
  const env = setup();
  const SECRET = "Zorblax-Marker";
  const ann = await person(env, "ann", { flags: { a_photos: 1 }, name: "Ann <b>x</b>" });
  db(env).prepare("INSERT INTO devices (id, name, status, ua, note) VALUES ('other', ?, 'trusted', ?, ?)").run(`Name-${SECRET}`, `UA-${SECRET}`, `Note-${SECRET}`);
  for (let i = 0; i < 3; i++) photo(env, T0 - 3 * HOUR, { caption: `Cap-${SECRET}`, by: "other" });
  await run(env);
  const m = mail(env)[0];
  for (const part of [m.subject, m.text, m.html, JSON.stringify(m.headers)]) assert.ok(!part.includes(SECRET), "marker leaked");
  assert.match(m.text, /^Hi Ann b x \/b,/); // the recipient's own name, cleaned (angle brackets gone)
  assert.ok(!m.html.includes("<b>x</b>"));
  const links = [...m.text.matchAll(/https?:\/\/\S+/g)].map((x) => x[0]);
  assert.ok(links.length >= 5);
  for (const l of links) assert.ok(l.startsWith(`${BASE}/`), l);
  assert.match(m.text, /Change email notifications: https:\/\/photos\.example\.com\/#\/alerts/);
  assert.match(m.text, /Unsubscribe from all email: /);
  assert.match(m.text, /Remove my details from the site: /);
  assert.match(m.text, /Turn off this type: /);
  assert.match(m.headers["List-Unsubscribe"], /^<https:\/\/photos\.example\.com\/api\/alerts\/public\/one-click\?t=all\./);
  assert.equal(m.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.deepEqual([...m.html.matchAll(/<img /g)].length, 1); // only the site icon
  assert.match(m.html, /alt="Test Photos"/);
  assert.ok(!m.text.includes(ann.addr) && !m.html.includes(ann.addr));
});

test("messages: every one builds, is plain text plus HTML, and holds no free text but the recipient's name", () => {
  const site = { title: "Test Photos", base: BASE };
  const z = "0".repeat(64), id = "0".repeat(32);
  const links = { all: `all.${id}.x.${z}`, remove: `remove.${id}.x.${z}`, type: { a_photos: `type.${id}.a_photos.${z}`, a_admin: `type.${id}.a_admin.${z}`, a_urgent: `type.${id}.a_urgent.${z}` } };
  const all = [
    digestMessage({ site, name: "Sam", reasons: [{ key: "photos", n: 12 }, { key: "flagged", n: 1 }, { key: "overdue", n: 2 }, { key: "newbrowsers", n: 3 }], last: true, links }),
    quickMessage({ site, name: "Sam", cls: "security", events: [{ kind: "elevate", detail: "iPhone <script>", created_at: "2026-12-10 12:00:01" }, { kind: "newdev", detail: "Android phone", created_at: "2026-12-10 12:01:00" }, { kind: "badlogin", detail: null, created_at: "2026-12-10 12:02:00" }], links }),
    quickMessage({ site, name: "Sam", cls: "security", events: [{ kind: "newdev", detail: "Mac", created_at: "2026-12-10 12:01:00" }, { kind: "newdev", detail: "Mac", created_at: "2026-12-10 12:01:30" }], links }),
    quickMessage({ site, name: "Sam", cls: "access", events: [{ kind: "access", detail: null, created_at: "2026-12-10 12:01:00" }], waiting: 3, links }),
    breakerMessage({ site, name: "Sam", links }), myTestMessage({ site, name: "Sam", links }),
  ];
  for (const m of all) {
    assert.ok(m.subject.startsWith("Test Photos: "));
    assert.ok(m.text.length > 20 && m.html.includes("<html"));
    assert.ok(!m.text.includes("<script") && !m.html.includes("<script"), "unfixed detail got through");
    assert.match(m.headers["List-Unsubscribe-Post"], /One-Click/);
  }
  assert.match(all[1].text, /A browser was given admin rights\n/); // the made-up detail was replaced by nothing
  assert.match(all[2].text, /2 new browsers signed in/);
  assert.match(all[3].text, /3 people are waiting for access/);
  assert.equal(reasonText("photos", 1), "1 new photo");
  assert.equal(reasonText("photos", 2), "2 new photos");
  assert.deepEqual(DEVICE_WORDS.includes("device"), true);
});

test("the wording lives in one place: src/messages.js holds every sentence of the sweep's messages", async () => {
  const { readFileSync } = await import("node:fs");
  for (const f of ["sweep.js", "urgent.js", "alertprefs.js", "alertunsub.js", "alertsend.js", "alertevents.js"]) {
    const src = readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
    assert.ok(!/(heading|notes|subject)\s*:\s*["'`]/.test(src), `${f} has message wording in it`);
  }
});

// ---------- prefs ----------
test("prefs: nothing can be switched on without a confirmed address; admin switches need an admin; turning on starts from now", async () => {
  const env = setup();
  db(env).prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('newbie', 'N', 'trusted', 1, 0)").run();
  const put = (id, b) => putPrefs(new Request("https://x/api/alerts/prefs", { method: "POST", body: JSON.stringify(b) }), env, { id, is_admin: 0 });
  assert.equal(await err(put("newbie", { a_photos: true })), 409);
  assert.equal(await err(put("newbie", { a_photos: "yes" })), 400);
  assert.equal(await err(put("newbie", { a_nonsense: true })), 400);
  assert.equal(await err(put("newbie", {})), 400);
  assert.equal(await err(putPrefs(new Request("https://x/", { method: "POST", body: JSON.stringify({ a_photos: true }) }), env, { viewer: true })), 403);
  const ann = await person(env, "ann", { flags: {} });
  photos(env, 10, T0 - 5 * DAY);
  await put("ann", { a_photos: true });
  assert.equal(await err(put("ann", { a_admin: true })), 403);
  assert.equal(await err(put("ann", { a_urgent: true })), 403);
  assert.equal(state(env, ann.sync).photo_cursor, 10); // the 10 old photos are not announced
  assert.equal((await run(env)).sent, 0);
  const boss = await person(env, "boss", { admin: true, flags: {} });
  await put("boss", { a_urgent: true, a_admin: true });
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM alert_urgent_state WHERE sync_id = ?").get(boss.sync).n, 2);
  await put("ann", { a_photos: false, email_on: false });
  assert.deepEqual(Object.values(db(env).prepare("SELECT email_on, a_photos FROM alert_prefs WHERE sync_id = ?").get(ann.sync)), [0, 0]);
});

test("Send me a test: only to a confirmed address, limited to 3 a day, with the footer links", async () => {
  const env = setup();
  const ann = await person(env, "ann", { flags: {} });
  db(env).prepare("INSERT INTO devices (id, name, status) VALUES ('nobody', 'n', 'trusted')").run();
  const go = (id) => sendMyTest(new Request("https://x/api/alerts/test", { method: "POST" }), env, { id });
  assert.equal(await err(go("nobody")), 409);
  for (let i = 0; i < 3; i++) await go("ann");
  assert.equal(await err(go("ann")), 429);
  assert.equal(env.sent.length, 3);
  assert.equal(env.sent[0].to, ann.addr);
  assert.match(env.sent[0].text, /This is a test of your alerts/);
  assert.match(env.sent[0].text, /Unsubscribe from all email/);
});

// ---------- the footer links ----------
test("unsubscribe links: all keeps the address, type turns one switch off, remove deletes; a GET changes nothing; bad and old signatures fail", async () => {
  const env = setup();
  const ann = await person(env, "ann", { flags: { a_photos: 1, a_admin: 1 } });
  const hash = await addressHash(env, ann.addr);
  const t = await linkTokens(env, ann.sync, hash);
  const call = (tok, peek) => unsubRoute(new Request("https://x/api/alerts/public/unsub", { method: "POST", body: JSON.stringify({ t: tok, peek }) }), env);
  const prefs = () => db(env).prepare("SELECT email_on, a_photos, a_admin FROM alert_prefs WHERE sync_id = ?").get(ann.sync);
  // looking (peek) changes nothing
  assert.deepEqual(await (await call(t.all, true)).json(), { purpose: "all", what: null });
  assert.deepEqual(await (await call(t.type.a_photos, true)).json(), { purpose: "type", what: "New photos" });
  assert.deepEqual({ ...prefs() }, { email_on: 1, a_photos: 1, a_admin: 1 });
  // the one-click address opened in a browser only redirects
  const page = oneClickPage(new URL(`${BASE}/api/alerts/public/one-click?t=${t.all}`));
  assert.equal(page.status, 302);
  assert.deepEqual({ ...prefs() }, { email_on: 1, a_photos: 1, a_admin: 1 });
  // this type
  await call(t.type.a_photos);
  assert.deepEqual({ ...prefs() }, { email_on: 1, a_photos: 0, a_admin: 1 });
  // all email: address stays
  await call(t.all);
  assert.equal(prefs().email_on, 0);
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM alert_email WHERE sync_id = ?").get(ann.sync).n, 1);
  // bad signatures
  const bad = t.all.slice(0, -1) + (t.all.endsWith("0") ? "1" : "0");
  assert.equal(await err(call(bad)), 400);
  assert.equal(await err(call("junk")), 400);
  assert.equal(await err(call(t.all.replace(/^all/, "remove"))), 400); // a signature for one purpose doesn't do another
  assert.equal(await err(call(t.type.a_admin.replace("a_admin", "a_photos"))), 400);
  // remove
  await call(t.remove);
  for (const tbl of ["alert_email", "alert_prefs", "alert_state"]) assert.equal(db(env).prepare(`SELECT COUNT(*) AS n FROM ${tbl} WHERE sync_id = ?`).get(ann.sync).n, 0, tbl);
  // old links stop working once the address is gone or replaced
  assert.equal(await err(call(t.all)), 400);
  db(env).prepare("INSERT INTO alert_email (sync_id, email_enc, email_hash) VALUES (?, 'x', 'otherhash')").run(ann.sync);
  assert.equal(await err(call(t.all)), 400);
});

test("one-click unsubscribe: a POST with no custom header, only ever 'all', never the other purposes", async () => {
  const env = setup();
  const ann = await person(env, "ann", { flags: { a_photos: 1 } });
  const hash = await addressHash(env, ann.addr);
  const t = await linkTokens(env, ann.sync, hash);
  const one = (tok) => oneClickRoute(new Request(`${BASE}/api/alerts/public/one-click?t=${tok}`, { method: "POST", body: "List-Unsubscribe=One-Click" }), env, new URL(`${BASE}/api/alerts/public/one-click?t=${tok}`));
  assert.equal(await err(one(t.remove)), 400);
  assert.equal(await err(one(t.type.a_photos)), 400);
  assert.equal(db(env).prepare("SELECT email_on FROM alert_prefs WHERE sync_id = ?").get(ann.sync).email_on, 1);
  await one(t.all);
  assert.equal(db(env).prepare("SELECT email_on FROM alert_prefs WHERE sync_id = ?").get(ann.sync).email_on, 0);
  // and through the real router, outside the x-requested-with check
  const { default: worker } = await import("../src/index.js");
  const env2 = setup();
  const b = await person(env2, "bob", { flags: { a_photos: 1 } });
  const t2 = await linkTokens(env2, b.sync, await addressHash(env2, b.addr));
  const res = await worker.fetch(new Request(`${BASE}/api/alerts/public/one-click?t=${t2.all}`, { method: "POST", body: "List-Unsubscribe=One-Click" }), env2, { waitUntil() {} });
  assert.equal(res.status, 200);
  assert.equal(db(env2).prepare("SELECT email_on FROM alert_prefs WHERE sync_id = ?").get(b.sync).email_on, 0);
  const noHeader = await worker.fetch(new Request(`${BASE}/api/alerts/public/unsub`, { method: "POST", body: JSON.stringify({ t: t2.type.a_photos }) }), env2, { waitUntil() {} });
  assert.equal(noHeader.status, 403); // the other public route still needs the header
});

test("an unsubscribed or removed person gets nothing from the next sweep", async () => {
  const env = setup();
  const ann = await person(env, "ann", { flags: { a_photos: 1 } });
  photos(env, 2, T0 - 3 * HOUR);
  const t = await linkTokens(env, ann.sync, await addressHash(env, ann.addr));
  await oneClickRoute(new Request(BASE, { method: "POST" }), env, new URL(`${BASE}/api/alerts/public/one-click?t=${t.all}`));
  assert.equal((await run(env)).sent, 0);
  assert.equal(env.sent.length, 0);
});

// ---------- dry run and preview ----------
test("dry run: says what would go out and sends nothing, moves nothing, holds no working link and no address", async () => {
  const env = setup();
  const ann = await person(env, "ann", { flags: { a_photos: 1 } });
  await person(env, "bob", { flags: { a_photos: 1 } });
  photos(env, 6, T0 - 3 * HOUR);
  setSetting(env, "alerts_dry_run", "on");
  const r = await run(env);
  assert.equal(r.dry, true); assert.equal(r.sent, 0); assert.equal(r.would_send, 2);
  assert.equal(r.samples.length, 1); // identical messages are shown once
  assert.match(r.samples[0].text, /6 new photos/);
  assert.equal(env.sent.length, 0);
  assert.deepEqual([state(env, ann.sync).photo_cursor, state(env, ann.sync).last_alert_at], [0, null]);
  const blob = JSON.stringify(r);
  assert.ok(!blob.includes("example.com/api/alerts/public") || /0{64}/.test(blob));
  assert.ok(!/ann@|bob@/.test(blob));
  for (const tok of blob.match(/[a-z]+\.[0-9a-f]{32}\.[a-z_]+\.[0-9a-f]{64}/g) || []) assert.match(tok, /0{64}$/);
  // switching dry run off sends for real
  setSetting(env, "alerts_dry_run", "off");
  assert.equal((await run(env)).sent, 2);
});

test("Admin preview: admin only, never sends, never records, shows counts", async () => {
  const env = setup();
  await person(env, "ann", { flags: { a_photos: 1 } });
  photos(env, 6, T0 - 3 * HOUR);
  const req = new Request(`${BASE}/api/admin/alerts/preview`);
  assert.equal(await err(preview(req, env, { is_admin: 0 })), 403);
  const body = await (await preview(req, env, { is_admin: 1 })).json();
  assert.equal(body.ok, true); assert.equal(body.would_send, 1); assert.equal(body.sent, 0);
  assert.equal(env.sent.length, 0);
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'alerts_last_run'").get().n, 0);
});

test("admin settings: debounce days 1 to 30 and the dry-run switch; and the panel never shows an address", async () => {
  const env = setup();
  await person(env, "ann", { flags: { a_photos: 1 } });
  const adm = { is_admin: 1, id: "x" };
  const put = (b) => putAlerts(new Request(BASE, { method: "POST", body: JSON.stringify(b) }), env, adm);
  for (const bad of [{ debounce_days: 0 }, { debounce_days: 31 }, { debounce_days: 2.5 }, { debounce_days: "7" }, { dry_run: "on" }, {}]) assert.equal(await err(put(bad)), 400, JSON.stringify(bad));
  assert.equal(await err(putAlerts(new Request(BASE, { method: "POST", body: JSON.stringify({ debounce_days: 3 }) }), env, { is_admin: 0 })), 403);
  await put({ debounce_days: 3, dry_run: true });
  const g = await (await getAlerts(env, adm)).json();
  assert.equal(g.debounce_days, 3); assert.equal(g.dry_run, true); assert.equal(g.site_url_set, true);
  assert.ok(!JSON.stringify(g).includes("example.com/") || !JSON.stringify(g).includes("ann@"));
  assert.ok(!JSON.stringify(g).includes("ann@example.com"));
});

// ---------- quick alerts ----------
const ctxOf = () => { const p = []; return { waitUntil: (x) => p.push(x), done: () => Promise.all(p) }; };
const signIn = async (env, { password = "f", ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) AppleWebKit Safari secret-ua-token", ip = "203.0.113.9", cookie } = {}) => {
  const ctx = ctxOf();
  const res = await login(new Request(`${BASE}/api/login`, { method: "POST", body: JSON.stringify({ password }), headers: { "user-agent": ua, "cf-connecting-ip": ip, ...(cookie ? { cookie } : {}) } }), env, ctx);
  await ctx.done();
  return res;
};
const wrongPassword = async (env, ip = "203.0.113.9") => { const ctx = ctxOf(); const s = await err(login(new Request(`${BASE}/api/login`, { method: "POST", body: JSON.stringify({ password: "nope" }), headers: { "cf-connecting-ip": ip } }), env, ctx)); await ctx.done(); return s; };

test("quick: a new browser in MANUAL trust mode is one message at once, saying only the fixed device word", async () => {
  const env = setup();
  setSetting(env, "trust_mode", "manual");
  await person(env, "boss", { admin: true, flags: { a_urgent: 1 } });
  db(env).prepare("INSERT OR REPLACE INTO alert_urgent_state (sync_id, class, cursor) SELECT sync_id, c, 0 FROM alert_prefs, (SELECT 'security' AS c UNION SELECT 'access') ").run();
  const res = await signIn(env);
  assert.equal(res.status, 200);
  assert.equal(env.sent.length, 1);
  const m = env.sent[0];
  assert.equal(m.subject, "Test Photos: security notice");
  assert.match(m.text, /A new browser signed in \(iPhone\)/);
  assert.match(m.text, /Latest: 2\d{3}-\d\d-\d\d \d\d:\d\d UTC\./);
  assert.match(m.text, new RegExp(`${BASE}/#/admin/devices`));
  for (const part of [m.text, m.html, m.subject, JSON.stringify(m.headers)]) { assert.ok(!part.includes("secret-ua-token")); assert.ok(!part.includes("203.0.113.9")); }
  // nothing the database keeps about the event holds the IP, user agent or a name
  const ev = db(env).prepare("SELECT * FROM alert_events").all();
  assert.equal(ev.length, 1);
  assert.ok(!JSON.stringify(ev).includes("secret-ua-token") && !JSON.stringify(ev).includes("203.0.113.9"));
  assert.ok(DEVICE_WORDS.includes(ev[0].detail));
  // a family-password sign-in is not an admin elevation
  assert.equal(ev[0].kind, "newdev");
});

test("quick: in AUTO trust mode a new browser is ordinary news (no quick message)", async () => {
  const env = setup();
  await person(env, "boss", { admin: true, flags: { a_urgent: 1, a_admin: 1 } });
  await signIn(env);
  assert.equal(env.sent.length, 0);
  const ev = db(env).prepare("SELECT kind, detail FROM alert_events").all();
  assert.deepEqual(ev.map((e) => ({ ...e })), [{ kind: "admin", detail: "newbrowser" }]);
});

test("quick: ten sign-ins in a minute are one message now and one grouped message at the next hourly run", async () => {
  const env = setup();
  setSetting(env, "trust_mode", "manual");
  const boss = await person(env, "boss", { admin: true, flags: { a_urgent: 1 } });
  await sendQuick(env, { title: "Test Photos", base: BASE }); // creates the cursor rows
  for (let i = 0; i < 10; i++) await signIn(env, { ua: `Mozilla/5.0 (Linux; Android ${i}) Mobile` });
  assert.equal(env.sent.length, 1);
  // the same device kind in the same minute is one fact: the first message says "A new browser signed in (Android phone)"
  assert.match(env.sent[0].text, /A new browser signed in \(Android phone\)/);
  for (const d of ["laptop-a", "laptop-b"]) db(env).prepare("INSERT INTO alert_events (kind, detail, device_id) VALUES ('newdev', ?, ?)").run("Windows computer", d);
  assert.equal((await sendQuick(env, { title: "Test Photos", base: BASE })).sent, 0); // inside the 10-minute window
  db(env).prepare("UPDATE alert_urgent_state SET last_at = ? WHERE sync_id = ? AND class = 'security'").run(at(Date.now() - 11 * 60_000), boss.sync);
  assert.equal((await sweep(env, { site: { title: "Test Photos", base: BASE } })).quick.sent, 1);
  assert.match(env.sent[1].text, /11 new browsers signed in/); // the 9 held back plus these 2
});

test("quick: the daily cap stops the sixth message but never an admin elevation; the cap is per recipient", async () => {
  const env = setup();
  const boss = await person(env, "boss", { admin: true, flags: { a_urgent: 1 } });
  const site = { title: "Test Photos", base: BASE };
  await sendQuick(env, site);
  const addEvent = (kind) => db(env).prepare("INSERT INTO alert_events (kind, detail, device_id) VALUES (?, 'Mac', ?)").run(kind, `d${Math.random()}`);
  for (let i = 0; i < QUICK.perDay + 2; i++) {
    db(env).prepare("UPDATE alert_urgent_state SET last_at = NULL WHERE sync_id = ?").run(boss.sync); // skip the 10-minute wait
    addEvent("newdev");
    await sendQuick(env, site);
  }
  assert.equal(env.sent.length, QUICK.perDay);
  db(env).prepare("UPDATE alert_urgent_state SET last_at = NULL WHERE sync_id = ?").run(boss.sync);
  addEvent("elevate");
  await sendQuick(env, site);
  assert.equal(env.sent.length, QUICK.perDay + 1);
  assert.match(env.sent.at(-1).text, /given admin rights/);
});

test("quick: the site-wide breaker sends ONE summary over 20 events an hour, then silence (admin rights still go through)", async () => {
  const env = setup();
  const boss = await person(env, "boss", { admin: true, flags: { a_urgent: 1 } });
  const site = { title: "Test Photos", base: BASE };
  await sendQuick(env, site);
  for (let i = 0; i < 25; i++) db(env).prepare("INSERT INTO alert_events (kind, detail, device_id) VALUES ('access', NULL, ?)").run(`d${i}`);
  db(env).prepare("INSERT INTO devices (id, status) VALUES ('w1', 'requested')").run();
  await sendQuick(env, site);
  assert.equal(env.sent.length, 1);
  assert.match(env.sent[0].text, /More than 20 security events or access requests/);
  for (let i = 0; i < 3; i++) { db(env).prepare("UPDATE alert_urgent_state SET last_at = NULL WHERE sync_id = ?").run(boss.sync); db(env).prepare("INSERT INTO alert_events (kind, detail, device_id) VALUES ('newdev', 'Mac', ?)").run(`n${i}`); await sendQuick(env, site); }
  assert.equal(env.sent.length, 1); // silence until the hour is over
  db(env).prepare("UPDATE alert_urgent_state SET last_at = NULL WHERE sync_id = ?").run(boss.sync);
  db(env).prepare("INSERT INTO alert_events (kind, detail, device_id) VALUES ('elevate', 'Mac', 'e1')").run();
  await sendQuick(env, site);
  assert.equal(env.sent.length, 2);
  assert.match(env.sent[1].text, /given admin rights/);
});

test("quick: a failed send leaves the event for the hourly run, and a sign-in is never affected", async () => {
  const env = setup();
  setSetting(env, "trust_mode", "manual");
  const boss = await person(env, "boss", { admin: true, flags: { a_urgent: 1 } });
  await sendQuick(env, { title: "T", base: BASE });
  const good = env.EMAIL;
  env.EMAIL = { send: async () => { throw new Error("boom ann@example.com"); } };
  const res = await signIn(env);
  assert.equal(res.status, 200); // the person signed in as always
  assert.match(res.headers.get("set-cookie"), /ph=/);
  assert.equal(db(env).prepare("SELECT last_at FROM alert_urgent_state WHERE sync_id = ? AND class = 'security'").get(boss.sync).last_at, null); // window not used up
  env.EMAIL = good;
  const r = await sweep(env, { site: { title: "T", base: BASE } });
  assert.equal(r.quick.sent, 1);
  assert.equal(env.sent.length, 1);
});

test("quick: a sign-in is not slowed or failed by alert code, even when the database for alerts is broken", async () => {
  const env = setup();
  setSetting(env, "trust_mode", "manual");
  await person(env, "boss", { admin: true, flags: { a_urgent: 1 } });
  db(env).exec("DROP TABLE alert_events");
  const ctx = ctxOf();
  const res = await login(new Request(`${BASE}/api/login`, { method: "POST", body: JSON.stringify({ password: "f" }), headers: { "user-agent": "Mozilla Android Mobile" } }), env, ctx);
  assert.equal(res.status, 200);
  await ctx.done(); // and the deferred work swallowed its own error
  assert.equal(env.sent.length, 0);
});

test("quick: only an admin with a confirmed address and the switch on gets anything; off or unconfirmed gets nothing", async () => {
  const env = setup();
  setSetting(env, "trust_mode", "manual");
  await person(env, "off", { admin: true, flags: { a_urgent: 0 } });
  await person(env, "unconf", { admin: true, confirmed: false, flags: { a_urgent: 1 } });
  await person(env, "notadmin", { flags: { a_urgent: 1 } });
  await person(env, "emailoff", { admin: true, flags: { a_urgent: 1, email_on: 0 } });
  await signIn(env);
  assert.equal(env.sent.length, 0);
});

test("quick: elevation by the admin password is told at once; wrong passwords fire once per burst of five", async () => {
  const env = setup();
  const boss = await person(env, "boss", { admin: true, flags: { a_urgent: 1 } });
  await sendQuick(env, { title: "T", base: BASE });
  db(env).prepare("INSERT INTO devices (id, name, status, can_upload, is_admin, ua) VALUES ('fam', 'Fam', 'trusted', 0, 0, 'Mozilla/5.0 (Windows NT 10.0) Chrome')").run();
  const ctx = ctxOf();
  await elevate(new Request(`${BASE}/api/elevate`, { method: "POST", body: JSON.stringify({ password: "a" }), headers: { "cf-connecting-ip": "198.51.100.1" } }), env, db(env).prepare("SELECT * FROM devices WHERE id = 'fam'").get(), ctx);
  await ctx.done();
  assert.equal(env.sent.length, 1);
  assert.match(env.sent[0].text, /A browser was given admin rights \(Windows computer\)/);
  db(env).prepare("UPDATE alert_urgent_state SET last_at = NULL WHERE sync_id = ?").run(boss.sync); // (the elevation message used the 10-minute window)
  for (let i = 0; i < 7; i++) await wrongPassword(env, "198.51.100.77");
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM alert_events WHERE kind = 'badlogin'").get().n, 1);
  assert.equal(env.sent.length, 2);
  assert.match(env.sent[1].text, /wrong passwords were tried/);
  assert.ok(!JSON.stringify(db(env).prepare("SELECT * FROM alert_events").all()).includes("198.51.100"));
  // a wrong admin password on /elevate counts too, and an already-admin browser asking again is not a new event
  const before = db(env).prepare("SELECT COUNT(*) AS n FROM alert_events WHERE kind = 'elevate'").get().n;
  await elevate(new Request(`${BASE}/x`, { method: "POST", body: JSON.stringify({ password: "a" }) }), env, db(env).prepare("SELECT * FROM devices WHERE id = 'fam'").get(), ctxOf());
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM alert_events WHERE kind = 'elevate'").get().n, before);
});

test("quick: the first access request goes at once, the rest wait; a request approved meanwhile is not announced", async () => {
  const env = setup();
  setSetting(env, "request_access", "on");
  const boss = await person(env, "boss", { admin: true, flags: { a_urgent: 1 } });
  await sendQuick(env, { title: "T", base: BASE });
  const ask = async (ip) => { const ctx = ctxOf(); await access.requestAccessRoute(new Request(`${BASE}/api/access/request`, { method: "POST", body: JSON.stringify({ name: "SecretName", note: "SecretNote" }), headers: { "cf-connecting-ip": ip, "user-agent": "secret-agent" } }), env, ctx); await ctx.done(); };
  await ask("192.0.2.1");
  assert.equal(env.sent.length, 1);
  assert.equal(env.sent[0].subject, "Test Photos: access request");
  assert.match(env.sent[0].text, /1 person is waiting for access/);
  for (const part of [env.sent[0].text, env.sent[0].html]) assert.ok(!/SecretName|SecretNote|secret-agent|192\.0\.2/.test(part));
  await ask("192.0.2.2"); await ask("192.0.2.3");
  assert.equal(env.sent.length, 1); // grouped for the next hourly run
  db(env).prepare("UPDATE alert_urgent_state SET last_at = ? WHERE sync_id = ? AND class = 'access'").run(at(Date.now() - 11 * 60_000), boss.sync);
  assert.equal((await sweep(env, { site: { title: "T", base: BASE } })).quick.sent, 1);
  assert.match(env.sent[1].text, /3 people are waiting for access/);
  // approved meanwhile: nothing to say
  db(env).prepare("UPDATE devices SET status = 'trusted' WHERE status = 'requested'").run();
  db(env).prepare("INSERT INTO alert_events (kind, device_id) VALUES ('access', 'gone')").run();
  db(env).prepare("UPDATE alert_urgent_state SET last_at = NULL WHERE sync_id = ?").run(boss.sync);
  await sendQuick(env, { title: "T", base: BASE });
  assert.equal(env.sent.length, 2);
});

test("quick: the quick alerts touch nothing of the ordinary debounce, and the ordinary digest touches nothing of theirs", async () => {
  const env = setup();
  setSetting(env, "trust_mode", "manual");
  const boss = await person(env, "boss", { admin: true, flags: { a_urgent: 1, a_photos: 1 } });
  await sendQuick(env, { title: "T", base: BASE });
  await signIn(env);
  const s = state(env, boss.sync);
  assert.deepEqual([s.last_alert_at, s.consecutive, s.photo_cursor], [null, 0, 0]);
});

test("events: one per kind, detail and device a minute; device words come from a fixed list", async () => {
  assert.equal(coarseDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 17)"), "iPhone");
  assert.equal(coarseDevice("Mozilla/5.0 (Linux; Android 14; Pixel) Mobile Safari"), "Android phone");
  assert.equal(coarseDevice("Mozilla/5.0 (Linux; Android 14; Tab) Safari"), "Android tablet");
  assert.equal(coarseDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)"), "Mac");
  assert.equal(coarseDevice("whatever"), "device");
  assert.equal(coarseDevice(undefined), "device");
  for (const ua of ["Windows NT", "X11; Linux", "iPad"]) assert.ok(DEVICE_WORDS.includes(coarseDevice(ua)));
});

// ---------- the cron ----------
test("cron: the hourly entry runs the sweep, and the daily jobs only in the 03:xx UTC run; the old daily line still works", async () => {
  assert.ok(CRON_JOBS["17 * * * *"] && CRON_JOBS["17 3 * * *"]);
  const env = setup();
  await person(env, "ann", { flags: { a_photos: 1 } });
  photos(env, 2, Date.now() - 3 * HOUR);
  db(env).prepare("INSERT INTO device_sync_codes (code_hash, sync_id, expires_at) VALUES ('h', ?, '2000-01-01 00:00:00')").run(db(env).prepare("SELECT id FROM device_syncs").get().id);
  await runCron({ cron: "17 * * * *", scheduledTime: Date.parse("2026-12-10T05:17:00Z") }, env);
  assert.equal(env.sent.length, 1); // swept
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM device_sync_codes").get().n, 1); // daily jobs not run at 05:17
  await runCron({ cron: "17 * * * *", scheduledTime: Date.parse("2026-12-10T03:17:00Z") }, env);
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM device_sync_codes").get().n, 0); // run at 03:17
  const env2 = setup();
  await person(env2, "ann", { flags: { a_photos: 1 } });
  photos(env2, 2, Date.now() - 3 * HOUR);
  await runCron({ cron: "17 3 * * *" }, env2);
  assert.equal(env2.sent.length, 0); // the old daily entry never sweeps
});

test("the sweep says so and stops when the site has no SITE_URL (it has no request to take a host from)", async () => {
  const env = setup({ SITE_URL: undefined });
  await person(env, "ann", { flags: { a_photos: 1 } });
  photos(env, 2, T0 - 3 * HOUR);
  const r = await run(env);
  assert.equal(r.problem, "no_site_url");
  assert.equal(env.sent.length, 0);
});

test("old events and send counters are cleaned daily", async () => {
  const env = setup();
  db(env).prepare("INSERT INTO alert_events (kind, created_at) VALUES ('access', datetime('now', '-61 days')), ('access', datetime('now'))").run();
  const { cleanup } = await import("../src/sweep.js");
  await cleanup(env);
  assert.equal(db(env).prepare("SELECT COUNT(*) AS n FROM alert_events").get().n, 1);
});

// ---------- only a real visit cancels ----------
import { noteVisit } from "../src/alertprefs.js";
import { loadDevice } from "../src/auth.js";

test("background polling doesn't cancel a digest; a real visit does", async () => {
  const env = setup();
  await person(env, "ann", { flags: { a_photos: 1 } });
  photos(env, 3, T0 - 3 * HOUR);
  // a tab left open keeps asking the server things (last_seen refreshed now, after the upload)
  db(env).prepare("UPDATE devices SET last_seen = ? WHERE id = 'ann'").run(at(T0 - HOUR));
  db(env).prepare("UPDATE devices SET last_seen = datetime('now', '-11 minutes') WHERE id = 'ann'").run();
  await loadDevice(env, "ann"); // any request: last_seen is bumped
  assert.ok(db(env).prepare("SELECT last_seen FROM devices WHERE id = 'ann'").get().last_seen > at(T0 - HOUR));
  assert.equal((await run(env, Date.now() + HOUR)).sent, 1); // still mailed: nothing but a visit counts
  assert.match(mail(env)[0].text, /3 new photos/);
  // a real visit after an upload cancels it
  const env2 = setup();
  await person(env2, "ann", { flags: { a_photos: 1 } });
  photos(env2, 3, Date.now() - 3 * HOUR);
  await noteVisit(env2, { id: "ann" });
  assert.equal((await run(env2, Date.now() + HOUR)).sent, 0);
  assert.equal(env2.sent.length, 0);
});

test("the visit route: members only, one write per 5 minutes", async () => {
  const env = setup();
  await person(env, "ann", { flags: {} });
  db(env).prepare("DELETE FROM device_visits").run();
  assert.equal(await err(noteVisit(env, { viewer: true })), 403);
  await noteVisit(env, { id: "ann" });
  db(env).prepare("UPDATE device_visits SET at = datetime('now', '-2 minutes')").run();
  const recent = db(env).prepare("SELECT at FROM device_visits").get().at;
  await noteVisit(env, { id: "ann" });
  assert.equal(db(env).prepare("SELECT at FROM device_visits").get().at, recent); // within 5 minutes: no write
  db(env).prepare("UPDATE device_visits SET at = datetime('now', '-6 minutes')").run();
  await noteVisit(env, { id: "ann" });
  assert.ok(db(env).prepare("SELECT at FROM device_visits").get().at > recent);
});
