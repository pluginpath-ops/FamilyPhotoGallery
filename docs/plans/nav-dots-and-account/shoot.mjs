// Draws each board to a PNG with headless Chrome: node docs/plans/nav-dots-and-account/shoot.mjs [board name…]
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const here = import.meta.dirname, chrome = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BOARDS = new Function(`${readFileSync(join(here, "board.js"), "utf8")}; return BOARDS;`)();
const want = process.argv.slice(2);
for (const [name, b] of Object.entries(BOARDS)) {
  if (want.length && !want.includes(name)) continue;
  const w = b.items[0][1][0], h = b.items[0][1][1], rows = Math.ceil(b.items.length / b.cols);
  const size = [48 + b.cols * w + (b.cols - 1) * 26, 48 + 42 + rows * (h + (w > 500 ? 30 : h < 100 ? 30 : 72)) + (rows - 1) * 22];
  execFileSync(chrome, ["--headless=new", "--hide-scrollbars", "--allow-file-access-from-files", "--blink-settings=preferredColorScheme=1", `--user-data-dir=${mkdtempSync(join(tmpdir(), "shoot-"))}`,
    `--force-device-scale-factor=${w > 500 ? 1 : 1.5}`, `--window-size=${size.join(",")}`, "--virtual-time-budget=4000", `--screenshot=${join(here, `${name}.png`)}`, `file://${join(here, "board.html")}?b=${name}`], { stdio: "ignore" });
  console.log(name, size.join("x"));
}
