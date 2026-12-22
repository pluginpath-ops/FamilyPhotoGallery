// When something can't be done, the page says why, a double tap sends it once, and the button can be used again.
export default async function (t) {
  const page = await t.open();
  const toast = (words) => page.until(`document.querySelector("#toast")?.textContent === ${JSON.stringify(words)}`).then(() => true, () => false);
  const quiet = () => page.eval(`const e = document.querySelector("#toast"); if (e) e.textContent = "";`);
  await t.step(page, "trash", async () => {
    await page.api("/api/photos/12/edit", { deleted: { value: true } });
    await page.go("#/admin/trash");
    await page.until(`document.querySelector(".trash-item")`);
    await page.breakRequests("/restore", { method: "POST", message: "No luck" });
    await page.eval(`const b = document.querySelector(".trash-item button"); b.click(); b.click();`);
    t.ok("a Restore that fails says why", await toast("No luck"));
    t.ok("a double tap sends it once", (await page.eval("window.__broken")) === 1, await page.eval("window.__broken"));
    t.ok("the button works again", !(await page.eval(`document.querySelector(".trash-item button").disabled`)));
    await page.mend();
    await page.click("=Restore");
    t.ok("then it restores", (await toast("Restored")) && !(await page.count(".trash-item")));
  });
  await t.step(page, "delete forever", async () => {
    await page.api("/api/photos/12/edit", { deleted: { value: true } });
    await page.go("#/albums");
    await page.go("#/admin/trash");
    await page.until(`document.querySelector(".trash-item")`);
    await quiet();
    await page.breakRequests("/purge", { method: "POST", message: "No luck" });
    await page.click("=Delete forever");
    await page.click("=Delete forever", { within: "dialog[open]" });
    t.ok("Delete forever that fails says why", await toast("No luck"));
    await page.mend();
  });
  await t.step(page, "share code", async () => {
    const off = async () => { await page.click(".share-codes button"); await page.click("=Turn off", { within: "dialog[open]" }); };
    await page.api("/api/share/codes", { label: "Test phone" });
    await page.go("#/upload");
    await page.eval(`document.querySelector(".share-card").open = true;`);
    await page.until(`document.querySelector(".share-codes button")`);
    await quiet();
    await page.breakRequests("/revoke", { method: "POST", message: "No luck" });
    await off();
    t.ok("a Share code that can't be turned off says why", await toast("No luck"));
    await page.mend();
    await off();
    t.ok("then it goes", await page.until(`!document.querySelector(".share-codes button")`));
  });
  await t.step(page, "a list that can't load", async () => {
    await page.go("#/stories");
    await page.click(".story-search input");
    await page.type("lake");
    await page.breakRequests("/api/stories");
    await page.clear(".story-search input");
    await page.until(`document.querySelector(".story-list .error")`);
    t.ok("says so in red, and not that nothing was found", (await page.text(".story-list .error")) === "No connection", await page.text(".story-list"));
    await page.mend();
  });
}
