#!/usr/bin/env node
// A site on this computer with made-up photos and people, to look at a change in a browser:
//
//   npm run test-site                  (PORT=9000 or -- --port 9000 for another address; the default is 8790, or the next free one)
//
// It runs this checkout's code (a git worktree is fine), needs nothing set up first, and starts from scratch each time. The
// address it prints signs you in, so nobody needs the passwords: they are made up on each run and kept in the site's folder under
// .wrangler/test-site, which is deleted when it stops. Nothing reaches Cloudflare or any real site.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { SITES, isFree, migrate, newSite, seed, signIn, start, sweep } from "./test-site-lib.mjs";

const given = process.argv.indexOf("--port"), asked = Number(given > 0 ? process.argv[given + 1] : process.env.PORT) || 0;
let port = asked || 8790;
if (asked && !(await isFree(port))) { console.error(`Port ${port} is in use. Give another with -- --port, or none to take the next free one.`); process.exit(1); }
while (!asked && !((await isFree(port)) && (await isFree(port + 1)))) port += 2;
let sitePort = port + 1;
while (!(await isFree(sitePort))) sitePort++;

sweep();
// The site gets a name made up for this run (anything.localhost is this computer). Browsers keep cookies, the photo list and
// pictures by name, so nothing is left over from the run before, and two sites open at once don't sign each other out.
const host = `test-${randomBytes(3).toString("hex")}.localhost`, home = `http://${host}:${sitePort}`;
const dir = join(SITES, String(port)), began = Date.now();
let site, door, stopping;
const stop = (code = 0) => (stopping ||= (async () => { door?.close(); await site?.stop(); rmSync(dir, { recursive: true, force: true }); process.exit(code); })());
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => stop());

try {
  console.log("Making a test site…");
  const made = newSite(dir, home), { secrets } = made;
  migrate(made);
  site = await start(made, { port: sitePort });
  const n = await seed(site.url, secrets);

  // The front door: signs the browser in and sends it to the site.
  const signedIn = {};
  const cookieFor = async (as) => {
    const still = signedIn[as] && (await fetch(`${site.url}/api/me`, { headers: { cookie: signedIn[as] } })).ok;
    return still ? signedIn[as] : (signedIn[as] = (await signIn(site.url, secrets, as)).cookie);
  };
  door = createServer(async (req, res) => {
    const u = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const go = (location, headers = {}) => res.writeHead(302, { location, "cache-control": "no-store", ...headers }).end();
    try {
      if (u.pathname !== "/") return res.writeHead(404).end();
      if (u.hostname !== host) return go(`http://${host}:${port}/${u.search}`);
      const as = u.searchParams.get("as") || "admin";
      if (!["admin", "family", "nobody"].includes(as)) return res.writeHead(400).end("as=admin, as=family or as=nobody");
      const cookie = as === "nobody" ? "ph=; Max-Age=0" : await cookieFor(as);
      go(`${home}/`, { "set-cookie": `${cookie}; Path=/; HttpOnly; SameSite=Lax` });
    } catch (e) { res.writeHead(500).end(String(e.message)); }
  });
  await new Promise((ok, no) => door.once("error", no).listen(port, "127.0.0.1", ok));

  console.log(`Ready in ${((Date.now() - began) / 1000).toFixed(0)} s: ${n.photos} made-up photos and ${n.people} people.

  http://localhost:${port}              opens it signed in as the admin
  http://localhost:${port}/?as=family   as someone in the family who isn't the admin
  http://localhost:${port}/?as=nobody   signed out, at the password page

Changes to the code show when you reload the page. Stop it with Ctrl-C; its data goes with it.\n`);
  site.log = (t) => process.stdout.write(t); // requests and the Worker's own errors
  await site.ended;
  if (!stopping) { console.error("The site stopped by itself."); await stop(1); }
} catch (e) { if (!stopping) { console.error(e.message); await stop(1); } }
