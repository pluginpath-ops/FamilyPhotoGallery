// CI check: `node --check` over every .js/.mjs under src/ and public/ (excluding vendored code). No build step.
import { execFileSync, spawnSync } from "node:child_process";

const files = execFileSync("git", ["ls-files", "-z", "src", "public"], { encoding: "utf8" })
  .split("\0").filter((f) => /\.(m?js)$/.test(f) && !/(^|\/)(vendor|lib\/vendor)\//.test(f));
let bad = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ["--check", f], { encoding: "utf8" });
  if (r.status !== 0) { bad++; console.error(`✗ ${f}\n${r.stderr}`); }
}
if (bad) { console.error(`Syntax check failed in ${bad} file(s).`); process.exit(1); }
console.log(`Syntax OK (${files.length} files).`);
