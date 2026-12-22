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
  await t.step(page, "several out of an album", async () => {
    await page.go("#/albums");
    await page.click("=Lake Trip4 photos");
    const photos = async () => (await page.api("/api/photos?album=" + new URLSearchParams((await page.hash()).split("?")[1]).get("album"))).photos.map((p) => p[0]).sort().join();
    const before = await photos();
    await page.click("=Select");
    await page.click('.tile[data-id="1"]'); await page.click('.tile[data-id="3"]');
    await page.click("=Remove from album");
    const pill = () => page.text(".over-page .sp-text");
    t.ok("they come out, and the pill offers Undo", (await pill()) === "Took 2 photos out of Lake Trip" && (await photos()) === "2,4", `${await pill()}: ${await photos()}`);
    await page.until(`document.querySelectorAll(".tile").length === 2`);
    await page.click(".over-page .sp-undo");
    await page.until(`document.querySelector(".over-page .sp-text")?.textContent === "Undone"`);
    t.ok("Undo puts them back", (await photos()) === before, await photos());
    await page.until(`document.querySelectorAll(".tile").length === 4`);
    t.ok("on the page too", true);
    await page.until(`!document.querySelector(".over-page")`);
    t.ok("and the pill goes away", true);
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
