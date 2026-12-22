// Taking a photo out of an album or a story, or adding it to one, offers Undo.
export default async function (t) {
  const page = await t.open();
  const photo = (id) => page.api(`/api/photos/${id}`);
  const says = (words) => page.until(`document.querySelector(".lb .save-pill:not([hidden]) .sp-text")?.textContent === ${JSON.stringify(words)}`).then(() => true, () => false);
  const undo = async () => { await page.click(".save-pill .sp-undo"); await page.idle(); };
  await t.step(page, "taking out", async () => {
    await page.go("#/?photo=1");
    const albums = async () => (await photo(1)).albums.map((a) => a.name).sort().join(), before = await albums();
    await page.click(`.info button[aria-label="Take out of Lake Trip"]`);
    t.ok("out of an album", (await says("Taken out of Lake Trip")) && !(await albums()).includes("Lake Trip"), await albums());
    await undo();
    t.ok("and back", (await albums()) === before, await albums());
    await page.click(`.info button[aria-label="Take out of The lake"]`);
    t.ok("out of a story", (await says("Taken out of The lake")) && !(await photo(1)).stories.length);
    await undo();
    t.ok("and back", (await photo(1)).stories.length === 1);
  });
  await t.step(page, "adding", async () => {
    await page.go("#/?photo=8");
    await page.click("=+ Add to story");
    await page.click("dialog[open] .story-pick button");
    t.ok("adding to a story offers it too", await says("Added to The lake"));
    await undo();
    t.ok("and undoes it", !(await photo(8)).stories.length);
  });
}
