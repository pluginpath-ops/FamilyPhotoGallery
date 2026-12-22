// What the local sites share: the made-up one (`npm run test-site`) and the copy of a real one (`npm run local-copy`).
// A Wrangler config that reaches nothing outside this computer, and the way to run Wrangler from any checkout.
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..");

/** The text of a Wrangler config for a site on this computer only: its own local database and bucket (the id is a dummy),
 *  no domain, no cron, no Images (HEIC uploads are refused). `root` is where src/, public/ and migrations/ are, seen from the config. */
export function localConfig({ name, madeBy, port, vars, root = "." }) {
  const at = (p) => (root === "." ? p : join(root, p));
  return `// Made by ${madeBy}. Local only; git ignores it.\n` + JSON.stringify({
    name: `family-photos-${name}`,
    main: at("src/index.js"),
    compatibility_date: "2026-11-01",
    assets: { directory: root === "." ? "./public" : at("public"), binding: "ASSETS", not_found_handling: "single-page-application", run_worker_first: ["/", "/index.html", "/api/*", "/img/*", "/s/*"] },
    vars,
    d1_databases: [{ binding: "DB", database_name: `${name}-db`, database_id: "00000000-0000-4000-8000-000000000000", migrations_dir: at("migrations") }],
    r2_buckets: [{ binding: "BUCKET", bucket_name: name }],
    ...(port ? { dev: { port } } : {}),
  }, null, 2) + "\n";
}

/** [command, ...first arguments] for Wrangler: the installed one, also from a git worktree inside the checkout that has node_modules, else npx. */
export function wranglerCommand(from = ROOT) {
  for (let dir = from; ; dir = dirname(dir)) {
    const bin = join(dir, "node_modules", ".bin", "wrangler");
    if (existsSync(bin)) return [bin];
    if (dirname(dir) === dir) return ["npx", "--yes", "wrangler@4"];
  }
}

/** The environment for a local Wrangler: no questions, and no Cloudflare sign-in from the shell, so it could not reach an account if it tried. */
export function localEnv(env = process.env) {
  return { ...Object.fromEntries(Object.entries(env).filter(([k]) => !/^(CLOUDFLARE|CF)_/.test(k))), CI: "1", WRANGLER_SEND_METRICS: "false" };
}
