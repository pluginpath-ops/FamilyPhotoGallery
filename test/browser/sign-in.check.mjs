// The password page, what someone who isn't the admin can reach, and signing out.
export default async function (t) {
  const stranger = await t.open({ as: "nobody" });
  await t.step(stranger, "password", async () => {
    await stranger.click(".login input[type=password]");
    await stranger.type("not the password");
    await stranger.key("Enter");
    await stranger.until(`document.querySelector(".login").textContent.includes("Wrong password")`);
    t.ok("a wrong password is refused, and says so", true);
    await stranger.eval(`document.querySelector(".login input[type=password]").select()`);
    await stranger.type(t.secrets.FAMILY_PASSWORD);
    await stranger.key("Enter");
    await stranger.until(`!document.querySelector(".login") && document.querySelector(".tile")`);
    t.ok("the family password opens the photos", true);
  });
  await t.step(stranger, "headers", async () => {
    const frames = await stranger.eval(`return Promise.all(["/", "/any/other/address", "/js/app.js"].map(async (p) => (await fetch(p)).headers.get("x-frame-options")))`);
    t.ok("no address can be framed by another site", frames.every((v) => v === "DENY"), frames.join(", "));
  });

  const page = await t.open({ as: "family" });
  await t.step(page, "not the admin", async () => {
    t.ok("isn't the admin", !(await page.api("/api/me")).is_admin);
    await page.go("#/admin/devices");
    t.ok("the Admin pages send them away", !(await page.hash()).startsWith("#/admin"), await page.hash());
    const status = await page.eval(`return (await fetch("/api/admin/devices", { headers: { "x-requested-with": "photos" } })).status`);
    t.ok("and the server refuses too", status === 401 || status === 403, status);
  });
  await t.step(page, "sign out", async () => {
    await page.go("#/");
    await page.click("button.you");
    await page.click("=Sign out");
    await page.click(`dialog[open] button[value="true"]`);
    await page.until(`document.querySelector(".login")`);
    t.ok("signing out goes to the password page", true);
  });
}
