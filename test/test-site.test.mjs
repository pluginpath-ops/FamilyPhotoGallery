// The local test site's promises: nothing real can be reached, no password is kept or printed, and what it leaves behind is tidied up.
// (Starting one and clicking through it is `npm run test-site:check`.)
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, localConfig, localEnv } from "../scripts/local-site.mjs";
import { MANIFEST, SITES, newSecrets, newSite, redact, sweep } from "../scripts/test-site-lib.mjs";
import { readJsonc } from "../scripts/jsonc.mjs";
import { decodeGedcom, parseGedcom } from "../public/js/lib/gedcom.js";

const folder = (t) => { const dir = mkdtempSync(join(tmpdir(), "test-site-")); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };

test("its config names no real database, bucket, domain, account or schedule", (t) => {
  const { dir } = newSite(join(folder(t), "site")), c = readJsonc(join(dir, "wrangler.jsonc"));
  assert.deepEqual(Object.keys(c).sort(), ["assets", "compatibility_date", "d1_databases", "main", "name", "r2_buckets", "vars"]);
  assert.equal(c.d1_databases[0].database_id, "00000000-0000-4000-8000-000000000000");
  assert.ok(![...c.d1_databases, ...c.r2_buckets].some((b) => b.remote));
  assert.equal(c.vars.MAIL_PROVIDER, "fake");
  for (const path of [c.main, c.assets.directory, c.d1_databases[0].migrations_dir]) assert.ok(existsSync(path), path);
});

test("the copy of a real site uses the same local-only config, with paths seen from the checkout", (t) => {
  const file = join(folder(t), "c.jsonc");
  writeFileSync(file, localConfig({ name: "test-copy", madeBy: "a test", port: 8788, vars: {} }));
  const c = readJsonc(file);
  assert.equal(c.name, "family-photos-test-copy");
  assert.equal(c.d1_databases[0].database_name, "test-copy-db");
  assert.equal(c.d1_databases[0].database_id, "00000000-0000-4000-8000-000000000000");
  assert.deepEqual([c.main, c.assets.directory, c.d1_databases[0].migrations_dir, c.dev.port], ["src/index.js", "./public", "migrations", 8788]);
});

test("Wrangler is started without the shell's Cloudflare sign-in", () => {
  const env = localEnv({ PATH: "/bin", CLOUDFLARE_API_TOKEN: "x", CLOUDFLARE_ACCOUNT_ID: "x", CF_API_TOKEN: "x" });
  assert.deepEqual(env, { PATH: "/bin", CI: "1", WRANGLER_SEND_METRICS: "false" });
});

test("passwords are new each time, readable only by this user, and hidden in anything printed", (t) => {
  const dir = folder(t), a = newSecrets(dir), b = newSecrets(dir), file = join(dir, ".dev.vars");
  for (const k of Object.keys(a)) { assert.ok(a[k].length >= 32, k); assert.notEqual(a[k], b[k], k); assert.ok(readFileSync(file, "utf8").includes(b[k]), k); }
  if (process.platform !== "win32") assert.equal(statSync(newSite(join(dir, "site")).dir + "/.dev.vars").mode & 0o777, 0o600);
  assert.equal(redact(`one ${b.ADMIN_PASSWORD} two ${b.FAMILY_PASSWORD}`, b), "one (hidden) two (hidden)");
});

test("git ignores the sites and their pictures", () => {
  for (const dir of [SITES, join(ROOT, ".wrangler", "test-site-pictures")]) execFileSync("git", ["check-ignore", "-q", join(dir, "x", ".dev.vars")], { cwd: ROOT }); // throws when it isn't ignored
});

test("sweep clears what a killed run left, and leaves a running one alone", (t) => {
  const sites = folder(t), gone = spawnSync(process.execPath, ["-e", ""]).pid;
  const make = (name, pid) => { mkdirSync(join(sites, name)); if (pid) writeFileSync(join(sites, name, "pid"), pid); };
  make("left-behind", `${gone} ${gone}`);
  make("running", `${process.pid} ${process.pid}`);
  make("being-made", "");
  sweep(sites);
  assert.deepEqual(["left-behind", "running", "being-made"].map((n) => existsSync(join(sites, n))), [false, true, true]);
});

test("the made-up data fits together", () => {
  const m = JSON.parse(readFileSync(MANIFEST, "utf8")), base = join(MANIFEST, "..");
  const tree = parseGedcom(decodeGedcom(new Uint8Array(readFileSync(join(base, m.gedcom)))).text).people.map((p) => p.name);
  const known = new Set([...m.people, ...tree]), files = new Set(m.photos.map((p) => p.file));
  for (const p of m.photos) { assert.ok(existsSync(join(base, m.files, p.file)), p.file); for (const n of p.people || []) assert.ok(known.has(n), n); }
  for (const n of [...m.friends.flatMap(([a, b]) => [a, b]), ...m.groups.flatMap((g) => g.members), ...m.stories.flatMap((s) => s.people)]) assert.ok(known.has(n), n);
  for (const f of m.stories.flatMap((s) => s.photos)) assert.ok(files.has(f), f);
});
