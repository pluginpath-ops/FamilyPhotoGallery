#!/usr/bin/env node
// Fill a TEST site with sample photos and data from a manifest, or empty it again. Meant for a throwaway site you own
// (for example a public "build in public" test site); `reset` deletes every photo, person, album and family link on it.
//
//   node scripts/seed-site.mjs seed  --url https://test.example.com --manifest data/manifest.json
//   node scripts/seed-site.mjs reset --url https://test.example.com --yes
//   ... --only upload|details|family     run one step of `seed`
//   ... --limit 5                        upload only the first 5 files (to try it)
//   Password: the site's ADMIN password in the environment variable ADMIN_PASSWORD (never on the command line). The sign-in is
//   saved and reused on later runs (scripts/script-login.mjs), so ADMIN_PASSWORD is needed only when it has to sign in again.
//   node scripts/seed-site.mjs --forget-login --url https://test.example.com    deletes the saved sign-in
//
// How it works: the photos go in through the app's own Upload page, driven in a real Chrome (so the browser-side work the
// app does, such as removing camera data, making the copies and fingerprints, runs as it does for a person). The details,
// albums and family links are then set through the same API the app uses. Progress is kept in <manifest>.state.json, so a
// run that stops can simply be started again; `reset` removes it.
//
// Needs: Google Chrome installed, and playwright-core (not a dependency of this project):  npm i --no-save playwright-core
// (or set PLAYWRIGHT_CORE to the path of a playwright-core you already have).
//
// manifest.json (everything outside this repository; the repository holds no photos or personal details):
//   { "files": "files",                 folder of the photo files, relative to the manifest
//     "gedcom": "family.ged",           optional: a family tree to import (people appear without photos)
//     "friends": [["Ann", "Bo", "label"]],   optional: friend links between people (names as in the tree or photos)
//     "photos": [ { "file": "a.jpg", "date_text": "June 1997", "place": "...", "city": "...", "state": "...", "country": "...",
//                   "geo": { "lat": 1, "lng": 2 }, "caption": "...", "people": ["Name"], "tags": ["tag"], "albums": ["Album"] } ] }
//   Fields left out are left as the upload filled them (for example from the file's camera data).
import { readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { apiClient, listPeople, seedDetails, seedFamily } from "./seed-lib.mjs";
import { scriptLogin, forgetLoginAndSay } from "./script-login.mjs";
import { SCRIPT_DEVICE_NAMES } from "../src/script-devices.js";

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const flag = (n) => args.includes(`--${n}`);
const die = (m) => { console.error(m); process.exit(1); };
const url = (opt("url") || "").replace(/\/$/, "");
const LOGIN_NAME = SCRIPT_DEVICE_NAMES.seedSite;
if (flag("forget-login") && /^https?:\/\//.test(url)) { await forgetLoginAndSay(url, LOGIN_NAME); process.exit(0); }
if (!["seed", "reset"].includes(cmd) || !/^https?:\/\//.test(url)) die("Usage: node scripts/seed-site.mjs seed|reset --url https://site --manifest manifest.json   (see the top of this file)\n       node scripts/seed-site.mjs --forget-login --url https://site   (delete the saved sign-in)");
const password = () => process.env.ADMIN_PASSWORD || die("Set ADMIN_PASSWORD in the environment (the site's admin password).");

// ---------- the API, signed in as admin ----------
const api = apiClient(url);
async function signIn() {
  if (api.cookie) return;
  const r = await scriptLogin({ url, name: LOGIN_NAME, admin: true, password });
  if (!r.me?.is_admin) die("Signed in, but not as admin: is ADMIN_PASSWORD the admin password?");
  api.cookie = r.cookie;
}
const photoIds = async () => (await api("/api/photos?sort=added")).photos.map((r) => r[0]);

// ---------- reset ----------
async function reset() {
  if (!flag("yes")) die(`This deletes EVERY photo, person, album and family link on ${url}. Add --yes to go ahead.`);
  await signIn();
  const all = (await api("/api/photos?sort=added&trash=1")).photos.map((r) => r[0]);
  const rows = new Set([...all, ...(await photoIds())]);
  console.log(`Deleting ${rows.size} photos…`);
  for (const id of rows) {
    await api(`/api/admin/photos/${id}/restore`, { method: "POST" }).catch(() => {}); // make sure it is a normal photo first
    await api(`/api/photos/${id}/edit`, { method: "POST", body: { deleted: { value: true } } });
    await api(`/api/admin/photos/${id}/purge`, { method: "POST", body: { confirm: true } });
  }
  const col = await api("/api/collections");
  for (const a of col.albums) await api(`/api/albums/${a.id}/delete`, { method: "POST" });
  for (const g of col.groups || []) await api(`/api/groups/${g.id}/delete`, { method: "POST" });
  for (const p of await listPeople(api)) await api(`/api/people/${p.id}/delete`, { method: "POST" }).catch((e) => console.log("person", p.id, e.message));
  const left = (await photoIds()).length;
  rmSync(`${resolve(opt("manifest") || "seed")}.state.json`, { force: true });
  console.log(`Done. ${left} photos left.`);
}

// ---------- seed ----------
const manifestPath = resolve(opt("manifest") || "manifest.json");
let manifest, base, state;
const statePath = () => `${manifestPath}.state.json`;
const save = () => writeFileSync(statePath(), JSON.stringify(state, null, 1));

async function upload() {
  let chromium;
  try { ({ chromium } = await import(process.env.PLAYWRIGHT_CORE || "playwright-core")); } catch { die("Needs playwright-core: npm i --no-save playwright-core (or set PLAYWRIGHT_CORE)."); }
  const browser = await chromium.launch({ channel: "chrome", headless: !flag("headed") });
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("  page error:", e.message));
  // The browser uses the script's own (saved) sign-in, so it is the same device as the API calls, not a new one each run.
  await signIn();
  await context.addCookies(api.cookie.split("; ").map((c) => { const i = c.indexOf("="); return { name: c.slice(0, i), value: c.slice(i + 1), url }; }));
  await page.goto(url + "/");
  let todo = manifest.photos.filter((p) => !state.ids[p.file]);
  if (opt("limit")) todo = todo.slice(0, Number(opt("limit")));
  console.log(`Uploading ${todo.length} of ${manifest.photos.length} photos…`);
  for (const p of todo) {
    const before = new Set(await photoIds());
    await page.goto(url + "/");
    await page.waitForTimeout(1500);
    await page.evaluate(() => { location.hash = "#/upload"; }); // a fresh page, so the previous file's list is gone
    const input = page.locator('input[type="file"]');
    await input.waitFor({ state: "attached", timeout: 30000 });
    await input.setInputFiles(join(base, manifest.files || "files", p.file));
    // Wait for it to finish; a possible duplicate asks, and a seed file that is meant to be a near-copy is kept ("Upload anyway").
    const t0 = Date.now();
    for (;;) {
      const summary = (await page.locator(".up-summary p").first().textContent().catch(() => "")) || "";
      if (/1 (uploaded|skipped|failed)/.test(summary) && !/to go/.test(summary)) break;
      const keepBoth = page.getByRole("button", { name: "Upload anyway, keep both" });
      if (await keepBoth.isVisible().catch(() => false)) await keepBoth.click();
      if (Date.now() - t0 > 180000) throw new Error(`Timed out on ${p.file}: ${summary}`);
      await page.waitForTimeout(500);
    }
    await page.waitForTimeout(800);
    const now = await photoIds();
    const fresh = now.filter((id) => !before.has(id));
    if (fresh.length === 1) { state.ids[p.file] = fresh[0]; console.log(`  ${p.file} → #${fresh[0]}`); }
    else console.log(`  ${p.file}: ${fresh.length ? "several new" : "nothing new (skipped as a copy, or failed)"}`);
    save();
  }
  await browser.close();
}

async function details() {
  const n = await seedDetails(api, manifest, state.ids);
  console.log(`Details set on ${n.photos} photos, ${n.albums} albums.`);
}

async function family() {
  const n = await seedFamily(api, manifest, base);
  if (n) console.log(`Family: ${n.people} people, ${n.links} links.`);
}

async function seed() {
  if (!existsSync(manifestPath)) die(`No manifest at ${manifestPath}`);
  manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  base = dirname(manifestPath);
  state = existsSync(statePath()) ? JSON.parse(readFileSync(statePath(), "utf8")) : { ids: {} };
  await signIn();
  const only = opt("only");
  if (!only || only === "upload") await upload();
  if (!only || only === "family") await family(); // before details, so photos' people resolve to the tree's dogs by name
  if (!only || only === "details") await details();
  console.log("Seeded. Passwords, photos and the manifest stay outside the repository.");
}

await (cmd === "reset" ? reset() : seed());
