// Regression tests for the security & privacy hardening pass:
// media revocation (H1), trash & delta redaction (H2), untrusted edit-history & birth/death-date locks (H3),
// trusted-only bio-optin / "this is me" / distinct admin security alerts / proactive admin person linking (H4),
// sync-group/device-keyed personal state (H5), draft story & trashed file isolation (M1–M2),
// ruled-follow locks (M4), secondary blob EXIF stripping & HTTP security headers/CSP (M6–M7),
// and export/elevate/cookie/Origin/CSV-formula protections (L1–L6).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { testDb } from "./d1.mjs";
import worker from "../src/index.js";
import { sign, forgetSetting, forgetDevice, forgetLinks } from "../src/auth.js";
import { quickMessage } from "../src/messages.js";
import { csvCell } from "../public/js/lib/names.js";

const H = (c) => c.repeat(64);
const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");
const TINY_JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x04, 0x00, 0x00, 0xff, 0xda, 0x00, 0x02, 0xff, 0xd9]);
const EXIF_JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x06, 0x45, 0x78, 0x69, 0x66, 0xff, 0xd9]);
const TINY_PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);

function mockBucket(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async head(k) { return store.has(k) ? { size: store.get(k).byteLength } : null; },
    async put(k, v) { store.set(k, v instanceof Uint8Array ? v : new Uint8Array(await new Response(v).arrayBuffer())); },
    async get(k) {
      if (!store.has(k)) return null;
      const bytes = store.get(k);
      return { body: bytes, size: bytes.byteLength, httpMetadata: { contentType: "image/jpeg" }, async arrayBuffer() { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); } };
    },
    async delete(k) { store.delete(k); },
  };
}

async function makeSite() {
  for (const k of ["warmup", "upload_mode", "view_mode", "request_access", "alerts_enabled"]) forgetSetting(k);
  forgetLinks();
  const db = testDb(), raw = db.raw;
  const bucket = mockBucket({
    "t/aaaaaaaaaaaaaaaaaaaa.jpg": TINY_JPG,
    "d/aaaaaaaaaaaaaaaaaaaa.jpg": TINY_JPG,
    [`o/${H("1")}.jpg`]: TINY_JPG,
    [`o/${H("2")}.png`]: TINY_JPG,
  });
  const env = {
    DB: db, BUCKET: bucket,
    FAMILY_PASSWORD: "fam", ADMIN_PASSWORD: "adm", SESSION_SECRET: "s".repeat(32),
    ALERTS_KEY: Buffer.from("k".repeat(32)).toString("base64"),
    SITE_TITLE: "Family",
    ASSETS: { fetch: async (req) => {
      const p = new URL(req.url).pathname;
      if (p === "/" || p === "/index.html") return new Response('<!doctype html><html><head><script>document.documentElement.dataset.t="1";</script></head><body></body></html>', { headers: { "content-type": "text/html; charset=utf-8" } });
      return new Response("ok");
    } },
  };
  const addDev = (id, name, status, can_upload, is_admin) => {
    forgetDevice(id);
    raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)").run(id, name, status, can_upload, is_admin);
  };
  addDev("aaaa01", "Admin", "trusted", 1, 1);
  addDev("bbbb02", "Alice", "trusted", 1, 0);
  addDev("cccc03", "Bob", "untrusted", 1, 0);
  addDev("dddd04", "Cara", "untrusted", 0, 0);
  addDev("eeee05", "Alice2", "trusted", 0, 0);
  addDev("ffff09", "Waiting", "requested", 0, 0);
  raw.prepare("INSERT INTO people (id, name, born_text, born_from) VALUES (1, 'Alice Smith', '1980-05-06', '1980-05-06'), (2, 'Bob Jones', '1985-01-02', '1985-01-02')").run();
  raw.prepare("INSERT INTO photos (id, sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_by, caption, provisional_json, rev) VALUES (1, ?, ?, 'd/aaaaaaaaaaaaaaaaaaaa.jpg', 't/aaaaaaaaaaaaaaaaaaaa.jpg', 10, 10, 1, 1, 9, 'aaaa01', 'Pic 1', '{\"caption\":true}', 1)").run(H("1"), `o/${H("1")}.jpg`);
  raw.prepare("INSERT INTO photos (id, sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes, uploaded_by, deleted_at, rev) VALUES (2, ?, ?, 'd/aaaaaaaaaaaaaaaaaaaa.jpg', 't/aaaaaaaaaaaaaaaaaaaa.jpg', 10, 10, 1, 1, 9, 'aaaa01', '2026-12-01 00:00:00', 1)").run(H("2"), `o/${H("2")}.png`);
  raw.prepare("INSERT INTO share_links (id, token, device_id, author_name, label) VALUES (1, 'sharetok', 'bbbb02', 'Alice', 'Aunt')").run();
  raw.prepare("INSERT INTO settings (key, value) VALUES ('alerts_enabled', 'on') ON CONFLICT(key) DO UPDATE SET value = 'on'").run();

  const cookies = {
    admin: await sign(env, { d: "aaaa01", t: 1 }),
    trusted: await sign(env, { d: "bbbb02", t: 1 }),
    untrustedUp: await sign(env, { d: "cccc03", t: 1 }),
    untrusted: await sign(env, { d: "dddd04", t: 1 }),
    trusted2: await sign(env, { d: "eeee05", t: 1 }),
    waiting: await sign(env, { d: "ffff09", t: 1 }),
    viewer: await sign(env, { v: 1, l: 1, t: 1 }),
  };
  const ctx = { waitUntil(p) { Promise.resolve(p).catch(() => {}); }, passThroughOnException() {} };
  const req = async (who, method, path, body, extraHeaders = {}) => {
    const headers = { ...extraHeaders };
    if (who) headers.cookie = `ph=${cookies[who]}`;
    if (method !== "GET" && method !== "HEAD" && !("x-requested-with" in headers)) headers["x-requested-with"] = "photos";
    let rawBody = body;
    if (body instanceof Uint8Array && !("content-length" in headers)) headers["content-length"] = String(body.byteLength);
    if (body !== undefined && !(body instanceof Uint8Array) && !(body instanceof FormData) && typeof body !== "string") {
      headers["content-type"] = "application/json";
      rawBody = JSON.stringify(body);
    }
    return worker.fetch(new Request(`https://photos.example.com${path}`, { method, headers, body: rawBody }), env, ctx);
  };
  return { env, raw, bucket, cookies, req };
}

test("H1: blocked, waiting, or deleted device and blocked-creator share links immediately lose /img/* access", async () => {
  const { req, raw } = await makeSite();
  assert.equal((await req("trusted", "GET", "/img/t/aaaaaaaaaaaaaaaaaaaa.jpg")).status, 200);
  assert.equal((await req("viewer", "GET", "/img/t/aaaaaaaaaaaaaaaaaaaa.jpg")).status, 200);
  assert.equal((await req("waiting", "GET", "/img/t/aaaaaaaaaaaaaaaaaaaa.jpg")).status, 401);

  // Admin blocks Alice (bbbb02), who also created share link #1.
  const blockRes = await req("admin", "POST", "/api/admin/devices/bbbb02", { action: "block" });
  assert.equal(blockRes.status, 200);
  assert.equal((await req("trusted", "GET", "/img/t/aaaaaaaaaaaaaaaaaaaa.jpg")).status, 401);
  assert.equal((await req("viewer", "GET", "/img/t/aaaaaaaaaaaaaaaaaaaa.jpg")).status, 401);

  // A deleted device row also loses /img/* access once cache is invalidated.
  assert.equal((await req("untrusted", "GET", "/img/t/aaaaaaaaaaaaaaaaaaaa.jpg")).status, 200);
  raw.prepare("DELETE FROM devices WHERE id = 'dddd04'").run();
  forgetDevice("dddd04");
  assert.equal((await req("untrusted", "GET", "/img/t/aaaaaaaaaaaaaaaaaaaa.jpg")).status, 401);
});

test("H2: trashed photos are refused on download & take-over, and redacted in /api/changes", async () => {
  const { req } = await makeSite();
  assert.equal((await req("viewer", "GET", "/api/photos/2/download?raw=1")).status, 404);
  assert.equal((await req("untrusted", "GET", "/api/photos/2/download?raw=1")).status, 404);
  assert.equal((await req("untrustedUp", "GET", "/api/photos/2/download?raw=1")).status, 404);
  const dlTru = await req("trusted", "GET", "/api/photos/2/download?raw=1");
  assert.equal(dlTru.status, 200);
  assert.equal(dlTru.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await req("admin", "GET", "/api/photos/2/download?raw=1")).status, 200);

  // /api/changes tombstones deleted photo #2 and masks provisional/flagged flags for viewers.
  const vChanges = await (await req("viewer", "GET", "/api/changes?since=0")).json();
  const vPic1 = vChanges.photos.find((r) => r[0] === 1);
  const vPic2 = vChanges.photos.find((r) => r[0] === 2);
  assert.equal(vPic1[7] & 12, 0, "viewer does not see provisional/flagged bits");
  assert.deepEqual(vPic2, [2, null, 0, 0, null, null, null, 4, null, null, 0, null, null], "trashed photo tombstoned");

  // take-over refuses a trashed `from` photo for untrusted uploaders.
  const takeRes = await req("untrustedUp", "POST", "/api/photos/1/take-over", { from: 2 });
  assert.equal(takeRes.status, 404);
});

test("H3 & policy #1: untrusted browsers get no edit history and cannot write birth/death dates", async () => {
  const { req, raw } = await makeSite();
  raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('photo', 1, 'caption', 'null', '\"Hi\"', 'aaaa01', 'Admin', 'accepted')").run();
  assert.equal((await req("admin", "POST", "/api/people/1/bio", { body: "A short bio" })).status, 200);
  const sRes = await (await req("admin", "POST", "/api/stories", { title: "Published", body: "Hello", draft: false })).json();

  // /api/edits/mine blocked for untrusted
  assert.equal((await req("untrusted", "GET", "/api/edits/mine")).status, 403);
  assert.equal((await req("untrustedUp", "GET", "/api/edits/mine")).status, 403);
  assert.equal((await req("trusted", "GET", "/api/edits/mine")).status, 200);

  // Photo, story, and bio history hidden from untrusted, visible to trusted (including lazy /history endpoint)
  const pUnt = await (await req("untrusted", "GET", "/api/photos/1")).json();
  const pTru = await (await req("trusted", "GET", "/api/photos/1")).json();
  assert.deepEqual(pUnt.history, []);
  assert.equal(pUnt.history_count, 0);
  assert.ok(pTru.history_count >= 1);
  assert.deepEqual((await (await req("untrusted", "GET", "/api/photos/1/history")).json()).history, []);
  assert.deepEqual((await (await req("viewer", "GET", "/api/photos/1/history")).json()).history, []);
  assert.ok((await (await req("trusted", "GET", "/api/photos/1/history")).json()).history.length >= 1);

  const stUnt = await (await req("untrusted", "GET", `/api/stories/${sRes.id}`)).json();
  const stTru = await (await req("trusted", "GET", `/api/stories/${sRes.id}`)).json();
  assert.deepEqual(stUnt.history, []);
  assert.equal(stUnt.edited_by ?? null, null);
  assert.ok(stTru.history.length >= 1);

  const bioUnt = await (await req("untrusted", "GET", "/api/people/1/about")).json();
  const bioTru = await (await req("trusted", "GET", "/api/people/1/about")).json();
  assert.equal(bioUnt.bio.updated, null);
  assert.equal(bioUnt.bio.updated_by, null);
  assert.equal(bioUnt.sharing.is_me, false);
  assert.equal(bioTru.bio.updated_by, "Admin");

  // Birth and death dates locked to trusted browsers
  assert.equal((await req("untrusted", "POST", "/api/people/1", { born: "1981" })).status, 403);
  assert.equal((await req("untrustedUp", "POST", "/api/people/1", { died: "2020" })).status, 403);
  assert.equal((await req("trusted", "POST", "/api/people/1", { born: "1980-05-07" })).status, 200);
});

test("H4 & policy #2: bio-optin & claim-me locked to trusted, distinct admin alerts, and proactive admin person linking", async () => {
  const { req, raw } = await makeSite();

  // Untrusted cannot claim a person or toggle bio-optin
  assert.equal((await req("untrusted", "POST", "/api/alerts/me", { person_id: 1 })).status, 403);
  assert.equal((await req("untrusted", "POST", "/api/people/1/bio-optin", { on: true })).status, 403);

  // Admin proactively links Alice (bbbb02) to person #1 via link_person, Cara (dddd04) on trust, and Frank (ffff06) on approve.
  assert.equal((await req("admin", "POST", "/api/admin/devices/dddd04", { action: "trust", person_id: 2 })).status, 200);
  raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES ('ffff06', 'Frank', 'requested', 0, 0)").run();
  assert.equal((await req("admin", "POST", "/api/admin/access/ffff06", { action: "approve", level: "member", person_id: 1 })).status, 200);
  assert.equal((await req("admin", "POST", "/api/admin/devices/bbbb02", { action: "link_person", person_id: 1 })).status, 200);
  assert.equal((await req("admin", "POST", "/api/admin/devices/aaaa01", { action: "link_person", person_id: 2 })).status, 200);

  const { devices } = await (await req("admin", "GET", "/api/admin/devices")).json();
  assert.equal(devices.find((d) => d.id === "bbbb02").me_person_id, 1);
  assert.equal(devices.find((d) => d.id === "bbbb02").me_person_name, "Alice Smith");
  assert.equal(devices.find((d) => d.id === "dddd04").me_person_id, 2);
  assert.equal(devices.find((d) => d.id === "ffff06").me_person_id, 1);

  // Trusted non-admin (Alice) changing birth date, toggling bio_optin, and claiming a person emits distinct security alerts.
  const aliceSync = raw.prepare("SELECT sync_id FROM device_sync_members WHERE device_id = 'bbbb02'").get().sync_id;
  raw.prepare("INSERT OR REPLACE INTO alert_email (sync_id, email_enc, email_hash) VALUES (?, 'enc', 'hash1')").run(aliceSync);

  assert.equal((await req("trusted", "POST", "/api/people/1", { born: "1980-05-08" })).status, 200);
  assert.equal((await req("trusted", "POST", "/api/people/1/bio-optin", { on: true })).status, 200);
  assert.equal((await req("trusted", "POST", "/api/alerts/me", { person_id: 2 })).status, 200);

  // Admin doing the same actions (for their own linked person #2) does NOT emit extra alerts
  assert.equal((await req("admin", "POST", "/api/people/2", { born: "1985-01-03" })).status, 200);
  assert.equal((await req("admin", "POST", "/api/people/2/bio-optin", { on: true })).status, 200);

  const evs = raw.prepare("SELECT kind, detail FROM alert_events ORDER BY id").all();
  assert.deepEqual(evs.map((e) => e.kind), ["birthdate", "visibility", "claimme"]);
  assert.ok(evs.every((e) => !String(e.detail || "").includes("Alice") && !String(e.detail || "").includes("1980")), "no PII in alert_events");

  // bio_optin edit is logged and revertible
  const optEdit = raw.prepare("SELECT id, status FROM edits WHERE entity = 'person' AND entity_id = 1 AND field = 'bio_optin'").get();
  assert.ok(optEdit);
  assert.equal(raw.prepare("SELECT bio_optin FROM people WHERE id = 1").get().bio_optin, 1);
  assert.equal((await req("admin", "POST", `/api/admin/edits/${optEdit.id}/revert`)).status, 200);
  assert.equal(raw.prepare("SELECT bio_optin FROM people WHERE id = 1").get().bio_optin, 0);

  // Distinct quick alert wording & routes (no PII)
  const tok = (k, t) => `${k}.${"0".repeat(32)}.${t}.${"0".repeat(64)}`;
  const links = { all: tok("all", "x"), remove: tok("remove", "x"), type: { a_urgent: tok("type", "a_urgent") } };
  for (const [kind, route, phrase] of [
    ["birthdate", "/#/admin/edits", /birth date was changed/],
    ["visibility", "/#/admin/edits", /About page's view-only visibility/],
    ["claimme", "/#/admin/devices", /linked their browser to a person/i],
  ]) {
    const m = quickMessage({ cls: "security", name: "Admin", site: { title: "Family", base: "https://photos.example.com" }, events: [{ kind, created_at: "2026-12-18 12:00:00" }], links });
    assert.match(m.text, phrase);
    assert.ok(m.text.includes(route), `${kind} links to ${route}`);
  }
});

test("H5 & policy #3: personal state is keyed by sync group / device ID, not mutable display name", async () => {
  const { req, raw } = await makeSite();
  // Alice (bbbb02) stars, asks a question, and requests a better copy on photo 1.
  assert.equal((await req("trusted", "POST", "/api/star", { ids: [1], on: true })).status, 200);
  assert.equal((await req("trusted", "POST", "/api/down", { ids: [2], on: true })).status, 200);
  const q = await (await req("trusted", "POST", "/api/photos/1/questions", { field: "people" })).json();
  const qId = q.questions[0].id;
  const rq = await (await req("trusted", "POST", "/api/photos/1/requests", { kind: "better" })).json();
  const rqId = rq.requests[0].id;

  // Cara (dddd04) renames herself to "Alice" (exact same display name!).
  assert.equal((await req("untrusted", "POST", "/api/me", { name: "Alice" })).status, 200);
  const caraStars = await (await req("untrusted", "GET", "/api/photos?starred=me")).json();
  assert.deepEqual(caraStars.photos, [], "renaming to Alice does not inherit Alice's stars");
  const caraDowns = await (await req("untrusted", "GET", "/api/photos?down=me")).json();
  assert.deepEqual(caraDowns.photos, [], "renaming to Alice does not inherit Alice's thumbs-downs");
  assert.equal((await req("untrusted", "POST", `/api/questions/${qId}/withdraw`)).status, 403, "cannot withdraw Alice's question");
  assert.equal((await req("untrusted", "POST", `/api/requests/${rqId}/withdraw`)).status, 403, "cannot withdraw Alice's request");

  // Grouping Alice (bbbb02) and Alice2 (eeee05) migrates whoKey from d:bbbb02 to g:<sync_id> so Alice2 sees them!
  const grp = await req("admin", "POST", "/api/admin/sync/group", { device_ids: ["bbbb02", "eeee05"], name: "Alice" });
  assert.equal(grp.status, 200);
  const alice2Stars = await (await req("trusted2", "GET", "/api/photos?starred=me")).json();
  assert.deepEqual(alice2Stars.photos.map((r) => r[0]), [1], "paired browser shares stars via sync group");

  // Leaving dissolves the 2-device group and migrates Alice's stars back to d:bbbb02 cleanly.
  assert.equal((await req("trusted2", "POST", "/api/sync/leave")).status, 200);
  const aliceStars = await (await req("trusted", "GET", "/api/photos?starred=me")).json();
  assert.deepEqual(aliceStars.photos.map((r) => r[0]), [1]);
  assert.equal(raw.prepare("SELECT who FROM stars WHERE photo_id = 1").get().who, "d:bbbb02");
});

test("M1 & M2: draft story files & edits stay private, non-authors cannot un-publish, and untrusted cannot restore trashed files", async () => {
  const { req, raw } = await makeSite();
  const sha = sha256Hex(TINY_PDF);
  const up = await req("trusted", "PUT", `/api/files/${sha}?ext=pdf&name=secret.pdf`, TINY_PDF, { "content-type": "application/pdf" });
  assert.equal(up.status, 200);
  const fileId = (await up.json()).id;

  // Alice creates a private draft story and attaches the file.
  const draft = await (await req("trusted", "POST", "/api/stories", { title: "Secret Draft", body: "Private", draft: true })).json();
  assert.equal((await req("trusted", "POST", "/api/file-links", { target: { kind: "story", id: draft.id }, add: [fileId] })).status, 200);

  // Neither admin nor untrusted can see files on Alice's draft story or link files into it.
  assert.deepEqual((await (await req("admin", "GET", `/api/files?target=story:${draft.id}`)).json()).files, []);
  assert.deepEqual((await (await req("untrusted", "GET", `/api/files?target=story:${draft.id}`)).json()).files, []);
  assert.equal((await req("admin", "POST", "/api/file-links", { target: { kind: "story", id: draft.id }, add: [fileId] })).status, 404);

  // Admin's Edit log hides Alice's still-draft story edits.
  const adminEdits = await (await req("admin", "GET", "/api/admin/edits")).json();
  assert.equal(adminEdits.some((e) => e.entity === "story" && e.entity_id === draft.id), false, "draft story edits hidden in admin edit log");
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM file_links WHERE target_kind = 'story' AND target_id = ? AND live = 1").get(draft.id).n, 1, "the file is attached");
  assert.ok(!JSON.stringify(adminEdits).includes("Secret Draft"), "nor is the draft named by the file attached to it");

  // Publish the story -> now non-author/untrusted cannot un-publish it!
  assert.equal((await req("trusted", "POST", `/api/stories/${draft.id}`, { draft: false })).status, 200);
  assert.ok(JSON.stringify(await (await req("admin", "GET", "/api/admin/edits")).json()).includes('"file_target_name":"Secret Draft"'), "once published, the Edit log says where the file went");
  assert.equal((await req("untrusted", "POST", `/api/stories/${draft.id}`, { draft: true })).status, 403);
  assert.equal((await req("trusted2", "POST", `/api/stories/${draft.id}`, { draft: true })).status, 403);

  // Provisional text_link added by untrusted uploader is hidden from viewers.
  assert.equal((await req("untrustedUp", "POST", `/api/stories/${draft.id}`, { body: "See [Alice](person:1)" })).status, 200);
  const vStory = await (await req("viewer", "GET", `/api/stories/${draft.id}`)).json();
  assert.equal((vStory.links || []).length, 0, "viewer does not see provisional text links");

  // Trashed file cannot be silently restored by untrusted re-upload.
  raw.prepare("UPDATE files SET deleted_at = '2026-12-01 00:00:00' WHERE id = ?").run(fileId);
  const reUpUnt = await req("untrustedUp", "PUT", `/api/files/${sha}?ext=pdf&name=secret.pdf`, TINY_PDF, { "content-type": "application/pdf" });
  assert.equal(reUpUnt.status, 403);
  assert.ok(raw.prepare("SELECT deleted_at FROM files WHERE id = ?").get(fileId).deleted_at, "file stays trashed");

  // Trusted uploader CAN restore a deleted (non-flagged) file, and it logs an edit.
  const reUpTru = await req("trusted", "PUT", `/api/files/${sha}?ext=pdf&name=secret.pdf`, TINY_PDF, { "content-type": "application/pdf" });
  assert.equal(reUpTru.status, 200);
  assert.equal(raw.prepare("SELECT deleted_at FROM files WHERE id = ?").get(fileId).deleted_at, null);
  assert.ok(raw.prepare("SELECT 1 FROM edits WHERE entity = 'file' AND entity_id = ? AND field = 'deleted'").get(fileId));
});

test("M4: untrusted browsers cannot follow family-tree rules or ruled groups", async () => {
  const { req, raw } = await makeSite();
  raw.prepare("INSERT INTO person_groups (id, name, rule) VALUES (1, 'Branch', '{\"branches\":[{\"k\":\"descendants\",\"of\":1}]}')").run();
  assert.equal((await req("untrusted", "POST", "/api/alerts/follows", { add: { kind: "rule", rule: { branches: [{ k: "descendants", of: 1 }] } } })).status, 403);
  assert.equal((await req("untrusted", "POST", "/api/alerts/follows", { add: { kind: "group", id: 1 } })).status, 403);
  assert.equal((await req("trusted", "POST", "/api/alerts/follows", { add: { kind: "group", id: 1 } })).status, 200);
});

test("M6 & M7: secondary blobs enforce EXIF stripping, and responses include security headers & CSP", async () => {
  const { req } = await makeSite();
  const shaExif = sha256Hex(EXIF_JPG), shaClean = sha256Hex(TINY_JPG), shaBad = sha256Hex(new Uint8Array([1, 2, 3, 4]));
  assert.equal((await req("trusted", "PUT", `/api/upload/t/${shaExif}`, EXIF_JPG, { "content-type": "image/jpeg" })).status, 422, "EXIF in secondary blob rejected");
  assert.equal((await req("trusted", "PUT", `/api/upload/t/${shaBad}`, new Uint8Array([1, 2, 3, 4]), { "content-type": "image/jpeg" })).status, 422, "non-JPEG rejected");
  assert.equal((await req("trusted", "PUT", `/api/upload/t/${shaClean}`, TINY_JPG, { "content-type": "image/jpeg" })).status, 200, "clean JPEG accepted");

  // Shell response carries CSP with inline script hash and standard security headers
  const shell = await req(null, "GET", "/");
  assert.equal(shell.headers.get("x-content-type-options"), "nosniff");
  assert.equal(shell.headers.get("x-frame-options"), "DENY");
  assert.equal(shell.headers.get("referrer-policy"), "no-referrer");
  assert.match(shell.headers.get("permissions-policy") || "", /camera=\(\)/);
  assert.match(shell.headers.get("strict-transport-security") || "", /max-age=31536000/);
  const csp = shell.headers.get("content-security-policy") || "";
  assert.match(csp, /script-src 'self' 'sha256-[A-Za-z0-9+/=]+' 'wasm-unsafe-eval'/);
  assert.match(csp, /frame-ancestors 'none'/);

  // Error responses also carry security headers
  const errRes = await req(null, "GET", "/api/photos");
  assert.equal(errRes.status, 401);
  assert.equal(errRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(errRes.headers.get("x-frame-options"), "DENY");
  assert.match(errRes.headers.get("strict-transport-security") || "", /max-age=31536000/);
});

test("L1, L3, L4, L5, L6: viewer export redaction, make_admin elevate alert, Secure logout cookie, Origin check, CSV formula neutralization", async () => {
  const { req, raw } = await makeSite();

  // L1: POST /api/export hides provisional fields from viewers
  const vExp = await (await req("viewer", "POST", "/api/export", { ids: [1] })).json();
  assert.deepEqual(vExp[0].provisional, {});
  const tExp = await (await req("trusted", "POST", "/api/export", { ids: [1] })).json();
  assert.deepEqual(tExp[0].provisional, { caption: true });

  // L3: make_admin emits elevate alert
  assert.equal((await req("admin", "POST", "/api/admin/devices/bbbb02", { action: "make_admin" })).status, 200);
  assert.ok(raw.prepare("SELECT 1 FROM alert_events WHERE kind = 'elevate'").get());

  // L4: logout sets Secure on HTTPS
  const lo = await req("trusted", "POST", "/api/logout");
  assert.match(lo.headers.get("set-cookie") || "", /;\s*Secure\b/);

  // L5: share-upload rejects cross-origin Origin when Sec-Fetch-Site is absent
  const sh = await req("trusted", "POST", "/api/share-upload", new FormData(), { origin: "https://evil.example", accept: "application/json" });
  assert.equal(sh.status, 403);

  // L6: csvCell neutralizes spreadsheet formula prefixes
  assert.equal(csvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
  assert.equal(csvCell("+1+1"), "'+1+1");
  assert.equal(csvCell("-2+3"), "'-2+3");
  assert.equal(csvCell("@SUM(A1:A2)"), "'@SUM(A1:A2)");
  assert.equal(csvCell("=1,2"), `"'=1,2"`);
  assert.equal(csvCell("\t=1"), "'\t=1");
  assert.equal(csvCell("Normal caption"), "Normal caption");
});

test("a browser that was blocked or untrusted is no longer an admin", async () => {
  for (const steps of [["block", "unblock"], ["untrust"]]) {
    const { req, raw } = await makeSite();
    raw.prepare("UPDATE devices SET is_admin = 1, can_upload = 1, status = 'trusted' WHERE id = 'bbbb02'").run();
    forgetDevice("bbbb02");
    assert.equal((await req("trusted", "GET", "/api/admin/devices")).status, 200, "an admin to start with");
    for (const action of steps) assert.equal((await req("admin", "POST", "/api/admin/devices/bbbb02", { action })).status, 200);
    assert.equal((await req("trusted", "GET", "/api/admin/devices")).status, 403, steps.join(", "));
    assert.equal((await req("trusted", "GET", "/api/photos")).status, 200, "it can still look around");
  }
});

test("too many people for one photo are refused before any of them is added", async () => {
  const { req, raw } = await makeSite(), people = () => raw.prepare("SELECT COUNT(*) AS n FROM people").get().n, before = people();
  const names = Array.from({ length: 61 }, (_, i) => ({ name: `Made Up ${i}` }));
  assert.equal((await req("untrusted", "POST", "/api/photos/1/edit", { people: { add: names } })).status, 400);
  assert.equal((await req("untrusted", "POST", "/api/edit", { ids: [1], changes: { people: { add: names } } })).status, 400);
  assert.equal(people(), before);
  assert.equal((await req("untrusted", "POST", "/api/photos/1/edit", { people: { add: names.slice(0, 2) } })).status, 200);
  assert.equal(people(), before + 2);
});

test("making people counts towards the limit on edits, whichever way they are made", async () => {
  const { req, raw } = await makeSite();
  assert.equal((await req("untrusted", "POST", "/api/people", { name: "Made Up" })).status, 201);
  const edit = raw.prepare("INSERT INTO edits (entity, entity_id, field, device_id, status) VALUES ('photo', 1, 'caption', 'dddd04', 'provisional')");
  for (let i = 0; i < 1000; i++) edit.run();
  assert.equal((await req("untrusted", "POST", "/api/people", { name: "One More" })).status, 429);
  assert.equal((await req("untrusted", "POST", "/api/people", { name: "Made Up" })).status, 201, "someone already here is only looked up");
  assert.equal((await req("trusted", "POST", "/api/people", { name: "One More" })).status, 201, "other browsers are not held up");
});
