// Sharing from a phone's Share Sheet: POST /api/share-upload, Share codes, claims, the per-site app manifest and icons.
// Runs the Worker's real SQL on node:sqlite (test/d1.mjs) with an in-memory R2 bucket.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { testDb } from "./d1.mjs";
import { sign } from "../src/auth.js";
import { HttpError } from "../src/util.js";
import * as share from "../src/share.js";
import { manifest, siteColor, drawIcon, encodePng, iconResponse, iconKey } from "../src/webapp.js";
import { render } from "../scripts/build-icons.mjs";
import * as barn from "../scripts/icon-designs/barn.mjs";
import { base } from "./helpers.mjs";

const heic = () => new Uint8Array(readFileSync(new URL("./fixtures/camera.heic", import.meta.url)));
const png = () => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);

function bucket() {
  const store = new Map();
  return {
    store,
    head: async (k) => (store.has(k) ? { size: store.get(k).bytes.length } : null),
    get: async (k) => { const o = store.get(k); return o ? { size: o.bytes.length, body: o.bytes, httpMetadata: o.meta } : null; },
    put: async (k, v, o) => { store.set(k, { bytes: v instanceof Uint8Array ? v : new Uint8Array(await new Response(v).arrayBuffer()), meta: o?.httpMetadata }); },
    delete: async (k) => { for (const x of [k].flat()) store.delete(x); },
  };
}

async function setup() {
  const env = { DB: testDb(), BUCKET: bucket(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32), SITE_TITLE: "Smith Photos" };
  const add = (id, o = {}) => env.DB.raw.prepare("INSERT INTO devices (id, name, status, can_upload, is_admin) VALUES (?, ?, ?, ?, ?)")
    .run(id, id, o.status || "trusted", o.can_upload ?? 1, o.is_admin ?? 0);
  add("up"); add("other"); add("noup", { can_upload: 0 }); add("admin", { is_admin: 1 });
  const dev = (id) => env.DB.raw.prepare("SELECT * FROM devices WHERE id = ?").get(id);
  return { env, dev };
}

const jsonBody = (b) => new Request("https://x/api/share/codes", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json" } });
async function makeCode(env, device, label = "Mum's iPhone") {
  return (await (await share.createCode(jsonBody({ label }), env, device)).json());
}
/** A multipart request with its Content-Length, as a phone sends it. */
async function post(fd, headers = {}, query = "") {
  const r = new Response(fd);
  const bytes = new Uint8Array(await r.arrayBuffer());
  return new Request(`https://photos.example/api/share-upload${query}`, { method: "POST", body: bytes, headers: { "content-type": r.headers.get("content-type"), "content-length": String(bytes.length), ...headers } });
}
function form(files, headers = {}, query = "") {
  const fd = new FormData();
  for (const [name, bytes, type = ""] of files) fd.append("photos", new File([bytes], name, { type }));
  return post(fd, headers, query);
}
const bearer = (code) => ({ authorization: `Bearer ${code}` });
const cookie = async (env, d) => ({ cookie: `ph=${await sign(env, { d, t: 1 })}` });
const status = async (p) => { try { await p; return 200; } catch (e) { assert.ok(e instanceof HttpError, e); return e.status; } };

test("a Share code is shown once, kept as a hash, and listed for its own browser only", async () => {
  const { env, dev } = await setup();
  const { id, code } = await makeCode(env, dev("up"));
  assert.match(code, /^fps_[0-9a-f]{40}$/);
  const row = env.DB.raw.prepare("SELECT * FROM share_codes WHERE id = ?").get(id);
  assert.notEqual(row.hash, code);
  assert.equal(row.hash.length, 64);
  assert.equal((await (await share.listCodes(env, dev("up"))).json()).codes[0].label, "Mum's iPhone");
  assert.equal((await (await share.listCodes(env, dev("other"))).json()).codes.length, 0);
  assert.equal(await status(share.createCode(jsonBody({}), env, dev("noup"))), 403, "only browsers that may upload");
});

test("the Shortcut sends photos with a code: kept untouched under a claim, JSON with the claim link", async () => {
  const { env, dev } = await setup();
  const { code } = await makeCode(env, dev("up"));
  const jpeg = base();
  const res = await share.shareUpload(await form([["IMG_1.JPG", jpeg, "image/jpeg"], ["IMG_2.HEIC", heic()], ["notes.txt", new TextEncoder().encode("hello")]], bearer(code)), env);
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.match(out.claim, /^[0-9a-f]{32}$/);
  assert.equal(out.claim_url, `https://photos.example/#/upload?claim=${out.claim}`);
  assert.equal(out.files, 2);
  assert.deepEqual(out.left_out, ["notes.txt"]);
  assert.deepEqual([...env.BUCKET.store.get(`share/${out.claim}/0`).bytes], [...jpeg], "byte for byte");
  assert.equal(env.BUCKET.store.get(`share/${out.claim}/1`).meta.contentType, "image/heic", "type from the bytes, not the name");
  const claim = await (await share.getClaim(env, dev("other"), out.claim)).json();
  assert.deepEqual(claim.files.map((f) => [f.name, f.type]), [["IMG_1.JPG", "jpeg"], ["IMG_2.HEIC", "heic"]]);
  assert.ok(env.DB.raw.prepare("SELECT last_used FROM share_codes").get().last_used, "last use noted");
});

test("a code stops working when turned off, or when its browser is blocked or can't upload any more", async () => {
  const { env, dev } = await setup();
  const files = [["a.jpg", base()]];
  const { id, code } = await makeCode(env, dev("up"));
  assert.equal(await status(share.shareUpload(await form(files, bearer("fps_" + "0".repeat(40))), env)), 401, "unknown code");
  assert.equal(await status(share.shareUpload(await form(files, bearer("nonsense")), env)), 401);
  env.DB.raw.prepare("UPDATE devices SET can_upload = 0 WHERE id = 'up'").run();
  assert.equal(await status(share.shareUpload(await form(files, bearer(code)), env)), 403, "uploads taken away");
  env.DB.raw.prepare("UPDATE devices SET can_upload = 1, status = 'blocked' WHERE id = 'up'").run();
  assert.equal(await status(share.shareUpload(await form(files, bearer(code)), env)), 403, "blocked");
  env.DB.raw.prepare("UPDATE devices SET status = 'trusted' WHERE id = 'up'").run();
  assert.equal(await status(share.shareUpload(await form(files, bearer(code)), env)), 200);
  assert.equal(await status(share.revokeCode(env, dev("other"), id)), 404, "not another browser's code");
  await share.revokeCode(env, dev("up"), id);
  assert.equal(await status(share.shareUpload(await form(files, bearer(code)), env)), 401, "turned off");
  const second = await makeCode(env, dev("up"));
  await share.revokeCode(env, dev("admin"), second.id);
  assert.equal(await status(share.shareUpload(await form(files, bearer(second.code)), env)), 401, "the admin can turn any off");
});

test("a browser's share (no code) uses its cookie and is sent on to the Upload page; never from another site", async () => {
  const { env } = await setup();
  const files = [["a.jpg", base()]];
  const res = await share.shareUpload(await form(files, { ...(await cookie(env, "up")), "sec-fetch-site": "none" }), env);
  assert.equal(res.status, 303);
  assert.match(res.headers.get("location"), /^https:\/\/photos\.example\/#\/upload\?claim=[0-9a-f]{32}$/);
  // Signed out: still sent to the Upload page, which says what to do.
  const out = await share.shareUpload(await form(files), env);
  assert.equal(out.status, 303);
  const err = (r) => new URLSearchParams(r.headers.get("location").split("?")[1]).get("share_error");
  assert.match(err(out), /^Sign in on this site first/);
  // From another website, even with the cookie.
  const x = await share.shareUpload(await form(files, { ...(await cookie(env, "up")), "sec-fetch-site": "cross-site" }), env);
  assert.match(err(x), /^Sharing from another website/);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM share_claims").get().n, 1, "only the first one was kept");
  // Asking for JSON gets the error as JSON (a status), not a redirect.
  assert.equal(await status(share.shareUpload(await form(files, { accept: "application/json" }), env)), 401);
});

test("limits: nothing shared, nothing that's a photo, too many, too big, too much waiting", async () => {
  const { env, dev } = await setup();
  const { code } = await makeCode(env, dev("up"));
  const h = bearer(code);
  const fd = new FormData(); fd.append("text", "just words");
  assert.equal(await status(share.shareUpload(await post(fd, h), env)), 400);
  assert.equal(await status(share.shareUpload(await form([["x.svg", new TextEncoder().encode("<svg/>"), "image/svg+xml"]], h), env)), 415, "SVG is never kept");
  assert.equal(await status(share.shareUpload(await form(Array.from({ length: 51 }, (_, i) => [`${i}.png`, png()]), h), env)), 413);
  assert.equal(await status(share.shareUpload(new Request("https://x/api/share-upload", { method: "POST", body: "x", headers: { ...h, "content-type": "text/plain", "content-length": "1" } }), env)), 415);
  const unknown = new Request("https://x/api/share-upload", { method: "POST", body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(10)); c.close(); } }), duplex: "half", headers: { ...h, "content-type": "multipart/form-data; boundary=a" } });
  assert.equal(await status(share.shareUpload(unknown, env)), 411, "a size that isn't known up front");
  const big = new Request("https://x/api/share-upload", { method: "POST", body: "x", headers: { ...h, "content-type": "multipart/form-data; boundary=a", "content-length": String(share.MAX_REQUEST + 1) } });
  assert.equal(await status(share.shareUpload(big, env)), 413);
  for (let i = 0; i < share.MAX_CLAIMS; i++) await share.shareUpload(await form([["a.png", png()]], h), env);
  assert.equal(await status(share.shareUpload(await form([["a.png", png()]], h), env)), 429, "until the Upload page has taken some");
});

test("file names lose any folders and control characters", () => {
  assert.equal(share.cleanName("../../etc/passwd", 0), "passwd");
  assert.equal(share.cleanName("C:\\Users\\a\\IMG_1.JPG", 0), "IMG_1.JPG");
  assert.equal(share.cleanName("a\u0000b\nc.jpg", 0), "abc.jpg");
  assert.equal(share.cleanName("", 4), "shared-5");
});

test("the Upload page takes a claim: files as downloads, then deleted; expired claims are cleaned up", async () => {
  const { env, dev } = await setup();
  const { code } = await makeCode(env, dev("up"));
  const { claim } = await (await share.shareUpload(await form([["a.png", png()], ["b.jpg", base()]], bearer(code)), env)).json();
  const f = await share.claimFile(env, dev("up"), claim, 0);
  assert.equal(f.headers.get("content-type"), "image/png");
  assert.equal(f.headers.get("content-disposition"), "attachment");
  assert.equal(f.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual([...new Uint8Array(await f.arrayBuffer())], [...png()]);
  assert.equal(await status(share.claimFile(env, dev("up"), claim, 7)), 404);
  assert.equal(await status(share.getClaim(env, dev("noup"), claim)), 403, "only browsers that may upload");
  assert.equal(await status(share.getClaim(env, dev("up"), "nothex")), 404);
  await share.finishClaim(env, dev("up"), claim);
  assert.equal(env.BUCKET.store.size, 0);
  assert.equal(await status(share.getClaim(env, dev("up"), claim)), 404);

  const { claim: old } = await (await share.shareUpload(await form([["a.png", png()]], bearer(code)), env)).json();
  const { claim: fresh } = await (await share.shareUpload(await form([["b.png", png()]], bearer(code)), env)).json();
  env.DB.raw.prepare("UPDATE share_claims SET expires_at = 1 WHERE id = ?").run(old);
  assert.equal(await status(share.getClaim(env, dev("up"), old)), 404, "expired");
  assert.equal(await share.cleanup(env), 1);
  assert.deepEqual([...env.BUCKET.store.keys()], [`share/${fresh}/0`]);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM share_claims").get().n, 1);
});

test("the Shortcut download: 404 until it's been made, then an attachment named for the site", async () => {
  const { env } = await setup();
  assert.equal(await status(share.shortcut(env)), 404);
  await env.BUCKET.put(share.SHORTCUT_KEY, new Uint8Array([1, 2, 3]));
  const res = await share.shortcut(env);
  assert.equal(res.headers.get("content-type"), "application/octet-stream");
  assert.match(res.headers.get("content-disposition"), /^attachment; filename="Share to Smith Photos\.shortcut"/);
  const named = await share.shortcut({ ...env, SITE_SHORTCUT_NAME: "Send to Gran’s Album/../" });
  const cd = named.headers.get("content-disposition");
  assert.match(cd, /^attachment; filename="Send to Gran's Album\.\.\.shortcut"/, "an ASCII fallback");
  assert.equal(decodeURIComponent(cd.split("filename*=UTF-8''")[1]), "Send to Gran’s Album...shortcut", "the site's own name, nothing that could be a path");
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [1, 2, 3]);
});

test("each site's app has its own name and colour, and Android's share target points at the share endpoint", () => {
  const a = manifest({ SITE_TITLE: "Smith Photos" }), b = manifest({ SITE_TITLE: "Grandparents' Photos" });
  assert.equal(a.name, "Smith Photos");
  assert.equal(b.short_name, "Grandparents", "the first word, 12 characters at most");
  assert.equal(manifest({ SITE_TITLE: "Grandparents' Photos", SITE_SHORT_NAME: " Gran's Pics " }).short_name, "Gran's Pics", "SITE_SHORT_NAME wins");
  assert.notEqual(a.theme_color, b.theme_color, "a colour from the title");
  assert.equal(siteColor({ SITE_TITLE: "x", SITE_COLOR: "#123ABC" }), "#123abc");
  assert.equal(siteColor({ SITE_TITLE: "x", SITE_COLOR: "red" }), siteColor({ SITE_TITLE: "x" }), "only #rrggbb is taken");
  assert.equal(a.share_target.action, "/api/share-upload");
  assert.equal(a.share_target.method, "POST");
  assert.equal(a.share_target.enctype, "multipart/form-data");
  assert.ok(a.share_target.params.files[0].accept.includes("image/heic"));
  assert.deepEqual([...new Set(a.icons.map((i) => i.sizes))], ["192x192", "512x512"]);
  assert.ok(a.icons.some((i) => i.purpose === "maskable"));
});

test("the icon is a real PNG in the site's colour, with the picture inside the maskable safe zone", async () => {
  const color = "#3a6ff7", size = 64;
  const bytes = await encodePng(drawIcon(size, color), size, size);
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const dv = new DataView(bytes.buffer);
  assert.equal(dv.getUint32(16), size); assert.equal(dv.getUint32(20), size);
  const idatLen = dv.getUint32(33);
  const raw = inflateSync(bytes.subarray(41, 41 + idatLen));
  const at = (x, y) => [...raw.subarray(y * (size * 4 + 1) + 1 + x * 4, y * (size * 4 + 1) + 1 + x * 4 + 4)];
  assert.deepEqual(at(0, 0), [0x3a, 0x6f, 0xf7, 255], "corner: the site colour");
  assert.deepEqual(at(32, 44), [255, 255, 255, 255], "hills: white");
  const px = drawIcon(size, color);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const white = px[(y * size + x) * 4] !== 0x3a;
    if (white) assert.ok(Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) <= size * 0.4 + 1, `(${x}, ${y}) outside the safe zone`);
  }
  const res = await iconResponse({ SITE_TITLE: "x" }, 192, new Request("https://x/api/app/icon-192.png"));
  assert.equal(res.headers.get("content-type"), "image/png");
  assert.equal((await iconResponse({}, 99, new Request("https://x/"))).status, 404);
});

test("a site's own icons: served from its bucket once SITE_ICON is set, else the drawn one", async () => {
  const req = (s) => new Request(`https://x/api/app/icon-${s}.png`);
  const own = await encodePng(render(barn, 192, { letter: "P" }), 192, 192);
  const drawn = new Uint8Array(await (await iconResponse({ SITE_TITLE: "x" }, 192, req(192))).arrayBuffer());
  const env = { SITE_TITLE: "x", BUCKET: bucket() };
  await env.BUCKET.put(iconKey(192), own);
  await env.BUCKET.put(iconKey(512), own); // wrong size for 512
  await env.BUCKET.put(iconKey(180), new TextEncoder().encode("<svg onload=alert(1)>")); // not a PNG
  const body = async (r) => new Uint8Array(await r.arrayBuffer());
  assert.deepEqual(await body(await iconResponse(env, 192, req(192))), drawn, "without SITE_ICON the bucket isn't used");
  env.SITE_ICON = "1";
  const res = await iconResponse(env, 192, req(192));
  assert.equal(res.headers.get("content-type"), "image/png");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(await body(res), own, "the uploaded icon, byte for byte");
  for (const s of [512, 180, 32]) {
    const b = await body(await iconResponse(env, s, req(s)));
    assert.equal(new DataView(b.buffer).getUint32(16), s, `${s}: falls back to the drawn icon`);
    assert.notDeepEqual([...b.subarray(0, 5)], [...new TextEncoder().encode("<svg ")]);
  }
  assert.match(manifest(env).icons[0].src, /\?v=[0-9a-f]{6}-1$/, "a new SITE_ICON is a new icon address");
  assert.equal((await iconResponse(env, 16, req(16))).status, 200, "favicon sizes");
});

test("the barn design: the letter and fence stay inside the maskable safe circle; 16 px has no fence", () => {
  for (const size of [180, 192, 512]) {
    const [bg, pasture, ...front] = barn.shapes(size, { letter: "P" });
    assert.deepEqual([bg.color, pasture.color], [barn.COLORS.bg, barn.COLORS.pasture], "only the background and pasture run to the edges");
    for (const s of front) for (const p of s.polys) for (const [x, y] of p) assert.ok(Math.hypot(x - 0.5, y - 0.5) <= 0.4, `${size}: (${x}, ${y}) outside the safe zone`);
  }
  const px = render(barn, 64, { letter: "P" });
  assert.deepEqual([...px.subarray(0, 3)], [0x8e, 0x2f, 0x25], "barn red");
  assert.deepEqual([...px.subarray((63 * 64 + 32) * 4, (63 * 64 + 32) * 4 + 3)], [0x5e, 0x7a, 0x3a], "pasture at the bottom");
  const small = render(barn, 16, { letter: "P" });
  const fence = [...Array(256).keys()].some((i) => "#" + [0, 1, 2].map((k) => small[i * 4 + k].toString(16).padStart(2, "0")).join("").toUpperCase() === barn.COLORS.fence);
  assert.ok(!fence);
  assert.throws(() => render(barn, 64, { letter: "Q" }), /No outline/);
});

test("the iPhone Shortcut: in the Share Sheet, posts the input to this site with the code, asks for the code on import", async () => {
  const { shortcutPlist } = await import("../scripts/shortcut-plist.mjs");
  const p = shortcutPlist({ url: "https://photos.example", title: "Smith Photos" });
  assert.deepEqual(p.WFWorkflowTypes, ["ActionExtension"]);
  const ids = p.WFWorkflowActions.map((a) => a.WFWorkflowActionIdentifier.replace("is.workflow.actions.", ""));
  assert.deepEqual(ids, ["gettext", "repeat.each", "downloadurl", "getvalueforkey", "conditional", "setvariable", "conditional", "getvalueforkey", "alert", "exit", "conditional", "repeat.each", "url", "openurl"], "one photo per request, then open the claim");
  const [code, , post] = p.WFWorkflowActions;
  assert.equal(code.WFWorkflowActionIdentifier, "is.workflow.actions.gettext");
  assert.equal(code.WFWorkflowActionParameters.WFTextActionText, "", "no code in the file");
  assert.deepEqual(p.WFWorkflowImportQuestions.map((q) => [q.ActionIndex, q.ParameterKey]), [[0, "WFTextActionText"]]);
  const P = post.WFWorkflowActionParameters;
  assert.equal(P.WFURL.Value.string, "https://photos.example/api/share-upload?claim=￼");
  assert.equal(Object.values(P.WFURL.Value.attachmentsByRange)[0].VariableName, "Claim", "the next photos join the first one's claim");
  assert.equal(P.WFHTTPMethod, "POST");
  const [file] = P.WFFormValues.Value.WFDictionaryFieldValueItems;
  assert.equal(file.WFItemType, 5, "a file field");
  assert.equal(file.WFValue.WFSerializationType, "WFTokenAttachmentParameterState", "iOS aborts on a bare attachment here");
  assert.equal(file.WFValue.Value.Value.VariableName, "Repeat Item", "one photo per request");
  const [auth] = P.WFHTTPHeaders.Value.WFDictionaryFieldValueItems;
  assert.equal(auth.WFKey.Value.string, "Authorization");
  assert.equal(auth.WFValue.Value.string, "Bearer ￼");
  assert.deepEqual(Object.values(auth.WFValue.Value.attachmentsByRange)[0].OutputUUID, code.WFWorkflowActionParameters.UUID);
  assert.ok(!JSON.stringify(p).includes("fps_"), "no Share code anywhere");
});

test("the Shortcut sends one photo per request: ?claim= adds to its own waiting claim only", async () => {
  const { env, dev } = await setup();
  const { code } = await makeCode(env, dev("up"));
  const send = async (name, bytes, query = "", c = code) => (await share.shareUpload(await form([[name, bytes]], bearer(c), query), env)).json();
  const first = await send("IMG_1.JPG", base(), "?claim=");
  assert.equal(first.files, 1, "an empty claim starts one");
  const second = await send("IMG_2.HEIC", heic(), `?claim=${first.claim}`);
  assert.equal(second.claim, first.claim);
  assert.equal(second.files, 2);
  const claim = await (await share.getClaim(env, dev("up"), first.claim)).json();
  assert.deepEqual(claim.files.map((f) => [f.n, f.name, f.type]), [[0, "IMG_1.JPG", "jpeg"], [1, "IMG_2.HEIC", "heic"]]);
  assert.ok(env.BUCKET.store.has(`share/${first.claim}/1`));
  const row = env.DB.raw.prepare("SELECT bytes FROM share_claims WHERE id = ?").get(first.claim);
  assert.equal(row.bytes, base().length + heic().length);
  const other = (await makeCode(env, dev("other"))).code;
  assert.equal(await status(share.shareUpload(await form([["x.jpg", base()]], bearer(other), `?claim=${first.claim}`), env)), 404, "not another browser's claim");
  assert.equal(await status(share.shareUpload(await form([["x.jpg", base()]], bearer(code), "?claim=nope"), env)), 404);
  env.DB.raw.prepare("UPDATE share_claims SET files = ? WHERE id = ?").run(JSON.stringify(Array.from({ length: share.MAX_FILES }, (_, n) => ({ n, name: `${n}.jpg`, type: "jpeg", size: 1 }))), first.claim);
  assert.equal(await status(share.shareUpload(await form([["x.jpg", base()]], bearer(code), `?claim=${first.claim}`), env)), 413, `at most ${share.MAX_FILES} in a claim`);
});
