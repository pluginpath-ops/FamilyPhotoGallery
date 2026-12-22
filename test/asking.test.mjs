// What an admin sees beside every request on Admin → Access requests, and how long where it came from is kept (src/asking.js,
// public/js/lib/asking.js). The "This is me" requests keep theirs on their own row: test/alerts-follows.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { login, sign } from "../src/auth.js";
import { cleanAskedFrom } from "../src/asking.js";
import * as access from "../src/access.js";
import { deviceAction, listDevices } from "../src/admin.js";
import { shortUa } from "../public/js/lib/useragent.js";
import { factLines } from "../public/js/lib/asking.js";

const CHROME_TAIL = "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0";
const PHONE = `Mozilla/5.0 (Linux; Android 10; K) ${CHROME_TAIL} Mobile Safari/537.36`;
const CF = { city: "Springfield", region: "Oregon", country: "US", asOrganization: "Example Cable", latitude: "44.0462", postalCode: "97477" };

function setup() {
  const env = { DB: testDb(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), SITE_TITLE: "Test Photos" };
  env.DB.raw.exec(`INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('adm', 'Admin', 'trusted', 1, 1);
    INSERT INTO settings (key, value) VALUES ('request_access', 'on')`);
  return env;
}
const row = (env, sql, ...args) => env.DB.raw.prepare(sql).get(...args);
const post = (b, { cookie, cf = CF, ua = PHONE, url = "https://x/api/access/request" } = {}) => Object.assign(new Request(url, { method: "POST", body: JSON.stringify(b),
  headers: { "content-type": "application/json", "user-agent": ua, "cf-connecting-ip": "203.0.113.7", ...(cookie ? { cookie: `ph=${cookie}` } : {}) } }), { cf });
const adm = (env) => row(env, "SELECT * FROM devices WHERE id = 'adm'");
const list = async (env) => (await access.listAccess(env, adm(env))).json();
const kept = (env) => env.DB.raw.prepare("SELECT device_id, place, network FROM asked_from ORDER BY device_id").all().map((r) => ({ ...r }));
/** A browser that asks to be let in; `looking`: it was let in to look, long ago, and asks for more. Gives its id and cookie. */
async function asks(env, { looking = false, ...how } = {}) {
  if (!looking) {
    const res = await access.requestAccessRoute(post({ name: "Pat" }, how), env);
    assert.equal((await res.json()).status, "requested");
    return { id: row(env, "SELECT id FROM devices WHERE status = 'requested' ORDER BY rowid DESC").id, cookie: /ph=([^;]+)/.exec(res.headers.get("set-cookie"))[1] };
  }
  env.DB.raw.prepare("INSERT INTO devices (id, name, status, ua, created_at) VALUES ('look', 'Pat', 'viewonly', ?, '2026-01-05 10:00:00')").run(PHONE);
  const cookie = await sign(env, { d: "look", t: 1 });
  assert.equal((await (await access.requestAccessRoute(post({ note: "I know the cousins" }, { ...how, cookie }), env)).json()).status, "requested");
  return { id: "look", cookie };
}

test("a browser's label: Android is never Linux, and Edge is never Chrome", () => {
  const labels = {
    [PHONE]: "Chrome on Android",
    [`Mozilla/5.0 (Linux; Android 14; SM-X710) ${CHROME_TAIL} Safari/537.36`]: "Chrome on Android", // a tablet
    "Mozilla/5.0 (Android 15; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0": "Firefox on Android",
    [`Mozilla/5.0 (Linux; Android 10; K) ${CHROME_TAIL} Mobile Safari/537.36 EdgA/143.0.0.0`]: "Edge on Android",
    [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME_TAIL} Safari/537.36 Edg/143.0.0.0`]: "Edge on Windows",
    [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME_TAIL} Safari/537.36`]: "Chrome on Windows",
    [`Mozilla/5.0 (X11; Linux x86_64) ${CHROME_TAIL} Safari/537.36`]: "Chrome on Linux", // also an Android tablet that asks for the desktop site
    [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${CHROME_TAIL} Safari/537.36`]: "Chrome on Mac",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1": "Safari on iPhone",
    "Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1": "Chrome on iPad",
    node: "", "": "",
  };
  for (const [ua, label] of Object.entries(labels)) assert.equal(shortUa(ua), label, ua);
  assert.equal(shortUa(undefined) + shortUa(null), "");
});

test("a new browser asking to be let in: the admin sees its device and where it asked from, never the IP address", async () => {
  const env = setup();
  await asks(env);
  const [r] = (await list(env)).requests;
  assert.deepEqual([r.name, r.status, r.looking, r.browser, r.place, r.network, r.edits, r.uploads], ["Pat", "requested", false, "Chrome on Android", "Springfield, Oregon, US", "Example Cable", 0, 0]);
  assert.equal(r.since, r.created_at, "it wasn't here before it asked");
  const everything = JSON.stringify([r, kept(env), env.DB.raw.prepare("SELECT * FROM asked_from").all()]);
  for (const never of ["203.0.113.7", "44.04", "97477", "Mozilla"]) assert.ok(!everything.includes(never), never);
});

test("one that may only look, asking for more: the same details, and since when it has been here", async () => {
  const env = setup();
  await asks(env, { looking: true });
  const [r] = (await list(env)).requests;
  assert.deepEqual([r.name, r.note, r.looking, r.browser, r.place, r.network, r.since], ["Pat", "I know the cousins", true, "Chrome on Android", "Springfield, Oregon, US", "Example Cable", "2026-01-05 10:00:00"]);
  assert.ok(r.created_at > r.since, "asked later than it came");
});

test("only admins are told, and only on that page", async () => {
  const env = setup();
  const { id } = await asks(env, { looking: true });
  await assert.rejects(access.listAccess(env, { id: "fam", status: "trusted", is_admin: 0 }), { status: 403 });
  assert.ok(!JSON.stringify(await (await listDevices(env, adm(env))).json()).includes("Springfield"), "Devices lists the browser without it");
  const own = await (await access.accessStatus(new Request("https://x/api/access/status", { headers: { cookie: `ph=${await sign(env, { d: id, t: 1 })}` } }), env)).json();
  assert.deepEqual(own, { status: "requested" });
});

test("where it asked from goes however the request ends", async () => {
  const decide = (b) => (env, { id }) => access.decideAccess(post(b), env, adm(env), id);
  const device = (action) => (env, { id }) => deviceAction(post({ action }), env, adm(env), id);
  const endings = {
    "yes": decide({ action: "approve", level: "member" }), "yes, to look": decide({ action: "approve", level: "view" }), "no": decide({ action: "deny" }),
    "the family password": (env, { cookie }) => login(post({ password: "f" }, { cookie, url: "https://x/api/login" }), env),
    "blocked on Devices": device("block"), "trusted on Devices": device("trust"),
  };
  for (const looking of [false, true]) {
    for (const [name, end] of Object.entries(endings)) {
      const env = setup();
      const who = await asks(env, { looking });
      assert.equal(kept(env).length, 1);
      await end(env, who);
      assert.deepEqual(kept(env), [], `${name}${looking ? " (asked for more)" : ""}`);
      const { denied } = await list(env);
      if (name === "no") assert.deepEqual([denied[0].browser, denied[0].place, denied[0].network], ["Chrome on Android", null, null], "the denied row still says which device");
    }
  }
});

test("denied, taken off the list and asking afresh: noted anew", async () => {
  const env = setup();
  const { id, cookie } = await asks(env, { looking: true });
  for (const action of ["deny", "remove"]) await access.decideAccess(post({ action }), env, adm(env), id);
  await access.requestAccessRoute(post({}, { cookie, cf: { city: "Shelbyville", country: "US" } }), env);
  assert.deepEqual(kept(env), [{ device_id: "look", place: "Shelbyville, US", network: null }]);
});

test("nobody answers: forgotten after 30 days, and the request stays", async () => {
  const env = setup();
  await asks(env); await asks(env, { looking: true });
  const age = (days) => env.DB.raw.exec(`UPDATE asked_from SET at = datetime('now', '-${days} days')`);
  age(29); await cleanAskedFrom(env.DB);
  assert.equal(kept(env).length, 2);
  age(31); await cleanAskedFrom(env.DB);
  assert.deepEqual(kept(env), []);
  const { requests } = await list(env);
  assert.deepEqual(requests.map((r) => [r.browser, r.place, r.network]), [["Chrome on Android", null, null], ["Chrome on Android", null, null]]);
  // And the daily job is a safety net for a request that ended in a way nobody thought of.
  env.DB.raw.exec("INSERT INTO asked_from (device_id, place) VALUES ('gone', 'Springfield'), ('adm', 'Springfield')");
  await cleanAskedFrom(env.DB);
  assert.deepEqual(kept(env), []);
});

test("the lines on the page: the same four for every kind of request, and only what there is to say", () => {
  const at = { since: "2026-01-05 10:00:00", place: "Springfield, Oregon, US", network: "Example Cable", browser: "Chrome on Android", edits: 0, uploads: 0 };
  const day = new Date("2026-01-05T10:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }); // as this computer writes it
  const lines = (r) => Object.fromEntries(factLines({ ...at, ...r }).map(([name, parts]) => [name, parts.join(" · ")]));
  assert.deepEqual(lines({ status: "trusted", browsers: 2, edits: 4, uploads: 1 }), { Device: "Chrome on Android · 2 joined devices", "Asked from": "near Springfield, Oregon, US · on Example Cable", "Here since": `${day} · trusted`, "Has done": "4 edits · 1 upload" });
  assert.deepEqual(lines({ status: "untrusted" })["Has done"], "0 edits · 0 uploads");
  assert.deepEqual(lines({ status: "untrusted" })["Here since"], `${day} · not trusted yet`);
  assert.deepEqual(lines({ status: "viewonly" }), { Device: "Chrome on Android", "Asked from": "near Springfield, Oregon, US · on Example Cable", "Here since": `${day} · View only` });
  assert.deepEqual(lines({ status: "new", browser: null, place: null, network: null }), { Device: "Unknown browser", "Here since": `${day} · first seen when it asked` });
  assert.equal(lines({ status: "new", network: null })["Asked from"], "near Springfield, Oregon, US");
});
