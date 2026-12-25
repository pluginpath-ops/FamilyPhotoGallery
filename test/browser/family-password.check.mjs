// Changing the family password in Admin -> General, and signing in with it.
export default async function (t) {
  const admin = await t.open();
  const told = "Blue Kayak 1984";
  await t.step(admin, "changing the family password", async () => {
    const row = `.set-row:has(button.change-password)`;
    await admin.go("#/admin/settings");
    t.ok("it is the one from the setup", (await admin.text(row)).includes("The one from the site's setup."));
    await admin.click(`${row} button.change-password`);
    await admin.type("short");
    await admin.click("=Change", { within: "dialog[open]" });
    await admin.until(`document.querySelector("dialog[open]")?.textContent.includes("At least 8 characters")`);
    t.ok("a short one is refused", true);
    await admin.eval(`document.querySelector("dialog[open] input").select()`);
    await admin.type(told);
    await admin.click("=Change", { within: "dialog[open]" });
    await admin.until(`!document.querySelector("dialog[open]") && document.querySelector("${row}").textContent.includes("by Tester")`);
    t.ok("Admin says who changed it", true);
  });
  const next = await t.open({ as: "nobody" });
  await t.step(next, "the new password", async () => {
    const tryIt = async (password) => {
      await next.eval(`document.querySelector(".login input[type=password]").select()`);
      await next.click(".login input[type=password]");
      await next.type(password);
      await next.key("Enter");
    };
    await tryIt(t.secrets.FAMILY_PASSWORD);
    await next.until(`document.querySelector(".login").textContent.includes("Wrong password")`);
    t.ok("the old one is refused", true);
    await next.eval(`document.querySelector(".login input[type=password]").value = ""`);
    await tryIt(told);
    await next.until(`!document.querySelector(".login") && document.querySelector(".tile")`);
    t.ok("and the new one opens the photos", true);
  });
}
