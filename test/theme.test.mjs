import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// The inline script in public/index.html: sets <html data-theme> and the theme-color meta from localStorage and the OS.
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];

function run(saved, osDark) {
  const dataset = {}, meta = { content: "" }, listeners = {};
  const ctx = {
    document: { documentElement: { dataset }, querySelector: () => meta },
    matchMedia: () => ({ matches: osDark, addEventListener: (e, f) => { listeners[e] = f; } }),
    localStorage: { getItem: () => saved },
    addEventListener: () => {},
  };
  vm.runInNewContext(script, ctx);
  return { dataset, meta };
}

test("System sets no attribute; the theme colour follows the OS", () => {
  assert.equal(run(null, false).dataset.theme, undefined);
  assert.equal(run(null, false).meta.content, "#ffffff");
  assert.equal(run(null, true).meta.content, "#16171a");
});
test("Light and Dark win over the OS", () => {
  const l = run("light", true), d = run("dark", false);
  assert.equal(l.dataset.theme, "light"); assert.equal(l.meta.content, "#ffffff");
  assert.equal(d.dataset.theme, "dark"); assert.equal(d.meta.content, "#16171a");
});
test("anything else saved counts as System", () => assert.equal(run("purple", false).dataset.theme, undefined));
