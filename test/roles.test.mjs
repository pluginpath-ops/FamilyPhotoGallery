// Who can do what: the role matrix. Pins TODAY's permissions for every route that looks at roles, so the later PRs of
// docs/plans/contributor-vs-admin.md (issue #4) show only the changes they mean to make.
//
// Every call goes through the Worker's real router (src/index.js) with a signed cookie, on the Worker's real SQL on
// node:sqlite (test/d1.mjs), so the route table's own "view-only visitors may only use VIEW routes" check is covered too.
// Each call gets a fresh site, so state-changing routes (purge, merge, import) never affect each other.
//
// Cases that a later PR is expected to change carry a `// CHANGES in PR n:` comment and `changes: n`. When that PR
// lands it edits exactly those rows. (PR 4's rows, trash and restore, and PR 5's, merge, are now on their new behaviour.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { sign, forgetSetting, forgetPasswordSeen } from "../src/auth.js";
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
const trustedUploaders = ["trustedUploader", "admin", "warmup"]; // uploaders whose edits count at once (requireTrustedUploader)
const adminOnly = ["admin"];

// The 403's wording tells which check said no (a viewer is always stopped by the router or requireMember first).
const WHY = {
  admin: /Admin only/,
  uploader: /isn't allowed to upload/,
  member: /View only/,
  trusted: /Only trusted/, // the 403 from requireTrustedUploader
  tree: /Trusted browsers only/, // requireTrusted: the family tree, the map and every relation (src/auth.js)

  maker: /Only the person who made it/,
  else: /someone else's request/,
  rotate: /Only uploaders/,
};

const H = (c) => c.repeat(64);
const DISPLAY = `d/${"a".repeat(20)}.jpg`, MID = `m/${"b".repeat(20)}.jpg`;

/** A fresh site with one browser of each kind, and the photos and rows the routes below need. */
async function site(role) {
  for (const k of ["warmup", "upload_mode", "view_mode", "request_access", "alerts_enabled"]) forgetSetting(k); // settings are cached per process
  forgetPasswordSeen(); // and so is when the family password changed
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
  db.prepare("INSERT INTO albums (name) VALUES ('Trip')").run();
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
//   whyBy: { role: why } where one role's refusal is worded differently (requireTrustedUploader checks upload rights, then trust).
//   changes: the PR of docs/plans/contributor-vs-admin.md section 8 that is expected to edit this row.
const UNTRUSTED_UPLOADER = { untrustedUploader: "trusted" };
const R = (name, method, path, body, who, why, extra = {}) => ({ name, method, path, body, who, why, ok: 200, ...extra });
const ROUTES = [
  // --- 1. devices and sync groups (admin) ---
  R("devices: list", "GET", "/api/admin/devices", undefined, adminOnly, "admin"),
  R("devices: allow uploads on another browser", "POST", "/api/admin/devices/aa01", { action: "allow_upload" }, adminOnly, "admin"),
  R("devices: preview the idle browsers", "GET", "/api/admin/devices/idle", undefined, adminOnly, "admin"),
  R("devices: remove the idle browsers", "POST", "/api/admin/devices/remove-idle", { hours: 24 }, adminOnly, "admin"),
  R("devices: preview the duplicate script browsers", "GET", "/api/admin/devices/script-duplicates", undefined, adminOnly, "admin"),
  R("devices: remove the duplicate script browsers", "POST", "/api/admin/devices/remove-script-duplicates", {}, adminOnly, "admin"),
  R("devices: snooze a browser (Not now)", "POST", "/api/admin/devices/aa01", { action: "snooze" }, adminOnly, "admin"),
  R("devices: adjust points controls", "POST", "/api/admin/devices/aa01/points", { exclude_uploads: true }, adminOnly, "admin"),
  R("devices: put browsers together", "POST", "/api/admin/sync/group", { device_ids: ["aa01", "maker"], name: "Sam" }, adminOnly, "admin"),
  R("devices: take one out of its group", "POST", "/api/admin/sync/separate", { device_id: "aa01" }, adminOnly, "admin"),

  // --- 2. access requests (admin) ---
  R("access: list", "GET", "/api/admin/access", undefined, adminOnly, "admin"),
  R("access: count (badge)", "GET", "/api/admin/access/count", undefined, adminOnly, "admin"),
  R("access: approve or deny", "POST", "/api/admin/access/bb02", { action: "deny" }, adminOnly, "admin"),

  // --- 3. copy requests page: uploaders (anyone signed in may ask, see the controls below) ---
  R("requests: the Requests page list", "GET", "/api/requests", undefined, uploaders, "uploader"),
  R("requests: ignore / reopen / done", "POST", "/api/photos/1/requests/state", { action: "ignore" }, trustedUploaders, "uploader", { whyBy: UNTRUSTED_UPLOADER }), // closing a request tells the asker: trusted only

  // Taking back SOMEONE ELSE's request is for trusted uploaders and the admin (your own is always yours).
  R("requests: take back someone else's", "POST", "/api/requests/1/withdraw", undefined, trustedUploaders, "else", { whyBy: { viewer: "member" } }),

  // --- 4. edit log (admin) ---
  R("edits: list everyone's edits", "GET", "/api/admin/edits", undefined, adminOnly, "admin"),
  R("edits: revert one", "POST", "/api/admin/edits/1/revert", undefined, adminOnly, "admin"),

  // --- 5. duplicates (uploaders) ---
  R("dupes: list pairs", "GET", "/api/dupes", undefined, uploaders, "uploader"),
  R("dupes: photos still to fingerprint", "GET", "/api/dupes/todo", undefined, uploaders, "uploader"),
  R("dupes: fingerprints", "GET", "/api/dupes/fingerprints", undefined, uploaders, "uploader"),
  R("dupes: save a photo's fingerprint and matches", "POST", "/api/photos/1/dupes", { phash: "0".repeat(32), matches: [], source: "scan" }, uploaders, "uploader"),
  R("dupes: keep both", "POST", "/api/dupes/keep", { a: 1, b: 3 }, uploaders, "uploader"),

  // --- 6. trash: list and restore (PR 4) ---
  // A trusted uploader (and a warm-up browser) lists and restores *deleted* photos; flagged photos and clearing a flag stay
  // the admin's. requireTrustedUploader checks upload rights first ("uploader"), then trust ("trusted").
  // (A view-only visitor may read the photo list, so it reaches that check itself: "uploader", not "View only".)
  R("trash: list (?trash=1)", "GET", "/api/photos?trash=1", undefined, trustedUploaders, "uploader", { viewerWhy: "uploader", whyBy: UNTRUSTED_UPLOADER }),
  R("trash: count (?trash=1)", "GET", "/api/photos/count?trash=1", undefined, trustedUploaders, "uploader", { viewerWhy: "uploader", whyBy: UNTRUSTED_UPLOADER }),
  R("trash: restore a deleted photo", "POST", "/api/photos/2/restore", undefined, trustedUploaders, "uploader", { whyBy: UNTRUSTED_UPLOADER }),
  R("trash: clear a deletion flag", "POST", "/api/photos/3/restore", undefined, adminOnly, "uploader", { whyBy: { ...UNTRUSTED_UPLOADER, trustedUploader: "admin", warmup: "admin" } }),

  // --- 7. delete forever (admin, and stays so) ---
  R("trash: delete forever", "POST", "/api/admin/photos/2/purge", { confirm: true }, adminOnly, "admin"),

  // --- 8, 9. phone-size copies: making them is for uploaders, choosing the setting is the admin's ---
  // Making copies swaps files every browser shows, and saveMid takes any key already in storage: trusted uploaders and the admin only.
  R("mid: photos still needing a copy", "GET", "/api/mid/todo", undefined, trustedUploaders, "uploader", { whyBy: UNTRUSTED_UPLOADER }),
  R("mid: save a copy", "POST", "/api/photos/1/mid", { display_key: DISPLAY, mid_key: MID, mid_edge: 1024, mid_quality: 0.75 }, trustedUploaders, "uploader", { whyBy: UNTRUSTED_UPLOADER }),
  R("mid: sample photos for trying settings", "GET", "/api/mid/sample", undefined, adminOnly, "admin"),
  R("settings: change mid_edge", "POST", "/api/admin/settings", { mid_edge: "1280" }, adminOnly, "admin"),
  R("settings: change mid_quality", "POST", "/api/admin/settings", { mid_quality: "0.8" }, adminOnly, "admin"),

  // --- 10. re-check faces (uploaders) ---
  R("faces: list photos to re-check", "GET", "/api/faces/recheck", undefined, uploaders, "uploader"),
  R("faces: photos' face boxes (look again)", "GET", "/api/faces/photos?ids=1", undefined, uploaders, "uploader"),
  R("faces: photos still to scan", "GET", "/api/faces/todo", undefined, uploaders, "uploader"),
  R("faces: save a photo's faces", "POST", "/api/photos/1/faces", { source: "test", faces: [] }, uploaders, "uploader"),
  // The first scan of a new photo stays open to uploaders; looking AGAIN and re-cutting crops replace faces already stored: trusted only.
  R("faces: look again (replaces stored faces)", "POST", "/api/photos/1/faces", { source: "test", again: true, faces: [] }, trustedUploaders, "uploader", { whyBy: UNTRUSTED_UPLOADER }),
  R("faces: re-cut crops", "POST", "/api/faces/recrop", { photo: 1, orientation: 1, crops: [] }, trustedUploaders, "uploader", { whyBy: UNTRUSTED_UPLOADER, ok: 400 }),
  // Regroup is NOT an uploader route: any *trusted* browser (an uploader that is untrusted is refused, a plain trusted member is not).
  R("faces: regroup (save groups)", "POST", "/api/faces/regroup", { n: 1, done: true, groups: [] }, trusted, "trusted"),

  // --- a better copy replaces the picture itself: trusted only ---
  R("photos: replace the picture (better copy)", "POST", "/api/photos/1/replace", {}, trustedUploaders, "uploader", { whyBy: UNTRUSTED_UPLOADER, ok: 400 }),

  // --- 11. export ---
  // Opened to uploaders in PR 2 (file names included, output unchanged).
  R("export: everything (GET)", "GET", "/api/export", undefined, uploaders, "uploader"),
  // A selection export is open to everyone, view-only visitors too (it is a VIEW route and has no role check).
  R("export: a selection (POST)", "POST", "/api/export", { ids: [1] }, everyone, null),
  // What a selection already says, asked before editing many at once: for those who can edit.
  R("edit: what a selection says", "POST", "/api/edit/current", { ids: [1], fields: ["caption"] }, members, "viewer"),

  // --- 12. search index (admin) ---
  R("reindex: rebuild the search index", "POST", "/api/admin/reindex", { after: 0 }, adminOnly, "admin"),

  // --- 13. family tree import (admin) ---
  R("family import: refs", "GET", "/api/admin/family/refs", undefined, adminOnly, "admin"),
  R("family import: past imports", "GET", "/api/admin/family/imports", undefined, adminOnly, "admin"),
  R("family import: people", "POST", "/api/admin/family/import/people", { batch: "ged-abc123", tag: "t", people: [{ ref: "1", name: "Cy" }] }, adminOnly, "admin"),
  R("family import: links", "POST", "/api/admin/family/import/links", { batch: "ged-abc123", links: [] }, adminOnly, "admin"),
  R("family import: undo", "POST", "/api/admin/family/import/undo", { batch: "ged-abc123" }, adminOnly, "admin"),

  // --- 13b. the family tree, the map and everything that shows who is related to whom: trusted browsers and the admin only
  // (requireTrusted). A view-only visitor and an untrusted member or uploader are refused; see test/tree-trusted.test.mjs for the data.
  R("family: the tree and map data", "GET", "/api/family", undefined, trusted, "tree", { viewerWhy: "tree" }),
  R("family: photos together (suggestions)", "GET", "/api/family/together", undefined, trusted, "tree"),
  R("family: save links", "POST", "/api/family/links", { links: [] }, trusted, "tree"),
  R("family: save a group of friends", "POST", "/api/family/circle", {}, trusted, "tree", { ok: 400 }),
  R("family: answer a suggestion Not related", "POST", "/api/family/dismiss", { a: 1, b: 2 }, trusted, "tree"),
  R("family: photo filter descendants_of", "GET", "/api/photos?descendants_of=1", undefined, trusted, "tree", { viewerWhy: "tree" }),
  R("family: photo filter tree_of (count)", "GET", "/api/photos/count?tree_of=1&partners=1", undefined, trusted, "tree", { viewerWhy: "tree" }),
  R("family: save a group from a branch of the family", "POST", "/api/groups", { name: "Branch", members: [1], rule: { branches: [{ k: "descendants", of: 1 }] } }, trusted, "tree"),
  R("people: one person's dates (no relations)", "GET", "/api/people/1/life", undefined, members, "member"),
  R("people: edit a person, names included (issue #112): every signed-in browser, an untrusted one only adds", "POST", "/api/people/1", { birth_name: "Ann B. Smith" }, members, "member"),
  R("people: edit birth date (trusted only)", "POST", "/api/people/1", { born: "1960" }, trusted, "tree"),
  R("people: edit death date (trusted only)", "POST", "/api/people/1", { died: "2001" }, trusted, "tree"),
  R("people: everyone's full names at birth and other names (issue #112)", "GET", "/api/people/names", undefined, trusted, "tree"),
  R("faces: face descriptors for learning (trusted only)", "GET", "/api/faces/learn", undefined, trusted, "tree"),
  R("faces: split a person's faces (trusted only)", "POST", "/api/faces/split", { faces: [] }, trusted, "tree", { ok: 400 }),
  R("albums: delete an album (an untrusted browser only asks: test/album-edits.test.mjs)", "POST", "/api/albums/1/delete", undefined, members, "member"),
  R("groups: delete a group (trusted only)", "POST", "/api/groups/1/delete", undefined, trusted, "tree"),

  // --- 15. people: merge (the admin or a trusted uploader; warm-up makes every trusted browser one) and delete (trusted) ---
  // PR 5 (issue #90): merge is requireTrustedUploader. The old /api/admin address stays as an alias for pages still on the old code.
  R("people: merge", "POST", "/api/people/merge", { from: 2, into: 1 }, trustedUploaders, "uploader", { whyBy: UNTRUSTED_UPLOADER }),
  R("people: merge (old address)", "POST", "/api/admin/people/merge", { from: 2, into: 1 }, trustedUploaders, "uploader", { whyBy: UNTRUSTED_UPLOADER }),
  R("people: delete a person", "POST", "/api/people/2/delete", undefined, trusted, "trusted"),

  // --- 4 (own edits): Manage → My edits lists this browser's own edits; trusted browsers and the admin only ---
  R("my edits: list", "GET", "/api/edits/mine", undefined, trusted, "tree"),

  // --- 16, 17, 18, 22. settings (admin): the permission system itself ---
  R("settings: read", "GET", "/api/admin/settings", undefined, adminOnly, "admin"),
  R("settings: warm-up on", "POST", "/api/admin/settings", { warmup: "on" }, adminOnly, "admin"),
  R("settings: who can upload", "POST", "/api/admin/settings", { upload_mode: "everyone" }, adminOnly, "admin"),
  R("settings: new browsers (trust mode)", "POST", "/api/admin/settings", { trust_mode: "manual" }, adminOnly, "admin"),
  R("change the family password", "POST", "/api/admin/family-password", { password: "Blue Kayak 1984" }, adminOnly, "admin"),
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

  // --- what this person has seen, for the dots (src/seen.js): anyone signed in, never a view-only visitor ---
  R("seen: read", "GET", "/api/seen", undefined, members, "member"),
  R("seen: mark", "POST", "/api/seen", { photo_id: 1 }, members, "member"),

  // --- your face on your own circle: a question nobody else can answer for you ---
  R("circle: show my face", "POST", "/api/me/face", { on: true }, members, "member", { ok: 409 }), // nobody here is linked to a person

  // --- gamification: the board is for anyone signed in; "Looks right" for trusted browsers (an untrusted one's edits wait for review) ---
  R("leaderboard", "GET", "/api/leaderboard?range=week", undefined, members, "member"),
  R("Looks right on someone else's detail", "POST", "/api/photos/1/vouch", { field: "caption" }, trusted, "tree"),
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
        const why = WHY[role === "viewer" ? route.viewerWhy || "member" : route.whyBy?.[role] || route.why];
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

// The un-delete gap (found by the first version of this file, closed in PR 4): the generic edit routes take the "deleted"
// field in both directions, and an un-delete is never provisional (src/edits.js `columns`), so any signed-in browser could
// bring a trashed photo back or clear a flag the admin had not reviewed. Now applyPhotoEdits holds every un-delete to the
// restore route's rule: a trusted uploader (or admin) for a deleted photo, the admin for a flagged one.
test("un-deleting through the ordinary edit routes follows the restore rule, for all seven kinds of browser", async () => {
  const one = (id) => ({ method: "POST", path: `/api/photos/${id}/edit`, body: { deleted: { value: false } } });
  const many = (ids) => ({ method: "POST", path: "/api/edit", body: { ids, changes: { deleted: { value: false } } } });
  const cleared = (r, id) => { const x = r.db.prepare("SELECT deleted_at, delete_flagged_by FROM photos WHERE id = ?").get(id); return !x.deleted_at && !x.delete_flagged_by; };
  for (const role of ROLES) {
    for (const [label, req] of [["edit one", one], ["edit many", (id) => many([id])]]) {
      // photo 2 is deleted: trusted uploaders and the admin may bring it back
      const d = await call(role, req(2));
      if (trustedUploaders.includes(role)) { assert.equal(d.status, 200, `${role} ${label} deleted`); assert.ok(cleared(d, 2), `${role} ${label}: restored`); }
      else {
        assert.equal(d.status, 403, `${roleName(role)} ${label} deleted: ${JSON.stringify(d.body)}`);
        assert.match(d.body.error, role === "viewer" ? WHY.member : role === "untrustedUploader" ? WHY.trusted : WHY.uploader, `${role} ${label}`);
        assert.ok(!cleared(d, 2), `${role} ${label}: still deleted`);
      }
      // photo 3 is flagged (an untrusted browser's delete request): only the admin clears it
      const f = await call(role, req(3));
      if (role === "admin") { assert.equal(f.status, 200); assert.ok(cleared(f, 3)); }
      else {
        assert.equal(f.status, 403, `${roleName(role)} ${label} flagged: ${JSON.stringify(f.body)}`);
        assert.ok(!cleared(f, 3), `${role} ${label}: flag stays`);
        if (trustedUploaders.includes(role)) assert.match(f.body.error, WHY.admin, role);
      }
    }
  }
});

test("a batch that includes a flagged photo is refused whole for a trusted uploader, and nothing in it changes", async () => {
  const r = await call("trustedUploader", { method: "POST", path: "/api/edit", body: { ids: [2, 3], changes: { deleted: { value: false } } } });
  assert.equal(r.status, 403);
  assert.match(r.body.error, WHY.admin);
  assert.ok(r.db.prepare("SELECT deleted_at FROM photos WHERE id = 2").get().deleted_at, "the deleted photo in the batch is still deleted");
  assert.equal(r.db.prepare("SELECT COUNT(*) AS n FROM edits WHERE field = 'deleted'").get().n, 0, "no edit was logged");
  // the admin may do both at once
  const a = await call("admin", { method: "POST", path: "/api/edit", body: { ids: [2, 3], changes: { deleted: { value: false } } } });
  assert.equal(a.status, 200);
  assert.equal(a.db.prepare("SELECT COUNT(*) AS n FROM photos WHERE deleted_at IS NOT NULL OR delete_flagged_by IS NOT NULL").get().n, 0);
});

test("un-deleting a photo that is not deleted still needs a trusted uploader, and changes nothing", async () => {
  for (const role of ["untrusted", "trusted", "untrustedUploader"]) assert.equal((await call(role, { method: "POST", path: "/api/photos/1/edit", body: { deleted: { value: false } } })).status, 403, role);
  const r = await call("trustedUploader", { method: "POST", path: "/api/photos/1/edit", body: { deleted: { value: false } } });
  assert.equal(r.status, 200);
  assert.equal(r.db.prepare("SELECT COUNT(*) AS n FROM edits WHERE field = 'deleted'").get().n, 0);
});

test("restoring is a logged edit by the browser that did it, and bumps rev so other browsers refresh", async () => {
  for (const [role, id] of [["trustedUploader", 2], ["warmup", 2], ["admin", 2], ["admin", 3]]) {
    const { env, db, cookie } = await site(role);
    const rev = () => Number(db.prepare("SELECT value FROM settings WHERE key = 'rev'").get().value);
    const before = rev();
    const res = await worker.fetch(new Request(`https://x/api/photos/${id}/restore`, { method: "POST", headers: { cookie: `ph=${cookie}`, "x-requested-with": "photos" } }), env, { waitUntil() {} });
    assert.equal(res.status, 200, `${role} #${id}`);
    const e = db.prepare("SELECT * FROM edits WHERE entity = 'photo' AND entity_id = ? AND field = 'deleted'").get(id);
    assert.ok(e, `${role} #${id}: an edit was logged`);
    assert.equal(e.new_value, "false");
    assert.equal(e.old_value, "true");
    assert.equal(e.status, "accepted");
    assert.equal(e.device_id, role === "admin" ? "adm2" : role);
    assert.ok(rev() > before, `${role} #${id}: rev went up`);
    assert.equal(db.prepare("SELECT rev FROM photos WHERE id = ?").get(id).rev, rev(), "the photo carries the new rev, so /api/changes reports it");
    // it shows in the admin's Edit log
    const log = await worker.fetch(new Request("https://x/api/admin/edits", { headers: { cookie: `ph=${await sign(env, { d: "adm", t: 1 })}`, "x-requested-with": "photos" } }), env, { waitUntil() {} });
    assert.ok((await log.json()).some((x) => x.field === "deleted" && x.entity_id === id), `${role} #${id}: in the Edit log`);
  }
});

test("the old restore path is gone (no alias)", async () => {
  const r = await call("admin", { method: "POST", path: "/api/admin/photos/2/restore" });
  assert.equal(r.status, 404);
  assert.ok(r.db.prepare("SELECT deleted_at FROM photos WHERE id = 2").get().deleted_at, "nothing was restored");
});

test("the Undo pill still takes back a browser's own delete, flagged or trashed", async () => {
  for (const [role, kind] of [["untrusted", "flagged"], ["untrustedUploader", "flagged"], ["trusted", "trashed"], ["trustedUploader", "trashed"], ["admin", "trashed"]]) {
    const { env, db, cookie } = await site(role);
    const send = (path, body) => worker.fetch(new Request(`https://x${path}`, { method: "POST", headers: { cookie: `ph=${cookie}`, "x-requested-with": "photos", "content-type": "application/json" }, body: JSON.stringify(body) }), env, { waitUntil() {} });
    const del = await send("/api/photos/1/edit", { deleted: { value: true } });
    assert.equal(del.status, 200, role);
    const mine = (await del.json()).mine;
    assert.ok(mine?.deleted, `${role}: the save pill got the edit id`);
    const state = () => db.prepare("SELECT deleted_at, delete_flagged_by FROM photos WHERE id = 1").get();
    assert.ok(kind === "trashed" ? state().deleted_at : state().delete_flagged_by, `${role}: ${kind}`);
    const undo = await send("/api/edits/undo", { ids: [mine.deleted] });
    assert.equal(undo.status, 200, `${role}: undo ${JSON.stringify(await undo.clone().json())}`);
    assert.deepEqual({ ...state() }, { deleted_at: null, delete_flagged_by: null }, `${role}: back`);
  }
});

test("the trash list: the admin sees deleted and flagged photos, a trusted uploader only the deleted ones", async () => {
  const ids = (r) => r.body.photos.map((x) => x[0]).sort();
  const list = await call("admin", { method: "GET", path: "/api/photos?trash=1" });
  assert.equal(list.status, 200);
  assert.deepEqual(ids(list), [2, 3], "photo 2 (deleted) and photo 3 (flagged)");
  assert.equal((await call("admin", { method: "GET", path: "/api/photos/count?trash=1" })).body.n, 2);
  for (const role of ["trustedUploader", "warmup"]) {
    const l = await call(role, { method: "GET", path: "/api/photos?trash=1" });
    assert.equal(l.status, 200, role);
    assert.deepEqual(ids(l), [2], `${role}: deleted only, never the flagged photo`);
    assert.equal((await call(role, { method: "GET", path: "/api/photos/count?trash=1" })).body.n, 1, `${role}: count`);
  }
  // the ordinary list leaves out the deleted photo only: a flagged photo (deleted_at still empty) stays in the library until the admin reviews it
  assert.equal((await call("trustedUploader", { method: "GET", path: "/api/photos" })).body.photos.length, 2);
  // a deleted photo's own page opens for the admin and trusted uploaders (so Trash thumbnails open), for nobody else
  for (const role of ROLES) assert.equal((await call(role, { method: "GET", path: "/api/photos/2" })).status, trustedUploaders.includes(role) ? 200 : 404, `${role}: a deleted photo's page`);
  assert.equal((await call("admin", { method: "GET", path: "/api/photos/2" })).status, 200);
});

test("a warm-up browser gets uploader and merge powers, but never the admin's pages, and only while the setting is on", async () => {
  const merge = { method: "POST", path: "/api/people/merge", body: { from: 2, into: 1 } };
  assert.equal((await call("warmup", merge)).status, 200);
  // the same browser with warm-up off (a "trusted" member): refused
  assert.equal((await call("trusted", merge)).status, 403);
  // and an untrusted browser during warm-up gets nothing extra (the setting only lifts *trusted* ones)
  const { env, cookie } = await site("warmup");
  env.DB.raw.prepare("UPDATE devices SET status = 'untrusted' WHERE id = 'warmup'").run();
  const res = await worker.fetch(new Request("https://x/api/people/merge", { method: "POST", headers: { cookie: `ph=${cookie}`, "x-requested-with": "photos", "content-type": "application/json" }, body: JSON.stringify({ from: 2, into: 1 }) }), env, { waitUntil() {} });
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

test("an untrusted uploader cannot swap a phone-size copy, and the photo is left as it was", async () => {
  const body = { display_key: DISPLAY, mid_key: MID, mid_edge: 1024, mid_quality: 0.75 };
  for (const role of ["untrustedUploader", "trusted", "untrusted", "viewer"]) {
    const r = await call(role, { method: "POST", path: "/api/photos/1/mid", body });
    assert.equal(r.status, 403, role);
    assert.equal(r.db.prepare("SELECT mid_key FROM photos WHERE id = 1").get().mid_key === MID, false, `${role}: mid_key untouched`);
  }
  const ok = await call("trustedUploader", { method: "POST", path: "/api/photos/1/mid", body });
  assert.equal(ok.status, 200);
});
