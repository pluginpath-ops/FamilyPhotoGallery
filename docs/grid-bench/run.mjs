// Runs the grid benchmark in a real (headless) Chrome and prints one JSON line per size. No dependencies (Node 22+).
//   node docs/grid-bench/run.mjs [--public <dir>] [--sizes 5000,20000,50000] [--sort date] [--width 375] [--height 812] [--runs 3] [--check]
// Compare two commits: check the other one out (git archive <rev> public | tar -x -C /tmp/old), run with --public /tmp/old/public.
// Needs Google Chrome (set CHROME=/path/to/chrome if it is elsewhere). Uses a throwaway profile; nothing is signed in.
import { spawn } from "node:child_process";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const publicDir = arg("public", fileURLToPath(new URL("../../public", import.meta.url)));
const sizes = arg("sizes", "5000,20000,50000").split(",").map(Number);
const sort = arg("sort", "date"), width = Number(arg("width", 375)), height = Number(arg("height", 812)), runs = Number(arg("runs", 3));
const port = 9100 + Math.floor(Math.random() * 500), dbg = port + 600;
const chrome = process.env.CHROME || ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(existsSync);
if (!chrome) throw new Error("Chrome not found; set CHROME");

const server = spawn(process.execPath, [fileURLToPath(new URL("./serve.mjs", import.meta.url)), publicDir, String(port)], { stdio: "ignore" });
const proc = spawn(chrome, ["--headless=new", `--remote-debugging-port=${dbg}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), "gridbench-"))}`,
  "--enable-precise-memory-info", "--no-first-run", "--disable-extensions", "--js-flags=--expose-gc", "about:blank"], { stdio: "ignore" });
const done = () => { proc.kill(); server.kill(); };
process.on("exit", done);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function target() {
  for (let i = 0; i < 100; i++) {
    try { const l = await (await fetch(`http://127.0.0.1:${dbg}/json`)).json(); const p = l.find((t) => t.type === "page"); if (p) return p.webSocketDebuggerUrl; } catch {}
    await sleep(200);
  }
  throw new Error("Chrome did not start");
}
const ws = new WebSocket(await target());
await new Promise((r) => ws.addEventListener("open", r));
let id = 0; const waiting = new Map();
ws.addEventListener("message", (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); });
const cdp = (method, params = {}) => new Promise((res, rej) => { const i = ++id; waiting.set(i, (d) => (d.error ? rej(new Error(d.error.message)) : res(d.result))); ws.send(JSON.stringify({ id: i, method, params })); });
await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: true });
await cdp("Page.enable");

const median = (a) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
if (process.argv.includes("--check")) {
  await cdp("Page.navigate", { url: `http://127.0.0.1:${port}/bench.html?n=${sizes[0]}&sort=${sort}&check=1` });
  for (let t = 0; t < 200; t++) {
    await sleep(250);
    const v = (await cdp("Runtime.evaluate", { expression: "JSON.stringify(window.__bench||null)", returnByValue: true })).result.value;
    if (v && v !== "null") { console.log(v); done(); process.exit(JSON.parse(v).failed?.length ? 1 : 0); }
  }
  console.log("timed out"); done(); process.exit(1);
}
for (const n of sizes) {
  const all = [];
  for (let r = 0; r < runs; r++) {
    await cdp("Page.navigate", { url: `http://127.0.0.1:${port}/bench.html?n=${n}&sort=${sort}` });
    let res;
    for (let t = 0; t < 600 && !res; t++) {
      await sleep(250);
      const v = (await cdp("Runtime.evaluate", { expression: "JSON.stringify(window.__bench||null)", returnByValue: true })).result.value;
      if (v && v !== "null") res = JSON.parse(v);
    }
    if (!res || res.error) throw new Error(`n=${n}: ${res?.error || "timed out"}`);
    all.push(res);
  }
  // Report the median run by first-paint time, with the spread alongside.
  const mid = [...all].sort((a, b) => a.list_to_first_paint_ms - b.list_to_first_paint_ms)[Math.floor(all.length / 2)];
  console.log(JSON.stringify({ ...mid, runs: all.length, first_paint_all_ms: all.map((x) => x.list_to_first_paint_ms), long_frames_all: all.map((x) => x.scroll.over_50ms) }));
}
done();
process.exit(0);
