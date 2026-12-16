// CI check for public/app.css (docs/plans/design-pass.md, part 1c). Fails if:
//  - a colour literal (#hex, rgb(), hsl(), or %23hex in a data: URL) appears outside the token blocks (:root …) and
//    the overlays on photos listed in OVERLAYS below;
//  - var(--x) or var(--x, fallback) names a custom property that is never defined (in app.css, or set from public/js);
//  - the role colours in the token blocks differ from what scripts/gen-role-css.mjs generates.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { roleLines } from "./gen-role-css.mjs";
import { parse } from "./css-parse.mjs";

const root = new URL("..", import.meta.url).pathname;
const css = readFileSync(join(root, "public/app.css"), "utf8");

/** Rules that draw over photos (the black viewer and its controls, badges and washes on tiles, face boxes): fixed
 * black, white, face-box yellow and star gold on purpose, the same in both themes. A rule is exempt only if every one
 * of its selectors starts with one of these. */
const OVERLAYS = [".lb", ".lb-top", ".lb-nav", ".lb-caption", ".lb-fact", ".lb-edit", ".lb-hd", ".lb-mark", ".lb-star", ".lb-down",
  ".badge", ".check", ".mid-view", ".face-outline", ".point-marker", ".photo-peek", ".photo-peek-box", ".photo-peek-bar", ".q-pill", ".cover-face small"];
const isOverlay = (sel) => OVERLAYS.some((p) => sel === p || (sel.startsWith(p) && /^[\s.:[>]/.test(sel.slice(p.length))));
const isTokenBlock = (prelude) => prelude.split(",").every((s) => s.trim().startsWith(":root"));

const blocks = parse(css);
const problems = [];

// 1. Colour literals.
const LITERAL = /#[0-9a-f]{3,8}\b|%23[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/gi;
for (const b of blocks) {
  if (b.prelude.startsWith("@") || isTokenBlock(b.prelude)) continue;
  const lits = b.decls.match(LITERAL);
  if (!lits) continue;
  const inKeyframes = b.parents.some((p) => p.startsWith("@keyframes"));
  if (!inKeyframes && b.prelude.split(",").every((s) => isOverlay(s.trim()))) continue;
  problems.push(`line ${b.line}: colour literal ${[...new Set(lits)].join(" ")} in "${b.prelude}"; use a token from the :root block`);
}

// 2. Custom properties that are used but never defined.
const defined = new Set();
for (const b of blocks) for (const m of b.decls.matchAll(/(?:^|;|\s)(--[\w-]+)\s*:/g)) defined.add(m[1]);
const jsDir = join(root, "public/js");
const jsFiles = readdirSync(jsDir, { recursive: true }).filter((f) => f.endsWith(".js"));
for (const f of jsFiles) for (const m of readFileSync(join(jsDir, f), "utf8").matchAll(/["'`](--[\w-]+)["'`]/g)) defined.add(m[1]);
for (const b of blocks) for (const m of b.decls.matchAll(/var\(\s*(--[\w-]+)/g)) {
  if (!defined.has(m[1])) problems.push(`line ${b.line}: var(${m[1]}) is never defined (in "${b.prelude}")`);
}

// 3. Role colours as generated.
const props = (decls) => Object.fromEntries([...decls.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const want = (theme) => props(roleLines(theme).join(" "));
const themes = { ":root": "light", ':root:not([data-theme="light"])': "dark", ':root[data-theme="dark"]': "dark" };
for (const [sel, theme] of Object.entries(themes)) {
  const block = blocks.find((b) => b.prelude === sel && (sel !== ":root" || !b.parents.length));
  if (!block) { problems.push(`no ${sel} token block`); continue; }
  const have = props(block.decls);
  for (const [k, v] of Object.entries(want(theme))) {
    if (have[k]?.toLowerCase() !== v) problems.push(`${sel}: ${k} is ${have[k] ?? "missing"}, generated value is ${v} (run node scripts/gen-role-css.mjs)`);
  }
}

if (problems.length) {
  console.error(`public/app.css token check failed:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`Tokens OK (${blocks.length} rules, ${defined.size} custom properties).`);
