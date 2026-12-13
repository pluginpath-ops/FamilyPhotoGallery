// Static server for the grid benchmark: node docs/grid-bench/serve.mjs [publicDir=public] [port=8799]
// Serves the app's static files from publicDir (point it at a checkout of any commit to compare), bench.html / bench.js
// from this folder, and a tiny placeholder for every thumbnail so no photo data or network is involved.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(process.argv[2] || join(here, "..", "..", "public"));
const port = Number(process.argv[3] || 8799);
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png" };
const thumb = (h) => `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="hsl(${parseInt(h.slice(0, 4), 16) % 360} 25% 60%)"/></svg>`;

createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const send = (code, body, type = "text/plain") => { res.writeHead(code, { "content-type": type, "cache-control": "no-store" }); res.end(body); };
  if (path.startsWith("/img/t/")) return send(200, thumb(path.slice(7)), "image/svg+xml");
  const file = path === "/bench.html" || path === "/bench.js" ? join(here, path.slice(1)) : resolve(root, "." + (path === "/" ? "/index.html" : path));
  if (!file.startsWith(root + sep) && !file.startsWith(here)) return send(403, "no");
  try { send(200, await readFile(file), types[extname(file)] || "application/octet-stream"); } catch { send(404, "not found"); }
}).listen(port, "127.0.0.1", () => console.log(`grid bench: http://127.0.0.1:${port}/bench.html?n=5000   (static files from ${root})`));
