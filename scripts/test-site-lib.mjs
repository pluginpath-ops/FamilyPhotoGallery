// A made-up site on this computer: how `npm run test-site` and `npm run test-site:check` make one, fill it and sign in to it.
// Each has its own folder under .wrangler/test-site (git ignores .wrangler) with a config, passwords made up on the spot and an
// empty database, and is thrown away when it stops. Nothing here prints a password, and nothing reaches Cloudflare.
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { stripJpeg } from "../public/js/lib/jpeg.js";
import { sign } from "../src/auth.js";
import { ROOT, localConfig, localEnv, wranglerCommand } from "./local-site.mjs";
import { apiClient, listPeople, seedDetails, seedFamily } from "./seed-lib.mjs";

export const SITES = join(ROOT, ".wrangler", "test-site");
export const MANIFEST = join(ROOT, "test", "fixtures", "test-site.json");
const running = new Set(); // what must not outlive this script, however it ends
process.once("exit", () => { for (const kill of running) kill("SIGKILL"); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A folder with a config and new passwords. `url` is the address the site puts in its (pretend) email. Returns { dir, secrets }. */
export function newSite(dir, url = "http://127.0.0.1") {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "wrangler.jsonc"), localConfig({
    name: "test-site", madeBy: "scripts/test-site-lib.mjs for `npm run test-site`", root: ROOT,
    vars: { SITE_TITLE: "Test Family", SITE_SHORT_NAME: "Test", ADMIN_NAME: "Sam Keeper", UPLOAD_EXIF: "use", SITE_URL: url, ALLOW_HTTP: "1", MAIL_PROVIDER: "fake", MAIL_FROM: "alerts@mail.example.com" },
  }));
  writeFileSync(join(dir, "cf.json"), JSON.stringify({ city: "Springfield", region: "Oregon", country: "US", asOrganization: "Example Cable" }));
  return { dir, secrets: newSecrets(dir) };
}
/** Where visitors seem to come from (request.cf) is made up too: left to itself, Wrangler asks Cloudflare where this computer is. */
const siteEnv = (dir) => ({ ...localEnv(), CLOUDFLARE_CF_FETCH_PATH: join(dir, "cf.json") });

/** New passwords for the site in this folder, in its .dev.vars (only this user can read it). */
export function newSecrets(dir) {
  const secrets = Object.fromEntries(["FAMILY_PASSWORD", "ADMIN_PASSWORD", "SESSION_SECRET"].map((k) => [k, randomBytes(24).toString("base64url")]));
  secrets.ALERTS_KEY = randomBytes(32).toString("base64");
  writeFileSync(join(dir, ".dev.vars"), Object.entries(secrets).map(([k, v]) => `${k}=${v}\n`).join(""), { mode: 0o600 });
  return secrets;
}

/** `text` without this site's passwords, for anything Wrangler prints. */
export const redact = (text, secrets) => Object.values(secrets).reduce((t, s) => t.replaceAll(s, "(hidden)"), text);

/** Is nothing listening on this port? */
export const isFree = (port) => new Promise((done) => {
  const s = createServer().once("error", () => done(false)).once("listening", () => s.close(() => done(true)));
  s.listen(port, "127.0.0.1");
});

/** `n` ports nobody is using. */
export async function freePorts(n) {
  const held = await Promise.all(Array.from({ length: n }, () => new Promise((ok, no) => { const s = createServer().once("error", no).listen(0, "127.0.0.1", () => ok(s)); })));
  const ports = held.map((s) => s.address().port);
  await Promise.all(held.map((s) => new Promise((r) => s.close(r))));
  return ports;
}

/** An empty database with this checkout's tables. All the migrations go in as one file: 1 second instead of 8 (CI applies them one by one). */
export function migrate(site) {
  const from = join(ROOT, "migrations");
  runSql(site, readdirSync(from).filter((f) => f.endsWith(".sql")).sort().map((f) => readFileSync(join(from, f), "utf8")).join("\n"));
}

/** Put something in a site's database that using the site can't (a browser last seen a month ago, say). Only while it isn't running. */
export function runSql({ dir }, sql) {
  const all = join(dir, "run.sql"), [bin, ...first] = wranglerCommand();
  writeFileSync(all, sql);
  execFileSync(bin, [...first, "d1", "execute", "DB", "--local", "--config", join(dir, "wrangler.jsonc"), "--persist-to", join(dir, "state"), "--file", all], { cwd: dir, env: siteEnv(dir), stdio: ["ignore", "ignore", "inherit"] });
}

/** Start the site in this folder. Returns { url, stop, ended, log }: set `log` to be given what Wrangler prints from then on. */
export async function start({ dir, secrets }, { port }) {
  const [inspector] = await freePorts(1), [bin, ...first] = wranglerCommand();
  const args = [...first, "dev", "--local", "--config", join(dir, "wrangler.jsonc"), "--persist-to", join(dir, "state"), "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", String(inspector)];
  const child = spawn(bin, args, { cwd: dir, env: siteEnv(dir), stdio: ["ignore", "pipe", "pipe"], detached: true }); // its own group, so stopping it stops everything it started
  const site = { url: `http://127.0.0.1:${port}`, log: null };
  let printed = "", over = false;
  for (const s of [child.stdout, child.stderr]) s.setEncoding("utf8").on("data", (t) => { t = redact(t, secrets); if (site.log) site.log(t); else printed = (printed + t).slice(-4000); });
  site.ended = new Promise((r) => child.once("exit", () => { over = true; r(); }));
  const kill = (signal) => { try { process.kill(-child.pid, signal); } catch { /* gone already */ } };
  running.add(kill);
  writeFileSync(join(dir, "pid"), `${process.pid} ${child.pid}`);
  site.stop = async () => { kill("SIGTERM"); await Promise.race([site.ended, sleep(5000)]); kill("SIGKILL"); running.delete(kill); };
  for (const end = Date.now() + 30000; ; await sleep(100)) {
    if (over || Date.now() > end) { await site.stop(); throw new Error(`The site did not start.\n${printed}`); }
    if (await fetch(`${site.url}/api/site`).then((r) => r.ok, () => false)) return site;
  }
}

/** Sign in as "admin" or "family" (someone who isn't the admin). Returns the API caller; its `cookie` is the sign-in. */
export async function signIn(url, secrets, as = "admin") {
  const api = apiClient(url);
  await api("/api/login", { method: "POST", body: { password: secrets.FAMILY_PASSWORD } });
  if (as === "admin") await api("/api/elevate", { method: "POST", body: { password: secrets.ADMIN_PASSWORD } });
  await api("/api/me", { method: "POST", body: { name: as === "admin" ? "Tester" : "Family tester" } });
  return api;
}

/** The sign-in of a browser that is in the database already (runSql), as a cookie. */
export const cookieFor = async (secrets, device) => `ph=${await sign(secrets, { d: device, t: 1 })}`;

/** Fill the site from test/fixtures/test-site.json. The photos go in as they are, in every size: no browser needed. */
export async function seed(url, secrets) {
  const api = await signIn(url, secrets), base = dirname(MANIFEST), post = (path, body) => api(path, { method: "POST", body });
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")), ids = {};
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const put = async (kind, bytes) => (await api(`/api/upload/${kind}/${hash(bytes)}`, { method: "PUT", body: bytes })).key;
  const picture = (file) => stripJpeg(new Uint8Array(readFileSync(join(base, manifest.files, file))));
  const crop_key = await put("f", picture("face.jpg").bytes);
  for (const name of manifest.people) await post("/api/people", { name });
  for (const { file, faces } of manifest.photos) {
    const { bytes, width, height } = picture(file);
    const sha = hash(bytes);
    await put("o", bytes);
    const [display_key, mid_key, thumb_key] = [await put("d", bytes), await put("m", bytes), await put("t", bytes)];
    ids[file] = (await post("/api/photos", { sha256: sha, orig_ext: "jpg", display_key, mid_key, mid_edge: 1024, mid_quality: 0.75, thumb_key, width, height, thumb_w: width, thumb_h: height, orientation: 1, original_filename: `IMG_${file}` })).id;
    if (faces) { // found faces without names, all alike, so People offers them as one group
      const emb = Buffer.from(new Float32Array(128).fill(0.1).buffer).toString("hex");
      await post(`/api/photos/${ids[file]}/faces`, { source: "face-api-1.7.15-ssd", orientation: 1, faces: Array.from({ length: faces }, (_, i) => ({ x: 0.1 + 0.4 * i, y: 0.2, w: 0.2, h: 0.3, score: 0.9, emb, crop_key, cluster: null })) });
    }
  }
  await seedFamily(api, manifest, base);
  await seedDetails(api, manifest, ids);
  const person = new Map((await listPeople(api)).map((p) => [p.name, p.id]));
  for (const g of manifest.groups) await post("/api/groups", { name: g.name, members: g.members.map((n) => person.get(n)), rule: { branches: [], partners: false } });
  for (const s of manifest.stories) {
    const { id } = await post("/api/stories", { title: s.title, body: s.body, add: [...s.photos.map((f) => ({ kind: "photo", id: ids[f] })), ...s.people.map((n) => ({ kind: "person", id: person.get(n) }))] });
    await post(`/api/stories/${id}`, { draft: false });
  }
  return { photos: Object.keys(ids).length, people: person.size };
}

/** Remove folders whose owner was killed before it could tidy up, and stop the Wrangler it left running. */
export function sweep(sites = SITES) {
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
  for (const name of existsSync(sites) ? readdirSync(sites) : []) {
    const dir = join(sites, name);
    let pids = [];
    try { pids = readFileSync(join(dir, "pid"), "utf8").split(" ").map(Number); } catch { continue; } // still being made, or not ours
    const [owner, child] = pids;
    if (!owner || !child || alive(owner)) continue;
    let command = "";
    try { command = execFileSync("ps", ["-o", "command=", "-p", String(child)], { encoding: "utf8" }); } catch { /* it ended */ }
    if (command.includes(dir)) try { process.kill(-child, "SIGKILL"); } catch { /* it ended */ }
    rmSync(dir, { recursive: true, force: true });
  }
}
