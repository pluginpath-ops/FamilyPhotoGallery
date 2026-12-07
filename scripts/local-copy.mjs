#!/usr/bin/env node
// A local test site from a copy of a real site's database, without its photos: for trying changes (a GEDCOM import,
// the family tree) on real people and edits without touching the live site.
//
//   1. Export the live database (read-only for the live site; this one command is run from wherever its wrangler config is):
//        npx wrangler d1 export <database> [--env <site>] --remote --compatibility sqlite3_cli_only --output copy.sql
//      (D1's normal export refuses databases with a search index; this format includes it.)
//   2. npm run local-copy -- copy.sql
//   3. npm run dev:copy        → http://localhost:8788, signed in with the passwords in .dev.vars
//
// The copy lives in .wrangler/test-copy, apart from `npm run dev`'s own data, and step 2 replaces it each time. Photos
// stay in the live site's bucket, so thumbnails don't show; people, faces' names, dates, places and edits are all there.
// After loading, the search index is empty: Admin → Settings & export → Rebuild search index fills it.
// Keep copy.sql out of the repository (it holds the family's data); the scratch folder or ~/Downloads is fine.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Plain SQL for every table, row, index and trigger (sqlite3's own .dump writes some text as unistr(), which D1 refuses). */
function dumpSql(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  const q = (v) => v === null ? "NULL" : typeof v === "number" || typeof v === "bigint" ? String(v)
    : v instanceof Uint8Array ? `X'${Buffer.from(v).toString("hex")}'` : `'${String(v).replace(/'/g, "''")}'`;
  const out = ["PRAGMA defer_foreign_keys = true;"]; // tables come in creation order, not the order their keys need
  const objects = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type = 'table' DESC, rowid").all();
  for (const o of objects) {
    out.push(`${o.sql};`);
    if (o.type !== "table") continue;
    const stmt = db.prepare(`SELECT * FROM "${o.name.replace(/"/g, '""')}"`);
    stmt.setReadBigInts?.(true);
    for (const row of stmt.iterate()) out.push(`INSERT INTO "${o.name}" VALUES(${Object.values(row).map(q).join(",")});`);
  }
  db.close();
  return out.join("\n") + "\n";
}

const root = resolve(new URL("..", import.meta.url).pathname);
const dump = process.argv[2];
if (!dump || !existsSync(dump)) {
  console.error("Usage: npm run local-copy -- <export.sql>\n(made with: npx wrangler d1 export <database> --remote --compatibility sqlite3_cli_only --output export.sql)");
  process.exit(1);
}
const CONFIG = join(root, "wrangler.test.jsonc"), PERSIST = join(root, ".wrangler", "test-copy");

// A config for the copy only: its own local database and bucket, no domain, no cron, no Images (HEIC uploads are refused).
writeFileSync(CONFIG, `// Made by scripts/local-copy.mjs for \`npm run dev:copy\`. Local only; git ignores it.
{
  "name": "family-photos-test-copy",
  "main": "src/index.js",
  "compatibility_date": "2026-11-01",
  "assets": { "directory": "./public", "binding": "ASSETS", "not_found_handling": "single-page-application", "run_worker_first": ["/", "/index.html", "/api/*", "/img/*", "/s/*"] },
  "vars": { "SITE_TITLE": "Test copy", "ADMIN_NAME": "the admin", "UPLOAD_EXIF": "ignore", "SITE_SHORT_NAME": "Test copy", "SITE_SHORTCUT_NAME": "Send to Test copy" },
  "d1_databases": [{ "binding": "DB", "database_name": "test-copy-db", "database_id": "00000000-0000-4000-8000-000000000000", "migrations_dir": "migrations" }],
  "r2_buckets": [{ "binding": "BUCKET", "bucket_name": "test-copy" }],
  "dev": { "port": 8788 }
}
`);
if (!existsSync(join(root, ".dev.vars"))) {
  copyFileSync(join(root, ".dev.vars.example"), join(root, ".dev.vars"));
  console.log("Made .dev.vars from .dev.vars.example: its passwords sign you in to the copy.");
}

// The dump makes its search table by writing the schema directly, which D1 can't run. Load it into a scratch SQLite
// file, drop that table (and Cloudflare's internal one), and dump it again as plain statements.
const tmp = mkdtempSync(join(tmpdir(), "local-copy-"));
const work = join(tmp, "copy.db"), clean = join(tmp, "clean.sql");
const sqlite = (...args) => execFileSync("sqlite3", args, { maxBuffer: 1 << 30 });
console.log("Reading the export…");
execFileSync("sqlite3", [work], { input: readFileSync(dump), maxBuffer: 1 << 30 });
sqlite(work, "DROP TABLE IF EXISTS photos_fts; DROP TABLE IF EXISTS _cf_KV; DELETE FROM login_attempts;");
const counts = sqlite(work, "SELECT (SELECT COUNT(*) FROM people WHERE hidden = 0) || ' people, ' || (SELECT COUNT(*) FROM photos WHERE deleted_at IS NULL) || ' photos';").toString().trim();
writeFileSync(clean, dumpSql(work));

const wranglerBin = join(root, "node_modules", ".bin", "wrangler");
// CI=1: wrangler skips its "apply migrations?" question, which here is only ever about the local copy.
const env = { ...process.env, CI: "1" };
const wrangler = (...args) => existsSync(wranglerBin)
  ? execFileSync(wranglerBin, args, { cwd: root, stdio: "inherit", env })
  : execFileSync("npx", ["--yes", "wrangler@4", ...args], { cwd: root, stdio: "inherit", env });
const local = ["--local", "--config", CONFIG, "--persist-to", PERSIST];

rmSync(PERSIST, { recursive: true, force: true });
console.log(`Loading ${counts} into the local copy…`);
wrangler("d1", "execute", "DB", ...local, "--file", clean);
wrangler("d1", "execute", "DB", ...local, "--command", "CREATE VIRTUAL TABLE photos_fts USING fts5(body, tokenize = 'unicode61 remove_diacritics 2');");
console.log("Applying this branch's migrations…");
wrangler("d1", "migrations", "apply", "DB", ...local);
rmSync(tmp, { recursive: true, force: true });
console.log(`\nDone: ${counts}. Start it with:\n  npm run dev:copy\nthen open http://localhost:8788, sign in with FAMILY_PASSWORD from .dev.vars, and use ADMIN_PASSWORD on the Admin page.`);
