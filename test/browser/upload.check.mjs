// Uploading a photo through the page, with everything the browser does to it on the way.
import { join } from "node:path";
export default async function (t) {
  const page = await t.open();
  await t.step(page, "upload", async () => {
    await page.go("#/upload");
    await page.choose("#view input[type=file]", [join(t.fixtures, "base.jpg")]);
    await page.until(`/1 (uploaded|skipped|failed)/.test(document.querySelector(".up-summary")?.textContent)`, 40000);
    t.ok("one photo is uploaded", /1 uploaded/.test(await page.text(".up-summary")), await page.text(".up-summary"));
    const { photos } = await page.api("/api/photos?sort=added");
    t.ok("and is in the library", photos.length === 13, photos.length);
    await page.go("#/");
    // Finding faces starts straight away and keeps a computer without a graphics card busy, so give the pictures time.
    await page.until(`const i = [...document.querySelectorAll(".tile img")]; return i.length === 13 && i.every((x) => x.complete && x.naturalWidth)`, 20000);
    t.ok("and in the grid, with a picture", true);
  });
}
