// Asking to be let in, on a site that needs the password and on one open to everyone: a browser always sees where its request stands,
// and one that may only look can ask to do more.
export default async function (t) {
  const admin = await t.open();
  await admin.api("/api/admin/settings", { request_access: "on" });
  const [stranger, denied] = await Promise.all([t.open({ as: "nobody" }), t.open({ as: "nobody" })]);
  const heading = (page) => page.text(".login-card h2"), button = (page) => page.text(".signin");
  const reload = async (page) => { await page.send("Page.reload"); await page.until(`document.querySelector("nav.side, .login")`, 10000); await page.idle(); };
  const answer = async (body, name) => { // from the admin's page, on the card with that name
    await admin.go("#/"); await admin.go("#/admin/access");
    await admin.until(`document.querySelector(".access-card")`);
    const card = `[...document.querySelectorAll(".access-card")].find((c) => c.textContent.includes(${JSON.stringify(name)}))`;
    const says = await admin.eval(`${card}?.textContent || ""`);
    if (body.level) await admin.eval(`const s = ${card}.querySelector("select"); s.value = ${JSON.stringify(body.level)}; s.dispatchEvent(new Event("change"));`);
    await admin.eval(`[...${card}.querySelectorAll("button")].find((b) => b.textContent === ${JSON.stringify(body.press)}).click();`);
    await admin.idle();
    return says;
  };
  const askFor = async (page, name) => { await page.type(name); await page.click("=Send request"); await page.until(`document.querySelector(".waiting-title")?.textContent === "Waiting for approval"`); };

  await t.step(stranger, "asks, and may look", async () => {
    await stranger.click("=Request access");
    await askFor(stranger, "Pat Looker");
    await reload(stranger);
    t.ok("after a reload it still says the request is waiting", (await heading(stranger)) === "Waiting for approval", await heading(stranger));
    await answer({ level: "view", press: "Approve" }, "Pat Looker");
    await stranger.click("=Check now");
    await stranger.until(`document.querySelector(".tile")`);
    t.ok("approved to look: the photos, and a button that says so instead of Sign in", (await button(stranger)) === "View only", await button(stranger));
  });
  await t.step(stranger, "asks for more", async () => {
    await stranger.click(".signin");
    t.ok("it says what this device can do", (await heading(stranger)) === "You can look at everything", await heading(stranger));
    t.ok("with the password as another way", (await stranger.texts(".login-card button")).includes("I have the family password"));
    await askFor(stranger, "Pat Looker");
    await stranger.click("=← Back to the photos");
    await stranger.until(`document.querySelector(".tile")`);
    t.ok("the photos stay, and the button says the request was sent", (await button(stranger)) === "Request sent", await button(stranger));
    await reload(stranger);
    t.ok("after a reload too", (await stranger.count(".tile")) > 0 && (await button(stranger)) === "Request sent", await button(stranger));
    await stranger.click(".signin");
    t.ok("a tap shows it is waiting, and doesn't ask again", (await heading(stranger)) === "Waiting for approval", await heading(stranger));
    await stranger.click("=← Back to the photos");
    const card = await answer({ level: "member", press: "Approve" }, "Pat Looker");
    t.ok("the admin sees that they can look already", card.includes("View only now, asks for more"), card.slice(0, 120));
    await stranger.comeBack();
    await stranger.until(`document.querySelector("button.you")`, 10000);
    t.ok("coming back to the page is enough to be let do more", !(await stranger.api("/api/me")).viewer);
  });

  await t.step(denied, "on a site open to everyone", async () => {
    await admin.api("/api/admin/settings", { view_mode: "public" });
    await new Promise((r) => setTimeout(r, 300));
    await denied.until(`return (await fetch("/api/boot")).ok`, 25000);
    await reload(denied);
    t.ok("a visitor is offered Sign in", (await button(denied)) === "Sign in", await button(denied));
    await denied.click(".signin");
    await denied.click("=Request access");
    await askFor(denied, "Sam Visitor");
    await denied.click("=← Back to the photos");
    t.ok("then the button says the request was sent", (await button(denied)) === "Request sent", await button(denied));
    await reload(denied);
    t.ok("after a reload too", (await button(denied)) === "Request sent", await button(denied));
    await answer({ level: "contributor", press: "Approve" }, "Sam Visitor");
    await reload(denied);
    await denied.until(`document.querySelector("button.you")`, 10000);
    t.ok("approved while the page was closed: let in on the next visit", (await denied.api("/api/me")).can_upload === true);
  });
}
