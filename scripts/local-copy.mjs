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
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ROOT as root, localConfig, localEnv, wranglerCommand } from "./local-site.mjs";

/** Plain SQL for every table, row, index and trigger (sqlite3's own .dump writes some text as unistr(), which D1 refuses). */
function dumpSql(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  const q = (v) => v === null ? "NULL" : typeof v === "number" || typeof v === "bigint" ? String(v)
    : v instanceof Uint8Array ? `X'${Buffer.from(v).toString("hex")}'` : `'${String(v).replace(/'/g, "''")}'`;
  const objects = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type = 'table' DESC, rowid").all();
  const tables = objects.filter((o) => o.type === "table"), rest = objects.filter((o) => o.type !== "table");
  // Every table before any row: a row can't go in while a table its keys point to doesn't exist, and creation order isn't the order the keys need.
  const out = ["PRAGMA defer_foreign_keys = true;", ...tables.map((o) => `${o.sql};`)];
  for (const o of tables) {
    const stmt = db.prepare(`SELECT * FROM "${o.name.replace(/"/g, '""')}"`);
    stmt.setReadBigInts?.(true);
    for (const row of stmt.iterate()) out.push(`INSERT INTO "${o.name}" VALUES(${Object.values(row).map(q).join(",")});`);
  }
  out.push(...rest.map((o) => `${o.sql};`));
  db.close();
  return out.join("\n") + "\n";
}

const dump = process.argv[2];
if (!dump || !existsSync(dump)) {
  console.error("Usage: npm run local-copy -- <export.sql>\n(made with: npx wrangler d1 export <database> --remote --compatibility sqlite3_cli_only --output export.sql)");
  process.exit(1);
}
const CONFIG = join(root, "wrangler.test.jsonc"), PERSIST = join(root, ".wrangler", "test-copy");

writeFileSync(CONFIG, localConfig({
  name: "test-copy", madeBy: "scripts/local-copy.mjs for `npm run dev:copy`", port: 8788,
  vars: { SITE_TITLE: "Test copy", ADMIN_NAME: "the admin", UPLOAD_EXIF: "ignore", SITE_SHORT_NAME: "Test copy", SITE_SHORTCUT_NAME: "Send to Test copy" },
}));
if (!existsSync(join(root, ".dev.vars"))) {
  copyFileSync(join(root, ".dev.vars.example"), join(root, ".dev.vars"));
  console.log("Made .dev.vars from .dev.vars.example: its passwords sign you in to the copy.");
}

// The dump makes its search tables by writing the schema directly, which D1 can't run. Load it into a scratch SQLite
// file, drop those tables (and Cloudflare's internal one), and dump it again as plain statements; they are made again, empty, below.
const tmp = mkdtempSync(join(tmpdir(), "local-copy-"));
const work = join(tmp, "copy.db"), clean = join(tmp, "clean.sql");
const sqlite = (...args) => execFileSync("sqlite3", args, { maxBuffer: 1 << 30 });
console.log("Reading the export…");
execFileSync("sqlite3", [work], { input: readFileSync(dump), maxBuffer: 1 << 30 });
const search = JSON.parse(sqlite(work, "-json", "SELECT name, sql FROM sqlite_master WHERE sql LIKE 'CREATE VIRTUAL TABLE%';").toString() || "[]");
sqlite(work, `${search.map((t) => `DROP TABLE "${t.name}";`).join(" ")} DROP TABLE IF EXISTS _cf_KV; DELETE FROM login_attempts;`);
const counts = sqlite(work, "SELECT (SELECT COUNT(*) FROM people WHERE hidden = 0) || ' people, ' || (SELECT COUNT(*) FROM photos WHERE deleted_at IS NULL) || ' photos';").toString().trim();
writeFileSync(clean, dumpSql(work));

const [bin, ...first] = wranglerCommand();
const wrangler = (...args) => execFileSync(bin, [...first, ...args], { cwd: root, stdio: "inherit", env: localEnv() });
const local = ["--local", "--config", CONFIG, "--persist-to", PERSIST];

rmSync(PERSIST, { recursive: true, force: true });
console.log(`Loading ${counts} into the local copy…`);
wrangler("d1", "execute", "DB", ...local, "--file", clean);
wrangler("d1", "execute", "DB", ...local, "--command", search.map((t) => `${t.sql};`).join(" "));
console.log("Applying this branch's migrations…");
wrangler("d1", "migrations", "apply", "DB", ...local);
rmSync(tmp, { recursive: true, force: true });
console.log(`\nDone: ${counts}. Start it with:\n  npm run dev:copy\nthen open http://localhost:8788, sign in with FAMILY_PASSWORD from .dev.vars, and use ADMIN_PASSWORD on the Admin page.`);
