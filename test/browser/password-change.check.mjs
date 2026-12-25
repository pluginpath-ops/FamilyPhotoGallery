// A family password that has changed: a browser from before signs in again, unless an admin approved it.
// (These sites start from a copy of another one with new passwords, so to a browser that was there before, it has changed.)
export const sql = `INSERT INTO devices (id, name, status, ua) VALUES ('0ddba11', 'Was here', 'trusted', 'Mozilla/5.0 (Windows) Firefox/140');`;

export default async function (t) {
  const before = await t.open({ device: "0ddba11" });
  await t.step(before, "after the password changed", async () => {
    await before.until(`document.querySelector(".login .error")?.textContent === "The family password has changed. Sign in with the new one."`);
    t.ok("a browser from before is told to sign in with the new one", true);
    await before.click(".login input[type=password]");
    await before.type(t.secrets.FAMILY_PASSWORD);
    await before.key("Enter");
    await before.until(`!document.querySelector(".login") && document.querySelector(".tile")`);
    t.ok("and is the same browser as it was", (await before.api("/api/me")).name === "Was here");
  });
  const admin = await t.open();
  await t.step(admin, "approving one", async () => {
    const row = "tr:has(td.who strong a[href$='0ddba11'])", tags = () => admin.texts(`${row} .tag`);
    await admin.go("#/admin/settings");
    await admin.until(`/\\d+ browsers? (isn't|aren't) approved/.test(document.querySelector("#view").textContent)`);
    t.ok("the setting says how many aren't approved", true);
    await admin.click("=None");
    await admin.until(`document.querySelector("#toast")?.classList.contains("show")`);
    t.ok("and can be turned off", (await admin.api("/api/admin/settings")).password_change === "none");
    await admin.go("#/admin/devices");
    t.ok("it isn't approved to start with", !(await tags()).includes("approved"), (await tags()).join());
    await admin.click(`${row} .dev-more > button`);
    await admin.click("=Approve");
    await admin.until(`[...document.querySelectorAll("${row} .tag")].some((e) => e.textContent === "approved")`);
    t.ok("Approve marks it", true);
  });
}
