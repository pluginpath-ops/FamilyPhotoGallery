#!/usr/bin/env node
// Read-only smoke test of a deployed site, run by hand (or by an agent) after a deploy:
//
//   SMOKE_PASSWORD=... npm run smoke -- --url https://test.example.com --allow-url https://test.example.com \
//        [--title "Expected Site Title"] [--commit <sha>] [--no-login]
//
//   --url        the site to test.
//   --allow-url  the ONE site this script may touch (env SMOKE_ALLOWED_URL). If --url's origin differs, it refuses to start.
//   --title      expected /api/site title (env SMOKE_EXPECTED_TITLE); not checked when left out.
//   --no-login   skip the checks that need the contributor password (env SMOKE_PASSWORD).
//   --forget-login  delete this script's saved sign-in for --url and stop.
//   Exit code 1 if any check fails.
//
// It only reads: GETs, one deliberately wrong sign-in (must be refused), one real sign-in, and one unauthenticated
// share-upload (must be refused). It never uploads, edits or deletes a photo. The real sign-in sends the cookie saved by the
// last run (scripts/script-login.mjs), so the site reuses that device; only the first run, or a run after --forget-login,
// adds a row ("Smoke test script") to the site's list of devices. That, and the device's name, is all it writes.
import { appendFileSync } from "node:fs";
import { scriptLogin, forgetLoginAndSay } from "./script-login.mjs";
import { SCRIPT_DEVICE_NAMES } from "../src/script-devices.js";
import { assertAllowedUrl, checkPng, checkSiteInfo, checkManifest, checkServiceWorker, checkPhotoList, checkUploadBatches, checkShareCodes, summaryMarkdown } from "./smoke-lib.mjs";

const args = process.argv.slice(2);
const opt = (n, env) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : env ? process.env[env] : undefined; };
const die = (m) => { console.error(m); process.exit(1); };

const LOGIN_NAME = SCRIPT_DEVICE_NAMES.smoke;
if (args.includes("--forget-login")) {
  if (!/^https?:\/\//.test(opt("url") || "")) die("--forget-login needs --url <site>.");
  await forgetLoginAndSay(opt("url"), LOGIN_NAME);
  process.exit(0);
}
let origin;
try { origin = assertAllowedUrl(opt("url"), opt("allow-url", "SMOKE_ALLOWED_URL")); } catch (e) { die(e.message); }
const title = opt("title", "SMOKE_EXPECTED_TITLE");
const commit = opt("commit");
const password = process.env.SMOKE_PASSWORD;
const login = !args.includes("--no-login");
if (login && !password) die("Set SMOKE_PASSWORD (the test site's contributor password) or pass --no-login.");

let cookie = "";
const call = async (path, { method = "GET", body, headers = {}, auth = true } = {}) => {
  const res = await fetch(origin + path, {
    method, redirect: "manual", signal: AbortSignal.timeout(30000),
    headers: { "x-requested-with": "photos", ...(auth && cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.getSetCookie?.() || [];
  if (auth && set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  return res;
};

const results = [];
async function check(name, fn) {
  try {
    const detail = await fn();
    if (detail instanceof Error) throw detail;
    results.push({ name, ok: true, detail: detail || "" });
  } catch (e) {
    results.push({ name, ok: false, detail: e.message });
  }
  const r = results.at(-1);
  console.log(`${r.ok ? "ok  " : "FAIL"} ${name}${r.detail ? `: ${r.detail}` : ""}`);
}
const expect = (res, ...statuses) => { if (!statuses.includes(res.status)) throw new Error(`HTTP ${res.status}, expected ${statuses.join(" or ")}`); };
const problem = (msg) => { if (msg) throw new Error(msg); };
const json = async (res) => { try { return await res.json(); } catch { throw new Error("response is not JSON"); } };

await check("home page loads", async () => { const r = await call("/", { auth: false }); expect(r, 200); if (!/html/.test(r.headers.get("content-type") || "")) throw new Error("not HTML"); });
await check("site info has the expected title", async () => { const r = await call("/api/site", { auth: false }); expect(r, 200); problem(checkSiteInfo(await json(r), title)); });
await check("manifest is served", async () => { const r = await call("/api/app/manifest.webmanifest", { auth: false }); expect(r, 200); problem(checkManifest(await json(r))); });
await check("service worker is served", async () => { const r = await call("/sw.js", { auth: false }); expect(r, 200); problem(checkServiceWorker(r.headers.get("content-type"), await r.text())); });
for (const size of [180, 192, 512]) {
  await check(`icon ${size} is a PNG`, async () => { const r = await call(`/api/app/icon-${size}.png`, { auth: false }); expect(r, 200); problem(checkPng(new Uint8Array(await r.arrayBuffer()), size)); });
}
await check("share-upload refuses a caller with no sign-in", async () => { const r = await call("/api/share-upload", { method: "POST", auth: false, headers: { accept: "application/json" } }); expect(r, 401); });
await check("a photo list needs sign-in or is view-only, never a server error", async () => { const r = await call("/api/photos", { auth: false }); if (r.status >= 500) throw new Error(`HTTP ${r.status}`); return `HTTP ${r.status}`; });
await check("a wrong password is rejected", async () => { const r = await call("/api/login", { method: "POST", auth: false, body: { password: `wrong-${Date.now()}` } }); expect(r, 401); });

if (login) {
  let signedIn = false;
  // Always a real sign-in with the password (that is what this checks), sent with the saved cookie so the device is reused.
  await check("contributor sign-in works", async () => { ({ cookie } = await scriptLogin({ url: origin, name: LOGIN_NAME, password, signIn: true })); signedIn = true; });
  if (signedIn) {
    // A freshly signed-in device is "pending" until the admin trusts it (unless the site lets everyone upload), so being unable to upload is normal here.
    await check("signed in (the family password was accepted)", async () => { const r = await call("/api/me"); expect(r, 200); const me = await json(r); return me.can_upload ? "can upload" : "new device, can't upload yet (normal)"; });
    let firstId;
    await check("photo list is not empty", async () => { const r = await call("/api/photos"); expect(r, 200); const j = await json(r); problem(checkPhotoList(j)); firstId = j.photos[0][0]; return `${j.photos.length} photos`; });
    if (firstId) await check("one photo's details load", async () => { expect(await call(`/api/photos/${firstId}`), 200); });
    await check("upload batches respond", async () => { const r = await call("/api/upload-batches"); expect(r, 200); problem(checkUploadBatches(await json(r))); });
    await check("share codes respond (or refuse a device that can't upload yet)", async () => { const r = await call("/api/share/codes"); expect(r, 200, 403); if (r.status === 200) problem(checkShareCodes(await json(r))); return `HTTP ${r.status}`; });
    await check("iPhone Shortcut route responds", async () => { const r = await call("/api/share/shortcut", { method: "HEAD", auth: false }); expect(r, 200, 404); return `HTTP ${r.status}`; });
  }
}

const failed = results.filter((r) => !r.ok);
const md = summaryMarkdown({ url: origin, commit, results });
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");
if (failed.length) { console.error(`\n${failed.length} of ${results.length} checks failed against ${origin}:\n${failed.map((f) => `  - ${f.name}: ${f.detail}`).join("\n")}`); process.exit(1); }
console.log(`\nAll ${results.length} checks passed against ${origin}.`);
