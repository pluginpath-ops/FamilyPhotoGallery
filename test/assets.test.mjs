import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { importsOf, describeModules, serveShell, serveVersioned, resetVersionForTests } from "../src/assets.js";

const root = new URL("../public", import.meta.url).pathname;
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const files = walk(join(root, "js")).filter((f) => f.endsWith(".js")).map((f) => "/" + relative(root, f));
const read = (p) => readFileSync(join(root, p), "utf8");

// A stand-in for the ASSETS binding: serves public/ from disk.
const env = {
  ASSETS: { async fetch(req) {
    const path = new URL(req.url).pathname;
    try {
      const body = read(path === "/" ? "/index.html" : path);
      return new Response(body, { headers: { "content-type": path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : "text/html" } });
    } catch { return new Response("nope", { status: 404 }); }
  } },
};
const shell = () => serveShell(new Request("https://x.test/"), env, new URL("https://x.test/"));

test("importsOf finds static, multi-line and dynamic imports", () => {
  const src = `import { a } from "./a.js";\nimport {\n  b,\n  c\n} from "../lib/b.js";\nexport { d } from './d.js';\nimport "./side.js";\nconst x = await import("./lazy.js");\nimport("/vendor/skip.js");`;
  const r = importsOf("/js/sub/m.js", src);
  assert.deepEqual(r.staticIn, ["/js/sub/a.js", "/js/lib/b.js", "/js/sub/d.js", "/js/sub/side.js"]);
  assert.deepEqual(r.dynamicIn, ["/js/sub/lazy.js"]);
});

test("every module in public/js is reachable from app.js (so the version covers all of them)", () => {
  const sources = Object.fromEntries(files.map((p) => [p, read(p)]));
  const seen = new Set(["/js/app.js"]);
  for (const p of seen) {
    const { staticIn, dynamicIn } = importsOf(p, sources[p]);
    for (const q of [...staticIn, ...dynamicIn]) {
      if (q.startsWith("/js/")) { assert.ok(sources[q], `${p} imports ${q}, which does not exist`); seen.add(q); }
    }
  }
  assert.deepEqual(files.filter((f) => !seen.has(f)), [], "modules the crawl can't reach would be served unversioned");
});

test("the version changes with any module's content, and preload lists the entry first", async () => {
  const a = await describeModules({ "/js/app.js": 'import "./x.js";', "/js/x.js": "1" });
  const b = await describeModules({ "/js/app.js": 'import "./x.js";', "/js/x.js": "2" });
  assert.match(a.version, /^[0-9a-f]{12}$/);
  assert.notEqual(a.version, b.version);
  assert.deepEqual(a.preload, ["/js/app.js", "/js/x.js"]);
});

test("the shell points at the versioned entry and stylesheet, and preloads only the static chain", async () => {
  resetVersionForTests();
  const html = await (await shell()).text();
  assert.match(html, /<script type="module" src="\/api\/v\/[0-9a-f]{12}\/js\/app\.js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="\/api\/v\/[0-9a-f]{12}\/app\.css">/);
  assert.match(html, /<link rel="modulepreload" href="\/api\/v\/[0-9a-f]{12}\/js\/ui\.js">/);
  assert.match(html, /<link rel="modulepreload" href="\/api\/v\/[0-9a-f]{12}\/js\/lightbox\.js">/);
  assert.ok(!html.includes('src="/js/app.js"'));
  assert.ok(!html.includes('href="/app.css"'));
  // Heavy action-only / prose modules stay out of the startup preload chain.
  for (const lazy of ["/js/changelog.js", "/js/about.js", "/js/faces.js", "/js/download.js", "/js/imaging.js", "/js/lib/jpeg.js", "/js/lib/phash.js"]) {
    assert.ok(!html.includes(lazy), `${lazy} should be lazy-loaded, not preloaded`);
  }
});

test("a versioned module or stylesheet is immutable for the current version and uncached for any other", async () => {
  resetVersionForTests();
  const html = await (await shell()).text();
  const v = /\/api\/v\/([0-9a-f]{12})\//.exec(html)[1];
  const u = new URL(`https://x.test/api/v/${v}/js/lib/dates.js`);
  const ok = await serveVersioned(new Request(u), env, u);
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("cache-control"), /immutable/);
  assert.equal(await ok.text(), read("/js/lib/dates.js"));
  const cssUrl = new URL(`https://x.test/api/v/${v}/app.css`);
  const cssRes = await serveVersioned(new Request(cssUrl), env, cssUrl);
  assert.equal(cssRes.status, 200);
  assert.match(cssRes.headers.get("cache-control"), /immutable/);
  assert.equal(await cssRes.text(), read("/app.css"));
  const o = new URL("https://x.test/api/v/000000000000/js/ui.js");
  assert.equal((await serveVersioned(new Request(o), env, o)).headers.get("cache-control"), "no-store");
});

test("versioned paths only serve modules under /js/", async () => {
  const bad = ["/api/v/000000000000/js/../src/index.js", "/api/v/000000000000/vendor/x.js"].map((p) => new URL("https://x.test" + p));
  for (const u of bad) assert.equal(await serveVersioned(new Request(u), env, u), null);
  const m = new URL("https://x.test/api/v/000000000000/js/nope.js");
  assert.equal((await serveVersioned(new Request(m), env, m)).status, 404);
});

test("the shell is revalidated with its own etag, never the asset's (a stale 304 would keep an old version)", async () => {
  resetVersionForTests();
  let seen = "unset";
  const spy = { ASSETS: { fetch: (req) => { seen = req.headers.get("if-none-match"); return env.ASSETS.fetch(req); } } };
  const u = new URL("https://x.test/");
  const first = await serveShell(new Request(u), spy, u);
  const etag = first.headers.get("etag");
  assert.ok(etag);
  const again = await serveShell(new Request(u, { headers: { "if-none-match": etag } }), spy, u);
  assert.equal(again.status, 304);
  assert.equal(seen, null, "the browser's validator must not reach the asset");
  const other = await serveShell(new Request(u, { headers: { "if-none-match": '"bc733e144a19df681f1da1f4a2b32d7f"' } }), spy, u);
  assert.equal(other.status, 200);
});
