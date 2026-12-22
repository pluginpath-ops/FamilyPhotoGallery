// Asking to be let in, on a site that needs the password and on one open to everyone: a browser always sees where its request stands,
// and one that may only look can ask to do more. Whatever is asked, the admin sees the same details about who is asking.
const ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";

export default async function (t) {
  const [admin, small] = await Promise.all([t.open(), t.open({ phone: true })]);
  await admin.api("/api/admin/settings", { request_access: "on", access_limit: 20 });
  const [stranger, denied, refused] = await Promise.all([t.open({ as: "nobody" }), t.open({ as: "nobody" }), t.open({ as: "nobody" })]);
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

  const FROM = ["near Springfield, Oregon, US", "on Example Cable"]; // as the test site's made-up connection says (scripts/test-site-lib.mjs)
  const shows = (card, ...facts) => facts.every((x) => card.includes(x));
  const told = async (page) => shows(await page.text(".request-form"), "admins see this device", "the town", "your internet provider", "after 30 days");

  await t.step(stranger, "asks, and may look", async () => {
    await stranger.send("Emulation.setUserAgentOverride", { userAgent: ANDROID });
    await stranger.click("=Request access");
    t.ok("it says what admins will see, and for how long", await told(stranger), await stranger.text(".request-form"));
    await askFor(stranger, "Pat Looker");
    await reload(stranger);
    t.ok("after a reload it still says the request is waiting", (await heading(stranger)) === "Waiting for approval", await heading(stranger));
    await small.go("#/admin/access");
    t.ok("the request fits on the admin's phone", (await small.count(".access-card .ask-facts")) === 1 && !(await small.sticksOut()).length, await small.sticksOut());
    await t.shot(small, "a-new-browser-phone");
    const card = await answer({ level: "view", press: "Approve" }, "Pat Looker");
    t.ok("the admin sees the phone, where it asked from and that it is new", shows(card, "Chrome on Android", ...FROM, "first seen when it asked") && !card.includes("Linux") && !card.includes("0 edits"), card);
    await stranger.click("=Check now");
    await stranger.until(`document.querySelector(".tile")`);
    t.ok("approved to look: the photos, and a button that says so instead of Sign in", (await button(stranger)) === "View only", await button(stranger));
  });
  await t.step(stranger, "asks for more", async () => {
    await stranger.click(".signin");
    t.ok("it says what this device can do", (await heading(stranger)) === "You can look at everything", await heading(stranger));
    t.ok("with the password as another way", (await stranger.texts(".login-card button")).includes("I have the family password"));
    t.ok("and again what admins will see", await told(stranger), await stranger.text(".request-form"));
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
    t.ok("and the same details", shows(card, "Chrome on Android", ...FROM, "Here since", "View only"), card);
    await stranger.comeBack();
    await stranger.until(`document.querySelector("button.you")`, 10000);
    t.ok("coming back to the page is enough to be let do more", !(await stranger.api("/api/me")).viewer);
  });

  await t.step(refused, "is told no", async () => {
    await refused.click("=Request access");
    await askFor(refused, "Kim Nobody");
    t.ok("the admin saw where it asked from", shows(await answer({ press: "Deny" }, "Kim Nobody"), ...FROM));
    const [r] = (await admin.api("/api/admin/access")).denied;
    t.ok("answered: the denied row keeps the device and not the place", r.browser.startsWith("Chrome on ") && !r.place && !r.network, JSON.stringify(r));
    await admin.eval(`document.querySelector(".access-denied").open = true`);
    t.ok("on the page too", !shows(await admin.text(".access-denied"), "Asked from") && shows(await admin.text(".access-denied"), "Kim Nobody", "Device"), await admin.text(".access-denied"));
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
