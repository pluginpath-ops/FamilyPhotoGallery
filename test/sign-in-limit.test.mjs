// The limit on wrong passwords: ten from one place in 15 minutes, however they arrive. Through the real router and SQL.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { sign } from "../src/auth.js";
import worker from "../src/index.js";

function site() {
  const env = { DB: testDb(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32) };
  env.DB.raw.prepare("INSERT INTO devices (id, name, status) VALUES ('aa01', 'Sam', 'trusted')").run();
  const send = async (path, password, ip, cookie) => (await worker.fetch(new Request(`https://x${path}`, { method: "POST", body: JSON.stringify({ password }),
    headers: { "x-requested-with": "photos", "content-type": "application/json", "cf-connecting-ip": ip, ...(cookie ? { cookie: `ph=${await sign(env, { d: cookie, t: 1 })}` } : {}) } }), env, { waitUntil() {} })).status;
  return { env, login: (password, ip = "203.0.113.7") => send("/api/login", password, ip), elevate: (password, ip = "203.0.113.7") => send("/api/elevate", password, ip, "aa01"),
    kept: () => env.DB.raw.prepare("SELECT COUNT(*) AS n FROM login_attempts").get().n };
}
const times = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const count = (list, status) => list.filter((s) => s === status).length;

test("ten wrong passwords, then a wait, one after another or all at once", async () => {
  const one = site(), answers = [];
  for (let i = 0; i < 12; i++) answers.push(await one.login("no"));
  assert.deepEqual([count(answers, 401), count(answers, 429)], [10, 2]);
  assert.equal(await one.login("f"), 429, "the right one waits too");
  assert.equal(await one.login("f", "203.0.113.8"), 200, "someone else doesn't");
  assert.equal(one.kept(), 10, "trying again while waiting doesn't make the wait longer");

  for (const route of ["login", "elevate"]) {
    const s = site(), burst = await Promise.all(times(40, (i) => s[route](`no${i}`)));
    assert.deepEqual([count(burst, 401), count(burst, 429)], [10, 30], route);
  }
});

test("addresses in one IPv6 network count together, however they are written", async () => {
  const s = site(), answers = [];
  for (let i = 1; i <= 12; i++) answers.push(await s.login("no", i % 2 ? `2001:db8:1:2::${i.toString(16)}` : `2001:0DB8:0001:0002:aaaa:bbbb:cccc:${i.toString(16)}`));
  assert.deepEqual([count(answers, 401), count(answers, 429)], [10, 2]);
  assert.equal(await s.login("no", "2001:db8:1:3::1"), 401, "the network next door is its own");
  assert.equal(await s.login("no", "2001:db8::2"), 401, "and so is one with zeros left out");
});

test("a right password leaves nothing behind", async () => {
  const s = site();
  for (let i = 0; i < 15; i++) assert.equal(await s.login("f"), 200);
  assert.equal(await s.elevate("a"), 200);
  assert.equal(s.kept(), 0);
});
