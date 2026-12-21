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
import { parseGedcom, decodeGedcom, sourceTag } from "../public/js/lib/gedcom.js";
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
let cookie = "";
async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(url + path, { method, headers: { "x-requested-with": "photos", cookie, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const set = res.headers.getSetCookie?.() || [];
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.status === 204 ? null : res.json();
}
async function signIn() {
  if (cookie) return;
  const r = await scriptLogin({ url, name: LOGIN_NAME, admin: true, password });
  if (!r.me?.is_admin) die("Signed in, but not as admin: is ADMIN_PASSWORD the admin password?");
  cookie = r.cookie;
}
const listPeople = async () => { const r = await api("/api/people"); return r.people || r; };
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
  for (const p of await listPeople()) await api(`/api/people/${p.id}/delete`, { method: "POST" }).catch((e) => console.log("person", p.id, e.message));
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
  await context.addCookies(cookie.split("; ").map((c) => { const i = c.indexOf("="); return { name: c.slice(0, i), value: c.slice(i + 1), url }; }));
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
  const albums = new Map((await api("/api/collections")).albums.map((a) => [a.name, a.id]));
  const members = new Map();
  for (const p of manifest.photos) {
    const id = state.ids[p.file];
    if (!id) continue;
    const e = {};
    for (const f of ["date_text", "place", "city", "state", "country", "caption"]) if (p[f]) e[f] = { value: p[f] };
    if (p.geo) e.geo = { value: p.geo };
    if (p.people?.length) e.people = { add: p.people.map((name) => ({ name })) };
    if (p.tags?.length) e.tags = { add: p.tags };
    if (Object.keys(e).length) await api(`/api/photos/${id}/edit`, { method: "POST", body: e });
    for (const a of p.albums || []) members.set(a, [...(members.get(a) || []), id]);
  }
  for (const [name, ids] of members) {
    if (!albums.has(name)) albums.set(name, (await api("/api/albums", { method: "POST", body: { name } })).id);
    await api(`/api/albums/${albums.get(name)}/photos`, { method: "POST", body: { add: ids } });
  }
  console.log(`Details set on ${Object.keys(state.ids).length} photos, ${members.size} albums.`);
}

async function family() {
  if (!manifest.gedcom) return;
  const { text } = decodeGedcom(new Uint8Array(readFileSync(join(base, manifest.gedcom))));
  const g = parseGedcom(text), tag = sourceTag(g);
  const existing = new Map((await listPeople()).map((p) => [p.name.toLowerCase(), p.id]));
  const people = g.people.map((p) => ({ ref: p.ref, ...(existing.has(p.name.toLowerCase()) ? { id: existing.get(p.name.toLowerCase()) } : { name: p.name, aliases: p.aliases.join(", ") }), born: p.born, died: p.died, sex: p.sex }));
  const batch = `ged-${Date.now().toString(36)}-seed`, ids = {};
  for (let i = 0; i < people.length; i += 50) Object.assign(ids, (await api("/api/admin/family/import/people", { method: "POST", body: { batch, tag, people: people.slice(i, i + 50) } })).ids);
  const links = g.links.map((l) => ({ ...l, a: ids[l.a], b: ids[l.b] })).filter((l) => l.a && l.b && l.a !== l.b);
  let made = 0;
  for (let i = 0; i < links.length; i += 50) {
    const r = await api("/api/admin/family/import/links", { method: "POST", body: { batch, links: links.slice(i, i + 50) } });
    made += r.changed;
    for (const s of r.skipped) console.log("  link skipped:", s.why);
  }
  const byName = new Map((await listPeople()).map((p) => [p.name.toLowerCase(), p.id]));
  for (const [a, b, label] of manifest.friends || []) {
    const [x, y] = [byName.get(a.toLowerCase()), byName.get(b.toLowerCase())];
    if (x && y) await api("/api/family/links", { method: "POST", body: { kind: "friend", a: x, b: y, label } });
    else console.log(`  friend link skipped (no such person): ${a} / ${b}`);
  }
  console.log(`Family: ${people.length} people, ${made} links.`);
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
