// CI check: migration files in migrations/ are named NNNN_name.sql, numbered uniquely from 0001 with no gaps.
// (Applying them to an empty local D1 is a separate CI step: npm run db:migrate:local.)
import { readdirSync } from "node:fs";

const names = readdirSync(new URL("../migrations/", import.meta.url)).filter((f) => !f.startsWith("."));
const errors = [];
const nums = [];
for (const n of names) {
  const m = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(n);
  if (!m) { errors.push(`${n}: not named NNNN_name.sql`); continue; }
  nums.push(Number(m[1]));
}
nums.sort((a, b) => a - b);
nums.forEach((n, i) => {
  if (i > 0 && n === nums[i - 1]) errors.push(`number ${String(n).padStart(4, "0")} is used twice`);
  else if (n !== i + 1) errors.push(`expected ${String(i + 1).padStart(4, "0")} but found ${String(n).padStart(4, "0")} (gap or out of order)`);
});
if (!nums.length) errors.push("no migrations found");
if (errors.length) {
  console.error("Migration check failed:");
  for (const e of errors) console.error(`  ✗ ${e}`);
  process.exit(1);
}
console.log(`Migrations OK (${nums.length}, 0001 to ${String(nums.at(-1)).padStart(4, "0")}).`);
