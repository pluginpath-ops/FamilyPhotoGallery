// Alerts, PR 3: an optional email address, confirmed by a link (src/alertemail.js), joining a group by email, and the
// verified-name rule on the leaderboard. No real mail: a fake `send_email` binding keeps every message.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDb } from "./d1.mjs";
import { sign, forgetSetting } from "../src/auth.js";
import worker, { CRON_JOBS } from "../src/index.js";
import * as sync from "../src/sync.js";
import * as people from "../src/people.js";
import { maskAddress, cleanup } from "../src/alertemail.js";
import { siteLink } from "../src/mail.js";

const KEY = Buffer.alloc(32, 7).toString("base64");
const ADDR = "ann.unique@example.com";
const ADDR2 = "bob.other@example.com";
const SECRETS = [ADDR, ADDR2, "ann.unique", "bob.other"];

function setup(extra = {}) {
  const sent = [];
  const env = {
    DB: testDb(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), SITE_TITLE: "Test Photos",
    MAIL_FROM: "alerts@mail.example.com", ALERTS_KEY: KEY, SITE_URL: "https://photos.example.com",
    EMAIL: { send: async (m) => { sent.push(m); return { messageId: "x" }; } },
    BUCKET: { delete: async () => {} },
    ...extra,
  };
  const add = (id, name, status = "trusted", admin = 0) => env.DB.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin, ua) VALUES (?, ?, ?, 1, ?, ?)").run(id, name, status, admin, "Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome");
  add("ann1", "Ann"); add("ann2", "Ann Phone"); add("bob", "Bob"); add("adm", "Admin", "trusted", 1);
  env.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES ('wait', 'Wait', 'requested')").run();
  env.DB.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('alerts_enabled', 'on')").run();
  forgetSetting("alerts_enabled"); forgetSetting("alerts_max_per_day"); forgetSetting("view_mode");
  env.sent = sent;
  env.seen = []; // every JSON answer, to prove no address is ever in one
  return env;
}
const rows = (env, sql, ...a) => env.DB.raw.prepare(sql).all(...a);
const dev = (env, id) => env.DB.raw.prepare("SELECT * FROM devices WHERE id = ?").get(id);

async function call(env, cookie, path, body, method = "POST", ip = "203.0.113.1") {
  const headers = { "x-requested-with": "photos", "cf-connecting-ip": ip, ...(cookie ? { cookie: `ph=${await sign(env, cookie)}` } : {}) };
  const init = { method, headers };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await worker.fetch(new Request(`https://photos.example.com${path}`, init), env, { waitUntil() {} });
  const text = await res.text();
  env.seen.push(text);
  let data = null;
  try { data = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, data, text };
}
const ask = (env, id, address = ADDR, ip) => call(env, { d: id }, "/api/alerts/email", { address }, "POST", ip);
const state = async (env, id) => (await call(env, { d: id }, "/api/alerts", undefined, "GET")).data;
const last = (env) => env.sent[env.sent.length - 1];
const tokenOf = (m) => /#\/alerts\/confirm\?t=([A-Za-z0-9_-]{43})/.exec(m.text)[1];
const neverOf = (m) => /#\/alerts\/never\?t=([0-9a-f]{64}\.[0-9a-f]{64})/.exec(m.text)[1];
const confirm = (env, t, join, ip) => call(env, null, "/api/alerts/public/confirm", { t, join }, "POST", ip); // no sign-in: the link is the credential
/** a clock jump for the rate limits: move every counted try back in time */
const age = (env, secs) => env.DB.raw.prepare("UPDATE login_attempts SET at = at - ?").run(secs);

test("nothing is possible while Alerts are off, or mail or the key isn't set up; nothing is sent", async () => {
  const env = setup();
  env.DB.raw.prepare("UPDATE settings SET value = 'off' WHERE key = 'alerts_enabled'").run(); forgetSetting("alerts_enabled");
  let r = await ask(env, "ann1");
  assert.equal(r.status, 409);
  assert.equal((await state(env, "ann1")).available, false);
  env.DB.raw.prepare("UPDATE settings SET value = 'on' WHERE key = 'alerts_enabled'").run(); forgetSetting("alerts_enabled");
  for (const bad of [{ ALERTS_KEY: undefined }, { MAIL_FROM: "" }, { EMAIL: undefined }]) {
    const e2 = setup(bad);
    assert.equal((await ask(e2, "ann1")).status, 409, JSON.stringify(Object.keys(bad)));
    assert.equal(e2.sent.length, 0);
  }
  assert.equal(env.sent.length, 0);
});

test("asking for a link: one message, with the link and the junk-folder advice; 'Confirmed' only after the button", async () => {
  const env = setup();
  assert.equal((await state(env, "ann1")).email.state, "none");
  const r = await ask(env, "ann1", `  ${ADDR.toUpperCase()} `);
  assert.equal(r.status, 200);
  assert.equal(r.data.hint, "a***@e***.com");
  assert.equal(env.sent.length, 1);
  const m = last(env);
  assert.equal(m.to, ADDR);
  assert.equal(m.subject, "Test Photos: please confirm your email");
  for (const part of [m.text, m.html]) {
    assert.match(part, /junk/i);
    assert.match(part, /Not junk/);
    assert.match(part, /Mark as safe/);
    assert.match(part, /Never email this address/);
  }
  assert.match(m.text, /^Someone, probably you/m);
  assert.match(m.text, /https:\/\/photos\.example\.com\/#\/alerts\/confirm\?t=[A-Za-z0-9_-]{43}/);
  assert.ok(!/@/.test(m.text.replace(/alerts@mail\.example\.com/g, "")), "the recipient's address isn't repeated in the body");
  // sent is not confirmed
  const s = await state(env, "ann1");
  assert.equal(s.email.state, "waiting");
  assert.equal(s.email.pending.hint, "a***@e***.com");
  assert.equal(s.sender, "alerts@mail.example.com");
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email")[0].n, 0);
  // looking at the link does nothing (a scanner opens it): there is no GET route, and nothing changed
  assert.equal((await call(env, null, "/api/alerts/public/confirm", undefined, "GET")).status, 404);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email")[0].n, 0);
  // peeking says which browser asked and changes nothing
  const pk = await call(env, null, "/api/alerts/public/confirm", { t: tokenOf(m), peek: true });
  assert.deepEqual([pk.data.state, pk.data.asker], ["ask", "Chrome on Mac"]);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email")[0].n, 0);
  // the button confirms
  const c = await confirm(env, tokenOf(m));
  assert.deepEqual([c.status, c.data.state, c.data.joined], [200, "confirmed", false]);
  const s2 = await state(env, "ann1");
  assert.equal(s2.email.state, "confirmed");
  assert.equal(s2.email.hint, "a***@e***.com");
  assert.equal(s2.email.pending, undefined);
  assert.equal(env.sent.length, 1); // confirming sends nothing more
  // the channel is on and every "what" switch is off
  const p = rows(env, "SELECT * FROM alert_prefs")[0];
  assert.equal(p.email_on, 1);
  for (const [k, v] of Object.entries(p)) if (/^(push_on|a_)/.test(k)) assert.equal(v, 0, k);
});

test("the address is stored encrypted; the token only as a hash; and no answer or table ever holds the address", async () => {
  const env = setup();
  await ask(env, "ann1");
  const t = tokenOf(last(env));
  let dump = JSON.stringify(rows(env, "SELECT * FROM alert_email_pending"));
  assert.ok(!dump.includes(t), "the token isn't stored");
  assert.match(rows(env, "SELECT email_enc FROM alert_email_pending")[0].email_enc, /^v1\./);
  await confirm(env, t);
  await state(env, "ann1");
  await call(env, { d: "adm" }, "/api/admin/alerts", undefined, "GET");
  await call(env, { d: "adm" }, "/api/admin/devices", undefined, "GET");
  await call(env, { d: "adm" }, "/api/admin/settings", undefined, "GET");
  await call(env, { d: "adm" }, "/api/admin/edits", undefined, "GET");
  await call(env, { d: "ann1" }, "/api/sync", undefined, "GET");
  await call(env, { d: "ann1" }, "/api/me", undefined, "GET");
  await call(env, { d: "ann1" }, "/api/leaderboard", undefined, "GET");
  await call(env, { d: "ann1" }, "/api/export", undefined, "GET");
  for (const table of ["alert_email", "alert_email_pending", "alert_suppressed", "alert_prefs", "settings", "login_attempts", "devices", "device_syncs", "device_sync_members", "edits"]) {
    dump = JSON.stringify(rows(env, `SELECT * FROM ${table}`));
    for (const s of SECRETS) assert.ok(!dump.toLowerCase().includes(s), `${table} holds ${s}`);
  }
  for (const text of env.seen) for (const s of SECRETS) assert.ok(!text.toLowerCase().includes(s), "an answer held an address");
  assert.ok(!t.includes("="));
  // the stored hash and ciphertext are the keyed ones: nothing without the key leads back to the address
  const stored = rows(env, "SELECT * FROM alert_email")[0];
  assert.match(stored.email_hash, /^[0-9a-f]{64}$/);
  const { createHash } = await import("node:crypto");
  assert.notEqual(stored.email_hash, createHash("sha256").update(ADDR).digest("hex"));
});

test("the link works once, only for 24 hours, and wrong links all look the same", async () => {
  const env = setup();
  await ask(env, "ann1");
  const t = tokenOf(last(env));
  const sw = rows(env, "SELECT expires_at FROM alert_email_pending")[0].expires_at;
  const hours = (Date.parse(sw.replace(" ", "T") + "Z") - Date.now()) / 3600_000;
  assert.ok(hours > 23.9 && hours <= 24, `expires in ${hours} hours`);
  const bad = await confirm(env, "A".repeat(43));
  assert.equal(bad.status, 400);
  const shapes = [await confirm(env, "short"), await confirm(env, undefined), await confirm(env, `${t}x`), await confirm(env, t.toLowerCase())];
  for (const x of shapes) assert.deepEqual([x.status, x.data.error], [400, bad.data.error]);
  assert.equal((await confirm(env, t)).status, 200);
  const again = await confirm(env, t);
  assert.deepEqual([again.status, again.data.error], [400, bad.data.error]); // used
  // an expired one
  await ask(env, "bob", ADDR2);
  const t2 = tokenOf(last(env));
  env.DB.raw.prepare("UPDATE alert_email_pending SET expires_at = datetime('now', '-1 minute')").run();
  const old = await confirm(env, t2);
  assert.deepEqual([old.status, old.data.error], [400, bad.data.error]);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email")[0].n, 1);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email WHERE email_hash IN (SELECT email_hash FROM alert_email_pending)")[0].n, 0);
  // the daily cleanup removes ones that ran out
  env.DB.raw.prepare("UPDATE alert_email_pending SET expires_at = datetime('now', '-1 minute')").run();
  await cleanup(env);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email_pending")[0].n, 0);
  assert.ok(CRON_JOBS["17 3 * * *"]);
});

test("guessing links is limited: 20 wrong tries an hour from one network address, then even a good link waits", async () => {
  const env = setup();
  await ask(env, "ann1");
  const t = tokenOf(last(env));
  for (let i = 0; i < 20; i++) assert.equal((await confirm(env, "B".repeat(43), undefined, "198.51.100.9")).status, 400);
  assert.equal((await confirm(env, t, undefined, "198.51.100.9")).status, 429);
  assert.equal((await confirm(env, t, undefined, "198.51.100.10")).status, 200); // someone else's address is untouched
});

test("asking for links is limited per browser, per typed address, per network address, and for the whole site", async () => {
  const env = setup();
  assert.equal((await ask(env, "ann1")).status, 200);
  // the same browser again within 10 minutes
  assert.equal((await ask(env, "ann1", ADDR2)).status, 429);
  age(env, 601);
  // another address from the same browser: fine (2nd today), then the 3rd is fine, the 4th isn't
  assert.equal((await ask(env, "ann1", "second@example.com")).status, 200);
  age(env, 601);
  assert.equal((await ask(env, "ann1", "third@example.com")).status, 200);
  age(env, 601);
  assert.equal((await ask(env, "ann1", "fourth@example.com")).status, 429);
  assert.equal(env.sent.length, 3);

  // the same typed address from other browsers: one per 30 minutes, two a day, whoever asks
  const e2 = setup();
  assert.equal((await ask(e2, "ann1", ADDR, "198.51.100.1")).status, 200);
  assert.equal((await ask(e2, "bob", ADDR, "198.51.100.2")).status, 429); // 30 minutes
  age(e2, 1801);
  assert.equal((await ask(e2, "bob", ADDR, "198.51.100.2")).status, 200);
  age(e2, 1801);
  assert.equal((await ask(e2, "adm", ADDR, "198.51.100.3")).status, 429); // the 3rd today
  assert.equal(e2.sent.length, 2);

  // one network address: 10 a day (spread over browsers and addresses)
  const e3 = setup();
  for (let i = 0; i < 10; i++) {
    e3.DB.raw.prepare("INSERT OR IGNORE INTO devices (id, name, status) VALUES (?, 'x', 'trusted')").run(`d${i}`);
    assert.equal((await ask(e3, `d${i}`, `a${i}@example.com`, "198.51.100.77")).status, 200, `request ${i}`);
  }
  e3.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES ('dz', 'x', 'trusted')").run();
  assert.equal((await ask(e3, "dz", "z@example.com", "198.51.100.77")).status, 429);
  assert.equal((await ask(e3, "dz", "z@example.com", "198.51.100.78")).status, 200);

  // the whole site: alerts_max_per_day
  const e4 = setup();
  e4.DB.raw.prepare("INSERT INTO settings (key, value) VALUES ('alerts_max_per_day', '2')").run(); forgetSetting("alerts_max_per_day");
  e4.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES ('c', 'c', 'trusted'), ('d', 'd', 'trusted')").run();
  assert.equal((await ask(e4, "ann1", "p@example.com", "198.51.100.1")).status, 200);
  assert.equal((await ask(e4, "bob", "q@example.com", "198.51.100.2")).status, 200);
  assert.equal((await ask(e4, "c", "r@example.com", "198.51.100.3")).status, 429);
  forgetSetting("alerts_max_per_day");
});

test("the answer is the same for a known, an unknown, a suppressed and an elsewhere-confirmed address", async () => {
  const env = setup();
  // known elsewhere: ann1 confirmed ADDR
  await ask(env, "ann1"); await confirm(env, tokenOf(last(env)));
  age(env, 1801);
  const known = await ask(env, "bob", ADDR, "198.51.100.5");
  const fresh = await ask(env, "adm", ADDR2, "198.51.100.6");
  // suppressed: never
  env.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES ('c', 'c', 'trusted')").run();
  await ask(env, "c", "nope@example.com", "198.51.100.7");
  await call(env, null, "/api/alerts/public/never", { t: neverOf(last(env)) });
  const before = env.sent.length;
  age(env, 1801);
  env.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES ('d', 'd', 'trusted')").run();
  const suppressed = await ask(env, "d", "nope@example.com", "198.51.100.8");
  assert.equal(env.sent.length, before, "nothing is sent to a suppressed address");
  assert.deepEqual([known.status, fresh.status, suppressed.status], [200, 200, 200]);
  for (const r of [known, fresh, suppressed]) assert.deepEqual(Object.keys(r.data).sort(), ["hint", "ok"]);
  // the mail service failing: told only that email isn't available, never the cause
  const e2 = setup();
  e2.EMAIL = { send: async () => { const x = new Error("E_RECIPIENT_PLAN_RESTRICTED"); x.code = "E_RECIPIENT_PLAN_RESTRICTED"; throw x; } };
  const r = await ask(e2, "ann1");
  assert.deepEqual([r.status, r.data.error], [503, "Email isn't available on this site right now."]);
  assert.equal(rows(e2, "SELECT COUNT(*) AS n FROM alert_email_pending")[0].n, 0, "a failed send leaves nothing waiting");
  // Cloudflare's own do-not-send list looks like success
  const e3 = setup();
  e3.EMAIL = { send: async () => { const x = new Error("E_RECIPIENT_SUPPRESSED"); x.code = "E_RECIPIENT_SUPPRESSED"; throw x; } };
  assert.equal((await ask(e3, "ann1")).status, 200);
});

test("only a link ever goes to an address that isn't confirmed, and never to one that was deleted or refused", async () => {
  const env = setup();
  await ask(env, "ann1");
  assert.equal(env.sent.length, 1);
  assert.equal(env.sent.filter((m) => !/confirm your email/.test(m.subject)).length, 0);
  // an expired or replaced link: the second request replaces the first
  age(env, 7200);
  await ask(env, "ann1", ADDR2);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email_pending")[0].n, 1);
  const stale = tokenOf(env.sent[0]);
  assert.equal((await confirm(env, stale)).status, 400);
  assert.equal((await confirm(env, tokenOf(last(env)))).status, 200);
  assert.equal(env.sent.length, 2);
});

test("Never email this address: only the hash is kept, anything waiting or confirmed goes, and its link needs the right signature", async () => {
  const env = setup();
  await ask(env, "ann1");
  const m = last(env);
  const never = neverOf(m);
  const [h, mac] = never.split(".");
  assert.equal((await call(env, null, "/api/alerts/public/never", { t: `${h}.${"0".repeat(64)}` })).status, 400);
  assert.equal((await call(env, null, "/api/alerts/public/never", { t: `${"0".repeat(64)}.${mac}` })).status, 400);
  assert.equal((await call(env, null, "/api/alerts/public/never", { t: "nope" })).status, 400);
  assert.equal((await call(env, null, "/api/alerts/public/never", {})).status, 400);
  assert.equal((await call(env, null, "/api/alerts/public/never", undefined, "GET")).status, 404);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_suppressed")[0].n, 0);
  assert.equal((await call(env, null, "/api/alerts/public/never", { t: never })).status, 200);
  assert.equal((await call(env, null, "/api/alerts/public/never", { t: never })).status, 200); // again: same
  assert.deepEqual(rows(env, "SELECT email_hash, reason FROM alert_suppressed").map((r) => ({ ...r })), [{ email_hash: h, reason: "never" }]);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email_pending")[0].n, 0);
  assert.equal((await confirm(env, tokenOf(m))).status, 400); // the link it came with is dead
  // a confirmed address is removed too, and email turns off
  const e2 = setup();
  await ask(e2, "ann1"); const m2 = last(e2); await confirm(e2, tokenOf(m2));
  assert.equal(rows(e2, "SELECT COUNT(*) AS n FROM alert_email")[0].n, 1);
  await call(e2, null, "/api/alerts/public/never", { t: neverOf(m2) });
  assert.equal(rows(e2, "SELECT COUNT(*) AS n FROM alert_email")[0].n, 0);
  assert.equal(rows(e2, "SELECT email_on FROM alert_prefs")[0].email_on, 0);
  assert.equal((await state(e2, "ann1")).email.state, "none");
});

test("deleting: any member removes the address, waiting or confirmed, and email goes off; cancelling drops only the waiting one", async () => {
  const env = setup();
  await ask(env, "ann1"); await confirm(env, tokenOf(last(env)));
  await sync.joinWithCode(new Request("https://x/", { method: "POST", body: JSON.stringify({ code: (await (await sync.startPairing(new Request("https://x/", { method: "POST" }), env, dev(env, "ann1"))).json()).code }) }), env, dev(env, "ann2"));
  assert.equal((await state(env, "ann2")).email.state, "confirmed"); // a second device in the group sees the same, masked
  age(env, 7200);
  await ask(env, "ann2", ADDR2);
  assert.equal((await state(env, "ann1")).email.state, "confirmed");
  assert.equal((await state(env, "ann1")).email.pending.hint, "b***@e***.com");
  assert.equal((await call(env, { d: "ann2" }, "/api/alerts/email/cancel")).status, 200);
  const s = await state(env, "ann1");
  assert.deepEqual([s.email.state, s.email.pending], ["confirmed", undefined]);
  assert.equal((await call(env, { d: "ann2" }, "/api/alerts/email/delete")).status, 200);
  assert.equal((await state(env, "ann1")).email.state, "none");
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email")[0].n, 0);
  assert.equal(rows(env, "SELECT email_on FROM alert_prefs")[0].email_on, 0);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_suppressed")[0].n, 0); // deleting keeps nothing, so the person may add it again
});

test("viewers, waiting browsers and strangers can't use the signed-in routes; the public ones need the right link", async () => {
  const env = setup();
  const routes = [["GET", "/api/alerts"], ["POST", "/api/alerts/email", { address: ADDR }], ["POST", "/api/alerts/email/cancel"], ["POST", "/api/alerts/email/delete"]];
  for (const [method, path, body] of routes) {
    assert.equal((await call(env, { r: "wait" }, path, body, method)).status, 401, `{ r } ${path}`);
    assert.equal((await call(env, null, path, body, method)).status, 401, `stranger ${path}`);
  }
  env.DB.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('view_mode', 'public')").run(); forgetSetting("view_mode");
  for (const [method, path, body] of routes) assert.equal((await call(env, null, path, body, method)).status, 403, `viewer ${path}`);
  forgetSetting("view_mode");
  assert.equal(env.sent.length, 0);
  // the browser header guard still applies to the public routes
  const res = await worker.fetch(new Request("https://photos.example.com/api/alerts/public/never", { method: "POST", body: "{}" }), env, { waitUntil() {} });
  assert.equal(res.status, 403);
});

test("joining by email: a browser that proves the address of another group is asked first, then joins it and takes its name", async () => {
  const env = setup();
  await ask(env, "ann1"); await confirm(env, tokenOf(last(env))); // ann1's group owns ADDR
  env.DB.raw.prepare("UPDATE device_syncs SET name = 'Ann' WHERE id = (SELECT sync_id FROM device_sync_members WHERE device_id = 'ann1')").run();
  const g1 = rows(env, "SELECT sync_id FROM device_sync_members WHERE device_id = 'ann1'")[0].sync_id;
  age(env, 7200);
  assert.equal((await ask(env, "ann2", ADDR, "198.51.100.20")).status, 200); // looks like any other request
  const t = tokenOf(last(env));
  const g2 = rows(env, "SELECT sync_id FROM device_sync_members WHERE device_id = 'ann2'")[0].sync_id;
  assert.notEqual(g1, g2);
  // opening the link in ANOTHER browser (no sign-in) asks, and doesn't use the link up
  const peek = await confirm(env, t);
  assert.equal(peek.data.state, "join");
  assert.equal(peek.data.device, "Chrome on Mac");
  assert.deepEqual(Object.keys(peek.data).sort(), ["asked_at", "asker", "device", "last_seen", "state"]);
  assert.equal(peek.data.asker, "Chrome on Mac");
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email_pending")[0].n, 1);
  assert.equal(rows(env, "SELECT sync_id FROM device_sync_members WHERE device_id = 'ann2'")[0].sync_id, g2); // nothing moved
  const done = await confirm(env, t, true);
  assert.deepEqual([done.status, done.data.state, done.data.joined], [200, "confirmed", true]);
  assert.equal(rows(env, "SELECT sync_id, via FROM device_sync_members WHERE device_id = 'ann2'")[0].sync_id, g1);
  assert.equal(rows(env, "SELECT via FROM device_sync_members WHERE device_id = 'ann2'")[0].via, "email");
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM device_syncs WHERE id = ?", g2)[0].n, 0); // its old, empty group is gone
  assert.equal(dev(env, "ann2").name, "Ann");
  assert.equal((await state(env, "ann2")).email.state, "confirmed");
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email")[0].n, 1);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email_pending")[0].n, 0);
  assert.equal((await confirm(env, t, true)).status, 400); // single use
  // the permissions of each browser are untouched
  assert.deepEqual([dev(env, "ann2").status, dev(env, "ann2").is_admin], ["trusted", 0]);
});

test("joining by email respects the 8-browser limit and only family browsers", async () => {
  const env = setup();
  await ask(env, "ann1"); await confirm(env, tokenOf(last(env)));
  const g1 = rows(env, "SELECT sync_id FROM device_sync_members WHERE device_id = 'ann1'")[0].sync_id;
  for (let i = 0; i < 7; i++) {
    env.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES (?, 'x', 'trusted')").run(`m${i}`);
    env.DB.raw.prepare("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES (?, ?, 'code')").run(`m${i}`, g1);
  }
  age(env, 7200);
  await ask(env, "bob", ADDR, "198.51.100.30");
  const full = await confirm(env, tokenOf(last(env)), true);
  assert.equal(full.status, 409);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM device_sync_members WHERE sync_id = ?", g1)[0].n, 8);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM device_sync_members WHERE device_id = 'bob'")[0].n, 1); // still in its own group
});

test("the same address in two places: a second confirmation can't make two owners", async () => {
  const env = setup();
  await ask(env, "ann1"); const t1 = tokenOf(last(env));
  age(env, 7200);
  await ask(env, "bob", ADDR, "198.51.100.40"); const t2 = tokenOf(last(env));
  assert.equal((await confirm(env, t1)).data.state, "confirmed");
  assert.equal((await confirm(env, t2)).data.state, "join"); // bob is asked to join, not made a second owner
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email")[0].n, 1);
});

test("the admin putting browsers together: one confirmed address stays, two are both dropped, links waiting are dropped", async () => {
  const together = (env, ids) => sync.adminGroup(new Request("https://x/", { method: "POST", body: JSON.stringify({ device_ids: ids, name: "Ann" }) }), env, dev(env, "adm"));
  // one has an address: it stays with the merged group
  const env = setup();
  await ask(env, "ann1"); await confirm(env, tokenOf(last(env)));
  age(env, 7200);
  await ask(env, "bob", ADDR2, "198.51.100.50"); // waiting, never confirmed
  let r = await (await together(env, ["ann1", "bob"])).json();
  assert.equal(r.emails_removed, 0);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email")[0].n, 1);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email_pending")[0].n, 0);
  assert.equal((await state(env, "bob")).email.state, "confirmed");
  // the other way round: the address is on the group that gets merged in
  const e2 = setup();
  await ask(e2, "ann1"); await confirm(e2, tokenOf(last(e2)));
  e2.DB.raw.prepare("INSERT INTO device_syncs (id, name) VALUES ('big', 'x')").run();
  e2.DB.raw.prepare("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES ('bob', 'big', 'first'), ('adm', 'big', 'code')").run();
  r = await (await together(e2, ["ann1", "bob"])).json();
  assert.equal(r.emails_removed, 0);
  assert.equal((await state(e2, "bob")).email.state, "confirmed");
  assert.equal(rows(e2, "SELECT email_on FROM alert_prefs")[0].email_on, 1);
  // both have one: neither is kept, and email is off
  const e3 = setup();
  await ask(e3, "ann1"); await confirm(e3, tokenOf(last(e3)));
  age(e3, 7200);
  await ask(e3, "bob", ADDR2, "198.51.100.51"); await confirm(e3, tokenOf(last(e3)));
  assert.equal(rows(e3, "SELECT COUNT(*) AS n FROM alert_email")[0].n, 2);
  r = await (await together(e3, ["ann1", "bob"])).json();
  assert.equal(r.emails_removed, 2);
  assert.equal(rows(e3, "SELECT COUNT(*) AS n FROM alert_email")[0].n, 0);
  assert.equal((await state(e3, "ann1")).email.state, "none");
  assert.ok(rows(e3, "SELECT email_on FROM alert_prefs").every((p) => p.email_on === 0));
});

test("removing a device or the last member removes the address with its group (cascade)", async () => {
  const env = setup();
  await ask(env, "ann1"); await confirm(env, tokenOf(last(env)));
  age(env, 7200);
  await ask(env, "ann1", ADDR2, "198.51.100.60");
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email")[0].n + rows(env, "SELECT COUNT(*) AS n FROM alert_email_pending")[0].n, 2);
  await sync.leave(env, dev(env, "ann1"));
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email")[0].n, 0);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_email_pending")[0].n, 0);
  // and removing the device row itself
  const e2 = setup();
  await ask(e2, "bob", ADDR2); await confirm(e2, tokenOf(last(e2)));
  e2.DB.raw.prepare("DELETE FROM devices WHERE id = 'bob'").run(); // its membership goes with it; the daily cleanup takes the emptied group and its address
  await CRON_JOBS["17 3 * * *"](e2);
  assert.equal(rows(e2, "SELECT COUNT(*) AS n FROM alert_email")[0].n, 0);
});

// ---------- verified names on the leaderboard ----------
function edit(env, device, n) {
  for (let i = 0; i < n; i++) env.DB.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('photo', ?, 'caption', 'a', 'b', ?, ?, 'accepted')").run(1000 + i, device, device);
}
const board = async (env) => (await (await people.leaderboard(env)).json()).details.map((r) => [r.name, r.n]).sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]);
async function verify(env, id, address, ip) {
  await ask(env, id, address, ip);
  await confirm(env, tokenOf(last(env)));
}

test("verified names: an unpaired browser with a verified person's name counts as them; without verification nothing changes", async () => {
  const env = setup();
  env.DB.raw.prepare("INSERT INTO devices (id, name, status, can_upload) VALUES ('tab', 'ann', 'trusted', 1), ('tab2', ' ANN ', 'trusted', 1), ('rob', 'Robin', 'trusted', 1)").run();
  edit(env, "ann1", 2); edit(env, "ann2", 1); edit(env, "tab", 3); edit(env, "rob", 4);
  // before: "Ann", "ann" and " ANN " are one person by name (as always); "Ann Phone" and Robin are their own
  const before = await board(env);
  assert.equal(before.reduce((s, r) => s + r[1], 0), 10);
  await verify(env, "ann1", ADDR);
  // ann1 is now a verified group "Ann" (its device name); the unpaired "ann" and " ANN " browsers are counted as it
  edit(env, "tab2", 5);
  env.DB.raw.prepare("DELETE FROM cached").run();
  const after = await board(env);
  assert.deepEqual(after.filter((r) => r[0] !== "Ann Phone" && r[0] !== "Robin"), [["Ann", 10]]);
  assert.ok(after.some((r) => r[0] === "Ann Phone" && r[1] === 1)); // an unpaired different name stays its own row
  assert.ok(after.some((r) => r[0] === "Robin" && r[1] === 4));
});

test("verified names: two verified people with the same name stay separate, and so does an unpaired browser with that name", async () => {
  const env = setup();
  env.DB.raw.prepare("INSERT INTO devices (id, name, status, can_upload) VALUES ('tab', 'Sam', 'trusted', 1), ('s1', 'Sam', 'trusted', 1), ('s2', 'Sam', 'trusted', 1)").run();
  edit(env, "s1", 2); edit(env, "s2", 3); edit(env, "tab", 4);
  await verify(env, "s1", ADDR, "198.51.100.70");
  age(env, 7200);
  await verify(env, "s2", ADDR2, "198.51.100.71");
  env.DB.raw.prepare("DELETE FROM cached").run();
  const b = await board(env);
  assert.deepEqual(b, [["Sam", 2], ["Sam", 3], ["Sam", 4]]);
  // when one of them leaves the name, the other one is the only verified Sam and the tablet joins them
  await call(env, { d: "s2" }, "/api/me", { name: "Sammy" });
  env.DB.raw.prepare("DELETE FROM cached").run();
  assert.deepEqual(await board(env), [["Sam", 6], ["Sammy", 3]]);
});

test("verified names: deleting the address stops it at once", async () => {
  const env = setup();
  env.DB.raw.prepare("INSERT INTO devices (id, name, status, can_upload) VALUES ('tab', 'Ann', 'trusted', 1)").run();
  edit(env, "ann1", 2); edit(env, "tab", 3);
  await verify(env, "ann1", ADDR);
  env.DB.raw.prepare("DELETE FROM cached").run();
  assert.deepEqual(await board(env), [["Ann", 5]]);
  await call(env, { d: "ann1" }, "/api/alerts/email/delete");
  // the group no longer owns the name, so the unpaired tablet is its own row again (a group of one is a person of its own, as before this PR)
  assert.deepEqual(await board(env), [["Ann", 2], ["Ann", 3]]);
});

test("a name a verified person already uses is flagged when someone picks it (never blocked)", async () => {
  const env = setup();
  await verify(env, "ann1", ADDR); // group named Ann
  const mine = await call(env, { d: "ann1" }, "/api/me", { name: "Ann" });
  assert.equal(mine.data.taken, false); // their own name
  const r = await call(env, { d: "bob" }, "/api/me", { name: "  ANN " });
  assert.deepEqual([r.status, r.data.taken], [200, true]);
  assert.equal(dev(env, "bob").name, "ANN"); // saved all the same
  assert.equal((await call(env, { d: "bob" }, "/api/me", { name: "Bobby" })).data.taken, false);
  // a name held by a group without an address isn't flagged
  env.DB.raw.prepare("INSERT INTO device_syncs (id, name) VALUES ('plain', 'Plainname')").run();
  assert.equal((await call(env, { d: "bob" }, "/api/me", { name: "Plainname" })).data.taken, false);
});

test("the mask shows enough to recognise an address and no more", () => {
  assert.equal(maskAddress("jane.doe@gmail.com"), "j***@g***.com");
  assert.equal(maskAddress("a@b.co.uk"), "a***@b***.uk");
  assert.equal(maskAddress("x@localhost"), "x***@l***");
  assert.equal(maskAddress("nonsense"), "");
});

test("links in the message are the site's own and only take well-formed tokens", () => {
  const base = "https://photos.example.com";
  assert.equal(siteLink(base, "confirmEmail", "A".repeat(43)), `${base}/#/alerts/confirm?t=${"A".repeat(43)}`);
  assert.equal(siteLink(base, "neverEmail", `${"a".repeat(64)}.${"b".repeat(64)}`), `${base}/#/alerts/never?t=${"a".repeat(64)}.${"b".repeat(64)}`);
  for (const bad of ["", "x", `${"A".repeat(42)}"`, `${"A".repeat(43)}&x=1`, `${"A".repeat(40)}<b>`, 12, null]) assert.throws(() => siteLink(base, "confirmEmail", bad), Error);
  assert.throws(() => siteLink(base, "neverEmail", "A".repeat(43)));
});

test("migration 0025 is additive, and the screens hold the junk-folder advice and no address", () => {
  const sql = readFileSync(new URL("../migrations/0025_alert_email.sql", import.meta.url), "utf8");
  assert.ok(!/\b(DROP|ALTER)\b|\bDELETE\s+FROM|\bUPDATE\s+\w+\s+SET|\bINSERT\b/i.test(sql.replace(/--.*$/gm, "")), "only CREATE statements");
  const page = readFileSync(new URL("../public/js/alerts-page.js", import.meta.url), "utf8");
  assert.match(page, /Check your junk folder/);
  assert.match(page, /Not junk/);
  assert.match(page, /Mark as safe/);
  assert.match(page, /Not confirmed yet/);
  // "Confirmed" is drawn only from the confirmed state or the answer of the confirm button
  const lines = page.split("\n").filter((l) => /"Confirmed"/.test(l));
  assert.ok(lines.length >= 2);
  assert.ok(!/sent/i.test(lines.join("")));
});
