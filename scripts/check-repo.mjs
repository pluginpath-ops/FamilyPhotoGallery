// Repo guard rails, run by CI (.github/workflows/ci.yml) and runnable locally: node scripts/check-repo.mjs [--base origin/main]
//
// FAILS when a tracked file is something this repo must never hold:
//   - a real wrangler config, .dev.vars, a shortcuts/ output folder, a package-lock.json, an icons/ output folder
//   - an obvious secret (private key, API token, password-looking assignment)
//   - one of the forbidden words (see "FORBIDDEN WORDS" below; the words themselves are NOT kept in this repo)
// WARNS (does not fail) when --base is given and public/ or src/ changed but public/js/changelog.js did not.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

// ---------------------------------------------------------------------------------------------------------------
// ALLOW LISTS: the one place to edit.
// ALLOWED_TRACKED_EXAMPLES: the example config files that are meant to be tracked.
//
// FORBIDDEN WORDS: names of real family sites that must never appear (any case) in a tracked file or file name, so
// the public history never carries a family's name. The words are deliberately NOT written down in this repo (that
// would publish them). They come from, and are merged from:
//   - the GUARD_FORBIDDEN_WORDS environment variable (comma separated). In CI it is set from the GitHub repository
//     variable of the same name (Settings > Secrets and variables > Actions > Variables).
//   - an optional git-ignored file `.guard-words` in the repo root, one word per line (for local runs).
// With neither set, the word check is skipped with a notice (it never fails for lack of a list).
// ---------------------------------------------------------------------------------------------------------------
const ALLOWED_TRACKED_EXAMPLES = ["wrangler.example.jsonc", ".dev.vars.example"];
const SELF = "scripts/check-repo.mjs";

const loadForbiddenWords = () => {
  const words = new Set();
  for (const w of (process.env.GUARD_FORBIDDEN_WORDS || "").split(",")) if (w.trim()) words.add(w.trim());
  try {
    for (const w of readFileSync(".guard-words", "utf8").split("\n")) if (w.trim() && !w.trim().startsWith("#")) words.add(w.trim());
  } catch { /* no local list */ }
  return [...words];
};
const FORBIDDEN_WORDS = loadForbiddenWords();
const escapeRe = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
const files = git("ls-files", "-z").split("\0").filter(Boolean);
const failures = [];
const fail = (msg) => failures.push(msg);

// 1. Files that must not be tracked.
const BAD_PATHS = [
  [/(^|\/)wrangler(\.[\w-]+)?\.jsonc?$/, "a real wrangler config (copy wrangler.example.jsonc locally; git ignores the copy)"],
  [/(^|\/)\.dev\.vars(\.|$)/, "a .dev.vars file"],
  [/(^|\/)shortcuts\//, "a shortcuts/ build output folder"],
  [/(^|\/)icons\//, "an icons/ build output folder"],
  [/(^|\/)package-lock\.json$/, "package-lock.json (this repo deliberately doesn't track one)"],
  [/\.ged$/i, "a GEDCOM family-tree export (only test/fixtures/*.ged may be tracked)"],
];
for (const f of files) {
  if (ALLOWED_TRACKED_EXAMPLES.includes(f)) continue;
  if (f.startsWith("test/fixtures/") && /\.ged$/i.test(f)) continue;
  for (const [re, what] of BAD_PATHS) if (re.test(f)) fail(`${f}: ${what} is tracked`);
}

// 2. Obvious secrets and forbidden words in tracked text files.
const SECRET_PATTERNS = [
  [/-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/, "private key"],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}\b/, "GitHub token"],
  [/\bAKIA[0-9A-Z]{16}\b/, "AWS access key id"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, "Slack token"],
  [/\bsk-[A-Za-z0-9_-]{32,}\b/, "API key (sk-...)"],
  [/CLOUDFLARE_API_TOKEN\s*[:=]\s*["']?[A-Za-z0-9_-]{20,}/, "Cloudflare API token"],
  [/\b(?:FAMILY_PASSWORD|ADMIN_PASSWORD|SESSION_SECRET)\s*[:=]\s*["']?[^\s"'<$]{6,}/, "site password or session secret"],
  // Any UUID database_id except the all-zero dummy one that scripts/local-copy.mjs uses for its throwaway local database.
  [/"database_id"\s*:\s*"(?!00000000-0000-4000-8000-000000000000)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"/i, "a real D1 database_id"],
];
const SECRET_OK_FILES = new Set([".dev.vars.example"]); // local throwaway values by design
const forbidden = FORBIDDEN_WORDS.length ? new RegExp(FORBIDDEN_WORDS.map(escapeRe).join("|"), "i") : null;
if (!forbidden) console.log("Notice: no forbidden-word list (GUARD_FORBIDDEN_WORDS or .guard-words), so the family-name check was skipped.");
for (const f of files) {
  if (f === SELF) continue;
  let text;
  try {
    const buf = readFileSync(f);
    if (buf.includes(0)) continue; // binary
    text = buf.toString("utf8");
  } catch { continue; }
  if (forbidden?.test(f)) fail(`${f}: file name contains a forbidden word`);
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    if (forbidden?.test(line)) fail(`${f}:${i + 1}: contains a forbidden family-site name`);
    if (SECRET_OK_FILES.has(f)) return;
    for (const [re, what] of SECRET_PATTERNS) if (re.test(line)) fail(`${f}:${i + 1}: looks like a ${what}`);
  });
}

// 3. Warning only: user-visible change without a changelog entry.
const baseArg = process.argv.indexOf("--base");
if (baseArg > 0 && process.argv[baseArg + 1]) {
  const base = process.argv[baseArg + 1];
  try {
    const changed = git("diff", "--name-only", `${base}...HEAD`).split("\n").filter(Boolean);
    const visible = changed.some((f) => /^(public|src)\//.test(f) && f !== "public/js/changelog.js");
    if (visible && !changed.includes("public/js/changelog.js")) {
      console.log("::warning title=Changelog::public/ or src/ changed but public/js/changelog.js was not touched. If this is user-visible, add an entry.");
    }
  } catch (e) {
    console.log(`::warning title=Changelog::couldn't diff against ${base}: ${String(e.message).split("\n")[0]}`);
  }
}

if (failures.length) {
  console.error(`Repo guard rails failed (${failures.length}):`);
  for (const m of failures) console.error(`  ✗ ${m}`);
  process.exit(1);
}
console.log(`Repo guard rails OK (${files.length} tracked files checked).`);
