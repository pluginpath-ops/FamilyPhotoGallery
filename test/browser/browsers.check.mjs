// Admin → Browsers & devices: a script that signs in twice is one row, and old script browsers and idle ones can be cleared away.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptLogin } from "../../scripts/script-login.mjs";
import { SCRIPT_DEVICE_NAMES } from "../../src/script-devices.js";

const ago = (days) => `datetime('now', '-${days} days')`;
export const sql = `INSERT INTO devices (id, name, status, can_upload, is_admin, ua, created_at, last_seen) VALUES
  ('old-script-1', '${SCRIPT_DEVICE_NAMES.archive}', 'trusted', 1, 1, 'node', ${ago(20)}, ${ago(20)}),
  ('old-script-2', '${SCRIPT_DEVICE_NAMES.archive}', 'trusted', 1, 1, 'node', ${ago(10)}, ${ago(10)}),
  ('new-script', '${SCRIPT_DEVICE_NAMES.archive}', 'trusted', 1, 1, 'node', ${ago(1)}, ${ago(1)}),
  ('idle-1', NULL, 'trusted', 0, 0, 'Mozilla/5.0 (Windows) Firefox/140', ${ago(40)}, ${ago(40)}),
  ('idle-2', NULL, 'trusted', 0, 0, 'Mozilla/5.0 (iPhone) Safari/604', ${ago(30)}, ${ago(30)});`;

export default async function (t) {
  const page = await t.open();
  const devices = async () => (await page.api("/api/admin/devices")).devices;
  const named = async (name) => (await devices()).filter((d) => d.name === name).length;
  const red = () => page.eval(`[...document.querySelectorAll("dialog[open] .dlg-actions button")].map((b) => b.textContent + (b.classList.contains("danger") ? " red" : b.classList.contains("primary") ? " blue" : " grey")).join()`);
  await t.step(page, "scripts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "script-login-"));
    try {
      const signIn = (more = {}) => scriptLogin({ url: t.url, name: SCRIPT_DEVICE_NAMES.smoke, password: t.secrets.ADMIN_PASSWORD, admin: true, dir, ...more });
      const first = await signIn();
      const again = await signIn(), withPassword = await signIn({ signIn: true });
      t.ok("a script's second run reuses its sign-in", !first.reused && again.reused && !withPassword.reused);
      t.ok("and it stays one browser, also when it types the password again", (await named(SCRIPT_DEVICE_NAMES.smoke)) === 1, await named(SCRIPT_DEVICE_NAMES.smoke));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  await t.step(page, "old script browsers", async () => {
    await page.go("#/admin/devices");
    await page.click("=Remove duplicate script browsers…");
    t.ok("says how many, and asks in red", (await page.dialog()) === "Remove 2 duplicate script browsers?" && (await red()) === "Cancel grey,Remove red", `${await page.dialog()} ${await red()}`);
    await page.click("=Remove");
    await page.until(`document.querySelector("#toast")?.textContent === "Removed 2"`);
    t.ok("the newest stays", (await named(SCRIPT_DEVICE_NAMES.archive)) === 1);
  });
  await t.step(page, "idle browsers", async () => {
    t.ok("idle ones are hidden and counted", (await page.text(".idle-line")).startsWith("2 idle browsers hidden."), await page.text(".idle-line"));
    await page.click("=Remove idle browsers…");
    t.ok("removing them asks in red", (await page.dialog()) === "Remove 2 idle browsers?" && (await red()) === "Cancel grey,Remove red", `${await page.dialog()} ${await red()}`);
    await page.click("=Cancel");
    t.ok("Cancel keeps them", (await devices()).filter((d) => d.idle).length === 2);
    await page.click("=Remove idle browsers…");
    await page.click("=Remove");
    await page.until(`document.querySelector("#toast")?.textContent === "Removed 2"`);
    const left = await devices();
    t.ok("Remove takes away those and nothing else", !left.some((d) => d.idle) && left.some((d) => d.name === "Tester"));
  });
  await t.step(page, "one button that only closes", async () => {
    await page.go("#/people");
    for (const [what, open] of [["the circle's menu", () => page.click("button.you")], ["About this site", async () => { await page.click("button.you"); await page.click("=About", { within: "dialog[open]" }); }], ["the Leaderboard", () => page.click("=Leaderboard")]]) {
      await open();
      await page.until(`document.querySelector("dialog[open]")`);
      t.ok(`${what} has a grey Close`, (await red()) === "Close grey", await red());
      await page.closeDialogs();
    }
  });
}
