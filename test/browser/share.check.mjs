// Turning off a share link: the question says what it really does, on a private site and on one open to everyone.
export default async function (t) {
  const page = await t.open();
  const asked = () => page.text("dialog[open]:last-of-type p");
  const fromMenu = async () => {
    await page.go("#/");
    await page.click("button.you");
    await page.click("=Share links");
    await page.until(`document.querySelector("dialog[open] .share-link button.danger")`);
    await page.click("dialog[open] .share-link button.danger");
    return asked();
  };
  await page.api("/api/shares", { label: "Aunt" });
  await page.api("/api/shares", { label: "Uncle" });
  await t.step(page, "private site", async () => {
    const says = await fromMenu();
    t.ok("on a private site it hides the photos from whoever has it", /^Anyone who has it won't be able to see the photos any more/.test(says), says);
  });
  await t.step(page, "open site", async () => {
    await page.api("/api/admin/settings", { view_mode: "public" });
    await page.send("Page.reload");
    await page.until(`document.querySelector("nav.side")`, 10000);
    await page.until(`return (await (await fetch("/api/me")).json()).view_mode === "public"`, 25000);
    await page.send("Page.reload");
    await page.until(`document.querySelector("button.you")`, 10000);
    await page.idle();
    let says = await fromMenu();
    t.ok("on a site open to everyone it says the photos stay visible", /open to everyone right now, so the photos stay visible/.test(says), says);
    await page.click(`dialog[open]:last-of-type button[value="true"]`);
    t.ok("and says so again once it is off", (await page.toast()) === "Link turned off. The site is still open to everyone", await page.toast());
    await page.closeDialogs();
    await page.go("#/admin/shares"); await page.go("#/admin/sharing");
    await page.click("td button.danger");
    says = await asked();
    t.ok("so does the admin's list", /the photos stay visible/.test(says), says);
  });
}
