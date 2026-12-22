// Share links: the page and the dialog hold the same form and list (make, copy, turn off), on a computer and a phone, for an
// admin and a contributor; view-only visitors have no page. (Turning off on an open site: share.check.mjs.)
const D = "dialog[open]";

/** Make, copy and turn off one link inside `root`: the page's card, or the dialog. */
async function cycle(t, page, root, who) {
  await page.eval(`void (navigator.clipboard.writeText = async (s) => { window.__copied = s; }, navigator.share = async (d) => { window.__copied = d.url; })`);
  const last = () => page.until("window.__copied");
  const row = `${root} .share-link:not(.off)`;
  await page.click(`${root} .share-make input`);
  await page.type(who);
  await page.click("=Make a link", { within: root });
  await page.until(`document.querySelector(${JSON.stringify(`${root} .share-new input`)})`);
  const url = await page.eval(`document.querySelector(${JSON.stringify(`${root} .share-new input`)}).value`);
  t.ok(`${who}: make gives a link and hands it over`, /\/s\/[\w-]+$/.test(url) && (await last()) === url, url);
  await page.until(`document.querySelector(${JSON.stringify(row)})?.textContent.includes(${JSON.stringify(who)})`);
  t.ok(`${who}: it is in the list`, true);
  await page.eval("void (window.__copied = null)");
  await page.click("=Copy", { within: row });
  t.ok(`${who}: Copy copies it`, (await last()) === url);
  t.ok(`${who}: it fits the screen`, !(await page.sticksOut()).length, await page.sticksOut());
  await page.click("button.danger", { within: row });
  await page.click(`dialog[open]:last-of-type button[value="true"]`);
  await page.until(`document.querySelector(${JSON.stringify(`${root} .share-link.off`)})`);
  t.ok(`${who}: Turn off turns it off, and takes away the new-link box`, (await page.count(row)) === 0 && (await page.count(`${root} .share-new input`)) === 0);
}

export default async function (t) {
  await Promise.all([["admin", false], ["family", true]].map(async ([as, phone]) => {
    const page = await t.open({ as, phone }), who = `${as === "admin" ? "admin" : "contributor"} on a ${phone ? "phone" : "computer"}`;
    await t.step(page, `${who}, page`, async () => {
      await page.go("#/more/share");
      await page.until(`document.querySelector(".admin-body .share-make")`);
      await cycle(t, page, ".admin-body", `Page ${who}`);
      await t.shot(page, `${who} page`);
      await page.click("button.you");
      await page.click("=Share links");
      t.ok(`${who}: the menu's Share links opens no dialog over the page`, (await page.dialog()) === null && await page.eval(`document.activeElement === document.querySelector(".admin-body .share-make input")`));
    });
    await t.step(page, `${who}, dialog`, async () => {
      await page.go("#/");
      await page.click("button.you");
      await page.click("=Share links");
      await cycle(t, page, D, `Dialog ${who}`);
      await t.shot(page, `${who} dialog`);
    });
  }));
  const visitor = await t.open({ as: "nobody" });
  await t.step(visitor, "view only", async () => {
    const maker = await t.open();
    const { token } = await maker.api("/api/shares", { label: "Visitor" });
    await visitor.send("Page.navigate", { url: `${t.url}/s/${token}` });
    await visitor.until(`document.querySelector("nav.side") && !location.pathname.startsWith("/s/")`, 10000);
    await visitor.go("#/more/share");
    await visitor.until(`location.hash === "#/"`);
    t.ok("a view-only visitor has no Share links page", (await visitor.count(".share-make")) === 0);
  });
}
