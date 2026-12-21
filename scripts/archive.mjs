#!/usr/bin/env node
// Mirror the whole family photo archive into a local folder, with metadata written into every file.
//
//   npm run archive -- ~/Pictures/family-archive
//   npm run archive -- ~/Pictures/family-archive --url http://localhost:8787
//   npm run archive -- ~/Pictures/family-archive --skip-raw        (photos only: leave out the RAW files kept beside them)
//
// Layout:  <dest>/<decade or "undated">/<descriptive-name>.jpg  +  <descriptive-name>.cr2 (the RAW beside it, if it has one)  +  metadata.json  +  metadata.csv
// Re-running only downloads new photos and photos whose metadata changed, and moves renamed files.
// It signs in with the ADMIN password (asked for at a hidden prompt, or from PHOTOS_ADMIN_PASSWORD) once, and reuses that sign-in
// on later runs (scripts/script-login.mjs). `--forget-login --url <site>` deletes the saved sign-in.
import { mkdir, writeFile, readFile, rename, unlink, stat } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { join, resolve, dirname } from "node:path";
import { createInterface } from "node:readline";
import { photoFilename, toCsv, EXPORT_COLUMNS, SOURCE_COLUMNS } from "../public/js/lib/names.js";
import { decadeOf } from "../public/js/lib/dates.js";
import { scriptLogin, forgetLoginAndSay } from "./script-login.mjs";
import { SCRIPT_DEVICE_NAMES } from "../src/script-devices.js";

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(`--${name}`); if (i < 0) return false; args.splice(i, 1); return true; };
const skipRaw = flag("skip-raw");
const forget = flag("forget-login");
const urlIdx = args.indexOf("--url");
const base = String((urlIdx >= 0 ? args.splice(urlIdx, 2)[1] : process.env.PHOTOS_URL) || "").replace(/\/$/, "");
const LOGIN_NAME = SCRIPT_DEVICE_NAMES.archive;
if (forget && /^https?:\/\//.test(base)) { await forgetLoginAndSay(base, LOGIN_NAME); process.exit(0); }
const dest = args[0] && resolve(args[0].replace(/^~(?=$|\/)/, process.env.HOME));
if (!dest || !/^https?:\/\//.test(base)) {
  console.error("Usage: npm run archive -- <destination folder> --url https://photos.example.com\n(or set PHOTOS_URL instead of --url)\n--forget-login --url <site>: delete this script's saved sign-in for that site");
  process.exit(1);
}
const CONCURRENCY = 4;

function askHidden(prompt) {
  return new Promise((res) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(prompt)) rl.output.write(s); };
    rl.question(prompt, (answer) => { rl.close(); process.stdout.write("\n"); res(answer); });
  });
}

async function login() {
  const { cookie } = await scriptLogin({ url: base, name: LOGIN_NAME, admin: true, password: async () => process.env.PHOTOS_ADMIN_PASSWORD || (await askHidden("Admin password: ")) });
  return cookie;
}

const exists = (p) => stat(p).then(() => true, () => false);

async function main() {
  await mkdir(dest, { recursive: true });
  const cookie = await login();
  const get = (path) => fetch(`${base}${path}`, { headers: { cookie } });
  const res = await get("/api/export");
  if (!res.ok) throw new Error(`Export failed: ${res.status}`);
  const records = await res.json();
  console.log(`${records.length} photos in the archive`);

  const statePath = join(dest, ".archive-state.json");
  const state = JSON.parse(await readFile(statePath, "utf8").catch(() => "{}"));
  const seen = new Set();
  const todo = [];
  for (const r of records) {
    let name = photoFilename(r);
    if (seen.has(name)) name = name.replace(/\.(jpg|png|gif|webp|avif)$/, (e) => `_${r.sha256.slice(0, 6)}${e}`);
    seen.add(name);
    const folder = r.date_from ? `${decadeOf(r.date_from, r.date_to)}s` : "undated";
    r.filename = name;
    r.path = `${folder}/${name}`;
    // The RAW file kept beside the photo goes next to it with the same name (IMG_1234.jpg + IMG_1234.cr2), unless left out.
    const rawWanted = !skipRaw && r.raw_file && /^[a-z0-9]{2,4}$/.test(r.raw_file.ext || "");
    r.rawPath = rawWanted ? r.path.replace(/\.[^./]+$/, "") + `.${r.raw_file.ext}` : null;
    const prev = state[r.id];
    if (prev?.raw && (!rawWanted || prev.raw.id !== r.raw_file.id || prev.raw.path !== r.rawPath)) { await unlink(join(dest, prev.raw.path)).catch(() => {}); delete prev.raw; }
    const photoOk = prev && prev.updated_at === r.updated_at && prev.path === r.path && (await exists(join(dest, r.path)));
    const rawOk = !rawWanted || (prev?.raw && (await exists(join(dest, r.rawPath))));
    if (photoOk && rawOk) continue;
    todo.push({ r, prev, photo: !photoOk, raw: !rawOk });
  }
  console.log(`${todo.length} to download`);

  let done = 0, failed = 0;
  async function worker() {
    for (let item = todo.shift(); item; item = todo.shift()) {
      const { r, prev } = item;
      try {
        const fetchTo = async (url, rel) => {
          const out = join(dest, rel);
          await mkdir(dirname(out), { recursive: true });
          const dl = await get(url);
          if (!dl.ok) throw new Error(`HTTP ${dl.status}`);
          await pipeline(Readable.fromWeb(dl.body), createWriteStream(`${out}.part`));
          await rename(`${out}.part`, out);
        };
        if (item.photo) {
          await fetchTo(`/api/photos/${r.id}/download`, r.path);
          if (prev?.path && prev.path !== r.path) await unlink(join(dest, prev.path)).catch(() => {});
          state[r.id] = { path: r.path, updated_at: r.updated_at, ...(prev?.raw ? { raw: prev.raw } : {}) };
        }
        if (item.raw) {
          await fetchTo(`/api/files/${r.raw_file.id}/download`, r.rawPath);
          state[r.id] = { ...state[r.id], raw: { id: r.raw_file.id, path: r.rawPath } };
        }
        done++;
        if (done % 25 === 0) {
          console.log(`  ${done} downloaded…`);
          await writeFile(statePath, JSON.stringify(state));
        }
      } catch (e) {
        failed++;
        console.error(`  photo ${r.id}: ${e.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  // Photos deleted from the archive: remove their local copies.
  const live = new Set(records.map((r) => String(r.id)));
  for (const [id, s] of Object.entries(state)) {
    if (!live.has(id)) { await unlink(join(dest, s.path)).catch(() => {}); if (s.raw) await unlink(join(dest, s.raw.path)).catch(() => {}); delete state[id]; }
  }
  await writeFile(statePath, JSON.stringify(state));
  const meta = records.map(({ provisional, rawPath, ...r }) => r);
  await writeFile(join(dest, "metadata.json"), JSON.stringify({ exported_at: new Date().toISOString(), source: base, photos: meta }, null, 2));
  await writeFile(join(dest, "metadata.csv"), toCsv(meta, [...EXPORT_COLUMNS, ...SOURCE_COLUMNS, "path"]));
  console.log(`Done: ${done} downloaded, ${failed} failed, ${records.length - done - failed} already up to date. Folder: ${dest}`);
  if (failed) process.exit(2);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
