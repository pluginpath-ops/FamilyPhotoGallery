// Versioned front-end modules: the page's JavaScript is served from /api/v/<version>/js/..., where <version> is a short
// hash of every module's content, with a one-year "immutable" cache. The app shell (index.html, still revalidated on every
// load) points at the current version, so:
//   - a visit after nothing changed re-requests none of the ~50 modules (before: one conditional request each, every load);
//   - a deploy that changes any module changes the version, so every browser fetches the new set, never a mix of old and new;
//   - the modules' own relative imports ("./x.js") resolve under the same versioned prefix, so no module needed editing;
//   - the shell lists the modules needed for the first screen as <link rel="modulepreload">, so the browser fetches the
//     whole import chain at once instead of discovering it one level per round trip.
// Nothing here runs at build time: the version is worked out from the deployed files the first time an isolate needs it,
// by following the modules' import lines from app.js. If anything fails, the shell is served unchanged (plain /js/app.js).

const ENTRY = "/js/app.js";
const STYLE = "/app.css";
const SCRIPT_TAG = '<script type="module" src="/js/app.js"></script>';
const STYLE_TAG = '<link rel="stylesheet" href="/app.css">';
const STATIC_IMPORT = /(?:^|[\n;])\s*(?:import|export)\s[^"'`;]*?from\s*["'](\.{1,2}\/[^"']+)["']|(?:^|[\n;])\s*import\s*["'](\.{1,2}\/[^"']+)["']/g;
const DYNAMIC_IMPORT = /\bimport\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;
export const VERSION_PREFIX = "/api/v/";
const VERSIONED = /^\/api\/v\/([0-9a-f]{12})(\/(?:js\/[A-Za-z0-9_\-/]+\.js|app\.css))$/;

const resolve = (from, spec) => new URL(spec, "https://x" + from).pathname;

/** Pure: the modules a source text imports ("./x.js" style only), as absolute paths. */
export function importsOf(path, source) {
  const staticIn = [], dynamicIn = [];
  for (const m of source.matchAll(STATIC_IMPORT)) staticIn.push(resolve(path, m[1] || m[2]));
  for (const m of source.matchAll(DYNAMIC_IMPORT)) dynamicIn.push(resolve(path, m[1]));
  return { staticIn, dynamicIn };
}

/** Pure: given a { path: source } map, the version and the preload list. */
export async function describeModules(sources) {
  const paths = Object.keys(sources).sort();
  const data = new TextEncoder().encode(paths.map((p) => p + "\n" + sources[p]).join("\n\0\n"));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  const version = [...digest.slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const seen = new Set([ENTRY]), order = [ENTRY];
  for (let i = 0; i < order.length; i++) {
    for (const p of importsOf(order[i], sources[order[i]]).staticIn) if (sources[p] && !seen.has(p)) { seen.add(p); order.push(p); }
  }
  return { version, preload: order };
}

let current = null; // one promise per isolate
async function crawl(env, origin) {
  const sources = {};
  let level = [ENTRY];
  while (level.length) {
    const texts = await Promise.all(level.map(async (p) => {
      const res = await env.ASSETS.fetch(new Request(origin + p));
      if (!res.ok || !/javascript/.test(res.headers.get("content-type") || "")) throw new Error("module unavailable: " + p);
      return res.text();
    }));
    const next = new Set();
    level.forEach((p, i) => {
      sources[p] = texts[i];
      const { staticIn, dynamicIn } = importsOf(p, texts[i]);
      for (const q of [...staticIn, ...dynamicIn]) if (!(q in sources) && !level.includes(q)) next.add(q);
    });
    level = [...next];
  }
  // Include app.css in the version hash so CSS changes also bust the immutable URL.
  const cssRes = await env.ASSETS.fetch(new Request(origin + STYLE));
  if (cssRes.ok) sources[STYLE] = await cssRes.text();
  return describeModules(sources);
}
export function currentVersion(env, origin) {
  if (!current) current = crawl(env, origin).catch((e) => { current = null; throw e; });
  return current;
}
export const resetVersionForTests = () => { current = null; };

const cspCache = new Map();
/** Content-Security-Policy for the app shell, allowing only this origin and the exact inline theme script by SHA-256. */
async function shellCsp(html) {
  const m = /<script>([\s\S]*?)<\/script>/.exec(html);
  const inline = m ? m[1] : "";
  if (!cspCache.has(inline)) {
    if (cspCache.size > 10) cspCache.clear();
    let hash = "";
    if (inline) {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(inline)));
      hash = ` 'sha256-${btoa(String.fromCharCode(...digest))}'`;
    }
    cspCache.set(inline, `default-src 'self'; script-src 'self'${hash} 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' blob: data:; worker-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`);
  }
  return cspCache.get(inline);
}

/**
 * The app shell, with the versioned entry script and modulepreload hints. `colors` ({ head, tag }, from src/webapp.js):
 * the site's own colours, a <style> put at the end of <head> (after app.css, so it wins) and a tag that goes into the
 * ETag, so a new colour is a new page. Without the versioning (if it can't be worked out) the colours still go in.
 */
export async function serveShell(request, env, url, colors = {}) {
  // Never pass the browser's conditional headers on: a 304 from the asset would keep a page built for an older version.
  const plain = new Request(request.url, { method: request.method });
  const res = await env.ASSETS.fetch(plain);
  if (request.method !== "GET" || !res.ok || !/text\/html/.test(res.headers.get("content-type") || "")) return res;
  const head = colors.head || "";
  const withColors = (html) => (head && html.includes("</head>") ? html.replace("</head>", `  ${head}\n</head>`) : html);
  const headers = new Headers(res.headers);
  for (const h of ["etag", "content-length", "content-encoding"]) headers.delete(h);
  const html = await res.text();
  headers.set("content-security-policy", await shellCsp(html));
  try {
    if (!html.includes(SCRIPT_TAG)) throw new Error("no entry script");
    const { version, preload } = await currentVersion(env, url.origin);
    const at = (p) => `${VERSION_PREFIX}${version}${p}`;
    const tags = preload.map((p) => `<link rel="modulepreload" href="${at(p)}">`).join("\n  ");
    let body = html.replace(SCRIPT_TAG, `${tags}\n  <script type="module" src="${at(ENTRY)}"></script>`);
    if (body.includes(STYLE_TAG)) body = body.replace(STYLE_TAG, `<link rel="stylesheet" href="${at(STYLE)}">`);
    body = withColors(body);
    // Our own validator: it changes with the version and the colours, so a browser's copy is only reused when nothing changed.
    const etag = `"${version}${colors.tag ? `-${colors.tag}` : ""}-${body.length}"`;
    headers.set("etag", etag);
    if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
    return new Response(body, { status: 200, headers });
  } catch { // the plain shell: works as before, in the site's colours
    return new Response(head ? withColors(html) : html, { status: res.status, headers });
  }
}

/** GET /api/v/<version>/js/<file>.js or /api/v/<version>/app.css: cached for a year if <version> is the current one. */
export async function serveVersioned(request, env, url) {
  const m = VERSIONED.exec(url.pathname);
  if (!m || !["GET", "HEAD"].includes(request.method)) return null;
  const res = await env.ASSETS.fetch(new Request(url.origin + m[2], { method: request.method }));
  const expectedType = m[2].endsWith(".css") ? /css/ : /javascript/;
  if (!res.ok || !expectedType.test(res.headers.get("content-type") || "")) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  let ok = false;
  try { ok = (await currentVersion(env, url.origin)).version === m[1]; } catch { /* leave it uncached */ }
  const headers = new Headers(res.headers);
  headers.delete("etag");
  headers.set("cache-control", ok ? "public, max-age=31536000, immutable" : "no-store");
  return new Response(res.body, { status: 200, headers });
}
