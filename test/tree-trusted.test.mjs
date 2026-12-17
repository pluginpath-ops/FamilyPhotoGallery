// The family tree, the map and everything that shows who is related to whom are for trusted browsers and the admin only
// (requireTrusted, src/auth.js): a view-only visitor, an untrusted member and an untrusted uploader get a 403 and no data,
// from the routes, from the cached copies and from the boot answer. Runs the real Worker on node:sqlite with signed cookies.
// Who may call which route is also pinned in test/roles.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDb } from "./d1.mjs";
import worker from "../src/index.js";
import { forgetSetting, sign } from "../src/auth.js";
import { canSeeTree } from "../public/js/lib/manage-tabs.js";

async function site() {
  for (const k of ["view_mode", "warmup"]) forgetSetting(k);
  const db = testDb(), raw = db.raw;
  const env = { DB: db, FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), SITE_TITLE: "T", BUCKET: { head: async () => null, get: async () => null }, ASSETS: { fetch: async () => new Response("") } };
  const dev = raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)");
  dev.run("adm", "Adm", "trusted", 1, 1); dev.run("tru", "Tru", "trusted", 0, 0); dev.run("unt", "Unt", "untrusted", 0, 0); dev.run("upl", "Upl", "untrusted", 1, 0);
  raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('view_mode', 'public')").run();
  raw.prepare("INSERT INTO people (id, name) VALUES (1, 'Ann'), (2, 'Bo'), (3, 'Cy')").run();
  raw.prepare("INSERT INTO relations (kind, a, b, live) VALUES ('parent', 1, 2, 1)").run();
  raw.prepare("INSERT INTO person_groups (id, name, rule) VALUES (1, 'Plain', NULL), (2, 'Ann line', ?)").run(JSON.stringify({ branches: [{ k: "descendants", of: 1 }], partners: false }));
  raw.prepare("INSERT INTO person_group_members (group_id, person_id) VALUES (1, 3), (2, 3)").run();
  const cookies = { viewer: await sign(env, { v: 1, t: 1 }) };
  for (const d of ["adm", "tru", "unt", "upl"]) cookies[d] = await sign(env, { d, t: 1 });
  return { env, raw, cookies };
}
const call = (s, who, path, { method = "GET", body, headers = {} } = {}) => worker.fetch(new Request(`https://x${path}`, { method,
  headers: { cookie: `ph=${s.cookies[who]}`, "x-requested-with": "photos", ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }), s.env, { waitUntil() {} });
const NOT_TRUSTED = ["viewer", "unt", "upl"], TRUSTED = ["tru", "adm"];

test("/api/family and /api/family/together: refused for everyone not trusted, in any order of requests, and nothing cached reaches them", async () => {
  for (const order of [[...TRUSTED, ...NOT_TRUSTED], [...NOT_TRUSTED, ...TRUSTED]]) {
    const s = await site();
    for (const who of order) for (const path of ["/api/family", "/api/family/together"]) {
      const res = await call(s, who, path), text = await res.text();
      if (TRUSTED.includes(who)) { assert.equal(res.status, 200, `${who} ${path}`); if (path === "/api/family") assert.equal(JSON.parse(text).links.length, 1); }
      else { assert.equal(res.status, 403, `${who} ${path}`); assert.match(JSON.parse(text).error, /Trusted browsers only|View only/); assert.ok(!res.headers.get("etag")); }
    }
  }
});

test("a trusted browser's ETag is no key for the others: If-None-Match on a cached family copy still gets a 403", async () => {
  const s = await site();
  const etag = (await call(s, "tru", "/api/family")).headers.get("etag");
  assert.ok(etag);
  for (const who of NOT_TRUSTED) assert.equal((await call(s, who, "/api/family", { headers: { "if-none-match": etag } })).status, 403, who);
  assert.equal((await call(s, "tru", "/api/family", { headers: { "if-none-match": etag } })).status, 304);
});

test("writes to the tree are refused for everyone not trusted and change nothing", async () => {
  const s = await site();
  const edits = () => s.raw.prepare("SELECT COUNT(*) AS n FROM edits").get().n;
  for (const who of NOT_TRUSTED) for (const [path, body] of [
    ["/api/family/links", { kind: "partner", a: 1, b: 3 }], ["/api/family/links", { links: [{ kind: "partner", a: 1, b: 3 }] }],
    ["/api/family/circle", { circle: { name: "Neighbours", members: [1, 3] } }], ["/api/family/dismiss", { a: 1, b: 3 }],
    ["/api/groups", { name: "Branch", members: [1], rule: { branches: [{ k: "tree", of: 1 }] } }],
  ]) {
    const res = await call(s, who, path, { method: "POST", body });
    assert.equal(res.status, 403, `${who} ${path}`);
  }
  assert.equal(edits(), 0);
  assert.equal(s.raw.prepare("SELECT COUNT(*) AS n FROM relations").get().n, 1);
  assert.equal((await call(s, "tru", "/api/family/links", { method: "POST", body: { kind: "partner", a: 1, b: 3 } })).status, 200);
});

test("groups made from a branch of the family are left out of the lists (boot and /api/collections) for everyone not trusted", async () => {
  const s = await site();
  for (const who of [...TRUSTED, ...NOT_TRUSTED]) {
    for (const [path, pick] of [["/api/collections", (j) => j], ["/api/boot", (j) => j.collections]]) {
      const res = await call(s, who, path), j = pick(JSON.parse(await res.text()));
      const names = j.groups.map((g) => g.name);
      assert.ok(names.includes("Plain"), `${who} ${path}`);
      assert.equal(names.includes("Ann line"), TRUSTED.includes(who), `${who} ${path}: ${names}`);
      assert.ok(!j.groups.some((g) => !TRUSTED.includes(who) && g.rule), `${who} ${path}: no rule`);
    }
  }
  const tags = await Promise.all(["tru", "unt"].map(async (w) => (await call(s, w, "/api/collections")).headers.get("etag")));
  assert.notEqual(tags[0], tags[1], "separate versions, so one is never taken for the other");
});

test("photo filters that work from relations are refused for everyone not trusted (a group with a rule too)", async () => {
  const s = await site();
  for (const q of ["descendants_of=1", "ancestors_of=2", "siblings_of=1", "tree_of=1&partners=1", "group=2"]) for (const path of ["/api/photos", "/api/photos/count"]) {
    for (const who of NOT_TRUSTED) assert.equal((await call(s, who, `${path}?${q}`)).status, 403, `${who} ${path}?${q}`);
    for (const who of TRUSTED) assert.equal((await call(s, who, `${path}?${q}`)).status, 200, `${who} ${path}?${q}`);
  }
  for (const who of [...NOT_TRUSTED, ...TRUSTED]) assert.equal((await call(s, who, "/api/photos?person=1&group=1")).status, 200, `${who}: plain filters still work`);
});

test("an untrusted browser cannot turn a branch group into a plain one either", async () => {
  const s = await site();
  assert.equal((await call(s, "unt", "/api/groups/2", { method: "POST", body: { name: "Plain now", members: [3] } })).status, 403);
  assert.equal(s.raw.prepare("SELECT rule IS NOT NULL AS r FROM person_groups WHERE id = 2").get().r, 1);
  assert.equal((await call(s, "unt", "/api/groups", { method: "POST", body: { name: "Mine", members: [1, 3] } })).status, 200, "ordinary groups are unchanged");
});

test("canSeeTree: trusted and admin only, never a viewer", () => {
  assert.equal(canSeeTree({ status: "trusted" }), true);
  assert.equal(canSeeTree({ is_admin: true, status: "trusted" }), true);
  assert.equal(canSeeTree({ status: "trusted", can_upload: true, warmup: true }), true);
  assert.equal(canSeeTree({ status: "untrusted", can_upload: true }), false);
  assert.equal(canSeeTree({ viewer: true, status: "viewer" }), false);
  assert.equal(canSeeTree(null), false);
});

test("the screens: Map and Family view are hidden and deep links land on a short message", () => {
  const read = (f) => readFileSync(new URL(`../public/js/${f}`, import.meta.url), "utf8");
  const fam = read("family-page.js");
  assert.match(fam, /if \(!canSeeTree\(state\.me\)\) return null;/, "the People nav shows no Map or Family button");
  assert.match(fam, /if \(!canSeeTree\(state\.me\)\) return renderTreeLocked\(view\)/, "a deep link to #/people/map or ?focus= gets the message");
  assert.match(read("lib/manage-tabs.js"), /TREE_LOCKED = `\$\{TRUSTED_ONLY\}/);
  const app = read("app.js");
  assert.match(app, /!canSeeTree\(state\.me\) && RELATION_PARAMS/, "branch filters are dropped from the address");
  assert.match(app, /const ruled = canSeeTree\(state\.me\) &&/);
  assert.match(read("bio-page.js"), /canSeeTree\(state\.me\) \? h\("a", \{ href: `#\/people\/family\?focus=/);
  assert.match(read("people-page.js"), /tree \? familyList\(/);
});
