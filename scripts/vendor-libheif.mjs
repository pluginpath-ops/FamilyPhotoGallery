// Fetches the libheif WebAssembly decoder (libheif-js, LGPL-3.0) into public/vendor/libheif/, where the Upload page
// loads it from when a browser can't open HEIC photos itself (everything except Safari). Run once, then commit the files:
//   node scripts/vendor-libheif.mjs
// Needs npm and network access. Pinned to one version; change VERSION on purpose, then try a few HEIC uploads.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const VERSION = "1.23.5";
const dest = new URL("../public/vendor/libheif/", import.meta.url).pathname;
const work = mkdtempSync(join(tmpdir(), "libheif-"));
try {
  execFileSync("npm", ["pack", `libheif-js@${VERSION}`, "--silent"], { cwd: work, stdio: "inherit" });
  execFileSync("tar", ["xzf", `libheif-js-${VERSION}.tgz`], { cwd: work, stdio: "inherit" });
  mkdirSync(dest, { recursive: true });
  copyFileSync(join(work, "package/libheif-wasm/libheif-bundle.mjs"), join(dest, "libheif-bundle.mjs")); // the .wasm is inside it
  copyFileSync(join(work, "package/LICENSE"), join(dest, "LICENSE"));
  console.log(`libheif-js ${VERSION} is in ${dest}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
