#!/usr/bin/env node
// Put the camera RAWs your photos were made from into the raw archive bucket (Infrequent Access), and tell the site which photo
// each one belongs to, so the photo's "Original RAW" button downloads it. See README.md, "Archiving RAW files".
//
//   npm run raw-archive -- ~/Pictures/Slides --url https://photos.example.com --dry-run      (look first: uploads nothing)
//   npm run raw-archive -- ~/Pictures/Slides --url https://photos.example.com
//   ... --bucket family-photos-raw        the bucket (default: RAW_BUCKET's bucket_name in wrangler.jsonc, --config/--env as for deploy)
//   ... --report raws.csv                 where the report goes (default: raw-archive-report.csv in the current folder)
//
// It looks through the folder and every folder inside it for RAW files, matches each to the gallery photo made from it by file name
// (scripts/raw-archive-match.mjs: only when that is unambiguous), uploads each matched RAW once as raw/<sha256>.<ext> with your
// own `wrangler login` (`wrangler r2 object put --remote`), and records it on the photo(s). Running it again uploads nothing twice.
// It prints its progress as it goes: each file as it is read (on a terminal), then one line per RAW uploaded, with the photo(s) it
// went to and roughly how long is left. Each RAW is recorded on the site as soon as it is uploaded, so stopping partway loses nothing.
// The report lists every RAW: uploaded, already archived, ambiguous (and why), unmatched, failed.
// It signs in with the ADMIN password (asked for at a hidden prompt, or from PHOTOS_ADMIN_PASSWORD) and never prints it; the sign-in
// is saved and reused on later runs (scripts/script-login.mjs). `--forget-login --url <site>` deletes the saved sign-in.
// RAW_ARCHIVE_WRANGLER: the wrangler command to run (default `npx wrangler`); the tests point it at a stand-in.
import { readdir, stat, readFile, writeFile, mkdir } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, resolve, dirname } from "node:path";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { isRawName } from "../public/js/lib/raw-pairs.js";
import { matchArchive } from "./raw-archive-match.mjs";
import { toCsv } from "../public/js/lib/names.js";
import { readJsonc } from "./jsonc.mjs";
import { scriptLogin, forgetLoginAndSay } from "./script-login.mjs";
import { SCRIPT_DEVICE_NAMES } from "../src/script-devices.js";

const run = promisify(execFile);
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(`--${name}`); if (i < 0) return false; args.splice(i, 1); return true; };
const opt = (name) => { const i = args.indexOf(`--${name}`); return i < 0 ? null : args.splice(i, 2)[1]; };
const dryRun = flag("dry-run");
const forget = flag("forget-login");
const base = String(opt("url") || process.env.PHOTOS_URL || "").replace(/\/$/, "");
const LOGIN_NAME = SCRIPT_DEVICE_NAMES.rawArchive;
if (forget && /^https?:\/\//.test(base)) { await forgetLoginAndSay(base, LOGIN_NAME); process.exit(0); }
const reportPath = resolve(opt("report") || "raw-archive-report.csv");
const cachePath = resolve(opt("cache") || join(homedir(), ".cache", "family-photos", "raw-archive-hashes.json"));
const configPath = opt("config"), envName = opt("env");
let bucket = opt("bucket");
const folder = args[0] && resolve(args[0].replace(/^~(?=$|\/)/, homedir()));
const die = (m) => { console.error(m); process.exit(1); };
const mb = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${(n / 1e6).toFixed(1)} MB`);
const secs = (ms) => (ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : ms < 3600000 ? `${Math.round(ms / 60000)} min` : `${(ms / 3600000).toFixed(1)} h`);
// Progress: on a terminal, a line that rewrites itself while a file is read; finished steps stay as their own lines.
const tty = process.stdout.isTTY;
let live = false;
const status = (line) => { if (tty) { process.stdout.write(`\r\x1b[K${line}`); live = true; } };
const done = (line) => { if (live) { process.stdout.write("\r\x1b[K"); live = false; } console.log(line); };
const saveCache = async (cache) => { await mkdir(dirname(cachePath), { recursive: true }); await writeFile(cachePath, JSON.stringify(cache)); };
if (!folder || !/^https?:\/\//.test(base)) die("Usage: npm run raw-archive -- <folder> --url https://photos.example.com [--dry-run] [--bucket name] [--report file.csv]\n(or set PHOTOS_URL instead of --url)\n--forget-login --url <site>: delete this script's saved sign-in for that site");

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

function bucketFromConfig() {
  let cfg;
  try { cfg = readJsonc(configPath || new URL("../wrangler.jsonc", import.meta.url)); } catch (e) { die(`No --bucket given and couldn't read wrangler.jsonc (${e.message}).`); }
  const site = envName ? cfg.env?.[envName] : cfg;
  const b = site?.r2_buckets?.find((x) => x.binding === "RAW_BUCKET")?.bucket_name;
  if (!b) die(`No --bucket given and no RAW_BUCKET binding ${envName ? `under env.${envName} ` : ""}in wrangler.jsonc (see README.md, "Archiving RAW files").`);
  return b;
}

/** Every RAW file under dir (dot-files and dot-folders skipped). */
async function findRaws(dir, out = []) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) await findRaws(p, out);
    else if (e.isFile() && isRawName(e.name)) out.push(p);
  }
  return out;
}

const hashFile = (p) => new Promise((ok, fail) => {
  const h = createHash("sha256");
  createReadStream(p).on("data", (d) => h.update(d)).on("error", fail).on("end", () => ok(h.digest("hex")));
});

function uploader() {
  const cmd = process.env.RAW_ARCHIVE_WRANGLER;
  const [exe, ...pre] = cmd ? cmd.split(" ") : ["npx", "wrangler"];
  return (key, path) => run(exe, [...pre, "r2", "object", "put", `${bucket}/${key}`, "--file", path, "--content-type", "application/octet-stream", "--remote"], { maxBuffer: 1 << 20 });
}

async function main() {
  if (!dryRun && !bucket) bucket = bucketFromConfig();
  const paths = await findRaws(folder);
  console.log(`${paths.length} RAW files under ${folder}`);
  console.log("Reading each file to fingerprint it (only new or changed files; this is the slow part on a USB drive)…");
  // Hashes are remembered by path, size and modification time, so a second run doesn't read 30 GB again.
  const cache = JSON.parse(await readFile(cachePath, "utf8").catch(() => "{}"));
  const raws = [];
  let hashed = 0;
  const t0 = Date.now();
  for (const [i, p] of paths.entries()) {
    const s = await stat(p);
    const sig = `${s.size}:${s.mtimeMs}`;
    let sha = cache[p]?.sig === sig ? cache[p].sha256 : null;
    if (!sha) {
      status(`  reading ${i + 1}/${paths.length}  ${p.split("/").pop()} (${mb(s.size)})`);
      sha = await hashFile(p); cache[p] = { sig, sha256: sha };
      // Save the cache now and then, so a stopped run doesn't read everything again.
      if (++hashed % 50 === 0) await saveCache(cache);
    }
    raws.push({ path: p, name: p.split("/").pop(), sha256: sha, bytes: s.size });
  }
  done(`  read ${hashed} new file${hashed === 1 ? "" : "s"} (${paths.length - hashed} remembered from before) in ${secs(Date.now() - t0)}`);
  await saveCache(cache);

  const cookie = await login();
  const res = await fetch(`${base}/api/export`, { headers: { cookie } });
  if (!res.ok) throw new Error(`Couldn't read the photo list: ${res.status}`);
  const photos = await res.json();
  const m = matchArchive(raws, photos);
  const rows = [];
  const row = (status, raw, photoIds = [], reason = "") => rows.push({ status, path: raw.path, name: raw.name, bytes: raw.bytes, sha256: raw.sha256, photo_ids: photoIds.join(" "), reason });
  for (const a of m.already) row("already", a.raw, a.photos.map((p) => p.id));
  for (const a of m.ambiguous) row("ambiguous", a.raw, a.candidates.map((p) => p.id), a.reason);
  for (const r of m.unmatched) row("unmatched", r, [], "no photo with this name");
  for (const c of m.copies) row("copy", c.raw, [], `identical to ${c.same.path}`);
  // Keys the site already has (on any photo): uploaded before, so only the record is needed.
  const stored = new Set(photos.map((p) => p.raw_archive?.key).filter(Boolean));
  let uploaded = 0, failed = 0;
  const toSend = m.matched.filter((x) => !stored.has(x.key)).reduce((n, x) => n + x.raw.bytes, 0);
  console.log(`Matched ${m.matched.length} to archive (${mb(toSend)} to upload), ${m.already.length} already archived, ${m.ambiguous.length} ambiguous, ${m.unmatched.length} unmatched${m.copies.length ? `, ${m.copies.length} copies` : ""}.`);
  if (dryRun) {
    for (const x of m.matched) row("would upload", x.raw, x.photos.map((p) => p.id), stored.has(x.key) ? "already in the bucket; would only be recorded" : "");
  } else {
    const put = uploader();
    const todo = m.matched.map((x, i) => ({ ...x, n: i + 1 }));
    const total = todo.length, width = String(total).length;
    const start = Date.now();
    let sent = 0;
    // Record one RAW's photos on the site, right after its upload: a stopped run keeps what it finished, and a re-run skips it.
    const record = async (x) => {
      const r = await fetch(`${base}/api/admin/raw-archive`, { method: "POST", headers: { cookie, "content-type": "application/json", "x-requested-with": "photos" },
        body: JSON.stringify({ items: x.photos.map((p) => ({ photo_id: p.id, key: x.key, name: x.raw.name, bytes: x.raw.bytes })) }) });
      const out = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`record: ${out.error || r.status}`);
      if (out.errors?.length) throw new Error(out.errors.map((e) => `record photo ${e.photo_id}: ${e.error}`).join("; "));
    };
    const worker = async () => {
      for (let x = todo.shift(); x; x = todo.shift()) {
        const tag = `[${String(x.n).padStart(width)}/${total}] ${x.raw.name}`;
        const photosTxt = `photo${x.photos.length > 1 ? "s" : ""} ${x.photos.map((p) => p.id).join(", ")}`;
        const t = Date.now();
        try {
          let how = "already in the bucket, recorded";
          if (!stored.has(x.key)) {
            await put(x.key, x.raw.path); uploaded++; stored.add(x.key); sent += x.raw.bytes;
            const rate = sent / Math.max((Date.now() - start) / 1000, 0.001);
            how = `uploaded ${mb(x.raw.bytes)} in ${secs(Date.now() - t)}, ~${secs(((toSend - sent) / rate) * 1000)} left`;
          }
          await record(x);
          row("uploaded", x.raw, x.photos.map((p) => p.id));
          done(`${tag} → ${photosTxt}: ${how}`);
        } catch (e) {
          failed++;
          const why = String(e.stderr || e.message).trim().split("\n").pop();
          row("failed", x.raw, x.photos.map((p) => p.id), e.message.startsWith("record") ? why : `upload: ${why}`);
          done(`${tag} → ${photosTxt}: FAILED (${why})`);
        }
      }
    };
    await Promise.all([worker(), worker()]);
  }
  const order = ["failed", "ambiguous", "unmatched", "would upload", "uploaded", "already", "copy"];
  rows.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.path.localeCompare(b.path));
  await writeFile(reportPath, toCsv(rows, ["status", "path", "name", "bytes", "sha256", "photo_ids", "reason"]));
  const count = (s) => rows.filter((r) => r.status === s).length;
  console.log(`${dryRun ? "Dry run: " : ""}${dryRun ? `${count("would upload")} would be archived` : `${count("uploaded")} archived (${uploaded} uploaded)`}, ${count("already")} already, `
    + `${count("ambiguous")} ambiguous, ${count("unmatched")} unmatched, ${count("copy")} copies, ${failed} failed. Report: ${reportPath}`);
  if (failed) process.exit(2);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
