#!/usr/bin/env node
// Writes wrangler.jsonc for the smoke-deploy workflow from wrangler.example.jsonc plus environment variables, so no real
// name or id is ever tracked in git. Refuses (exit 1) unless the Worker name and the site's domain match the allow-list.
//
//   node scripts/make-test-site-config.mjs [--example wrangler.example.jsonc] [--out wrangler.jsonc]
//
// Environment (all required unless marked optional; see README "Smoke-test deploy"):
//   SMOKE_ALLOWED_URL, SMOKE_ALLOWED_WORKER   the allow-list: the only site and Worker this may ever deploy to
//   WORKER_NAME   must equal SMOKE_ALLOWED_WORKER           SITE_URL   must have the same origin as SMOKE_ALLOWED_URL
//   D1_NAME, D1_ID, BUCKET_NAME                              the test site's own database and bucket
//   SITE_TITLE, SITE_SHORT_NAME, SITE_SHORTCUT_NAME          the site's vars
//   ADMIN_NAME, SITE_COLOR, SITE_ICON, UPLOAD_EXIF           optional site vars
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { readJsonc } from "./jsonc.mjs";
import { assertAllowedUrl } from "./smoke-lib.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/i;

/** Pure: example config object + env object -> the config to write. Throws with a useful message on any problem. */
export function buildConfig(example, env) {
  const need = (k) => { const v = (env[k] || "").trim(); if (!v) throw new Error(`Missing ${k} (see README, "Smoke-test deploy").`); return v; };
  const allowedWorker = need("SMOKE_ALLOWED_WORKER");
  const worker = need("WORKER_NAME");
  if (worker !== allowedWorker) throw new Error(`Refusing: WORKER_NAME ${JSON.stringify(worker)} is not the allow-listed Worker ${JSON.stringify(allowedWorker)}.`);
  const origin = assertAllowedUrl(need("SITE_URL"), need("SMOKE_ALLOWED_URL"));
  const host = new URL(origin).hostname;
  if (new URL(origin).protocol !== "https:") throw new Error("The test site must be an https custom domain.");
  const d1Name = need("D1_NAME"), d1Id = need("D1_ID"), bucket = need("BUCKET_NAME");
  if (!NAME.test(d1Name) || !NAME.test(bucket)) throw new Error("D1_NAME and BUCKET_NAME must be plain names (letters, digits, dashes).");
  if (!UUID.test(d1Id)) throw new Error("D1_ID must be the database's UUID.");
  const vars = { SITE_TITLE: need("SITE_TITLE"), SITE_SHORT_NAME: need("SITE_SHORT_NAME"), SITE_SHORTCUT_NAME: need("SITE_SHORTCUT_NAME") };
  for (const k of ["ADMIN_NAME", "SITE_COLOR", "SITE_ICON", "UPLOAD_EXIF"]) if ((env[k] || "").trim()) vars[k] = env[k].trim();
  vars.ADMIN_NAME ??= example.vars?.ADMIN_NAME ?? "the admin";
  vars.UPLOAD_EXIF ??= example.vars?.UPLOAD_EXIF ?? "use";

  const cfg = structuredClone(example);
  delete cfg.env; // never carry extra sites along
  cfg.name = worker;
  cfg.vars = vars;
  cfg.d1_databases = [{ binding: "DB", database_name: d1Name, database_id: d1Id, migrations_dir: "migrations" }];
  cfg.r2_buckets = [{ binding: "BUCKET", bucket_name: bucket }];
  cfg.routes = [{ pattern: host, custom_domain: true }];

  // Final assertions on what will really be deployed.
  if (cfg.name !== allowedWorker || cfg.routes.length !== 1 || cfg.routes[0].pattern !== host || cfg.env) throw new Error("Generated config failed its own allow-list check.");
  return cfg;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  try {
    const i = process.argv.indexOf("--out");
    const out = i >= 0 ? process.argv[i + 1] : "wrangler.jsonc";
    const e = process.argv.indexOf("--example");
    const cfg = buildConfig(readJsonc(e >= 0 ? process.argv[e + 1] : "wrangler.example.jsonc"), process.env);
    writeFileSync(out, JSON.stringify(cfg, null, 2) + "\n");
    console.log(`Wrote ${out} for Worker ${cfg.name} at ${cfg.routes[0].pattern}.`);
  } catch (e) { console.error(e.message); process.exit(1); }
}
