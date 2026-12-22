// "Not a face": on a photo, for a whole group, and bringing one back.
export default async function (t) {
  const page = await t.open();
  const buttons = () => page.texts("dialog[open] .dlg-actions button");
  await t.step(page, "one face", async () => {
    await page.go("#/?photo=1");
    await page.click(".face-chip");
    t.ok("one face can be marked", (await buttons()).includes("Not a face"), (await buttons()).join());
    await page.click("=Not a face");
    await page.until(`document.querySelector(".lb .save-pill:not([hidden]) .sp-text")?.textContent === "Marked “Not a face”"`);
    await page.click("=See faces marked “Not a face”");
    t.ok("there is a list of them", (await page.dialog()) === "Marked “Not a face”", await page.dialog());
    await page.click("dialog[open] .face-pick");
    await page.until(`/^Brought back 1 face/.test(document.querySelector("#toast")?.textContent)`);
    t.ok("tapping one brings it back", true);
  });
  await t.step(page, "a group of faces", async () => {
    await page.go("#/people");
    await page.click(".group-card");
    t.ok("several are “Not faces”", (await buttons()).includes("Not faces"), (await buttons()).join());
    await page.click("dialog[open] .face-pick");
    t.ok("and one of them “Not a face”", (await buttons()).includes("Not a face"), (await buttons()).join());
  });
}
