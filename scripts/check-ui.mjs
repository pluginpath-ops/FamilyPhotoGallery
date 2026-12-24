// CI check for the rules in docs/consistency.md that a script can tell reliably, over public/js and public/app.css.
// Each rule names the shared piece to use instead. Where the code already breaks a rule and changing it is the owner's call (or would
// clash with other work), the count per file is written down below: it may go down, never up.
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, normalize, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "./css-parse.mjs";

/** Source with its comments blanked (same length and lines), so a rule never fires on what a comment says. */
export function stripComments(src) {
  let out = "", i = 0, last = ""; // last: the last character that wasn't a space, to tell a regex from a division
  const keep = (n) => { const s = src.slice(i, i + n); out += s; i += n; if (s.trim()) last = s.trim().at(-1); };
  const blank = (end) => { out += src.slice(i, end).replace(/[^\n]/g, " "); i = end; };
  const quoted = (q) => { let j = i + 1; while (j < src.length && src[j] !== q) j += src[j] === "\\" ? 2 : 1; keep(j + 1 - i); };
  const template = () => {
    keep(1);
    while (i < src.length && src[i] !== "`") {
      if (src[i] === "\\") keep(2);
      else if (src.startsWith("${", i)) { keep(2); code("}"); keep(1); } else keep(1);
    }
    keep(1);
  };
  const code = (until) => {
    let depth = 0;
    while (i < src.length) {
      const c = src[i];
      if (until && c === until && depth === 0) return;
      if (c === "{") depth++;
      if (c === "}") depth--;
      if (src.startsWith("//", i)) { const end = src.indexOf("\n", i); blank(end < 0 ? src.length : end); }
      else if (src.startsWith("/*", i)) { const end = src.indexOf("*/", i + 2); blank(end < 0 ? src.length : end + 2); }
      else if (c === '"' || c === "'") quoted(c);
      else if (c === "`") template();
      else if (c === "/" && (!last || "(,=:[!&|?{};+-*<>~^%".includes(last) || /\b(return|typeof|case)\s*$/.test(out.slice(-12)))) {
        let j = i + 1, inClass = false;
        for (; j < src.length && src[j] !== "\n" && (inClass || src[j] !== "/"); j++) {
          if (src[j] === "\\") j++; else if (src[j] === "[") inClass = true; else if (src[j] === "]") inClass = false;
        }
        keep(j + 1 - i);
      } else keep(1);
    }
  };
  code(null);
  return out;
}

/** Every `h("tag…", …)` call for `tag`: { at (index), head ("label.field"), body (everything between the brackets) }. */
export function calls(code, tag) {
  const found = [];
  for (const m of code.matchAll(new RegExp(`(?<![\\w.])h\\(\\s*(["\`])(${tag}(?:[.#][^"\`]*)?)\\1`, "g"))) {
    let depth = 1, i = m.index + m[0].indexOf("(") + 1;
    const start = i;
    for (; i < code.length && depth; i++) {
      const c = code[i];
      if (c === '"' || c === "'" || c === "`") { for (i++; i < code.length && code[i] !== c; i++) if (code[i] === "\\") i++; } else if (c === "(") depth++;
      else if (c === ")") depth--;
    }
    found.push({ at: m.index, head: m[2], body: code.slice(start, i - 1) });
  }
  return found;
}

const lineOf = (code, at) => code.slice(0, at).split("\n").length;
const hits = (code, re) => [...code.matchAll(re)].map((m) => lineOf(code, m.index));

// ---------- The rules over one file: [name, files it lives in, find(code) → line numbers, what to do instead] ----------
export const RULES = [
  ["own-dialog", ["ui.js"], (c) => hits(c, /(?<![\w.])h\(\s*["`]dialog\b|\.showModal\(/g), "use dialog(), confirmDialog() or menuDialog() (ui.js)"],
  ["browser-box", [], (c) => hits(c, /(?<![\w.])(?:alert|prompt)\(|window\.(?:alert|confirm|prompt)\(/g), "use dialog() or toast(), not the browser's own boxes"],
  ["own-suggest-list", ["ui.js", "app.js"], (c) => hits(c, /["`]ul\.suggest\b/g), "use chipInput, combobox or suggestText (ui.js)"],
  ["picker-in-label", [], (c) => {
    const pickers = [...c.matchAll(/\b(?:const|let)\s+(\w+)\s*=\s*(?:chipInput|chipList)\(/g)].map((m) => m[1]);
    const re = new RegExp(`(?<![\\w.])(?:chipInput|chipList)\\(${pickers.length ? `|(?<![\\w.])(?:${pickers.join("|")})(?![\\w:(])` : ""}`);
    return calls(c, "label").filter((x) => re.test(x.body.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""'))).map((x) => lineOf(c, x.at));
  }, "use pickerField(): a tap on a <label> presses the first chip's ✕"],
  ["own-tick-row", ["ui.js"], (c) => calls(c, "label").filter((x) => /type: ["'](?:checkbox|radio)["']/.test(x.body) && !/\.(?:tickrow|req-kind)\b/.test(x.head)).map((x) => lineOf(c, x.at)), "use tickRow() (ui.js)"],
  ["input-without-type", [], (c) => calls(c, "input").filter((x) => {
    const props = x.body.replace(/^\s*(["`])[^"`]*\1\s*,?\s*/, "");
    return !props || (props.startsWith("{") && !/(?:^\{|,)\s*type\s*[:,}]/.test(props));
  }).map((x) => lineOf(c, x.at)), "give every <input> its type, or it gets the browser's own look"],
  ["typed-back-arrow", [], (c) => hits(c, /["`][‹←] /g), "use backLink() (ui.js)"],
  ["hand-plural", ["lib/words.js"], (c) => hits(c, /\?\s*(?:""\s*:\s*"s"|"s"\s*:\s*""|" \w+"\s*:\s*"s \w+")/g), "use plural() or word() (lib/words.js)"],
  ["own-date-format", ["lib/words.js"], (c) => hits(c, /\.toLocaleDateString\(/g), "use fmtDate() (lib/words.js)"],
  ["colour-in-js", ["lib/colors.js", "appearance.js", "imaging.js"], (c) => hits(c, /["'`](?:#(?:[0-9a-fA-F]{3}){1,2}(?![\w-])|rgba?\(|hsla?\()/g), "colours live in app.css, as tokens"],
  ["emoji", [], (c) => hits(c, /(?![🏆🥇🥈🥉🎂©®™↔↕▶◀])\p{Extended_Pictographic}/gu), "use icon() (ui.js); the kept emoji are in docs/design.md"],
  ["old-wording", [], (c) => hits(c, /\b(?:Dismiss face|Dismissed faces?|Remove [Ff]ace|Set-aside)\b/g), "say “Not a face” (docs/consistency.md, Words)"],
  ["tap-instruction", ["share-sheet.js"], (c) => hits(c, /(?:["`]|[.:(] )Tap\b|\btap (?:one|the|a|it|on|to)\b/g), "no “tap” instructions: a short hint, shown once"],
];

/** Already there when the rule was written: { rule: { file: how many } }. Lower a number when you fix one; never raise it. */
export const KNOWN = {
  // app.js was being reworked for speed at the time; its plurals and dates are a follow-up.
  "hand-plural": { "app.js": 11 },
  "own-date-format": { "app.js": 2, "ui.js": 1, "admin-page.js": 1 },
  // Whether 🔥 stays on the streak badge, and which hints lose their "Tap": the owner's call (docs/consistency.md, Open).
  emoji: { "app.js": 1, "people-page.js": 1 },
  "tap-instruction": { "alerts-page.js": 1, "app.js": 2, "collections.js": 1, "editor.js": 1, "faces.js": 8, "family-page.js": 2, "lightbox.js": 2, "people-page.js": 1, "stories-page.js": 2, "ui.js": 2, "upload.js": 2 },
};

// ---------- Which module imports which ----------
/** `files`: { name: code }, names relative to public/js. */
export function staticImports(files) {
  return Object.fromEntries(Object.entries(files).map(([f, code]) => [f,
    [...code.matchAll(/^\s*(?:import|export)\b(?:[^;"']*?\bfrom)?\s*["'](\.[^"']+)["']/gm)].map((m) => normalize(join(dirname(f), m[1])))]));
}
const reach = (graph, from) => {
  const seen = new Set(), todo = [...(graph[from] || [])];
  while (todo.length) { const f = todo.pop(); if (!seen.has(f)) { seen.add(f); todo.push(...(graph[f] || [])); } }
  return seen;
};

/** Pairs that already import each other. Don't add one: move what both need into a module of its own. */
export const KNOWN_CYCLES = ["circle-edit.js family-edit.js", "family-page.js people-page.js"];

export function moduleProblems(files) {
  const graph = staticImports(files), problems = [];
  for (const [f, deps] of Object.entries(graph)) {
    if (!f.startsWith("lib/")) continue;
    for (const d of deps) if (!d.startsWith("lib/") && d !== "ui.js") problems.push(`${f} imports ${d}: lib/ may only import lib/ and ui.js`);
  }
  const reached = Object.fromEntries(Object.keys(graph).map((f) => [f, reach(graph, f)])), done = new Set();
  for (const f of Object.keys(graph).sort()) {
    if (done.has(f)) continue;
    const cycle = [...reached[f]].filter((x) => reached[x]?.has(f)).sort();
    cycle.forEach((x) => done.add(x));
    const name = cycle.join(" ");
    if (cycle.length > 1 && !KNOWN_CYCLES.includes(name)) problems.push(`new import cycle: ${name}`);
  }
  // What app.js loads with import() is there to keep the first screen small: nothing it loads at once may bring it along.
  const lazy = [...(files["app.js"] || "").matchAll(/\bimport\(\s*["']\.\/([^"']+)["']\s*\)/g)].map((m) => m[1]);
  for (const f of lazy) if (reached["app.js"]?.has(f)) problems.push(`${f} is loaded on demand (import() in app.js) but a static import brings it in at start`);
  return problems;
}

// ---------- Type in app.css: nothing smaller than 12 px ----------
/** Already smaller when the rule was written. */
export const SMALL_TYPE_KNOWN = 10;
export function smallType(css) {
  return parse(css).flatMap((b) => [...b.decls.matchAll(/(?:^|;)\s*font-size\s*:\s*([\d.]+)(rem|px)/g)]
    .filter((m) => Number(m[1]) * (m[2] === "rem" ? 16 : 1) < 12).map((m) => `line ${b.line}: ${m[1]}${m[2]} in "${b.prelude}"`));
}

function main() {
  const root = new URL("..", import.meta.url).pathname, jsDir = join(root, "public/js");
  const files = Object.fromEntries(readdirSync(jsDir, { recursive: true }).filter((f) => f.endsWith(".js")).sort()
    .map((f) => [f, stripComments(readFileSync(join(jsDir, f), "utf8"))]));
  const problems = [], lower = [];
  for (const [rule, homes, find, instead] of RULES) {
    for (const [f, code] of Object.entries(files)) {
      if (homes.includes(f) || f === "changelog.js") continue; // the changelog is history, in the words of its day
      const lines = find(code), known = KNOWN[rule]?.[f] || 0;
      if (lines.length > known) problems.push(`public/js/${f} line ${lines.join(", ")}: ${rule}${known ? ` (${known} allowed)` : ""}: ${instead}`);
      else if (lines.length < known) lower.push(`KNOWN["${rule}"]["${f}"] can come down to ${lines.length}`);
    }
  }
  problems.push(...moduleProblems(files));
  const small = smallType(readFileSync(join(root, "public/app.css"), "utf8"));
  if (small.length > SMALL_TYPE_KNOWN) problems.push(`public/app.css has ${small.length} font sizes under 12px (${SMALL_TYPE_KNOWN} allowed):\n    ${small.join("\n    ")}`);
  else if (small.length < SMALL_TYPE_KNOWN) lower.push(`SMALL_TYPE_KNOWN can come down to ${small.length}`);
  for (const l of lower) console.log(`note: scripts/check-ui.mjs: ${l}`);
  if (problems.length) {
    console.error(`UI rules check failed (docs/consistency.md):\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`UI rules OK (${Object.keys(files).length} modules, ${RULES.length} rules).`);
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] || "")).href) main();
