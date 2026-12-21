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
// The report lists every RAW: uploaded, already archived, ambiguous (and why), unmatched, failed.
// It signs in with the ADMIN password (asked for at a hidden prompt, or from PHOTOS_ADMIN_PASSWORD) and never prints it.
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

const run = promisify(execFile);
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(`--${name}`); if (i < 0) return false; args.splice(i, 1); return true; };
const opt = (name) => { const i = args.indexOf(`--${name}`); return i < 0 ? null : args.splice(i, 2)[1]; };
const dryRun = flag("dry-run");
const base = String(opt("url") || process.env.PHOTOS_URL || "").replace(/\/$/, "");
const reportPath = resolve(opt("report") || "raw-archive-report.csv");
const cachePath = resolve(opt("cache") || join(homedir(), ".cache", "family-photos", "raw-archive-hashes.json"));
const configPath = opt("config"), envName = opt("env");
let bucket = opt("bucket");
const folder = args[0] && resolve(args[0].replace(/^~(?=$|\/)/, homedir()));
const die = (m) => { console.error(m); process.exit(1); };
if (!folder || !/^https?:\/\//.test(base)) die("Usage: npm run raw-archive -- <folder> --url https://photos.example.com [--dry-run] [--bucket name] [--report file.csv]\n(or set PHOTOS_URL instead of --url)");

function askHidden(prompt) {
  return new Promise((res) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(prompt)) rl.output.write(s); };
    rl.question(prompt, (answer) => { rl.close(); process.stdout.write("\n"); res(answer); });
  });
}

async function login() {
  const password = process.env.PHOTOS_ADMIN_PASSWORD || (await askHidden("Admin password: "));
  const res = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "photos" }, body: JSON.stringify({ password }) });
  if (!res.ok) throw new Error(`Sign-in failed: ${(await res.json().catch(() => ({}))).error || res.status}`);
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error("No session cookie returned");
  await fetch(`${base}/api/me`, { method: "POST", headers: { cookie, "content-type": "application/json", "x-requested-with": "photos" }, body: JSON.stringify({ name: "Raw archive script" }) });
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
  // Hashes are remembered by path, size and modification time, so a second run doesn't read 30 GB again.
  const cache = JSON.parse(await readFile(cachePath, "utf8").catch(() => "{}"));
  const raws = [];
  let hashed = 0;
  for (const p of paths) {
    const s = await stat(p);
    const sig = `${s.size}:${s.mtimeMs}`;
    let sha = cache[p]?.sig === sig ? cache[p].sha256 : null;
    if (!sha) { sha = await hashFile(p); cache[p] = { sig, sha256: sha }; if (++hashed % 100 === 0) console.log(`  ${hashed} hashed…`); }
    raws.push({ path: p, name: p.split("/").pop(), sha256: sha, bytes: s.size });
  }
  await mkdir(dirname(cachePath), { recursive: true });
  await writeFile(cachePath, JSON.stringify(cache));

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
  if (dryRun) {
    for (const x of m.matched) row("would upload", x.raw, x.photos.map((p) => p.id), stored.has(x.key) ? "already in the bucket; would only be recorded" : "");
  } else {
    const put = uploader();
    const done = [];
    const todo = [...m.matched];
    const worker = async () => {
      for (let x = todo.shift(); x; x = todo.shift()) {
        try {
          if (!stored.has(x.key)) { await put(x.key, x.raw.path); uploaded++; stored.add(x.key); }
          done.push(x);
        } catch (e) { failed++; row("failed", x.raw, x.photos.map((p) => p.id), `upload: ${String(e.stderr || e.message).trim().split("\n").pop()}`); }
      }
    };
    await Promise.all([worker(), worker()]);
    // Record them, 100 photos at a time.
    const items = done.flatMap((x) => x.photos.map((p) => ({ photo_id: p.id, key: x.key, name: x.raw.name, bytes: x.raw.bytes, x })));
    const bad = new Map();
    for (let i = 0; i < items.length; i += 100) {
      const part = items.slice(i, i + 100);
      const r = await fetch(`${base}/api/admin/raw-archive`, { method: "POST", headers: { cookie, "content-type": "application/json", "x-requested-with": "photos" },
        body: JSON.stringify({ items: part.map(({ x, ...it }) => it) }) });
      const out = await r.json().catch(() => ({}));
      if (!r.ok) { for (const it of part) bad.set(it.x, `record: ${out.error || r.status}`); continue; }
      for (const e of out.errors || []) { const it = part.find((p) => p.photo_id === e.photo_id); if (it) bad.set(it.x, `record photo ${e.photo_id}: ${e.error}`); }
    }
    for (const x of done) {
      if (bad.has(x)) { failed++; row("failed", x.raw, x.photos.map((p) => p.id), bad.get(x)); } else row("uploaded", x.raw, x.photos.map((p) => p.id));
    }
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
