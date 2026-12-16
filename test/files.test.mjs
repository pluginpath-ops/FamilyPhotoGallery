// Files that aren't photos: the allow-list and signature checks, upload, who sees what, downloads, attaching to stories
// through the edit log (Undo, revert, provisional), Replace and the deletion queue, and the admin's decisions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { testDb } from "./d1.mjs";
import { uploadFile, listFiles, downloadFile, editFile, linkFiles, adminFile, purgeMarked } from "../src/files.js";
import { createStory } from "../src/stories.js";
import { deviceAction, undoOwnEdits, revertEdit } from "../src/admin.js";
import { checkFile, cleanFileName, FILE_TYPES } from "../public/js/lib/filetypes.js";

const dev = (id, name, o = {}) => ({ id, name, is_admin: false, can_upload: false, status: "trusted", ...o });
const admin = dev("d1", "Admin", { is_admin: true, can_upload: true });
const ann = dev("d2", "Ann", { can_upload: true });
const joe = dev("d3", "Joe", { can_upload: true, status: "untrusted" });
const member = dev("d4", "Member");
const lurker = dev("d5", "Lurker", { status: "untrusted" });
const viewer = { id: null, viewer: true, status: "viewer", can_upload: 0, is_admin: 0 };
const post = (b) => new Request("https://x/api", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", "x-requested-with": "photos" } });
const bytes = (s) => new TextEncoder().encode(s);
const PDF = bytes("%PDF-1.4\nhello");
const sha = (u8) => createHash("sha256").update(u8).digest("hex");

function bucket() {
  const m = new Map();
  return {
    m,
    async put(key, body, opts) {
      const data = new Uint8Array(await new Response(body).arrayBuffer());
      if (opts?.sha256 && sha(data) !== opts.sha256) throw new Error("hash mismatch");
      m.set(key, data);
    },
    async head(key) { return m.has(key) ? { size: m.get(key).length } : null; },
    async get(key, o) { const d = m.get(key); if (!d) return null; const part = o?.range ? d.slice(o.range.offset, o.range.offset + o.range.length) : d; return new Response(part); },
    async delete(key) { m.delete(key); },
  };
}

function site() {
  const db = testDb();
  for (const d of [admin, ann, joe, member, lurker]) db.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)").run(d.id, d.name, d.status, d.can_upload ? 1 : 0, d.is_admin ? 1 : 0);
  db.raw.prepare("INSERT INTO settings (key, value) VALUES ('rev', '0') ON CONFLICT(key) DO NOTHING").run();
  const env = { DB: db, BUCKET: bucket() };
  const put = async (data, { ext = "pdf", name = "Scan.pdf", d = ann, len } = {}) => {
    const h = { "content-length": String(len ?? data.length) };
    const r = await uploadFile(new Request(`https://x/api/files/${sha(data)}?ext=${ext}&name=${encodeURIComponent(name)}`, { method: "PUT", body: data, headers: h }), env, d, sha(data));
    return r.json();
  };
  const story = async (title = "S", d = ann) => (await (await createStory(post({ title, draft: false }), env, d)).json()).id;
  const link = async (target, add = [], remove = [], d = ann, extra = {}) => (await linkFiles(post({ target, add, remove, ...extra }), env, d)).json();
  const list = async (d = ann, q = "") => (await (await listFiles(env, d, new URL(`https://x/api/files${q}`))).json());
  const row = (id) => db.raw.prepare("SELECT * FROM files WHERE id = ?").get(id);
  return { db, env, put, story, link, list, row };
}

test("the allow-list: right bytes pass, a renamed program or an unknown kind doesn't", () => {
  assert.equal(checkFile("pdf", PDF), null);
  assert.match(checkFile("pdf", bytes("MZ\u0090\u0000")), /doesn't look like a real/);
  assert.match(checkFile("exe", bytes("MZ")), /isn't allowed/);
  assert.equal(checkFile("zip", new Uint8Array([0x50, 0x4b, 3, 4, 0])), null);
  assert.equal(checkFile("cr2", new Uint8Array([0x49, 0x49, 0x2a, 0, 0x10, 0, 0, 0])), null);
  assert.equal(checkFile("cr3", new Uint8Array([0, 0, 0, 0x18, ...bytes("ftypcrx "), 0, 0])), null);
  assert.match(checkFile("cr2", PDF), /doesn't look like/);
  assert.match(checkFile("txt", new Uint8Array([65, 0, 66])), /doesn't look like/);
  for (const bad of ["exe", "bat", "js", "html", "svg", "xml", "docm", "xlsm", "dmg", "sh", "ps1", "jar"]) assert.equal(FILE_TYPES[bad], undefined, bad);
  assert.equal(cleanFileName("../../etc/Passwd\u0000.pdf", "pdf"), "Passwd.pdf");
  assert.equal(cleanFileName("Letter", "pdf"), "Letter.pdf");
  assert.equal(cleanFileName("", "pdf"), "file.pdf");
});

test("upload: stored under a/<sha>.<ext>, live for trusted browsers and pending for untrusted ones", async () => {
  const { env, put, row } = site();
  const a = await put(PDF);
  assert.equal(a.status, "live");
  assert.ok(env.BUCKET.m.has(`a/${sha(PDF)}.pdf`));
  assert.equal(row(a.id).name, "Scan.pdf");
  assert.equal(row(a.id).kind, "pdf");
  const other = bytes("%PDF-1.7 other");
  const b = await put(other, { name: "Other.pdf", d: joe });
  assert.equal(b.status, "pending");
  assert.equal((await put(PDF)).existed, true, "the same bytes again is the same file");
});

test("upload refuses what it should", async () => {
  const { env, put, db } = site();
  await assert.rejects(put(bytes("MZ nope"), { ext: "exe", name: "x.exe" }), /isn't allowed/);
  await assert.rejects(put(bytes("MZ not a pdf"), { ext: "pdf" }), /doesn't look like/);
  assert.equal([...env.BUCKET.m.keys()].length, 0, "a refused file is not left in storage");
  await assert.rejects(put(PDF, { len: 91 * 1024 * 1024 }), /too large/);
  await assert.rejects(put(PDF, { d: member }), /isn't allowed to upload|Not allowed|upload/);
  await assert.rejects(uploadFile(new Request("https://x/api/files/x?ext=pdf", { method: "PUT", body: PDF, headers: { "content-length": "5" } }), env, viewer, sha(PDF)), /./);
  db.raw.prepare("INSERT INTO settings (key, value) VALUES ('files_enabled', 'off')").run();
  const { forgetSetting } = await import("../src/auth.js");
  forgetSetting("files_enabled");
  await assert.rejects(put(PDF), /turned off/);
  db.raw.prepare("DELETE FROM settings WHERE key = 'files_enabled'").run(); forgetSetting("files_enabled");
  db.raw.prepare("INSERT INTO settings (key, value) VALUES ('files_max_gb', '0.00000001')").run(); forgetSetting("files_max_gb");
  await assert.rejects(put(PDF), /allowance/);
  db.raw.prepare("DELETE FROM settings WHERE key = 'files_max_gb'").run(); forgetSetting("files_max_gb");
});

test("who sees a file: the accepted ones, your own pending ones, and the admin everything", async () => {
  const { put, list } = site();
  const live = await put(PDF);
  const pending = await put(bytes("%PDF-1.7 mine"), { name: "Mine.pdf", d: joe });
  const names = async (d) => (await list(d)).files.map((f) => f.name).sort();
  assert.deepEqual(await names(ann), ["Scan.pdf"]);
  assert.deepEqual(await names(joe), ["Mine.pdf", "Scan.pdf"]);
  assert.deepEqual(await names(admin), ["Mine.pdf", "Scan.pdf"]);
  await assert.rejects(list(viewer), /View only/, "a list without a story or person to look at is not theirs");
  await assert.rejects(list(ann, "?view=pending"), /Admin only/);
  assert.equal((await list(admin, "?view=pending")).files.length, 1);
  assert.ok(live.id && pending.id);
});

test("download is an attachment with a fixed type, nosniff and a sandbox; hidden files and viewers are refused", async () => {
  const { env, put } = site();
  const f = await put(PDF, { name: "Grandpa's \"papers\" Café.pdf" });
  const res = await downloadFile(env, ann, f.id);
  assert.equal(res.headers.get("content-type"), "application/pdf");
  assert.match(res.headers.get("content-disposition"), /^attachment; filename="Grandpa's papers Caf_\.pdf"; filename\*=UTF-8''Grandpa's%20papers%20Caf%C3%A9\.pdf$/);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.match(res.headers.get("content-security-policy"), /^sandbox/);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), PDF);
  await assert.rejects(downloadFile(env, viewer, f.id), /No such file/);
  const p = await put(bytes("%PDF-1.7 secret"), { name: "P.pdf", d: joe });
  await assert.rejects(downloadFile(env, ann, p.id), /No such file/);
  assert.equal((await downloadFile(env, joe, p.id)).status, 200);
  assert.equal((await downloadFile(env, admin, p.id)).status, 200);
});

test("files are never served through /img/ (that address is checked by signature only)", () => {
  const src = readFileSync(new URL("../src/photos.js", import.meta.url), "utf8");
  const keys = /const KEY_RE = \{([^}]*)\}/.exec(src)[1];
  assert.ok(!/\ba:/.test(keys), "no 'a' kind in the /img/ allow-list");
});

test("attach to a story: listed, taken off, and Undo brings the change back", async () => {
  const { env, put, story, link, list, row } = site();
  const f = await put(PDF);
  const s = await story();
  const r = await link({ kind: "story", id: s }, [f.id]);
  assert.equal(r.changed, 1);
  assert.deepEqual((await list(ann, `?target=story:${s}`)).files.map((x) => x.id), [f.id]);
  assert.equal((await list(ann)).files[0].links, 1);
  const off = await link({ kind: "story", id: s }, [], [f.id]);
  assert.deepEqual((await list(ann, `?target=story:${s}`)).files, []);
  await undoOwnEdits(post({ ids: off.edits }), env, ann);
  assert.equal((await list(ann, `?target=story:${s}`)).files.length, 1, "Undo puts it back");
  assert.equal((await link({ kind: "story", id: s }, [f.id])).changed, 0, "already attached");
  await assert.rejects(link({ kind: "album", id: 1 }, [f.id]), /stories, people and photos/);
  await assert.rejects(link({ kind: "story", id: 999 }, [f.id]), /No such story/);
  await assert.rejects(link({ kind: "story", id: s }, [f.id], [], lurker), /Only contributors and trusted/);
});

test("an untrusted uploader's link is provisional; the admin can revert or accept it", async () => {
  const { env, db, put, story, link, list } = site();
  const f = await put(PDF);
  const s = await story();
  await link({ kind: "story", id: s }, [f.id], [], joe);
  assert.equal(db.raw.prepare("SELECT status FROM edits WHERE entity = 'file_link'").get().status, "provisional");
  assert.equal((await list(ann, `?target=story:${s}`)).files.length, 1);
  await deviceAction(post({ action: "revert" }), env, admin, joe.id);
  assert.equal((await list(ann, `?target=story:${s}`)).files.length, 0, "reverted");
});

test("rename, note and delete go through the edit log; a flag for an untrusted browser", async () => {
  const { env, put, list, row } = site();
  const f = await put(PDF);
  await editFile(post({ name: "Discharge papers", note: "1946, from the attic" }), env, ann, f.id);
  assert.equal(row(f.id).name, "Discharge papers.pdf");
  assert.equal(row(f.id).note, "1946, from the attic");
  await editFile(post({ delete: true }), env, joe, f.id).catch(() => {});
  assert.ok(row(f.id).delete_flagged_by, "an untrusted browser's delete is a flag");
  assert.equal((await list(ann)).files[0].flagged, "Joe");
  await editFile(post({ delete: true }), env, ann, f.id);
  assert.ok(row(f.id).deleted_at, "a trusted browser's goes to the trash");
  assert.equal((await list(ann)).files.length, 0);
  await assert.rejects(editFile(post({ name: "x" }), env, lurker, f.id), /./);
});

test("Replace: the new file is linked, the old one is queued for deletion; Undo or linking again unqueues it; the admin empties the queue", async () => {
  const { env, put, story, link, list, row } = site();
  const oldF = await put(PDF, { name: "Old.pdf" });
  const newF = await put(bytes("%PDF-1.7 newer"), { name: "New.pdf" });
  const s = await story();
  await link({ kind: "story", id: s }, [oldF.id]);
  const r = await link({ kind: "story", id: s }, [], [], ann, { replace: { from: oldF.id, to: newF.id } });
  assert.deepEqual((await list(ann, `?target=story:${s}`)).files.map((x) => x.id), [newF.id]);
  assert.ok(row(oldF.id).purge_marked_at, "queued");
  assert.equal((await list(ann)).files.some((x) => x.id === oldF.id), false, "hidden from everyone but the admin");
  assert.equal((await list(admin, "?view=trash")).files[0].id, oldF.id);
  assert.equal((await list(admin, "?view=trash")).files[0].marked, true);
  await assert.rejects(list(ann, "?view=trash"), /Admin only/);
  await undoOwnEdits(post({ ids: r.edits }), env, ann);
  assert.equal(row(oldF.id).purge_marked_at, null, "Undo brings it back and out of the queue");
  // Again, then the admin deletes forever.
  await link({ kind: "story", id: s }, [], [], ann, { replace: { from: oldF.id, to: newF.id } });
  assert.ok(row(oldF.id).purge_marked_at);
  const res = await (await purgeMarked(env, admin)).json();
  assert.equal(res.deleted, 1);
  assert.equal(row(oldF.id), undefined);
  assert.ok(!env.BUCKET.m.has(`a/${sha(PDF)}.pdf`), "the stored bytes are gone");
  await assert.rejects(purgeMarked(env, ann), /Admin only/);
});

test("the trash holds deleted files, flagged ones and replaced ones; Keep restores, the admin deletes forever (even one a story still lists)", async () => {
  const { env, put, story, link, list, row } = site();
  const a = await put(bytes("%PDF-1.7 a"), { name: "A.pdf" });
  const b = await put(bytes("%PDF-1.7 b"), { name: "B.pdf" });
  const s = await story();
  await link({ kind: "story", id: s }, [a.id]);
  await editFile(post({ delete: true }), env, ann, a.id); // trusted: straight to the trash
  await editFile(post({ delete: true }), env, joe, b.id); // untrusted: a flag
  const t = (await list(admin, "?view=trash")).files;
  assert.deepEqual(t.map((f) => f.name).sort(), ["A.pdf", "B.pdf"]);
  assert.equal(t.find((f) => f.name === "A.pdf").trashed, true);
  assert.equal(t.find((f) => f.name === "B.pdf").flagged, "Joe");
  assert.equal((await list(ann, `?target=story:${s}`)).files.length, 0, "a trashed file leaves the story");
  assert.equal((await list(admin)).totals.trash, 2);
  await adminFile(post({ action: "keep" }), env, admin, a.id);
  assert.equal((await list(ann, `?target=story:${s}`)).files.length, 1, "restored where it was");
  await editFile(post({ delete: true }), env, ann, a.id);
  const res = await (await purgeMarked(env, admin)).json();
  assert.equal(res.deleted, 1, "only the deleted one: a flag is still the admin's to decide");
  assert.equal(row(a.id), undefined);
  assert.ok(row(b.id));
  await adminFile(post({ action: "purge" }), env, admin, b.id);
  assert.equal(row(b.id), undefined);
});

test("the admin: accept a waiting file, keep one from the queue, and delete forever only what nothing uses", async () => {
  const { env, put, story, link, row } = site();
  const p = await put(PDF, { d: joe });
  await assert.rejects(adminFile(post({ action: "accept" }), env, ann, p.id), /Admin only/);
  await adminFile(post({ action: "accept" }), env, admin, p.id);
  assert.equal(row(p.id).status, "live");
  const s = await story();
  await link({ kind: "story", id: s }, [p.id]);
  await assert.rejects(adminFile(post({ action: "purge" }), env, admin, p.id), /still uses/);
  await link({ kind: "story", id: s }, [], [p.id]);
  await adminFile(post({ action: "purge" }), env, admin, p.id);
  assert.equal(row(p.id), undefined);
});

test("accepting or reverting everything an untrusted browser did settles its waiting files", async () => {
  const { env, put, row } = site();
  const a = await put(bytes("%PDF-1.7 a"), { d: joe });
  const b = await put(bytes("%PDF-1.7 b"), { name: "B.pdf", d: joe });
  await deviceAction(post({ action: "accept" }), env, admin, joe.id);
  assert.equal(row(a.id).status, "live");
  const c = await put(bytes("%PDF-1.7 c"), { name: "C.pdf", d: joe });
  await deviceAction(post({ action: "revert" }), env, admin, joe.id);
  assert.ok(row(c.id).deleted_at && row(c.id).purge_marked_at, "thrown away, in the queue for the admin");
  assert.ok(b.id);
});
