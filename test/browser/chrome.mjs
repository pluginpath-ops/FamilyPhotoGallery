// A headless Chrome for the checks beside this file, over Chrome's own debugging socket: nothing to install but Chrome itself.
// It has a profile of its own, thrown away afterwards, and can only reach this computer.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROME = [process.env.CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
const KEYS = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, " ": 32 };

const running = new Set(); // no Chrome outlives the run, however it ends
process.once("exit", () => { for (const chrome of running) chrome.kill("SIGKILL"); });

/** Open `url` as someone already signed in (`cookie`, from signIn in scripts/test-site-lib.mjs) or, without it, as a stranger. */
export async function openPage(url, { cookie = "", phone = false, width = phone ? 375 : 1280, height = phone ? 812 : 900, shots } = {}) {
  const bin = CHROME.find((f) => f && existsSync(f));
  if (!bin) throw new Error("Google Chrome isn't where it usually is. Give its path in the environment variable CHROME.");
  const profile = mkdtempSync(join(tmpdir(), "test-site-chrome-"));
  const chrome = spawn(bin, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  running.add(chrome);
  const close = async () => {
    const gone = new Promise((r) => chrome.once("exit", r));
    chrome.kill("SIGKILL");
    await Promise.race([gone, sleep(3000)]);
    running.delete(chrome);
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* the system clears its temporary folder */ }
  };
  try {
    const browser = await new Promise((ok, no) => {
      let text = "";
      chrome.stderr.on("data", (d) => { text += d; const m = /ws:\/\/\S+/.exec(text); if (m) ok(m[0]); });
      chrome.once("error", no);
      setTimeout(() => no(new Error("Chrome did not start")), 20000).unref();
    });
    const targets = await (await fetch(`http://127.0.0.1:${new URL(browser).port}/json`)).json();
    const page = await connect(targets.find((t) => t.type === "page").webSocketDebuggerUrl, { shots });
    await page.size(width, height, phone);
    if (cookie) {
      const at = cookie.indexOf("=");
      await page.send("Network.setCookie", { name: cookie.slice(0, at), value: cookie.slice(at + 1), url, httpOnly: true });
    }
    await page.send("Page.navigate", { url });
    await page.until(`document.querySelector(${JSON.stringify(cookie ? "nav.side, nav.bottom, .login" : ".login")})`, 15000);
    await page.idle();
    return Object.assign(page, { close });
  } catch (e) { await close(); throw e; }
}

async function connect(address, { shots }) {
  const socket = new WebSocket(address), waiting = new Map(), asked = new Map();
  await new Promise((ok, no) => { socket.onopen = ok; socket.onerror = () => no(new Error("Chrome closed the connection")); });
  let last = 0, quietSince = Date.now();
  const errors = []; // what went wrong in the page: uncaught errors, and answers the server should never give
  const settle = (id) => { if (asked.delete(id) && !asked.size) quietSince = Date.now(); };
  const on = {
    "Runtime.exceptionThrown": ({ exceptionDetails: d }) => errors.push(d.exception?.description || d.text),
    "Network.requestWillBeSent": ({ requestId, request }) => { if (/^http/.test(request.url)) asked.set(requestId, request.url); },
    "Network.responseReceived": ({ requestId, response }) => { settle(requestId); if (response.status >= 500) errors.push(`${response.status} from ${new URL(response.url).pathname}`); },
    "Network.loadingFailed": ({ requestId }) => settle(requestId),
  };
  socket.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (!d.id) return on[d.method]?.(d.params);
    const [ok, no] = waiting.get(d.id) || [];
    waiting.delete(d.id);
    if (d.error) no?.(new Error(d.error.message)); else ok?.(d.result);
  };
  const send = (method, params = {}) => new Promise((ok, no) => {
    const id = ++last;
    waiting.set(id, [ok, no]);
    socket.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (waiting.delete(id)) no(new Error(`Chrome didn't answer: ${method}`)); }, 15000).unref();
  });
  await Promise.all(["Page.enable", "Runtime.enable", "Network.enable"].map((m) => send(m)));

  const page = {
    errors, send,

    /** The value of an expression in the page, or what statements `return` (they start with const, let or return, or end in a semicolon). Promises are waited for. */
    async eval(js) {
      const body = /^\s*(return|const|let)\b|;\s*$/.test(js) ? js : `return (${js})`;
      const r = await send("Runtime.evaluate", { expression: `(async () => { ${body} })()`, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text).split("\n")[0]);
      return r.result.value;
    },
    /** Wait until an expression is true, and return its value. */
    async until(js, ms = 5000) {
      for (const end = Date.now() + ms; ; await sleep(40)) {
        const v = await page.eval(js).catch(() => null);
        if (v) return v;
        if (Date.now() > end) throw new Error(`Never happened: ${js.length > 160 ? `${js.slice(0, 160)}…` : js}`);
      }
    },
    /** Wait until the page has asked for nothing for a moment (or `ms` have gone by). */
    async idle(ms = 5000) {
      quietSince = Math.max(quietSince, Date.now() - 50);
      for (const end = Date.now() + ms; Date.now() < end; await sleep(30)) if (!asked.size && Date.now() - quietSince > 250) return;
    },

    size: async (width, height, phone = false) => {
      page.width = width; // innerWidth won't do: a phone zooms out to fit a page that is too wide, and innerWidth grows with it
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: phone ? 2 : 1, mobile: phone });
      await send("Emulation.setTouchEmulationEnabled", { enabled: phone });
    },
    /** Go to a place in the app, such as "#/people". */
    async go(hash) { await page.eval(`void (location.hash = ${JSON.stringify(hash)})`); await page.idle(); },
    hash: () => page.eval("location.hash"),

    /** Click the middle of something: a CSS selector, or "=Save" for the button, link or label that says exactly that. `within` narrows it to a selector. */
    async click(what, { within = "" } = {}) {
      const find = what[0] === "="
        ? `[...root.querySelectorAll("button, a, summary, label, span.lbl")].filter((e) => e.textContent.trim() === ${JSON.stringify(what.slice(1))} && e.getClientRects().length).at(-1)`
        : `[...root.querySelectorAll(${JSON.stringify(what)})].find((e) => e.getClientRects().length)`;
      const where = () => page.until(`const root = ${within ? `document.querySelector(${JSON.stringify(within)})` : "document"}; const el = root && ${find}; if (!el) return null; el.scrollIntoView({ block: el.closest(".lb") ? "nearest" : "center" }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2];`)
        .catch(() => { throw new Error(`Nothing to click: ${what}`); });
      let at = await where();
      for (let i = 0, still = 0; i < 60 && still < 2; i++) { // until it stands still and nothing is on its way: a picture arriving above it moves it just as it is pressed
        await sleep(25);
        const now = await where();
        still = !asked.size && Math.abs(now[0] - at[0]) < 1 && Math.abs(now[1] - at[1]) < 1 ? still + 1 : 0;
        at = now;
      }
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], button: "left", clickCount: 1 });
      await sleep(60);
      await page.idle();
    },
    /** Come back to the page after `seconds` somewhere else (its clock moves on by as much). */
    async comeBack(seconds = 60) { await page.eval(`window.__now ||= Date.now.bind(Date); window.__away = (window.__away || 0) + ${seconds * 1000}; Date.now = () => window.__now() + window.__away; window.dispatchEvent(new Event("focus"));`); await page.idle(); },
    /** Tap the corner of the screen, which is outside any open dialog. */
    async tapOutside() {
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: 5, y: 5, button: "left", clickCount: 1 });
      await sleep(200);
    },
    /** Pull the plug: nothing reaches the site until offline(false). `only`: just addresses matching this pattern ("*people-page.js*"). */
    offline: (on = true, only = null) => (only ? send("Network.setBlockedURLs", { urls: on ? [only] : [] }) : send("Network.emulateNetworkConditions", { offline: on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })),
    /** What a screen reader is given: [{ role, name, ... }] of everything on the page that it announces. */
    async spoken() {
      const { nodes } = await send("Accessibility.getFullAXTree");
      return nodes.filter((n) => !n.ignored).map((n) => ({ role: n.role?.value, name: (n.name?.value || "").trim(), ...Object.fromEntries((n.properties || []).map((p) => [p.name, p.value?.value])) }));
    },
    /** Make the page's requests to addresses containing `part` fail: with this message from the server, or as if offline. `mend` ends it. */
    breakRequests: (part, { method = "", message = "" } = {}) => page.eval(`window.__fetch ||= window.fetch; window.__broken = 0; window.fetch = (u, o) => { if (!String(u).includes(${JSON.stringify(part)}) || (${JSON.stringify(method)} && o?.method !== ${JSON.stringify(method)})) return window.__fetch(u, o); window.__broken++; return ${JSON.stringify(message)} ? new Promise((r) => setTimeout(() => r(new Response(JSON.stringify({ error: ${JSON.stringify(message)} }), { status: 500 })), 150)) : Promise.reject(new TypeError("No connection")); }; return 1;`),
    mend: () => page.eval("void (window.fetch = window.__fetch)"),
    async type(text) { await send("Input.insertText", { text }); await sleep(80); await page.idle(); },
    async key(key) {
      const text = key === "Enter" ? "\r" : key === " " ? " " : undefined, code = key === " " ? "Space" : key;
      const common = { key, code, windowsVirtualKeyCode: KEYS[key] || 0 };
      await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", text, ...common });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...common });
      await sleep(60);
      await page.idle();
    },
    /** Put files in a file box. */
    async choose(selector, files) {
      const { root } = await send("DOM.getDocument"), { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector });
      await send("DOM.setFileInputFiles", { nodeId, files });
    },
    /** Empty a box and leave the cursor in it. */
    clear: (selector) => page.eval(`const i = document.querySelector(${JSON.stringify(selector)}); i.value = ""; i.dispatchEvent(new Event("input", { bubbles: true })); i.focus();`),

    text: (selector) => page.eval(`document.querySelector(${JSON.stringify(selector)})?.textContent || ""`),
    texts: (selector) => page.eval(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.textContent.trim())`),
    count: (selector) => page.eval(`document.querySelectorAll(${JSON.stringify(selector)}).length`),
    /** What the open list of suggestions offers. */
    suggestions: () => page.eval(`[...document.querySelectorAll(".suggest-float:not([hidden]) li")].map((l) => l.firstChild.textContent)`),
    /** The heading of the open dialog, or null. */
    dialog: () => page.eval(`const d = [...document.querySelectorAll("dialog[open]")].at(-1); return d ? d.querySelector("h2")?.textContent || "(no heading)" : null;`),
    toast: () => page.eval(`document.querySelector("#toast")?.textContent || null`),
    /** The site's own API, as the person signed in. */
    api: (path, body) => page.eval(`return fetch(${JSON.stringify(path)}, ${JSON.stringify(body === undefined ? {} : { method: "POST", headers: { "x-requested-with": "photos", "content-type": "application/json" }, body: JSON.stringify(body) })}).then((r) => r.json())`),
    /** What sticks out of the open dialog, or else of the page, to the side: a list that should be empty. */
    sticksOut: () => page.eval(`const d = [...document.querySelectorAll("dialog[open]")].at(-1), out = []; if (!d) return document.documentElement.scrollWidth > ${page.width} ? [\`the page is \${document.documentElement.scrollWidth} px wide on a ${page.width} px screen\`] : []; const b = d.getBoundingClientRect(); if (b.left < 0 || b.right > ${page.width}) out.push("the dialog"); for (const e of d.querySelectorAll("button, input, select, textarea, .chips")) { const r = e.getBoundingClientRect(); if (r.width && (r.left < b.left - 1 || r.right > b.right + 1)) out.push(e.textContent.trim() || e.placeholder || e.tagName); } return out;`),
    /** Close whatever dialogs are open. */
    async closeDialogs() {
      for (let i = 0; i < 6 && (await page.dialog()); i++) if ((await page.dialog()) === "Discard changes?") await page.click("=Discard"); else await page.key("Escape");
    },
    /** A picture of the page, in the folder the run prints. */
    async shot(name) {
      const { data } = await send("Page.captureScreenshot", { format: "png" }), file = join(shots, `${name.replace(/[^\w-]+/g, "-")}.png`);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, Buffer.from(data, "base64"));
      return file;
    },
  };
  return page;
}
