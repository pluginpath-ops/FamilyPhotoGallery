// Read-only measurement of the test site: SITE_URL is its address, PASSWORD_FILE a file whose first line is "name: password". Signs in once (adds one device row, as any browser would); otherwise GETs only.
import { readFileSync, writeFileSync } from "node:fs";
const origin = process.env.SITE_URL;
const line = readFileSync(process.env.PASSWORD_FILE, "utf8").split("\n")[0];
const password = line.slice(line.indexOf(":") + 1).trim();
let cookie = "";
const out = [];
async function call(path, { method = "GET", body, headers = {}, enc = "gzip, br" } = {}) {
  const t = performance.now();
  const res = await fetch(origin + path, { method, redirect: "manual", headers: { "x-requested-with": "photos", "accept-encoding": enc, ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const buf = Buffer.from(await res.arrayBuffer());
  const ms = Math.round(performance.now() - t);
  const set = res.headers.getSetCookie?.() || [];
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  const h = Object.fromEntries(["content-type", "content-encoding", "content-length", "cache-control", "etag", "cf-cache-status", "age"].map((k) => [k, res.headers.get(k)]));
  return { path, status: res.status, decoded: buf.length, ms, h, buf };
}
const rec = (r, note = "") => { out.push({ path: r.path, status: r.status, bytes_decoded: r.decoded, ms: r.ms, ...r.h, note }); return r; };

// Static assets (public, no cookie needed). Wire size: fetch with identity vs. compressed via raw content-length where given.
const js = ["/js/app.js"];
const html = rec(await call("/"));
const css = rec(await call("/app.css"));
const sw = rec(await call("/sw.js"));
// Discover the JS module graph by scanning imports from app.js recursively.
const seen = new Set(); const queue = ["/js/app.js"]; let jsBytes = 0, jsCount = 0;
while (queue.length) {
  const p = queue.shift(); if (seen.has(p)) continue; seen.add(p);
  const r = rec(await call(p)); jsBytes += r.decoded; jsCount++;
  const src = r.buf.toString();
  for (const m of src.matchAll(/(?:import|export)\s[^"'`;]*?from\s*["']([^"']+)["']|import\s*["']([^"']+)["']/g)) {
    const spec = m[1] || m[2]; if (!spec || !spec.startsWith(".") && !spec.startsWith("/")) continue;
    queue.push(new URL(spec, origin + p).pathname);
  }
}
const dyn = [];
for (const p of seen) { const src = (await call(p)).buf.toString(); for (const m of src.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) dyn.push([p, m[1]]); }

// Sign in, then the boot sequence.
const login = await call("/api/login", { method: "POST", body: { password } });
out.push({ path: "/api/login", status: login.status });
const boot = rec(await call("/api/boot"));
const bootJ = JSON.parse(boot.buf);
const tags = new URLSearchParams(bootJ.tags).toString();
rec(await call(`/api/boot?${tags}`), "boot with held tags");
rec(await call("/api/rev"));
const list = rec(await call("/api/photos?"));
rec(await call("/api/photos?", { enc: "identity" }), "identity encoding");
rec(await call("/api/photos?", { headers: { "if-none-match": list.h.etag } }), "revalidate");
rec(await call("/api/photos?sort=added"));
rec(await call("/api/upload-batches"));
rec(await call("/api/facets"));
rec(await call("/api/family"));
rec(await call("/api/people"));
rec(await call("/api/collections"));
const photos = JSON.parse(list.buf).photos;
// Thumbnails: sizes of the first 30 thumbs, one display, one mid.
let thumbBytes = 0; const thumbs = photos.slice(0, 40);
for (const r of thumbs) { const t = await call(`/img/t/${r[1]}.jpg`); thumbBytes += t.decoded; if (r === thumbs[0]) rec(t, "first thumb"); }
const one = rec(await call(`/api/photos/${photos[0][0]}`));
const p = JSON.parse(one.buf);
const keys = Object.entries(p).filter(([k, v]) => typeof v === "string" && /^[odmtf]\//.test(v));
const sizes = {};
for (const [k, v] of keys) { const r = await call(`/img/${v}`); sizes[k] = r.decoded; if (k === keys[0][0]) rec(r, k); }
rec(await call(`/img/t/${photos[0][1]}.jpg`, { headers: { "if-none-match": `"${photos[0][1]}"` } }), "thumb 304");
// Aggregate sizes across all photos (display/mid/thumb) to see variant ratio.
const agg = { n: 0, thumb: 0, mid: 0, display: 0, orig: 0, bytes_col: 0 };
for (const r of photos) {
  const d = JSON.parse((await call(`/api/photos/${r[0]}`)).buf);
  agg.n++; agg.bytes_col += d.bytes || 0;
  for (const [k, v] of Object.entries(d)) if (typeof v === "string" && /^[odmt]\//.test(v)) {
    const head = await fetch(`${origin}/img/${v}`, { method: "GET", headers: { cookie, range: "bytes=0-0" } });
    const len = Number(head.headers.get("content-length")); await head.body?.cancel();
    agg[{ o: "orig", d: "display", m: "mid", t: "thumb" }[v[0]]] += len;
  }
}
writeFileSync(process.argv[2], JSON.stringify({ out, jsBytes, jsCount, modules: [...seen], dyn, thumbBytes, thumbN: thumbs.length, sizes, photoKeys: Object.keys(p), photoCount: photos.length, listRowExample: photos[0], agg, me: Object.keys(bootJ.me), bootKeys: Object.keys(bootJ) }, null, 1));
console.log("done");
