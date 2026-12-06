#!/usr/bin/env node
// Build, sign and (with --upload) install this site's iPhone Shortcut: "Share to <site title>" in the Share Sheet.
// It sends the shared photos to the site's POST /api/share-upload with a Share code, then opens the claim link in
// Safari (the Upload page takes them from there). See src/share.js.
//
// One Shortcut per site: the site's address and name are built in. The Share code is NOT: iOS asks for it when the
// Shortcut is added (an "import question"), so the file holds no secret.
//
//   npm run shortcut                          the default site in wrangler.jsonc
//   npm run shortcut -- --env grandparents    a site under "env"
//   ... --upload                              also put it in the site's R2 bucket (served at /api/share/shortcut)
//   ... --local                               ... into the local dev bucket instead (npm run dev)
//   ... --url https://photos.example.com      the address, if wrangler.jsonc has no route (e.g. *.workers.dev)
//   ... --config other.jsonc                  read another config file than wrangler.jsonc
//   ... --no-sign                             skip signing (for checking the file; iOS won't import it unsigned)
//
// Needs macOS (12 or newer) for `shortcuts sign`, which asks Apple's servers to sign the file ("anyone" mode, so
// anyone can add it, not only your contacts). It is signed in the name of the Apple Account signed in on this Mac.
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname, resolve } from "node:path";
import { shortcutPlist } from "./shortcut-plist.mjs";
import { shortcutName } from "../src/webapp.js";

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const die = (msg) => { console.error(msg); process.exit(1); };

// wrangler.jsonc: comments and trailing commas removed (strings may contain "//", e.g. URLs, so strip outside strings only).
function readJsonc(path) {
  const src = readFileSync(path, "utf8");
  let out = "", inStr = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inStr) { out += c; if (c === "\\") out += src[++i]; else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === "/" && src[i + 1] === "/") { while (i < src.length && src[i] !== "\n") i++; out += "\n"; continue; }
    if (c === "/" && src[i + 1] === "*") { i = src.indexOf("*/", i + 2) + 1; continue; }
    out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

const envName = opt("env");
let cfg;
try { cfg = readJsonc(opt("config") || new URL("../wrangler.jsonc", import.meta.url)); } catch (e) { die(`Couldn't read wrangler.jsonc (${e.message}). Copy wrangler.example.jsonc first (see README.md).`); }
const site = envName ? cfg.env?.[envName] : cfg;
if (!site) die(`No site "${envName}" under "env" in wrangler.jsonc.`);
const title = opt("title") || site.vars?.SITE_TITLE || cfg.vars?.SITE_TITLE || "Family Photos";
const route = (site.routes || [])[0];
const host = typeof route === "string" ? route : route?.pattern;
let url = opt("url") || (host && !host.includes("REPLACE_ME") ? `https://${host.replace(/\/\*$/, "")}` : null);
if (!url) die("This site has no route in wrangler.jsonc. Give its address with --url https://…");
url = url.replace(/\/+$/, "");
if (!/^https:\/\//.test(url) && !flag("local")) die("The address must start with https://");
const bucket = (site.r2_buckets || cfg.r2_buckets || []).find((b) => b.binding === "BUCKET")?.bucket_name;

// Its name in the Share Sheet: the site's SITE_SHORTCUT_NAME, required (except for the local dev site) so every site's
// Shortcut is its own, and unique among the sites in this config. The site serves the file under the same name.
const vars = site.vars || {};
const sites = [["(default)", cfg.vars || {}], ...Object.entries(cfg.env || {}).map(([k, v]) => [`--env ${k}`, v.vars || {}])];
if (!vars.SITE_SHORTCUT_NAME && !flag("local")) {
  die(`Give this site's Shortcut a name of its own first: add "SITE_SHORTCUT_NAME" to ${envName ? `env.${envName}.vars` : "vars"} in wrangler.jsonc
(about 25 characters, how it reads in the Share Sheet, e.g. "Send to ${title}" or "Add to Grandma's Album"),
deploy the site (it serves the Shortcut under that name), then run this again.`);
}
const name = shortcutName({ SITE_SHORTCUT_NAME: vars.SITE_SHORTCUT_NAME, SITE_TITLE: title });
const same = sites.filter(([, v]) => v !== vars && v.SITE_SHORTCUT_NAME && shortcutName(v).toLowerCase() === name.toLowerCase()).map(([k]) => k);
if (same.length) die(`"${name}" is already the Shortcut name of ${same.join(", ")}. Each site's Shortcut needs its own name (SITE_SHORTCUT_NAME).`);
// Built in ./shortcuts/ (git ignores it): the file is signed for your Apple Account, so it isn't for the public repo.
// (`shortcuts sign` refuses files in the system's temporary folder, so the working files go beside the output.)
// One folder per site: Shortcuts names the Shortcut after the file, so the file is just "Share to <title>.shortcut".
const out = resolve(opt("out") || join("shortcuts", envName || "default", `${name}.shortcut`));
mkdirSync(dirname(out), { recursive: true });
const json = `${out}.json`, unsigned = out.replace(/\.shortcut$|$/, ".unsigned.shortcut"); // it must end in .shortcut
writeFileSync(json, JSON.stringify(shortcutPlist({ url, title })));
execFileSync("plutil", ["-convert", "binary1", "-o", unsigned, json]);
process.on("exit", () => { for (const f of [json, unsigned]) rmSync(f, { force: true }); });
if (flag("no-sign")) {
  writeFileSync(out, readFileSync(unsigned));
  console.log(`Built (not signed): ${out}`);
} else {
  try { execFileSync("shortcuts", ["sign", "--mode", "anyone", "--input", unsigned, "--output", out], { stdio: "inherit" }); }
  catch { die("Signing failed. It needs macOS 12+, the Shortcuts app, an internet connection and an Apple Account signed in on this Mac."); }
  console.log(`Built and signed: ${out}`);
}
console.log(`  "${name}" → ${url}/api/share-upload`);

const put = ["wrangler", "r2", "object", "put", `${bucket}/app/share.shortcut`, "--file", out, "--content-type", "application/octet-stream", flag("local") ? "--local" : "--remote", ...(envName ? ["--env", envName] : [])];
if (flag("upload") || flag("local")) {
  if (!bucket) die("No R2 bucket (binding BUCKET) for this site in wrangler.jsonc.");
  execFileSync("npx", put, { stdio: "inherit" });
  console.log(`Uploaded. The Upload page's "Download the Shortcut" now gives this file (${url}/api/share/shortcut).`);
} else {
  console.log(`To put it on the site: npm run shortcut -- ${envName ? `--env ${envName} ` : ""}--upload   (or: npx ${put.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ")})`);
}
