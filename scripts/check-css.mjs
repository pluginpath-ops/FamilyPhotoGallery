// CI check for public/app.css: catches accidental duplicate top-level selectors with conflicting declarations.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "./css-parse.mjs";

const root = new URL("..", import.meta.url).pathname;
const css = readFileSync(join(root, "public/app.css"), "utf8");
const blocks = parse(css);

const seen = new Map();
const problems = [];

for (const b of blocks) {
  if (b.prelude.startsWith("@")) continue;
  const sels = b.prelude.split(",").map((s) => s.trim().replace(/\s+/g, " ")).filter(Boolean);
  if (sels.length !== 1) continue; // ignore multi-selector group rules intentionally specialized later
  const sel = sels[0];
  if (!sel || sel === ":root" || sel.startsWith(":root[") || sel.startsWith(":root:")) continue;
  const scope = b.parents.join(" > ");
  const key = `${scope} || ${sel}`;
  const props = [...b.decls.matchAll(/(?:^|;)\s*([\w-]+)\s*:/g)].map((m) => m[1].toLowerCase());
  const prev = seen.get(key);
  if (prev) {
    const overlap = props.filter((p) => prev.props.has(p));
    if (overlap.length) {
      problems.push(`line ${b.line}: duplicate selector "${sel}"${scope ? ` in ${scope}` : ""} overrides ${overlap.join(", ")} from line ${prev.line}`);
    }
    props.forEach((p) => prev.props.add(p));
  } else {
    seen.set(key, { line: b.line, props: new Set(props) });
  }
}

if (problems.length) {
  console.error(`public/app.css lint failed:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`CSS lint OK (${blocks.length} rules checked).`);
