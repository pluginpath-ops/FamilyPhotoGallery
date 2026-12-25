// A site's own action and attention colours (Admin → Site → Appearance): the settings, the <style> the Worker inlines
// into the page, the app's manifest colour, and that any colour comes out readable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDb } from "./d1.mjs";
import { getSettings, putSettings, COLOR_KEYS } from "../src/admin.js";
import { forgetSetting } from "../src/auth.js";
import { manifest, siteColor, siteColors, siteColorsStyle } from "../src/webapp.js";
import { resetVersionForTests } from "../src/assets.js";
import worker from "../src/index.js";
import { roleColors, contrast, siteColorCss, hueGap, ROLE_DEFAULTS, THEME_BG, THEME_BG2 } from "../public/js/lib/colors.js";

const forget = () => Object.values(COLOR_KEYS).forEach(forgetSetting); // settings are cached per isolate
const admin = { id: "a", is_admin: 1 };
const post = (b) => new Request("https://x.test/api/admin/settings", { method: "POST", body: JSON.stringify(b) });
const settings = async (env) => (await (await getSettings(env, admin)).json()).colors;

// public/ from disk, standing in for the ASSETS binding.
const pub = new URL("../public", import.meta.url).pathname;
const ASSETS = { async fetch(req) {
  const path = new URL(req.url).pathname;
  try {
    return new Response(readFileSync(pub + (path === "/" ? "/index.html" : path), "utf8"), { headers: { "content-type": path.endsWith(".js") ? "text/javascript" : "text/html" } });
  } catch { return new Response("nope", { status: 404 }); }
} };
const site = (vars = {}) => ({ DB: testDb(), SESSION_SECRET: "s", ASSETS, SITE_TITLE: "Smith Photos", ...vars });
const get = (env, path, headers = {}) => worker.fetch(new Request(`https://x.test${path}`, { headers }), env, { waitUntil() {} });

test("settings: colours are #rrggbb, stored as picked; empty goes back to the default; admins only", async () => {
  forget();
  const env = site({ SITE_COLOR: "#E07A30" });
  assert.deepEqual(await settings(env), { action: "", attention: "", default_action: "#e07a30", default_attention: "#f5a524", default_is_icon: true });
  await putSettings(post({ color_action: " #FFEB3B ", color_attention: "#123abc" }), env, admin);
  assert.deepEqual(await settings(env), { action: "#ffeb3b", attention: "#123abc", default_action: "#e07a30", default_attention: "#f5a524", default_is_icon: true });
  for (const bad of ["red", "#fff", "#12345g", "ffeb3b", "#ffeb3b; color: red", 5]) {
    await assert.rejects(putSettings(post({ color_action: bad }), env, admin), (e) => e.status === 400, String(bad));
  }
  await assert.rejects(putSettings(post({ color_action: "#000000", color_attention: "nope" }), env, admin), (e) => e.status === 400);
  assert.equal((await settings(env)).action, "#ffeb3b", "a bad pair saves neither");
  await putSettings(post({ color_action: "", color_attention: null }), env, admin);
  assert.deepEqual([(await settings(env)).action, (await settings(env)).attention], ["", ""]);
  await assert.rejects(putSettings(post({ color_action: "#000000" }), env, { id: "b", is_admin: 0 }), (e) => e.status === 403);
  await assert.rejects(getSettings(env, { id: "b" }), (e) => e.status === 403);
  assert.equal((await settings(site())).default_action, ROLE_DEFAULTS.action, "no SITE_COLOR: the app's blue");
  assert.equal((await settings(site())).default_is_icon, false);
});

test("the page: a custom colour is inlined, fitted, after app.css, in all three theme blocks; the defaults add nothing", async () => {
  forget();
  resetVersionForTests();
  const plain = await (await get(site(), "/")).text();
  assert.ok(!plain.includes("site-colors"), "no settings, no SITE_COLOR: app.css's own colours");

  const env = site();
  await putSettings(post({ color_action: "#e07a30" }), env, admin);
  const res = await get(env, "/");
  const html = await res.text();
  const style = /<style id="site-colors">([\s\S]*?)<\/style>/.exec(html)?.[1];
  assert.ok(style, "inlined");
  assert.ok(html.indexOf('href="/app.css"') < html.indexOf('id="site-colors"'), "after app.css, so it wins");
  const light = roleColors("#e07a30", "light"), dark = roleColors("#e07a30", "dark");
  assert.match(style, new RegExp(`^:root \\{ --action-text: ${light.text};`, "m"), "light: the fitted (darker) orange");
  assert.notEqual(light.text, "#e07a30");
  assert.match(style, /@media \(prefers-color-scheme: dark\) \{ :root:not\(\[data-theme="light"\]\) \{ --action-text: #e07a30;/);
  assert.match(style, new RegExp(`:root\\[data-theme="dark"\\] \\{ --action-text: ${dark.text};`));
  assert.ok(style.includes(`--action-on: ${light.on}`) && light.on === "#14161a", "orange buttons get dark text");
  assert.ok(!style.includes("--attention-"), "attention at its default is left to app.css");

  const etag = res.headers.get("etag");
  assert.equal((await get(env, "/", { "if-none-match": etag })).status, 304);
  await putSettings(post({ color_action: "#e07a31" }), env, admin);
  assert.equal((await get(env, "/", { "if-none-match": etag })).status, 200, "a new colour is a new page");

  forget();
  const icon = await (await get(site({ SITE_COLOR: "#0f766e" }), "/")).text();
  assert.match(icon, /<style id="site-colors">[\s\S]*--action-text: #0f766e;/, "SITE_COLOR alone colours the page");
  assert.equal(siteColorsStyle(siteColors({}, { action: "#3A6FF7", attention: "#f5a524" })), "", "the defaults, however written: nothing");
});

test("manifest: the Action colour when set, otherwise SITE_COLOR or the title's colour, as before", async () => {
  forget();
  const env = site();
  assert.equal(manifest(env).theme_color, siteColor(env));
  assert.equal(manifest(env, "#E07A30").theme_color, "#e07a30");
  assert.equal(manifest(env, "nope").theme_color, siteColor(env));
  assert.equal(manifest({ ...env, SITE_COLOR: "#0f766e" }, "").theme_color, "#0f766e");
  const before = await (await get(env, "/api/app/manifest.webmanifest")).json();
  assert.equal(before.theme_color, siteColor(env));
  await putSettings(post({ color_action: "#e07a30" }), env, admin);
  const after = await (await get(env, "/api/app/manifest.webmanifest")).json();
  assert.equal(after.theme_color, "#e07a30");
  assert.equal(after.background_color, "#e07a30");
  assert.match(after.icons[0].src, /\?v=e07a30$/, "a new icon address, so phones fetch the new colour");
  const png = new Uint8Array(await (await get(env, "/api/app/icon-32.png")).arrayBuffer());
  assert.deepEqual([...png.subarray(1, 4)].map((c) => String.fromCharCode(c)).join(""), "PNG");
});

test("#ffeb3b as the action colour gives readable text in both themes", () => {
  for (const theme of ["light", "dark"]) {
    const r = roleColors("#ffeb3b", theme);
    for (const bg of [THEME_BG[theme], THEME_BG2[theme]]) assert.ok(contrast(r.text, bg) >= 4.5, `${theme} links on ${bg}`);
    assert.ok(contrast(r.on, r.fill) >= 4.5, `${theme} button label`);
    assert.ok(contrast(r.onTint, r.tint) >= 4.5, `${theme} text on the tint`);
    assert.ok(contrast(r.line, THEME_BG[theme]) >= 3, `${theme} rings`);
  }
  assert.notEqual(roleColors("#ffeb3b", "light").text, "#ffeb3b", "never used as-is where it fails");
  const css = siteColorCss({ action: "#ffeb3b" });
  assert.ok(css.includes(`--action-text: ${roleColors("#ffeb3b", "light").text};`));
});

test("hue warning: action and attention under 30° apart", () => {
  assert.ok(hueGap("#e07a30", "#f5a524") < 30, "the dog site's orange and the default amber are too close");
  assert.ok(hueGap("#e07a30", "#f7c948") >= 30, "its own yellow is far enough");
  assert.ok(hueGap("#3a6ff7", "#f5a524") > 150);
  assert.equal(hueGap("#777777", "#f5a524"), null, "a grey has no hue to clash");
  assert.equal(siteColorCss({ action: ROLE_DEFAULTS.action, attention: ROLE_DEFAULTS.attention }), "");
  assert.match(siteColorCss({ action: ROLE_DEFAULTS.action }, true), /--action-text/, "a preview keeps the defaults too");
});
