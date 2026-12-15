// Who can do what: the role matrix. Pins TODAY's permissions for every route that looks at roles, so the later PRs of
// docs/plans/contributor-vs-admin.md (issue #4) show only the changes they mean to make.
//
// Every call goes through the Worker's real router (src/index.js) with a signed cookie, on the Worker's real SQL on
// node:sqlite (test/d1.mjs), so the route table's own "view-only visitors may only use VIEW routes" check is covered too.
// Each call gets a fresh site, so state-changing routes (purge, merge, import) never affect each other.
//
// Cases that a later PR is expected to change carry a `// CHANGES in PR n:` comment and `changes: n`. When that PR
// lands it edits exactly those rows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { sign, forgetSetting } from "../src/auth.js";
import worker from "../src/index.js";

// ---------- the seven kinds of browser ----------
// untrusted / trusted: a family-password browser the admin has / has not trusted (status), without upload rights.
// *Uploader: the same with can_upload = 1 ("Allow uploads", or approved as Contributor).
// warmup: a trusted browser with no upload right of its own, while the site setting warmup = on (that makes every
// trusted, non-admin browser an uploader with device.warmup; see loadDevice in src/auth.js).
const ROLES = ["viewer", "untrusted", "trusted", "untrustedUploader", "trustedUploader", "admin", "warmup"];
const DEVICE = {
  untrusted: { status: "untrusted", can_upload: 0, is_admin: 0 },
  trusted: { status: "trusted", can_upload: 0, is_admin: 0 },
  untrustedUploader: { status: "untrusted", can_upload: 1, is_admin: 0 },
  trustedUploader: { status: "trusted", can_upload: 1, is_admin: 0 },
  admin: { status: "trusted", can_upload: 1, is_admin: 1 },
  warmup: { status: "trusted", can_upload: 0, is_admin: 0 },
};

// Who may do a thing (everyone else gets 403).
const everyone = [...ROLES];
const members = ROLES.filter((r) => r !== "viewer"); // anyone who signed in with a password
const trusted = ["trusted", "trustedUploader", "admin", "warmup"]; // device.status = trusted (a warm-up browser is trusted)
const uploaders = ["untrustedUploader", "trustedUploader", "admin", "warmup"]; // admin, can_upload, or warm-up
const adminOnly = ["admin"];

// The 403's wording tells which check said no (a viewer is always stopped by the router or requireMember first).
const WHY = {
  admin: /Admin only/,
  uploader: /isn't allowed to upload/,
  member: /View only/,
  trusted: /Only trusted/,
  maker: /Only the person who made it/,
  rotate: /Only uploaders/,
};

const H = (c) => c.repeat(64);
const DISPLAY = `d/${"a".repeat(20)}.jpg`, MID = `m/${"b".repeat(20)}.jpg`;

/** A fresh site with one browser of each kind, and the photos and rows the routes below need. */
async function site(role) {
  for (const k of ["warmup", "upload_mode", "view_mode", "request_access", "alerts_enabled"]) forgetSetting(k); // settings are cached per process
  const env = {
    DB: testDb(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32),
    BUCKET: { head: async () => ({}), put: async () => {}, get: async () => null, delete: async () => {} },
  };
  const db = env.DB.raw;
  const addDevice = (id, o) => db.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)").run(id, id, o.status, o.can_upload, o.is_admin);
  addDevice("adm", DEVICE.admin);
  addDevice("maker", DEVICE.trusted); // owns the share link, and wrote the edit below
  addDevice("aa01", DEVICE.untrusted); // what the device routes act on (hex ids: the route pattern wants them)
  db.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('bb02', 'bb02', 'requested', 0, 0)").run();
  if (DEVICE[role]) addDevice(role === "admin" ? "adm2" : role, DEVICE[role]);
  if (role === "warmup") db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('warmup', 'on')").run();

  // photo 1 is in the library, 2 was deleted, 3 is flagged by an untrusted browser for the admin to review
  const photo = (n, extra = {}) => {
    const c = { sha256: H(String(n)), orig_key: `o/${H(String(n))}.jpg`, display_key: n === 1 ? DISPLAY : `d/${String(n).repeat(20)}.jpg`, thumb_key: `t/${String(n).repeat(20)}.jpg`, width: 10, height: 10, thumb_w: 1, thumb_h: 1, bytes: 1, uploaded_by: "maker", ...extra };
    const keys = Object.keys(c);
    db.prepare(`INSERT INTO photos (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...keys.map((k) => c[k]));
  };
  photo(1, { people_json: "[1]" });
  photo(2, { deleted_at: "2026-12-01T00:00:00.000Z" });
  photo(3, { delete_flagged_by: "maker" });
  db.prepare("INSERT INTO people (name) VALUES ('Ann'), ('Bob')").run();
  db.prepare("INSERT INTO photo_people (photo_id, person_id) VALUES (1, 1)").run();
  db.prepare("INSERT INTO dupe_pairs (a, b, dist, source) VALUES (1, 3, 2, 'scan')").run();
  db.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('photo', 1, 'caption', 'null', '\"Hi\"', 'maker', 'maker', 'accepted')").run();
  db.prepare("UPDATE photos SET caption = 'Hi' WHERE id = 1").run();
  db.prepare("INSERT INTO device_syncs (id) VALUES ('g1')").run();
  db.prepare("INSERT INTO device_sync_members (device_id, sync_id, via) VALUES ('aa01', 'g1', 'first')").run();
  db.prepare("INSERT INTO alert_me_requests (sync_id, person_id, device_id) VALUES ('g1', 2, 'aa01')").run();
  db.prepare("INSERT INTO share_links (token, device_id, author_name) VALUES ('tok', 'maker', 'maker')").run();
  db.prepare("INSERT INTO photo_requests (photo_id, kind, who, device_id, author_name) VALUES (1, 'better', 'maker', 'maker', 'maker')").run();

  // the cookie: a signed-in browser, or (for a viewer) the share link
  const cookie = role === "viewer" ? await sign(env, { v: 1, t: 1 }) : await sign(env, { d: role === "admin" ? "adm2" : role, t: 1 });
  return { env, db, cookie };
}

/** Call a route as `role` on a fresh site. Returns { status, body (parsed when JSON), db }. */
async function call(role, { method, path, body }) {
  const { env, db, cookie } = await site(role);
  const headers = { cookie: `ph=${cookie}`, "x-requested-with": "photos" };
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await worker.fetch(new Request(`https://x${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, { waitUntil() {}, passThroughOnException() {} });
  const text = await res.text();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: parsed, db };
}

// ---------- the route table ----------
// [name, method, path, body, who may, which check says no, ok status (when allowed), extras]
//   ok: the status the allowed roles get (200 unless the seed can't make the call succeed; the guard is what is pinned).
//   changes: the PR of docs/plans/contributor-vs-admin.md section 8 that is expected to edit this row.
const R = (name, method, path, body, who, why, extra = {}) => ({ name, method, path, body, who, why, ok: 200, ...extra });
const ROUTES = [
  // --- 1. devices and sync groups (admin) ---
  R("devices: list", "GET", "/api/admin/devices", undefined, adminOnly, "admin"),
  R("devices: allow uploads on another browser", "POST", "/api/admin/devices/aa01", { action: "allow_upload" }, adminOnly, "admin"),
  R("devices: put browsers together", "POST", "/api/admin/sync/group", { device_ids: ["aa01", "maker"], name: "Sam" }, adminOnly, "admin"),
  R("devices: take one out of its group", "POST", "/api/admin/sync/separate", { device_id: "aa01" }, adminOnly, "admin"),

  // --- 2. access requests (admin) ---
  R("access: list", "GET", "/api/admin/access", undefined, adminOnly, "admin"),
  R("access: count (badge)", "GET", "/api/admin/access/count", undefined, adminOnly, "admin"),
  R("access: approve or deny", "POST", "/api/admin/access/bb02", { action: "deny" }, adminOnly, "admin"),

  // --- 3. copy requests page: uploaders (anyone signed in may ask, see the controls below) ---
  R("requests: the Requests page list", "GET", "/api/requests", undefined, uploaders, "uploader"),
  R("requests: ignore / reopen / done", "POST", "/api/photos/1/requests/state", { action: "ignore" }, uploaders, "uploader"),

  // --- 4. edit log (admin) ---
  R("edits: list everyone's edits", "GET", "/api/admin/edits", undefined, adminOnly, "admin"),
  R("edits: revert one", "POST", "/api/admin/edits/1/revert", undefined, adminOnly, "admin"),

  // --- 5. duplicates (uploaders) ---
  R("dupes: list pairs", "GET", "/api/dupes", undefined, uploaders, "uploader"),
  R("dupes: photos still to fingerprint", "GET", "/api/dupes/todo", undefined, uploaders, "uploader"),
  R("dupes: fingerprints", "GET", "/api/dupes/fingerprints", undefined, uploaders, "uploader"),
  R("dupes: save a photo's fingerprint and matches", "POST", "/api/photos/1/dupes", { phash: "0".repeat(32), matches: [], source: "scan" }, uploaders, "uploader"),
  R("dupes: keep both", "POST", "/api/dupes/keep", { a: 1, b: 3 }, uploaders, "uploader"),

  // --- 6. trash: list and restore ---
  // CHANGES in PR 4: a trusted uploader may list *deleted* photos (not flagged ones) and restore a deleted photo
  // (new route POST /api/photos/:id/restore, with the old /api/admin/... path removed). Admin keeps flagged photos.
  // (A view-only visitor may read the photo list, so it reaches the admin check itself: "Admin only", not "View only".)
  R("trash: list (?trash=1)", "GET", "/api/photos?trash=1", undefined, adminOnly, "admin", { changes: 4, viewerWhy: "admin" }),
  R("trash: count (?trash=1)", "GET", "/api/photos/count?trash=1", undefined, adminOnly, "admin", { changes: 4, viewerWhy: "admin" }),
  R("trash: restore a deleted photo", "POST", "/api/admin/photos/2/restore", undefined, adminOnly, "admin", { changes: 4 }),
  R("trash: clear a deletion flag", "POST", "/api/admin/photos/3/restore", undefined, adminOnly, "admin"), // stays admin-only in PR 4

  // --- 7. delete forever (admin, and stays so) ---
  R("trash: delete forever", "POST", "/api/admin/photos/2/purge", { confirm: true }, adminOnly, "admin"),

  // --- 8, 9. phone-size copies: making them is for uploaders, choosing the setting is the admin's ---
  R("mid: photos still needing a copy", "GET", "/api/mid/todo", undefined, uploaders, "uploader"),
  R("mid: save a copy", "POST", "/api/photos/1/mid", { display_key: DISPLAY, mid_key: MID, mid_edge: 1024, mid_quality: 0.75 }, uploaders, "uploader"),
  R("mid: sample photos for trying settings", "GET", "/api/mid/sample", undefined, adminOnly, "admin"),
  R("settings: change mid_edge", "POST", "/api/admin/settings", { mid_edge: "1280" }, adminOnly, "admin"),
  R("settings: change mid_quality", "POST", "/api/admin/settings", { mid_quality: "0.8" }, adminOnly, "admin"),

  // --- 10. re-check faces (uploaders) ---
  R("faces: list photos to re-check", "GET", "/api/faces/recheck", undefined, uploaders, "uploader"),
  R("faces: photos' face boxes (look again)", "GET", "/api/faces/photos?ids=1", undefined, uploaders, "uploader"),
  R("faces: photos still to scan", "GET", "/api/faces/todo", undefined, uploaders, "uploader"),
  R("faces: save a photo's faces", "POST", "/api/photos/1/faces", { source: "test", faces: [] }, uploaders, "uploader"),
  // Regroup is NOT an uploader route: any *trusted* browser (an uploader that is untrusted is refused, a plain trusted member is not).
  R("faces: regroup (save groups)", "POST", "/api/faces/regroup", { n: 1, done: true, groups: [] }, trusted, "trusted"),

  // --- 11. export ---
  // CHANGES in PR 2: the full export (GET) opens to uploaders, file names included, output unchanged.
  R("export: everything (GET)", "GET", "/api/export", undefined, adminOnly, "admin", { changes: 2 }),
  // A selection export is open to everyone, view-only visitors too (it is a VIEW route and has no role check).
  R("export: a selection (POST)", "POST", "/api/export", { ids: [1] }, everyone, null),

  // --- 12. search index (admin) ---
  R("reindex: rebuild the search index", "POST", "/api/admin/reindex", { after: 0 }, adminOnly, "admin"),

  // --- 13. family tree import (admin) ---
  R("family import: refs", "GET", "/api/admin/family/refs", undefined, adminOnly, "admin"),
  R("family import: past imports", "GET", "/api/admin/family/imports", undefined, adminOnly, "admin"),
  R("family import: people", "POST", "/api/admin/family/import/people", { batch: "ged-abc123", tag: "t", people: [{ ref: "1", name: "Cy" }] }, adminOnly, "admin"),
  R("family import: links", "POST", "/api/admin/family/import/links", { batch: "ged-abc123", links: [] }, adminOnly, "admin"),
  R("family import: undo", "POST", "/api/admin/family/import/undo", { batch: "ged-abc123" }, adminOnly, "admin"),

  // --- 15. people: merge (admin, or any browser during warm-up) and delete (trusted) ---
  // CHANGES in PR 5: a trusted uploader may merge (route renamed to POST /api/people/merge, no alias). Warm-up keeps working.
  // Today a trusted uploader is refused, and a warm-up browser (trusted, no upload right of its own) is let in.
  R("people: merge", "POST", "/api/admin/people/merge", { from: 2, into: 1 }, ["admin", "warmup"], "admin", { changes: 5 }),
  R("people: delete a person", "POST", "/api/people/2/delete", undefined, trusted, "trusted"),

  // --- 16, 17, 18, 22. settings (admin): the permission system itself ---
  R("settings: read", "GET", "/api/admin/settings", undefined, adminOnly, "admin"),
  R("settings: warm-up on", "POST", "/api/admin/settings", { warmup: "on" }, adminOnly, "admin"),
  R("settings: who can upload", "POST", "/api/admin/settings", { upload_mode: "everyone" }, adminOnly, "admin"),
  R("settings: new browsers (trust mode)", "POST", "/api/admin/settings", { trust_mode: "manual" }, adminOnly, "admin"),
  R("settings: request access", "POST", "/api/admin/settings", { request_access: "on" }, adminOnly, "admin"),
  R("settings: who can view (public)", "POST", "/api/admin/settings", { view_mode: "public" }, adminOnly, "admin"),
  R("settings: appearance colour", "POST", "/api/admin/settings", { color_action: "#3a6ff7" }, adminOnly, "admin"),

  // --- 19. view-only links: everyone's list is the admin's; making and turning off your own is for any signed-in browser ---
  R("shares: everyone's links", "GET", "/api/admin/shares", undefined, adminOnly, "admin"),
  R("shares: my links", "GET", "/api/shares", undefined, members, "member"),
  R("shares: make one", "POST", "/api/shares", { label: "Aunt Sue" }, members, "member", { ok: 201 }),
  R("shares: turn off someone else's", "POST", "/api/shares/1/revoke", undefined, adminOnly, "maker"),

  // --- 20, 21. alerts and email (admin) ---
  R("alerts: read", "GET", "/api/admin/alerts", undefined, adminOnly, "admin"),
  R("alerts: change", "POST", "/api/admin/alerts", { debounce_days: 3 }, adminOnly, "admin"),
  R("alerts: preview", "GET", "/api/admin/alerts/preview", undefined, adminOnly, "admin"),
  R("alerts: send a test mail", "POST", "/api/admin/alerts/test", { to: "me@example.com" }, adminOnly, "admin"),
  R("alerts: link requests list", "GET", "/api/admin/alerts/links", undefined, adminOnly, "admin"),
  R("alerts: approve or deny a link request", "POST", "/api/admin/alerts/links/1", { action: "deny" }, adminOnly, "admin"),

  // --- controls: routes next to the moved ones that stay open, so the matrix would catch them closing ---
  R("control: photo list (no trash)", "GET", "/api/photos", undefined, everyone, null),
  R("control: ask for a better copy", "POST", "/api/photos/1/requests", { kind: "better" }, members, "member"),
  R("control: rotate a photo", "POST", "/api/photos/1/edit", { rotation: { value: { o: 6, t: `t/${"c".repeat(20)}.jpg`, d: DISPLAY, tw: 1, th: 1 } } }, uploaders, "rotate"),
  R("control: caption a photo", "POST", "/api/photos/1/edit", { caption: { value: "New" } }, members, "member"),
];

const roleName = (r) => ({ untrusted: "untrusted member", trusted: "trusted member", untrustedUploader: "untrusted uploader", trustedUploader: "trusted uploader", warmup: "warm-up browser" }[r] || r);

for (const route of ROUTES) {
  test(`${route.name} (${route.method} ${route.path})`, async () => {
    for (const role of ROLES) {
      const r = await call(role, route);
      const allowed = route.who.includes(role);
      const label = `${roleName(role)}`;
      if (allowed) assert.equal(r.status, route.ok, `${label} should be allowed: got ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
      else {
        assert.equal(r.status, 403, `${label} should get 403: got ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
        // A view-only visitor is stopped by the router (or requireMember) with the "View only" message, whatever the route is for.
        const why = role === "viewer" ? WHY[route.viewerWhy || "member"] : WHY[route.why];
        assert.match(r.body.error, why, `${label}: wrong reason for the 403: ${r.body.error}`);
      }
    }
  });
}

// ---------- behaviour the table can't show ----------
test("deleting: an untrusted browser only flags a photo, a trusted one trashes it, a viewer can't", async () => {
  const del = { method: "POST", path: "/api/photos/1/edit", body: { deleted: { value: true } } };
  const state = (r) => r.db.prepare("SELECT deleted_at, delete_flagged_by FROM photos WHERE id = 1").get();
  assert.equal((await call("viewer", del)).status, 403);
  for (const role of ["untrusted", "untrustedUploader"]) {
    const r = await call(role, del);
    assert.equal(r.status, 200, role);
    const s = state(r);
    assert.equal(s.deleted_at, null, `${role} only flags`);
    assert.ok(s.delete_flagged_by, `${role} flagged`);
  }
  for (const role of ["trusted", "trustedUploader", "admin", "warmup"]) {
    const r = await call(role, del);
    assert.equal(r.status, 200, role);
    const s = state(r);
    assert.ok(s.deleted_at, `${role} trashes it`);
    assert.equal(s.delete_flagged_by, null);
  }
});

// Surprise (not what the plan assumed): the generic edit route takes the "deleted" field in both directions, and an
// un-delete is never provisional (src/edits.js `columns`: a false value clears deleted_at and the flag at once). So
// *any* signed-in browser, trusted or not, uploader or not, can bring a trashed photo back today with
// `{ deleted: { value: false } }`, and can clear a flag the admin has not reviewed. Only the Trash page's own button
// (POST /api/admin/photos/:id/restore) is admin-only. A viewer is refused.
// CHANGES in PR 4: decide whether to close this when restore gets its own trusted-uploader route, or the plan's
// "untrusted browsers cannot override the admin's review of their flags" is not true.
test("restoring through the ordinary edit route is open to every signed-in browser today", async () => {
  const undelete = (id) => ({ method: "POST", path: `/api/photos/${id}/edit`, body: { deleted: { value: false } } });
  assert.equal((await call("viewer", undelete(2))).status, 403);
  for (const role of members) {
    const r = await call(role, undelete(2));
    assert.equal(r.status, 200, role);
    assert.deepEqual({ ...r.db.prepare("SELECT deleted_at, delete_flagged_by FROM photos WHERE id = 2").get() }, { deleted_at: null, delete_flagged_by: null }, `${role} restored a deleted photo`);
    const f = await call(role, undelete(3));
    assert.equal(f.status, 200, role);
    assert.deepEqual({ ...f.db.prepare("SELECT deleted_at, delete_flagged_by FROM photos WHERE id = 3").get() }, { deleted_at: null, delete_flagged_by: null }, `${role} cleared a flag`);
  }
});

test("the trash list holds deleted and flagged photos, and only the admin may open a trashed photo's page", async () => {
  const list = await call("admin", { method: "GET", path: "/api/photos?trash=1" });
  assert.equal(list.status, 200);
  assert.equal(list.body.photos.length, 2, "photo 2 (deleted) and photo 3 (flagged)");
  assert.deepEqual((await call("admin", { method: "GET", path: "/api/photos/count?trash=1" })).body.n, 2);
  // the ordinary list leaves out the deleted photo only: a flagged photo (deleted_at still empty) stays in the library until the admin reviews it
  assert.equal((await call("trustedUploader", { method: "GET", path: "/api/photos" })).body.photos.length, 2);
  for (const role of ROLES.filter((r) => r !== "admin")) assert.equal((await call(role, { method: "GET", path: "/api/photos/2" })).status, 404, `${role}: a deleted photo's page`);
  assert.equal((await call("admin", { method: "GET", path: "/api/photos/2" })).status, 200);
});

test("a warm-up browser gets uploader and merge powers, but never the admin's pages, and only while the setting is on", async () => {
  const merge = { method: "POST", path: "/api/admin/people/merge", body: { from: 2, into: 1 } };
  assert.equal((await call("warmup", merge)).status, 200);
  // the same browser with warm-up off (a "trusted" member): refused
  assert.equal((await call("trusted", merge)).status, 403);
  // and an untrusted browser during warm-up gets nothing extra (the setting only lifts *trusted* ones)
  const { env, cookie } = await site("warmup");
  env.DB.raw.prepare("UPDATE devices SET status = 'untrusted' WHERE id = 'warmup'").run();
  const res = await worker.fetch(new Request("https://x/api/admin/people/merge", { method: "POST", headers: { cookie: `ph=${cookie}`, "x-requested-with": "photos", "content-type": "application/json" }, body: JSON.stringify({ from: 2, into: 1 }) }), env, { waitUntil() {} });
  assert.equal(res.status, 403);
});

test("blocked and waiting browsers get nothing", async () => {
  const { env, cookie } = await site("trustedUploader");
  for (const status of ["blocked", "requested", "denied"]) {
    env.DB.raw.prepare("UPDATE devices SET status = ? WHERE id = 'trustedUploader'").run(status);
    const res = await worker.fetch(new Request("https://x/api/dupes", { headers: { cookie: `ph=${cookie}` } }), env, { waitUntil() {} });
    assert.equal(res.status, status === "blocked" ? 403 : 401, status);
  }
});
