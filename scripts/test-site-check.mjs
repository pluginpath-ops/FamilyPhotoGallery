#!/usr/bin/env node
// Checks this checkout's site in a real (headless) Chrome, on made-up data:
//
//   npm run test-site:check                     every check in test/browser
//   npm run test-site:check -- photo search     only these
//   npm run test-site:check -- pages --shots    and keep a picture of every page
//
// Each check gets a site of its own, like `npm run test-site`'s, so they can change what they like and run side by side. A
// failed step leaves a picture in .wrangler/test-site-pictures (emptied on each run). Needs Google Chrome. Exit code 1 if anything fails.
import { cpSync, readdirSync, rmSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { ROOT } from "./local-site.mjs";
import { SITES, cookieFor, freePorts, migrate, newSite, runSql, seed, signIn, start, sweep } from "./test-site-lib.mjs";
import { openPage } from "../test/browser/chrome.mjs";

const CHECKS = join(ROOT, "test", "browser"), PICTURES = join(ROOT, ".wrangler", "test-site-pictures"), LIMIT_S = 60;
const args = process.argv.slice(2), keepShots = args.includes("--shots"), asked = args.filter((a) => !a.startsWith("--"));
const all = readdirSync(CHECKS).filter((f) => f.endsWith(".check.mjs")).map((f) => f.replace(".check.mjs", ""));
const unknown = asked.filter((a) => !all.includes(a));
if (unknown.length) { console.error(`No check called ${unknown.join(", ")}. There are: ${all.join(", ")}`); process.exit(1); }
const names = asked.length ? asked : all;

const folders = [], stops = new Set();
const folder = (name) => { const dir = join(SITES, `check-${process.pid}-${name}`); folders.push(dir); return dir; };
const tidy = async () => { await Promise.all([...stops].map((stop) => stop())); for (const dir of folders) rmSync(dir, { recursive: true, force: true }); };
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, async () => { await tidy(); process.exit(130); });

/** Run one check on its own copy of the filled site. Returns [{ name, passed, note }]. */
async function run(name, filled) {
  const results = [], pages = new Set();
  const ok = (what, passed, note = "") => { results.push({ name: what, passed: !!passed, note: String(note ?? "").split("\n").slice(0, 2).join(" ").replace(/\s+/g, " ") }); };
  let stop = async () => {}, timer;
  try {
    const made = newSite(folder(name));
    cpSync(join(filled, "state"), join(made.dir, "state"), { recursive: true });
    const { default: check, sql } = await import(join(CHECKS, `${name}.check.mjs`));
    if (sql) runSql(made, sql);
    const [port] = await freePorts(1), site = await start(made, { port });
    stop = site.stop;
    stops.add(stop);
    const t = {
      ok, url: site.url, secrets: made.secrets, fixtures: join(ROOT, "test", "fixtures"),
      /** A browser signed in as "admin", "family" or "nobody", or one the check's `sql` made (`device`: its id); `phone: true` for a small touch screen. */
      async open({ as = "admin", device = null, ...options } = {}) {
        const cookie = device ? await cookieFor(made.secrets, device) : as === "nobody" ? "" : (await signIn(site.url, made.secrets, as)).cookie;
        const page = await openPage(site.url, { cookie, shots: PICTURES, ...options });
        pages.add(page);
        return page;
      },
      /** One part of a check: if it can't finish, that is a failure with a picture, and the next part still runs. */
      async step(page, what, fn) {
        try { await fn(); } catch (e) { ok(what, false, `${e.message} (${await page.shot(`${name}-${what}`).catch(() => "no picture")})`); }
        await page.closeDialogs().catch(() => {});
      },
      /** A picture of the page, only with --shots. */
      shot: (page, what) => (keepShots ? page.shot(`${name}-${what}`) : null),
    };
    await Promise.race([check(t), new Promise((_, no) => { timer = setTimeout(() => no(new Error(`Took more than ${LIMIT_S} s`)), LIMIT_S * 1000); })]);
    const errors = [...new Set([...pages].flatMap((p) => p.errors))];
    ok("no errors in the page", !errors.length, errors.slice(0, 3).join(" | "));
  } catch (e) { ok("finished", false, e.message); }
  clearTimeout(timer);
  await Promise.all([...pages].map((p) => p.close()));
  await stop();
  stops.delete(stop);
  return results;
}

const began = Date.now();
let failed = 0, passed = 0;
try {
  sweep();
  rmSync(PICTURES, { recursive: true, force: true });
  const filled = newSite(folder("filled")), [port] = await freePorts(1);
  migrate(filled);
  const site = await start(filled, { port });
  stops.add(site.stop);
  await seed(site.url, filled.secrets);
  await site.stop();
  stops.delete(site.stop);
  const queue = [...names], width = Math.max(...names.map((n) => n.length));
  await Promise.all(Array.from({ length: Math.min(queue.length, Math.max(2, Math.floor(availableParallelism() / 2))) }, async () => {
    for (let name; (name = queue.shift());) {
      const from = Date.now(), results = await run(name, filled.dir), bad = results.filter((r) => !r.passed);
      failed += bad.length;
      passed += results.length - bad.length;
      console.log(`${bad.length ? "✗" : "✓"} ${name.padEnd(width)}  ${results.length - bad.length} of ${results.length}  ${((Date.now() - from) / 1000).toFixed(0)} s${bad.map((r) => `\n    ✗ ${r.name}${r.note ? `: ${r.note}` : ""}`).join("")}`);
    }
  }));
} catch (e) { failed++; console.error(e.message); }
await tidy();
console.log(`${failed ? `${failed} failed, ${passed} passed` : `All ${passed} passed`} in ${((Date.now() - began) / 1000).toFixed(0)} s.${keepShots ? ` Pictures: ${PICTURES}` : ""}`);
process.exit(failed ? 1 : 0);
