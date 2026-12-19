// Sharing photos into the site from a phone's Share Sheet.
//
// A Worker has too little CPU to strip, resize and fingerprint photos, which the uploading browser does (public/js/upload.js).
// So nothing shared is stored as a photo here. Instead:
//   Android  the installed site (manifest + public/sw.js) receives the share in its Service Worker, which keeps the files
//            on the phone and opens the Upload page; the Worker isn't involved. If the Service Worker isn't running yet,
//            the share reaches POST /api/share-upload below with the browser's cookie, like the Shortcut.
//   iPhone   the Shortcut (scripts/build-shortcut.mjs) sends the photos to POST /api/share-upload with a Share code.
//            They wait in R2 under share/<claim id>/ (a "claim") for up to CLAIM_HOURS, untouched. The answer's claim
//            link opens the Upload page, which fetches them into the normal upload (same checks, duplicates, album
//            choice) and then deletes them here.
import { HttpError, json, body, randomId, hex } from "./util.js";
import { readSession, requireDevice, loadDevice, requireUploader } from "./auth.js";
import { sniff, MIME } from "../public/js/lib/formats.js";
import { shortcutName } from "./webapp.js";

export const CLAIM_HOURS = 24;
export const MAX_FILES = 50;                       // the Upload page's limit for a phone at once
export const MAX_REQUEST = 40 * 1024 * 1024;       // a request is read into memory (formData), and a Worker has 128 MB
export const MAX_PENDING = 300 * 1024 * 1024;      // waiting (not yet taken) per browser
export const MAX_CLAIMS = 20;                      // waiting claims per browser
export const MAX_CODES = 10;                       // active Share codes per browser
const CODE_PREFIX = "fps_";
const CLAIM_RE = /^[0-9a-f]{32}$/;
const TYPES = ["jpeg", "heic", "png", "gif", "webp", "avif"];
const LEFT_OUT = "Only photos (JPEG, HEIC, PNG, GIF, WebP or AVIF) can be shared here.";

const sha256Hex = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
/** A file name without any folder part, control characters or more than 120 characters. */
export const cleanName = (name, n) => String(name || "").split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(-120) || `shared-${n + 1}`;

// ---------- Share codes ----------
/** POST /api/share/codes { label } -> { id, code }: a new code for this browser. The code is shown once and only its hash kept. */
export async function createCode(request, env, device) {
  requireUploader(device);
  const label = String((await body(request)).label || "").trim().replace(/\s+/g, " ").slice(0, 60) || null;
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM share_codes WHERE device_id = ? AND revoked_at IS NULL").bind(device.id).first();
  if (n >= MAX_CODES) throw new HttpError(400, `This browser already has ${MAX_CODES} Share codes. Turn one off first.`);
  const code = CODE_PREFIX + randomId(20);
  const row = await env.DB.prepare("INSERT INTO share_codes (device_id, hash, label) VALUES (?, ?, ?) RETURNING id").bind(device.id, await sha256Hex(code), label).first();
  return json({ id: row.id, code });
}

/** GET /api/share/codes -> { codes: [{ id, label, created_at, last_used }] }: this browser's active codes. */
export async function listCodes(env, device) {
  requireUploader(device);
  const { results } = await env.DB.prepare("SELECT id, label, created_at, last_used FROM share_codes WHERE device_id = ? AND revoked_at IS NULL ORDER BY id DESC").bind(device.id).all();
  return json({ codes: results });
}

/** POST /api/share/codes/:id/revoke — by the browser that made it, or the admin. */
export async function revokeCode(env, device, id) {
  const row = await env.DB.prepare("SELECT device_id FROM share_codes WHERE id = ?").bind(id).first();
  if (!row || (row.device_id !== device.id && !device.is_admin)) throw new HttpError(404, "No such Share code");
  await env.DB.prepare("UPDATE share_codes SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL").bind(id).run();
  return json({ ok: true });
}

/** The device a Share code acts for, or a 401. The code's browser must still exist, not be blocked, and be allowed to upload. */
async function deviceForCode(env, code) {
  if (!code.startsWith(CODE_PREFIX)) throw new HttpError(401, "That Share code isn't right. Make a new one on the site's Upload page.");
  const row = await env.DB.prepare("SELECT id, device_id, last_used FROM share_codes WHERE hash = ? AND revoked_at IS NULL").bind(await sha256Hex(code)).first();
  if (!row) throw new HttpError(401, "That Share code isn't right, or has been turned off. Make a new one on the site's Upload page.");
  const device = await loadDevice(env, row.device_id);
  if (!row.last_used || Date.now() - Date.parse(row.last_used.replace(" ", "T") + "Z") > 10 * 60 * 1000) {
    await env.DB.prepare("UPDATE share_codes SET last_used = datetime('now') WHERE id = ?").bind(row.id).run();
  }
  return device;
}

// ---------- POST /api/share-upload ----------
/**
 * Who is sharing: a Share code (Authorization: Bearer …, the Shortcut) or the signed-in browser's cookie (the Android
 * share when the Service Worker isn't running). This route can't ask for the X-Requested-With header (a share from the
 * phone is a plain form post), so a cookie is only taken from a request the browser itself says didn't come from
 * another site (Sec-Fetch-Site none or same-origin). The cookie is SameSite=Lax, so another site's form wouldn't carry it
 * anyway; this is a second lock.
 */
async function sharer(request, env) {
  const auth = request.headers.get("authorization") || "";
  const m = /^Bearer\s+(\S+)$/i.exec(auth);
  if (m) return { device: await deviceForCode(env, m[1]), viaCode: true };
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "none" && site !== "same-origin") throw new HttpError(403, "Sharing from another website isn't allowed.");
  if (!site) {
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin) throw new HttpError(403, "Sharing from another website isn't allowed.");
  }
  if (!(await readSession(request, env))?.d) throw new HttpError(401, "Sign in on this site first, then share again.");
  const device = await requireDevice(request, env);
  return { device, viaCode: false };
}

/** Does the caller want JSON (the Shortcut, scripts) rather than to be sent on to the Upload page (a browser's share)? */
const wantsJson = (request, viaCode) => viaCode || (request.headers.get("accept") || "").includes("application/json") || new URL(request.url).searchParams.has("json");
const toUpload = (url, params) => new Response(null, { status: 303, headers: { location: `${url.origin}/#/upload?${new URLSearchParams(params)}`, "cache-control": "no-store" } });

/**
 * POST /api/share-upload[?claim=<id>] (multipart/form-data; every file field is taken, whatever its name) — keep the
 * photos for the Upload page. With ?claim= they join that claim (the same browser's, still waiting): the Shortcut sends
 * one photo per request, because Shortcuts puts only the first of several files in a form field. Answers JSON { claim, claim_url, files, left_out, expires_at } for the Shortcut, or sends a browser on
 * to #/upload?claim=<id>. Problems are JSON { error } with a status, or #/upload?share_error=<message> for a browser.
 */
export async function shareUpload(request, env, ctx) {
  const url = new URL(request.url);
  let viaCode = /^Bearer\s/i.test(request.headers.get("authorization") || "");
  try {
    const { device, viaCode: v } = await sharer(request, env);
    viaCode = v;
    requireUploader(device);
    ctx?.waitUntil?.(cleanup(env).catch(() => {}));
    const out = await stage(request, env, device, url.searchParams.get("claim") || "");
    if (wantsJson(request, viaCode)) return json({ ...out, claim_url: `${url.origin}/#/upload?claim=${out.claim}` });
    return toUpload(url, { claim: out.claim });
  } catch (e) {
    if (!(e instanceof HttpError) || wantsJson(request, viaCode)) throw e;
    return toUpload(url, { share_error: e.message });
  }
}

async function stage(request, env, device, addTo = "") {
  // formData() reads the whole request into memory, so its size must be known (and capped) before that.
  const len = Number(request.headers.get("content-length"));
  if (!len) throw new HttpError(411, "Send the photos with a Content-Length.");
  if (len > MAX_REQUEST) throw new HttpError(413, `That's too much at once (more than ${MAX_REQUEST >> 20} MB). Share fewer photos at a time.`);
  if (!/^multipart\/form-data/i.test(request.headers.get("content-type") || "")) throw new HttpError(415, "Send the photos as multipart/form-data.");
  let form;
  try { form = await request.formData(); } catch { throw new HttpError(400, "Couldn't read the shared files."); }
  const files = [...form.values()].filter((v) => typeof v === "object" && v && typeof v.arrayBuffer === "function");
  if (!files.length) throw new HttpError(400, "Nothing was shared. Choose some photos, then Share.");
  if (files.length > MAX_FILES) throw new HttpError(413, `That's ${files.length} photos. Share up to ${MAX_FILES} at a time.`);
  const keep = [], left = [];
  let total = 0;
  for (const [i, f] of files.entries()) {
    const bytes = new Uint8Array(await f.arrayBuffer());
    const type = sniff(bytes.subarray(0, 4096));
    const name = cleanName(f.name, i);
    if (!TYPES.includes(type)) { left.push(name); continue; }
    total += bytes.length;
    keep.push({ name, type, bytes });
  }
  if (total > MAX_REQUEST) throw new HttpError(413, `That's too much at once (more than ${MAX_REQUEST >> 20} MB). Share fewer photos at a time.`);
  if (!keep.length) throw new HttpError(415, LEFT_OUT);
  const now = Date.now();
  // Adding to a claim: only this browser's own, still waiting (the id alone isn't enough to add to someone else's).
  let row = null;
  if (addTo) {
    row = CLAIM_RE.test(addTo) && await env.DB.prepare("SELECT * FROM share_claims WHERE id = ? AND device_id = ? AND expires_at > ?").bind(addTo, device.id, now).first();
    if (!row) throw new HttpError(404, "The photos shared before these aren't waiting any more. Share them all again.");
  }
  const before = row ? JSON.parse(row.files) : [];
  if (before.length + keep.length > MAX_FILES) throw new HttpError(413, `That's more than ${MAX_FILES} photos. Share up to ${MAX_FILES} at a time.`);
  const pending = await env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS b FROM share_claims WHERE device_id = ? AND expires_at > ?").bind(device.id, now).first();
  if ((!row && pending.n >= MAX_CLAIMS) || pending.b + total > MAX_PENDING) {
    throw new HttpError(429, "There are already lots of shared photos waiting. Open the site's Upload page to add them first.");
  }
  const claim = row ? row.id : randomId(16);
  const start = before.reduce((m, f) => Math.max(m, f.n + 1), 0);
  const added = keep.map((f, i) => ({ n: start + i, name: f.name, type: f.type, size: f.bytes.length }));
  const keys = added.map((f) => `share/${claim}/${f.n}`);
  try {
    await Promise.all(keep.map((f, i) => env.BUCKET.put(keys[i], f.bytes, { httpMetadata: { contentType: MIME[f.type] } })));
  } catch (e) {
    await env.BUCKET.delete(keys).catch(() => {});
    throw new HttpError(500, "Couldn't keep the shared photos. Try again.");
  }
  const list = before.concat(added);
  let expires;
  if (row) {
    // The files list is rewritten whole: the Shortcut sends one request after another, never two at once.
    expires = row.expires_at;
    await env.DB.prepare("UPDATE share_claims SET bytes = bytes + ?, files = ? WHERE id = ? AND device_id = ?").bind(total, JSON.stringify(list), claim, device.id).run();
  } else {
    expires = now + CLAIM_HOURS * 3600 * 1000;
    await env.DB.prepare("INSERT INTO share_claims (id, device_id, created_at, expires_at, bytes, files) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(claim, device.id, now, expires, total, JSON.stringify(list)).run();
  }
  return { claim, files: list.length, left_out: left, expires_at: new Date(expires).toISOString() };
}

// ---------- the Upload page takes a claim ----------
/**
 * A claim that hasn't expired. Anyone who may upload can take it: the claim id is a 128-bit secret that only the sender
 * was given, and it's often opened in a different browser than the one whose code sent it (the Shortcut, then Safari).
 */
async function liveClaim(env, device, id) {
  requireUploader(device);
  if (!CLAIM_RE.test(id)) throw new HttpError(404, "These shared photos aren't here any more.");
  const row = await env.DB.prepare("SELECT * FROM share_claims WHERE id = ? AND expires_at > ?").bind(id, Date.now()).first();
  if (!row) throw new HttpError(404, `These shared photos aren't here any more (they're kept for ${CLAIM_HOURS} hours). Share them again.`);
  return row;
}

/** GET /api/share/claims/:id -> { files: [{ n, name, type, size }], expires_at } */
export async function getClaim(env, device, id) {
  const row = await liveClaim(env, device, id);
  return json({ files: JSON.parse(row.files), expires_at: new Date(row.expires_at).toISOString() });
}

/** GET /api/share/claims/:id/:n — one file's bytes, as a download (never shown as a page). */
export async function claimFile(env, device, id, n) {
  const row = await liveClaim(env, device, id);
  const f = JSON.parse(row.files).find((x) => x.n === n);
  const obj = f && (await env.BUCKET.get(`share/${id}/${n}`));
  if (!obj) throw new HttpError(404, "That shared photo isn't here any more.");
  return new Response(obj.body, { headers: {
    "content-type": MIME[f.type], "content-length": String(obj.size), "content-disposition": "attachment",
    "x-content-type-options": "nosniff", "cache-control": "no-store",
  } });
}

/** POST /api/share/claims/:id/done — the Upload page has them: delete them here. */
export async function finishClaim(env, device, id) {
  const row = await liveClaim(env, device, id);
  await dropClaims(env, [row]);
  return json({ ok: true });
}

async function dropClaims(env, rows) {
  if (!rows.length) return;
  const keys = rows.flatMap((r) => JSON.parse(r.files).map((f) => `share/${r.id}/${f.n}`));
  for (let i = 0; i < keys.length; i += 1000) await env.BUCKET.delete(keys.slice(i, i + 1000));
  await env.DB.prepare("DELETE FROM share_claims WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(rows.map((r) => r.id))).run();
}

/** Delete expired claims (oldest first, up to `limit`). Run on each share, and daily if the site has the cron trigger. */
export async function cleanup(env, now = Date.now(), limit = 50) {
  const { results } = await env.DB.prepare("SELECT id, files FROM share_claims WHERE expires_at <= ? ORDER BY expires_at LIMIT ?").bind(now, limit).all();
  await dropClaims(env, results);
  return results.length;
}

// ---------- the iPhone Shortcut file ----------
/** Where scripts/build-shortcut.mjs puts this site's signed Shortcut in the site's own bucket. */
export const SHORTCUT_KEY = "app/share.shortcut";

/** GET /api/share/shortcut — this site's signed Shortcut, as a download. Public: it holds the site's address and name, no secret. */
export async function shortcut(env, method = "GET") {
  const obj = method === "HEAD" ? await env.BUCKET.head(SHORTCUT_KEY) : await env.BUCKET.get(SHORTCUT_KEY);
  if (!obj) throw new HttpError(404, "The iPhone Shortcut for this site hasn't been made yet. Ask the admin to run npm run shortcut.");
  const name = `${shortcutName(env)}.shortcut`;
  return new Response(method === "HEAD" ? null : obj.body, { headers: {
    "content-type": "application/octet-stream",
    // filename= must be plain ASCII (a fallback); browsers take the real name from filename*.
    "content-disposition": `attachment; filename="${name.replace(/[’]/g, "'").replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    "x-content-type-options": "nosniff", "cache-control": "no-cache",
  } });
}
