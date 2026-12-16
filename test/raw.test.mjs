// RAW files kept beside a photo: attach through the file-link edits, one per photo, the has=raw filter, the photo's details, who may
// download (view-only visitors only when the admin allows it), Undo, the pairing by name, and the full export for the archive.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { testDb } from "./d1.mjs";
import { uploadFile, linkFiles, downloadFile, rawViewersOn } from "../src/files.js";
import { listPhotos, getPhoto, exportMetadata } from "../src/photos.js";
import { undoOwnEdits } from "../src/admin.js";
import { forgetSetting } from "../src/auth.js";
import { pairRaws, isRawName, stemKey } from "../public/js/lib/raw-pairs.js";

const dev = (id, name, o = {}) => ({ id, name, is_admin: false, can_upload: false, status: "trusted", ...o });
const admin = dev("d1", "Admin", { is_admin: true, can_upload: true });
const ann = dev("d2", "Ann", { can_upload: true });
const joe = dev("d3", "Joe", { can_upload: true, status: "untrusted" });
const member = dev("d4", "Member");
const viewer = { id: null, viewer: true, status: "viewer", can_upload: 0, is_admin: 0 };
const post = (b) => new Request("https://x/api", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", "x-requested-with": "photos" } });
const sha = (u8) => createHash("sha256").update(u8).digest("hex");
const cr2 = (n) => new Uint8Array([0x49, 0x49, 0x2a, 0, 0x10, 0, 0, 0, n, n, n, n]);
const PDF = new TextEncoder().encode("%PDF-1.4\nhello");
const NOREQ = new Request("https://x/api/photos");

function site() {
  const db = testDb();
  for (const d of [admin, ann, joe, member]) db.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)").run(d.id, d.name, d.status, d.can_upload ? 1 : 0, d.is_admin ? 1 : 0);
  db.raw.prepare("INSERT INTO settings (key, value) VALUES ('rev', '0') ON CONFLICT(key) DO NOTHING").run();
  const m = new Map();
  const BUCKET = {
    m,
    async put(key, body) { m.set(key, new Uint8Array(await new Response(body).arrayBuffer())); },
    async head(key) { return m.has(key) ? { size: m.get(key).length } : null; },
    async get(key, o) { const d = m.get(key); if (!d) return null; return new Response(o?.range ? d.slice(o.range.offset, o.range.offset + o.range.length) : d); },
    async delete(key) { m.delete(key); },
  };
  const env = { DB: db, BUCKET };
  const photo = (n) => db.raw.prepare("INSERT INTO photos (sha256, orig_key, display_key, thumb_key, width, height, thumb_w, thumb_h, bytes) VALUES (?, ?, ?, ?, 10, 10, 5, 5, 1) RETURNING id")
    .get(`sha${n}`, `o/${n}.jpg`, `d/${n}.jpg`, `t/${String(n).padStart(20, "0")}.jpg`).id;
  const put = async (data, { ext = "cr2", name = "IMG_1.CR2", d = ann } = {}) => {
    const r = await uploadFile(new Request(`https://x/api/files/${sha(data)}?ext=${ext}&name=${encodeURIComponent(name)}`, { method: "PUT", body: data, headers: { "content-length": String(data.length) } }), env, d, sha(data));
    return r.json();
  };
  const attach = async (photoId, fileId, d = ann) => (await linkFiles(post({ target: { kind: "photo", id: photoId }, add: [fileId] }), env, d)).json();
  const detach = async (photoId, fileId, d = ann) => (await linkFiles(post({ target: { kind: "photo", id: photoId }, remove: [fileId] }), env, d)).json();
  const details = async (id, d = ann) => (await (await getPhoto(env, d, id)).json());
  const withRaw = async (d = ann, q = "has=raw") => (await (await listPhotos(NOREQ, env, d, new URL(`https://x/api/photos?${q}`))).json()).photos.map((r) => r[0]).sort((a, b) => a - b);
  const setting = (k, v) => { db.raw.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v); forgetSetting(k); };
  return { db, env, photo, put, attach, detach, details, withRaw, setting };
}

test("a RAW attaches to a photo: the photo's details show it, and has=raw finds the photo", async () => {
  const { photo, put, attach, details, withRaw } = site();
  const [a, b] = [photo(1), photo(2)];
  const f = await put(cr2(1));
  assert.equal((await attach(a, f.id)).changed, 1);
  const d = await details(a);
  assert.deepEqual(d.raw, { id: f.id, name: "IMG_1.CR2", ext: "cr2", bytes: 12, pending: false });
  assert.equal((await details(b)).raw, null);
  assert.deepEqual(await withRaw(), [a]);
});

test("a photo has one RAW: attaching another takes the first off and queues it for deletion", async () => {
  const { db, photo, put, attach, details } = site();
  const a = photo(1);
  const one = await put(cr2(1), { name: "IMG_1.CR2" }), two = await put(cr2(2), { name: "IMG_1-edit.CR2" });
  await attach(a, one.id);
  await attach(a, two.id);
  assert.equal((await details(a)).raw.id, two.id);
  assert.equal(db.raw.prepare("SELECT live FROM file_links WHERE file_id = ?").get(one.id).live, 0);
  assert.ok(db.raw.prepare("SELECT purge_marked_at FROM files WHERE id = ?").get(one.id).purge_marked_at, "the old one waits in the deletion queue");
  assert.equal(db.raw.prepare("SELECT purge_marked_at FROM files WHERE id = ?").get(two.id).purge_marked_at, null);
  assert.equal(db.raw.prepare("SELECT role FROM file_links WHERE file_id = ?").get(two.id).role, "raw");
});

test("only a RAW file can be attached to a photo, one at a time, and only to a photo that exists", async () => {
  const { env, photo, put, attach } = site();
  const a = photo(1);
  const pdf = await put(PDF, { ext: "pdf", name: "Scan.pdf" });
  await assert.rejects(attach(a, pdf.id), /isn't a RAW file/);
  const x = await put(cr2(1)), y = await put(cr2(2), { name: "B.CR2" });
  await assert.rejects(linkFiles(post({ target: { kind: "photo", id: a }, add: [x.id, y.id] }), env, ann), /one RAW file/);
  await assert.rejects(attach(9999, x.id), /No such photo/);
  await assert.rejects(attach(a, x.id, viewer), /View only/, "a view-only visitor is refused");
});

test("Remove takes it off the photo; Undo puts it back, and Undo of the attach takes it off", async () => {
  const { env, photo, put, attach, detach, details, withRaw } = site();
  const [a, b] = [photo(1), photo(2)];
  const f = await put(cr2(1));
  await attach(a, f.id);
  assert.deepEqual(await withRaw(), [a]);
  const removed = await detach(a, f.id);
  assert.equal((await details(a)).raw, null);
  assert.deepEqual(await withRaw(), []);
  assert.equal((await detach(a, f.id)).changed, 0, "nothing changes the second time");
  await undoOwnEdits(post({ ids: removed.edits }), env, ann);
  assert.equal((await details(a)).raw?.id, f.id, "Undo of the removal brings it back");
  const g = await put(cr2(2), { name: "IMG_2.CR2" });
  const added = await attach(b, g.id);
  assert.equal((await details(b)).raw?.id, g.id);
  await undoOwnEdits(post({ ids: added.edits }), env, ann);
  assert.equal((await details(b)).raw, null, "Undo of the attach takes it off");
});

test("an untrusted uploader's RAW waits for the admin: only they and the admin see it, and it isn't in has=raw until accepted", async () => {
  const { photo, put, attach, details, withRaw } = site();
  const a = photo(1);
  const f = await put(cr2(1), { d: joe });
  assert.equal(f.status, "pending");
  await attach(a, f.id, joe);
  assert.equal((await details(a, joe)).raw?.pending, true);
  assert.equal((await details(a, admin)).raw?.pending, true);
  assert.equal((await details(a, member)).raw, null);
  assert.deepEqual(await withRaw(member), []);
});

test("view-only visitors get no RAW unless the admin allows it", async () => {
  const { env, photo, put, attach, details, withRaw, setting } = site();
  const a = photo(1);
  const f = await put(cr2(1));
  await attach(a, f.id);
  assert.equal(await rawViewersOn(env), false);
  assert.equal((await details(a, viewer)).raw, null);
  assert.deepEqual(await withRaw(viewer), []);
  await assert.rejects(downloadFile(env, viewer, f.id), /No such file/);
  setting("files_raw_viewers", "on");
  assert.equal((await details(a, viewer)).raw?.id, f.id);
  assert.deepEqual(await withRaw(viewer), [a]);
  const res = await downloadFile(env, viewer, f.id);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition"), /^attachment/);
  // ...but not a file that isn't a photo's RAW
  const pdf = await put(PDF, { ext: "pdf", name: "Scan.pdf" });
  await assert.rejects(downloadFile(env, viewer, pdf.id), /No such file/);
  setting("files_raw_viewers", "off");
  await assert.rejects(downloadFile(env, viewer, f.id), /No such file/);
});

test("a deleted photo's RAW can't be fetched by a view-only visitor", async () => {
  const { env, db, photo, put, attach, setting } = site();
  const a = photo(1);
  const f = await put(cr2(1));
  await attach(a, f.id);
  setting("files_raw_viewers", "on");
  db.raw.prepare("UPDATE photos SET deleted_at = datetime('now') WHERE id = ?").run(a);
  await assert.rejects(downloadFile(env, viewer, f.id), /No such file/);
  setting("files_raw_viewers", "off");
});

test("the full export (for the archive) says which RAW file goes with each photo", async () => {
  const { env, photo, put, attach } = site();
  const [a, b] = [photo(1), photo(2)];
  const f = await put(cr2(1));
  await attach(a, f.id);
  const rows = await (await exportMetadata(new Request("https://x/api/export"), env, ann)).json();
  assert.deepEqual(rows.find((r) => r.id === a).raw_file, { id: f.id, name: "IMG_1.CR2", bytes: 12, ext: "cr2" });
  assert.equal(rows.find((r) => r.id === b).raw_file, null);
  // a selection's export (what a ZIP's metadata is made from) never mentions RAW files
  const sel = await (await exportMetadata(post({ ids: [a] }), env, member)).json();
  assert.equal("raw_file" in sel[0], false);
});

test("pairing by name: IMG_1234.CR2 with IMG_1234.JPG, only when one photo has that name", () => {
  const raws = [{ name: "IMG_1234.CR2" }, { name: "img_5.nef" }, { name: "IMG_77.ARW" }, { name: "Dup.cr2" }, { name: "Dup2.cr2" }, { name: "notes.cr3" }];
  const photos = [{ name: "IMG_1234.JPG" }, { name: "IMG_5.jpeg" }, { name: "Dup.jpg" }, { name: "Dup.png" }, { name: "Dup2.jpg" }];
  const { pairs, left } = pairRaws(raws, photos);
  assert.deepEqual(pairs.map((p) => [p.raw.name, p.photo.name]), [["IMG_1234.CR2", "IMG_1234.JPG"], ["img_5.nef", "IMG_5.jpeg"], ["Dup2.cr2", "Dup2.jpg"]]);
  assert.deepEqual(left.map((r) => r.name), ["IMG_77.ARW", "Dup.cr2", "notes.cr3"], "no photo, two photos with that name, or none");
  // a second RAW with the same name doesn't take a photo that is already paired
  const two = pairRaws([{ name: "A.CR2" }, { name: "a.cr2" }], [{ name: "A.jpg" }]);
  assert.equal(two.pairs.length, 1);
  assert.equal(two.left.length, 1);
  assert.equal(stemKey("C:\\pics\\IMG_1.CR2"), "img_1");
  assert.equal(isRawName("x.CR2"), true);
  assert.equal(isRawName("x.jpg"), false);
  assert.equal(isRawName("x.pdf"), false);
});

test("an untrusted browser can't push a trusted browser's RAW out, or replace a file: only trusted browsers and the admin swap one file for another", async () => {
  const { db, env, photo, put, attach, details } = site();
  const [a, b] = [photo(1), photo(2)];
  const mine = await put(cr2(1), { name: "IMG_1.CR2" }), theirs = await put(cr2(2), { name: "IMG_1-other.CR2", d: joe });
  await attach(a, mine.id, ann);
  // Joe's RAW for a photo that already has one is refused, and nothing changes
  await assert.rejects(attach(a, theirs.id, joe), (e) => e.status === 403 && /already has a RAW file/.test(e.message));
  assert.equal((await details(a)).raw.id, mine.id);
  assert.equal(db.raw.prepare("SELECT purge_marked_at FROM files WHERE id = ?").get(mine.id).purge_marked_at, null, "the trusted browser's file isn't queued for deletion");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM edits WHERE entity = 'file_link' AND device_id = 'd3'").get().n, 0);
  // ...but he can give a photo with none its RAW (it waits for review), and re-attach the one already there without changing anything
  assert.equal((await attach(b, theirs.id, joe)).changed, 1);
  assert.equal((await attach(a, mine.id, joe)).changed, 0);
  // a trusted browser may replace it (once the admin has accepted the file; others can't see a pending one)
  db.raw.prepare("UPDATE files SET status = 'live' WHERE id = ?").run(theirs.id);
  await attach(a, theirs.id, ann);
  assert.equal((await details(a)).raw.id, theirs.id);
  // the same for Replace inside a story
  const { createStory } = await import("../src/stories.js");
  const { linkFiles } = await import("../src/files.js");
  const s = (await (await createStory(post({ title: "S", draft: false }), env, ann)).json()).id;
  const f1 = await put(new TextEncoder().encode("%PDF-1.4 one"), { ext: "pdf", name: "One.pdf" }), f2 = await put(new TextEncoder().encode("%PDF-1.4 two"), { ext: "pdf", name: "Two.pdf" });
  await linkFiles(post({ target: { kind: "story", id: s }, add: [f1.id] }), env, ann);
  await assert.rejects(linkFiles(post({ target: { kind: "story", id: s }, replace: { from: f1.id, to: f2.id } }), env, joe), (e) => e.status === 403 && /replace a file/.test(e.message));
  assert.equal(db.raw.prepare("SELECT live FROM file_links WHERE file_id = ? AND target_kind = 'story'").get(f1.id).live, 1);
  assert.equal((await (await linkFiles(post({ target: { kind: "story", id: s }, replace: { from: f1.id, to: f2.id } }), env, ann)).json()).changed, 2);
});

test("the Edit log and My edits say which file went where, with the photo's picture", async () => {
  const { env, photo, put, attach, detach } = site();
  const { listEdits, listOwnEdits } = await import("../src/admin.js");
  const a = photo(1);
  const f = await put(cr2(1), { name: "IMG_2261.CR2" });
  await attach(a, f.id);
  await detach(a, f.id);
  const log = await (await listEdits(env, admin, new URL("https://x/api/admin/edits"))).json();
  const links = log.filter((e) => e.entity === "file_link");
  assert.equal(links.length, 2);
  for (const e of links) {
    assert.equal(e.file_name, "IMG_2261.CR2");
    assert.equal(e.file_target_kind, "photo");
    assert.equal(e.photo_id, a, "so the log can show the photo");
    assert.match(e.thumb_key, /^t\//);
  }
  const mine = (await (await listOwnEdits(env, ann)).json()).edits.filter((e) => e.entity === "file_link");
  assert.equal(mine.length, 2);
  assert.ok(mine.every((e) => e.file_name === "IMG_2261.CR2" && e.photo_id === a && e.thumb_key));
});
