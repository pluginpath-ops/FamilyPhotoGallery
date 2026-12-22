// A lost connection: a page that can't load says so and can be opened again, and what was typed is kept and saved later.
export default async function (t) {
  const page = await t.open();
  const pill = () => page.text(".lb .save-pill:not([hidden]) .sp-text");
  const caption = async (id) => (await page.api(`/api/photos/${id}`)).caption;
  await t.step(page, "a page that can't load", async () => {
    await page.offline(true, "*/js/upload.js*");
    await page.go("#/upload");
    await page.until(`document.querySelector("#view h1")?.textContent === "Couldn't load this page"`);
    t.ok("says so, with what to do", (await page.text("#view")).includes("Check the connection and try again."), await page.text("#view"));
    await page.offline(false, "*/js/upload.js*");
    await page.go("#/");
    t.ok("the rest of the site still works", (await page.count(".tile")) > 0);
  });
  await t.step(page, "saving while offline", async () => {
    await page.go("#/?photo=6");
    await page.click(`.lb [data-key="caption"]`);
    await page.offline();
    await page.type("Typed on the train");
    await page.click(".lb .sp-now");
    await page.until(`document.querySelector(".lb .save-pill.error")`);
    t.ok("the pill says it isn't saved, and offers Retry", (await pill()) === "Not saved" && (await page.text(".lb .sp-now")) === "Retry", await pill());
    t.ok("what was typed is still there", (await page.eval(`document.querySelector('.lb [data-key="caption"]').value`)) === "Typed on the train");
    await page.offline(false);
    await page.until(`document.querySelector(".lb .save-pill.saved")`);
    t.ok("it saves by itself once the connection is back", (await caption(6)) === "Typed on the train", await caption(6));
  });
  await t.step(page, "Retry", async () => {
    await page.go("#/?photo=8");
    await page.click(`.lb [data-key="caption"]`);
    await page.breakRequests("/api/photos/8/edit");
    await page.type("Second try");
    await page.click(".lb .sp-now");
    await page.until(`document.querySelector(".lb .save-pill.error")`);
    await page.mend();
    await page.click(".lb .sp-now");
    await page.until(`document.querySelector(".lb .save-pill.saved")`);
    t.ok("Retry saves what didn't go through", (await caption(8)) === "Second try", await caption(8));
  });
  await t.step(page, "closed while offline", async () => {
    await page.go("#/?photo=7");
    await page.click(`.lb [data-key="caption"]`);
    await page.offline();
    await page.type("Closed too soon");
    await page.click(".lb .sp-now");
    await page.until(`document.querySelector(".lb .save-pill.error")`);
    await page.offline(false);
    await page.send("Page.reload");
    await page.until(`document.querySelector("nav.side")`, 10000);
    await page.until(`(await fetch("/api/photos/7").then((r) => r.json())).caption === "Closed too soon"`);
    t.ok("the next visit saves what was left", true);
  });
}
