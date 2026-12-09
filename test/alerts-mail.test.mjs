// Alerts, PR 2: the mail module (src/mail.js), the alerts key (src/alertskey.js) and Admin → Alerts (src/alerts.js).
// No real mail: a fake `send_email` binding and a stubbed fetch stand in for the providers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { testDb } from "./d1.mjs";
import { sign } from "../src/auth.js";
import worker from "../src/index.js";
import * as alerts from "../src/alerts.js";
import { HttpError } from "../src/util.js";
import { encryptText, decryptText, hmacHex, addressHash, alertsKeyOk, AlertsKeyError } from "../src/alertskey.js";
import {
  cleanAddress, cleanText, cleanHeaders, escapeHtml, cloudflareErrorCode, resendErrorCode, sendMail, mailStatus, mailConfig,
  MAIL_STATUS_TEXT, MAIL_CODES, renderEmail, testMessage, siteBase, siteLink, fakeOutbox,
} from "../src/mail.js";

const KEY = Buffer.alloc(32, 7).toString("base64");
const OTHER_KEY = Buffer.alloc(32, 9).toString("base64");
const ADDR = "someone.unique@example.com";

function setup(extra = {}) {
  const sent = [];
  const env = {
    DB: testDb(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), SITE_TITLE: "Test Photos",
    MAIL_FROM: "alerts@mail.example.com", ALERTS_KEY: KEY,
    EMAIL: { send: async (m) => { sent.push(m); return { messageId: "x" }; } },
    ...extra,
  };
  env.DB.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('adm', 'Admin', 'trusted', 1, 1)").run();
  env.DB.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('fam', 'Fam', 'trusted', 0, 0)").run();
  env.sent = sent;
  return env;
}
const failWith = (env, e) => { env.EMAIL = { send: async () => { throw e; } }; };
const err = async (p) => { try { await p; return 200; } catch (e) { assert.ok(e instanceof HttpError, e); return e.status; } };
const adminDev = { id: "adm", is_admin: 1 };
const req = (body, url = "https://x.example.com/api/admin/alerts/test") => new Request(url, { method: "POST", body: JSON.stringify(body) });
const rows = (env, sql) => env.DB.raw.prepare(sql).all();

// ---------- addresses and text ----------
test("addresses: plain ones pass, tidied; anything that could inject, list or mislead fails", () => {
  assert.equal(cleanAddress("  Pat.Lee+photos@Example.COM "), "pat.lee+photos@example.com");
  assert.equal(cleanAddress("a@b.co"), "a@b.co");
  const bad = [
    "", "   ", "no-at.example.com", "a@b", "a@b.c", "@example.com", "a@", "a@@example.com", "a@b@example.com",
    "a b@example.com", "a@exa mple.com", "a,b@example.com", "a@example.com,b@example.com", "a@example.com;b@example.com",
    "<a@example.com>", "Pat <a@example.com>", '"a"@example.com', "a(b)@example.com", "a\\b@example.com",
    "a@example.com\r\nBcc: evil@example.net", "a@example.com\nBcc: evil@example.net", "a\r@example.com", "a@exam\tple.com", "a\u0000@example.com",
    ".a@example.com", "a.@example.com", "a..b@example.com", "a@-example.com", "a@example-.com", "a@example..com", "a@.example.com", "a@example.com.",
    "pät@example.com", "a@exämple.com", "a@example.c0m",
    "x".repeat(65) + "@example.com", "a@" + "x".repeat(64) + ".com", "a@" + "x.".repeat(130) + "com",
    null, undefined, 42, {}, ["a@example.com"],
  ];
  for (const b of bad) assert.equal(cleanAddress(b), null, JSON.stringify(b));
  assert.equal(cleanAddress("x".repeat(64) + "@example.com") !== null, true);
});

test("text and headers: control characters and line breaks never get through", () => {
  assert.equal(cleanText("Sam\r\nBcc: x@example.com"), "Sam Bcc: x@example.com");
  assert.equal(cleanText('a "quoted" <b>\\ name'), "a quoted b name");
  assert.equal(cleanText("x".repeat(100), 40).length, 40);
  assert.equal(escapeHtml(`<b>"x"&'y'</b>`), "&lt;b&gt;&quot;x&quot;&amp;&#39;y&#39;&lt;/b&gt;");
  const h = cleanHeaders({
    "List-Unsubscribe": "<https://x.example.com/u>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click", "x-thing": "ok", "X-Bad": "a\r\nBcc: e@example.com",
    "Bcc": "e@example.com", "To": "e@example.com", "From": "e@example.com", "Subject": "hi", "Reply-To": "e@example.com", "Content-Type": "text/html",
  });
  assert.deepEqual(Object.keys(h).sort(), ["List-Unsubscribe", "List-Unsubscribe-Post", "x-thing"]);
});

// ---------- the alerts key ----------
test("alerts key: encrypt and decrypt round-trip; different ciphertext every time; plaintext never in it", async () => {
  const env = { ALERTS_KEY: KEY };
  const a = await encryptText(env, ADDR), b = await encryptText(env, ADDR);
  assert.notEqual(a, b);
  assert.match(a, /^v1\./);
  assert.ok(!a.includes(ADDR) && !Buffer.from(a.slice(3), "base64").toString("latin1").includes("example.com"));
  assert.equal(await decryptText(env, a), ADDR);
  assert.equal(await decryptText(env, b), ADDR);
  assert.equal(await decryptText(env, await encryptText(env, "ünïcode ✓ 😀")), "ünïcode ✓ 😀");
});

test("alerts key: a wrong key, a changed value or junk is refused", async () => {
  const a = await encryptText({ ALERTS_KEY: KEY }, ADDR);
  await assert.rejects(decryptText({ ALERTS_KEY: OTHER_KEY }, a));
  const raw = Buffer.from(a.slice(3), "base64"); raw[raw.length - 1] ^= 1;
  await assert.rejects(decryptText({ ALERTS_KEY: KEY }, "v1." + raw.toString("base64")));
  await assert.rejects(decryptText({ ALERTS_KEY: KEY }, "garbage"));
});

test("alerts key: keyed hash is stable, depends on the key, and is not the plain hash", async () => {
  const env = { ALERTS_KEY: KEY };
  const h = await addressHash(env, ADDR);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(h, await addressHash(env, ADDR));
  assert.notEqual(h, await addressHash({ ALERTS_KEY: OTHER_KEY }, ADDR));
  assert.notEqual(h, await addressHash(env, "other@example.com"));
  const plain = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`addr:${ADDR}`))).toString("hex");
  assert.notEqual(h, plain);
  assert.notEqual(await hmacHex(env, "x"), await hmacHex(env, "y"));
});

test("alerts key: fails closed when missing, empty, short or not base64", async () => {
  for (const ALERTS_KEY of [undefined, "", "   ", Buffer.alloc(16, 1).toString("base64"), "not base64 !!!", 42]) {
    const env = { ALERTS_KEY };
    assert.equal(alertsKeyOk(env), false, String(ALERTS_KEY));
    await assert.rejects(encryptText(env, "x"), AlertsKeyError);
    await assert.rejects(decryptText(env, "v1.AAAA"), AlertsKeyError);
    await assert.rejects(hmacHex(env, "x"), AlertsKeyError);
    await assert.rejects(addressHash(env, "x"), AlertsKeyError);
  }
  assert.equal(alertsKeyOk({ ALERTS_KEY: KEY }), true);
  assert.equal(alertsKeyOk({ ALERTS_KEY: " " + KEY + "\n" }), true); // a pasted trailing newline is fine
});

// ---------- error codes ----------
test("Cloudflare's send errors map to our codes, exactly as the plan lists", () => {
  const table = {
    E_RECIPIENT_PLAN_RESTRICTED: "needs_paid", E_SENDER_NOT_VERIFIED: "domain_unverified", E_RECIPIENT_NOT_ALLOWED: "binding_misconfigured",
    E_DAILY_LIMIT_EXCEEDED: "limited", E_RATE_LIMIT_EXCEEDED: "limited", E_RECIPIENT_SUPPRESSED: "suppressed", E_SOMETHING_NEW: "failed",
  };
  for (const [cf, ours] of Object.entries(table)) {
    assert.equal(cloudflareErrorCode({ code: cf }), ours, cf);
    assert.equal(cloudflareErrorCode(new Error(`send failed: ${cf} (details)`)), ours, `${cf} in a message`);
  }
  for (const odd of [new Error("boom"), {}, null, undefined, "E_RECIPIENT_PLAN_RESTRICTED", { code: 500 }]) assert.equal(cloudflareErrorCode(odd), "failed");
  assert.equal(resendErrorCode(429), "limited");
  assert.equal(resendErrorCode(401), "binding_misconfigured");
  assert.equal(resendErrorCode(403), "domain_unverified");
  assert.equal(resendErrorCode(422, "validation_error"), "failed");
  assert.equal(resendErrorCode(500), "failed");
  assert.deepEqual(MAIL_CODES, ["ok", "needs_paid", "domain_unverified", "binding_misconfigured", "limited", "suppressed", "failed"]);
});

test("the status wording: the plan's sentence exactly, and a plain sentence for every code", () => {
  assert.equal(MAIL_STATUS_TEXT.needs_paid, "Your Cloudflare account needs the Workers Paid plan to email people whose addresses aren't verified on this account. Messages to your own verified address still work. See “What to do by hand” in the README.");
  for (const c of [...MAIL_CODES, "not_configured"]) assert.ok(MAIL_STATUS_TEXT[c]?.length > 20, c);
  assert.equal(new Set(Object.values(MAIL_STATUS_TEXT)).size, Object.keys(MAIL_STATUS_TEXT).length);
});

// ---------- the adapters ----------
test("Cloudflare adapter: one structured send, nothing else, and the status becomes ok", async () => {
  const env = setup();
  const m = testMessage({ title: "Test Photos", base: "https://photos.example.com" });
  const r = await sendMail(env, { to: " Pat@Example.com ", ...m, headers: { ...m.headers, "List-Unsubscribe": "<https://photos.example.com/u>", Bcc: "e@example.com" } });
  assert.deepEqual(r, { ok: true, code: "ok" });
  assert.equal(env.sent.length, 1);
  assert.deepEqual(Object.keys(env.sent[0]).sort(), ["from", "headers", "html", "subject", "text", "to"]);
  assert.deepEqual(env.sent[0].from, { email: "alerts@mail.example.com", name: "Test Photos" });
  assert.equal(env.sent[0].to, "pat@example.com");
  assert.deepEqual(Object.keys(env.sent[0].headers), ["List-Unsubscribe"]);
  assert.equal(env.sent[0].subject, "Test Photos: test message");
  assert.deepEqual(await mailStatus(env), { code: "ok", at: await mailStatus(env).then((s) => s.at), message: MAIL_STATUS_TEXT.ok });
});

test("Cloudflare adapter: every error code ends in the right stored status and message", async () => {
  for (const [cf, ours] of Object.entries({ E_RECIPIENT_PLAN_RESTRICTED: "needs_paid", E_SENDER_NOT_VERIFIED: "domain_unverified", E_RECIPIENT_NOT_ALLOWED: "binding_misconfigured", E_DAILY_LIMIT_EXCEEDED: "limited", E_RATE_LIMIT_EXCEEDED: "limited", E_RECIPIENT_SUPPRESSED: "suppressed", E_OTHER: "failed" })) {
    const env = setup();
    failWith(env, Object.assign(new Error(`${cf}: could not send to ${ADDR}`), { code: cf }));
    const r = await sendMail(env, { to: ADDR, ...testMessage({ title: "T", base: "https://x.example.com" }) });
    assert.deepEqual(r, { ok: false, code: ours }, cf);
    const s = await mailStatus(env);
    assert.equal(s.code, ours);
    assert.equal(s.message, MAIL_STATUS_TEXT[ours]);
  }
});

test("the stored status and the log never hold an address", async () => {
  const env = setup();
  failWith(env, Object.assign(new Error(`E_RECIPIENT_SUPPRESSED for ${ADDR}`), { code: "E_RECIPIENT_SUPPRESSED", recipient: ADDR }));
  const logged = [];
  const orig = console.error; console.error = (...a) => logged.push(a.map(String).join(" "));
  try { await sendMail(env, { to: ADDR, ...testMessage({ title: "T", base: "https://x.example.com" }) }); } finally { console.error = orig; }
  const stored = rows(env, "SELECT * FROM settings WHERE key = 'alerts_mail_status'");
  assert.equal(stored.length, 1);
  const parsed = JSON.parse(stored[0].value);
  assert.deepEqual(Object.keys(parsed).sort(), ["at", "code"]);
  assert.equal(parsed.code, "suppressed");
  for (const needle of [ADDR, "someone.unique", "@"]) {
    assert.ok(!stored[0].value.includes(needle), needle);
    assert.ok(!logged.join("\n").includes(needle), `log: ${needle}`);
  }
  assert.ok(!JSON.stringify(await mailStatus(env)).includes("@"));
  assert.ok(logged.length > 0);
});

test("Resend adapter: builds exactly the request expected and maps the answers", async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  let answer = { status: 200, body: { id: "1" } };
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify(answer.body), { status: answer.status }); };
  try {
    const env = setup({ MAIL_PROVIDER: "resend", RESEND_API_KEY: "re_test_not_real", EMAIL: undefined });
    const m = testMessage({ title: "Test Photos", base: "https://photos.example.com" });
    assert.deepEqual(await sendMail(env, { to: ADDR, ...m }), { ok: true, code: "ok" });
    assert.equal(calls[0].url, "https://api.resend.com/emails");
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.headers.authorization, "Bearer re_test_not_real");
    assert.deepEqual(JSON.parse(calls[0].init.body), { from: "Test Photos <alerts@mail.example.com>", to: [ADDR], subject: "Test Photos: test message", text: m.text, html: m.html, headers: {} });
    for (const [status, body, code] of [[429, {}, "limited"], [401, {}, "binding_misconfigured"], [403, { name: "validation_error" }, "domain_unverified"], [422, { name: "invalid_parameter" }, "failed"], [500, {}, "failed"]]) {
      answer = { status, body };
      assert.equal((await sendMail(env, { to: ADDR, ...m })).code, code, String(status));
    }
    globalThis.fetch = async () => { throw new Error(`network down for ${ADDR}`); };
    assert.equal((await sendMail(env, { to: ADDR, ...m })).code, "failed");
    assert.ok(!(await mailStatus(env)).message.includes(ADDR));
  } finally { globalThis.fetch = realFetch; }
});

test("configuration: not set up means nothing is sent and the status says so", async () => {
  const none = setup({ EMAIL: undefined });
  assert.equal(mailConfig(none).configured, false);
  assert.deepEqual(await sendMail(none, { to: ADDR, ...testMessage({ title: "T", base: "https://x.example.com" }) }), { ok: false, code: "not_configured" });
  assert.equal((await mailStatus(none)).code, "not_configured");
  assert.equal(rows(none, "SELECT * FROM settings WHERE key = 'alerts_mail_status'").length, 0); // a missing setup isn't a send result
  assert.equal(mailConfig(setup({ MAIL_FROM: "not an address" })).configured, false);
  assert.equal(mailConfig(setup({ MAIL_FROM: undefined })).configured, false);
  assert.equal(mailConfig(setup({ MAIL_PROVIDER: "resend" })).configured, false); // no key
  assert.equal(mailConfig(setup({ MAIL_PROVIDER: "carrier-pigeon" })).configured, false);
  assert.equal(mailConfig(setup({ MAIL_PROVIDER: "fake" })).configured, false); // the fake only works in local dev
  assert.equal(mailConfig(setup({ MAIL_PROVIDER: "fake", ALLOW_HTTP: "1" })).configured, true);
});

test("fake adapter (local dev only): keeps the message in memory; the address name picks a failure", async () => {
  const env = setup({ MAIL_PROVIDER: "fake", ALLOW_HTTP: "1", EMAIL: undefined });
  fakeOutbox.length = 0;
  const m = testMessage({ title: "T", base: "https://x.example.com" });
  assert.equal((await sendMail(env, { to: "pat@example.com", ...m })).ok, true);
  assert.equal(fakeOutbox.length, 1);
  for (const c of MAIL_CODES.filter((x) => x !== "ok")) assert.equal((await sendMail(env, { to: `x.${c}@example.com`, ...m })).code, c);
  assert.equal(fakeOutbox.length, 1);
});

test("a bad address or subject is refused before any adapter runs", async () => {
  const env = setup();
  const m = testMessage({ title: "T", base: "https://x.example.com" });
  for (const to of ["a@example.com\r\nBcc: e@example.com", "a, b@example.com", "", null]) assert.equal((await sendMail(env, { to, ...m })).ok, false);
  assert.equal((await sendMail(env, { to: ADDR, ...m, subject: "" })).ok, false);
  assert.equal((await sendMail(env, { to: ADDR, ...m, subject: "Hi\r\nBcc: e@example.com" })).ok, true); // line break turned into a space
  assert.equal(env.sent.length, 1);
  assert.ok(!/[\r\n]/.test(env.sent[0].subject));
});

// ---------- messages ----------
const SITE = { title: "Test Photos", base: "https://photos.example.com" };
test("messages: HTML and plain-text parts, the site icon only, the site's own links only, and the unsubscribe headers", () => {
  const m = renderEmail({
    site: SITE, name: "Ann",
    lines: [{ text: "12 new photos", href: siteLink(SITE.base, "home"), offHref: siteLink(SITE.base, "alerts") }, { text: "A photo you're in has a question", href: siteLink(SITE.base, "photo", 42) }],
    notes: ["You get this because you turned on alerts."],
    footer: [{ label: "Change email notifications", href: siteLink(SITE.base, "alerts") }],
    unsubscribe: "https://photos.example.com/#/alerts/unsub?t=abc",
  });
  assert.deepEqual(m.headers, { "List-Unsubscribe": "<https://photos.example.com/#/alerts/unsub?t=abc>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
  assert.match(m.text, /^Hi Ann,/);
  assert.ok(m.text.includes("https://photos.example.com/#/?photo=42") && m.text.includes("12 new photos") && m.text.includes("Change email notifications: https://photos.example.com/#/alerts"));
  const imgs = [...m.html.matchAll(/<img\b[^>]*>/g)].map((x) => x[0]);
  assert.equal(imgs.length, 1);
  assert.match(imgs[0], /src="https:\/\/photos\.example\.com\/api\/app\/icon-192\.png"/);
  assert.match(imgs[0], /alt="Test Photos"/);
  const urls = [...m.html.matchAll(/(?:href|src)="([^"]+)"/g)].map((x) => x[1]);
  for (const u of urls) assert.ok(u.startsWith("https://photos.example.com/"), u);
  assert.ok(!/<script|<iframe|<form|onclick|onerror|<link|@import|url\(/i.test(m.html));
});

test("messages: links that aren't the site's own are refused (host, scheme, tricks, odd ids)", () => {
  const bad = ["https://evil.example.net/x", "http://photos.example.com/x", "https://photos.example.com.evil.net/x", "https://photos.example.com@evil.net/x", "//evil.net/x", "javascript:alert(1)", "https://photos.example.com/x y", 'https://photos.example.com/x"onclick="y', "https://photos.example.com"];
  for (const href of bad) assert.throws(() => renderEmail({ site: SITE, lines: [{ text: "x", href }] }), /own/, href);
  assert.throws(() => renderEmail({ site: SITE, footer: [{ label: "x", href: "https://evil.example.net/" }] }));
  assert.throws(() => renderEmail({ site: SITE, unsubscribe: "https://evil.example.net/u" }));
  for (const id of ["1; drop", 0, -1, 1.5, NaN, "abc", null]) assert.throws(() => siteLink(SITE.base, "photo", id), /id/, String(id));
  assert.throws(() => siteLink(SITE.base, "nope"));
  assert.equal(siteLink(SITE.base, "photo", "7"), "https://photos.example.com/#/?photo=7");
});

test("messages: nobody's name appears except the recipient's own, which is escaped and capped", () => {
  // A site full of marker names that must never reach a message. The layout takes only fixed wording, so none can.
  const MARKERS = ["Zorbella Quimby", "Captain Photoshoot", "Caption: Grandpa's boat", "Lake Winnemuck", "tag:mystery-aunt", "IMG_4021_secret.jpg", "Album of Doom", "Note: call Dave", "Uploader Xerxes", "Asker Yvonne", "Device Pixel-9"];
  const msgs = [
    renderEmail({ site: SITE, lines: [{ text: "3 new photos", href: siteLink(SITE.base, "home") }] }),
    renderEmail({ site: SITE, name: "Ann", lines: [{ text: "Your question was answered", href: siteLink(SITE.base, "photo", 3) }], footer: [{ label: "Change email notifications", href: siteLink(SITE.base, "alerts") }], unsubscribe: "https://photos.example.com/#/alerts/unsub?t=x" }),
    testMessage(SITE),
  ];
  for (const m of msgs) for (const part of [m.text, m.html, JSON.stringify(m.headers), m.subject || ""]) for (const mk of MARKERS) assert.ok(!part.includes(mk), mk);
  const evil = renderEmail({ site: SITE, name: '<b onclick="x">Ann</b>\r\nBcc: e@example.com' });
  assert.ok(!evil.html.includes("<b ") && !evil.html.includes("onclick=\"x\""));
  assert.ok(!/[\r\n]Bcc/.test(evil.text) && !/Hi [^\n]*\r/.test(evil.text));
  const hi = /<p[^>]*>Hi ([^<]*),<\/p>/.exec(evil.html)[1]; // the whole name sits inside one text node: no tag, quote or line break survives
  assert.ok(hi.includes("Ann") && !/[<>"\r\n]/.test(hi), hi);
  assert.ok(renderEmail({ site: SITE, name: "x".repeat(200) }).text.split("\n")[0].length <= "Hi ,".length + 40);
  const escapedTitle = renderEmail({ site: { title: '<i>"Fam"</i> & Co', base: SITE.base } });
  assert.ok(!escapedTitle.html.includes("<i>"));
});

test("the test message is clearly labelled and carries no unsubscribe header", () => {
  const m = testMessage(SITE);
  assert.equal(m.subject, "Test Photos: test message");
  assert.match(m.text, /This is a test message/);
  assert.ok(m.text.includes("Nothing has been signed up"));
  assert.deepEqual(m.headers, {});
});

test("siteBase: SITE_URL or the request's own host; https unless local dev; never anything else", () => {
  const r = new Request("https://photos.example.com/api/x");
  assert.equal(siteBase({}, r), "https://photos.example.com");
  assert.equal(siteBase({ SITE_URL: "https://kin.example.com/ignored/path" }, r), "https://kin.example.com");
  assert.throws(() => siteBase({ SITE_URL: "javascript:1" }, r));
  assert.throws(() => siteBase({ SITE_URL: "http://kin.example.com" }, r));
  assert.equal(siteBase({ ALLOW_HTTP: "1" }, new Request("http://localhost:8787/x")), "http://localhost:8787");
  assert.throws(() => siteBase({}, new Request("http://localhost:8787/x")));
});

// ---------- Admin → Alerts ----------
async function call(env, cookiePayload, path, body, method = "POST") {
  const headers = { "x-requested-with": "photos", ...(cookiePayload ? { cookie: `ph=${await sign(env, cookiePayload)}` } : {}) };
  const init = { method, headers };
  if (body !== undefined) init.body = JSON.stringify(body);
  return worker.fetch(new Request(`https://photos.example.com${path}`, init), env, { waitUntil() {} });
}

test("admin only: members, viewers, waiting browsers and strangers are refused on every Alerts route", async () => {
  const env = setup();
  env.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES ('wait', 'Wait', 'requested')").run();
  const routes = [["GET", "/api/admin/alerts"], ["POST", "/api/admin/alerts", { enabled: true }], ["POST", "/api/admin/alerts/test", { to: ADDR }]];
  for (const [method, path, body] of routes) {
    assert.equal((await call(env, { d: "fam" }, path, body, method)).status, 403, `member ${path}`);
    assert.equal((await call(env, { r: "wait" }, path, body, method)).status, 401, `{ r } ${path}`);
    assert.equal((await call(env, null, path, body, method)).status, 401, `stranger ${path}`);
  }
  env.DB.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('view_mode', 'public')").run(); // a public site's visitors are viewers
  const { forgetSetting } = await import("../src/auth.js"); forgetSetting("view_mode");
  for (const [method, path, body] of routes) assert.equal((await call(env, null, path, body, method)).status, 403, `viewer ${path}`);
  forgetSetting("view_mode");
  assert.equal(env.sent.length, 0);
  assert.equal(rows(env, "SELECT * FROM settings WHERE key = 'alerts_enabled'")[0].value, "off");
  assert.equal(await err(alerts.getAlerts(env, { id: "fam", is_admin: 0 })), 403);
  assert.equal(await err(alerts.putAlerts(req({ enabled: true }), env, { id: "fam", viewer: true })), 403);
  assert.equal(await err(alerts.sendTest(req({ to: ADDR }), env, { id: "fam" })), 403);
});

test("the switch is off by default, saves for the admin, and only accepts true or false", async () => {
  const env = setup();
  let a = await (await call(env, { d: "adm" }, "/api/admin/alerts", undefined, "GET")).json();
  assert.equal(a.enabled, false);
  assert.deepEqual([a.provider, a.from, a.configured, a.key_set], ["cloudflare", "alerts@mail.example.com", true, true]);
  assert.equal(a.status.code, null);
  assert.ok(!JSON.stringify(a).includes(KEY));
  assert.equal((await call(env, { d: "adm" }, "/api/admin/alerts", { enabled: "yes" })).status, 400);
  assert.equal((await call(env, { d: "adm" }, "/api/admin/alerts", { enabled: true })).status, 200);
  assert.equal((await (await call(env, { d: "adm" }, "/api/admin/alerts", undefined, "GET")).json()).enabled, true);
  await call(env, { d: "adm" }, "/api/admin/alerts", { enabled: false });
  assert.equal((await (await call(env, { d: "adm" }, "/api/admin/alerts", undefined, "GET")).json()).enabled, false);
  assert.equal(env.sent.length, 0); // flipping the switch sends nothing
});

test("send a test: one message to the typed address, the answer never echoes it, and nothing is stored", async () => {
  const env = setup();
  const res = await call(env, { d: "adm" }, "/api/admin/alerts/test", { to: ADDR });
  const text = await res.text();
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(text).ok, true);
  assert.ok(!text.includes(ADDR) && !text.includes("someone.unique"));
  assert.equal(env.sent.length, 1);
  assert.equal(env.sent[0].to, ADDR);
  assert.match(env.sent[0].text, /test message/);
  const dump = JSON.stringify([rows(env, "SELECT * FROM settings"), rows(env, "SELECT * FROM login_attempts"), rows(env, "SELECT * FROM edits"), rows(env, "SELECT id, name, status, ua FROM devices")]);
  assert.ok(!dump.includes("someone.unique"));
  assert.equal((await (await call(env, { d: "adm" }, "/api/admin/alerts", undefined, "GET")).json()).status.code, "ok");
  assert.equal((await call(env, { d: "adm" }, "/api/admin/alerts/test", { to: "nope" })).status, 400);
  assert.equal((await call(env, { d: "adm" }, "/api/admin/alerts/test", { to: "a@example.com\r\nBcc: e@example.com" })).status, 400);
  assert.equal(env.sent.length, 1);
});

test("send a test: a failure is explained in plain words and shown as the status, without the address", async () => {
  const env = setup();
  failWith(env, Object.assign(new Error(`E_RECIPIENT_PLAN_RESTRICTED ${ADDR}`), { code: "E_RECIPIENT_PLAN_RESTRICTED" }));
  const orig = console.error; console.error = () => {};
  let res, text;
  try { res = await call(env, { d: "adm" }, "/api/admin/alerts/test", { to: ADDR }); text = await res.text(); } finally { console.error = orig; }
  const r = JSON.parse(text);
  assert.deepEqual([res.status, r.ok, r.code, r.message], [200, false, "needs_paid", MAIL_STATUS_TEXT.needs_paid]);
  assert.ok(!text.includes("someone.unique"));
  const a = await (await call(env, { d: "adm" }, "/api/admin/alerts", undefined, "GET")).json();
  assert.deepEqual([a.status.code, a.status.message], ["needs_paid", MAIL_STATUS_TEXT.needs_paid]);
  assert.ok(!JSON.stringify(a).includes("someone.unique"));
});

test("send a test without mail set up: says so, sends nothing", async () => {
  const env = setup({ EMAIL: undefined });
  const r = await (await call(env, { d: "adm" }, "/api/admin/alerts/test", { to: ADDR })).json();
  assert.deepEqual([r.ok, r.code, r.message], [false, "not_configured", MAIL_STATUS_TEXT.not_configured]);
  const a = await (await call(env, { d: "adm" }, "/api/admin/alerts", undefined, "GET")).json();
  assert.deepEqual([a.configured, a.status.code], [false, "not_configured"]);
});

test("send a test is rate limited per browser (5 an hour), and a refused address doesn't use it up", async () => {
  const env = setup();
  for (let i = 0; i < 5; i++) assert.equal((await call(env, { d: "adm" }, "/api/admin/alerts/test", { to: `t${i}@example.com` })).status, 200);
  assert.equal((await call(env, { d: "adm" }, "/api/admin/alerts/test", { to: "t9@example.com" })).status, 429);
  assert.equal(env.sent.length, 5);
  const env2 = setup();
  for (let i = 0; i < 20; i++) await call(env2, { d: "adm" }, "/api/admin/alerts/test", { to: "bad" });
  assert.equal((await call(env2, { d: "adm" }, "/api/admin/alerts/test", { to: "ok@example.com" })).status, 200);
});

// ---------- the migration, and addresses staying out of everything else ----------
test("migration 0024: the tables exist, empty and off; nothing joins them anywhere else", () => {
  const env = setup();
  for (const t of ["alert_prefs", "alert_follows", "alert_state", "alert_urgent_state", "alert_events"]) assert.equal(rows(env, `SELECT COUNT(*) AS n FROM ${t}`)[0].n, 0, t);
  const s = Object.fromEntries(rows(env, "SELECT key, value FROM settings").map((r) => [r.key, r.value]));
  assert.deepEqual([s.alerts_enabled, s.alerts_debounce_days], ["off", "7"]);
  env.DB.raw.prepare("INSERT INTO device_syncs (id) VALUES ('g')").run();
  env.DB.raw.prepare("INSERT INTO alert_prefs (sync_id) VALUES ('g')").run();
  const p = rows(env, "SELECT * FROM alert_prefs")[0];
  for (const [k, v] of Object.entries(p)) if (/^(email_on|push_on|a_)/.test(k)) assert.equal(v, 0, k); // every switch defaults to off
  env.DB.raw.prepare("DELETE FROM device_syncs WHERE id = 'g'").run();
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM alert_prefs")[0].n, 0); // cascade
});

test("nothing outside the alerts code reads the alert tables (admin list, edit log, export, archive and local-copy scripts)", () => {
  const files = [...readdirSync(new URL("../scripts/", import.meta.url)).map((f) => `scripts/${f}`), "src/admin.js", "src/edits.js", "src/photos.js", "src/boot.js", "src/people.js"];
  for (const f of files) assert.ok(!/alert_(prefs|follows|state|urgent_state|events|email|suppressed|throttle)|push_subscriptions|alerts_mail_status/.test(readFileSync(new URL(`../${f}`, import.meta.url), "utf8")), f);
  // the admin's Settings call returns every settings row: the mail status in it is code and time only
  const env = setup();
  const stored = JSON.stringify(rows(env, "SELECT * FROM settings"));
  assert.ok(!stored.includes("@"));
});
