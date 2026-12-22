// A photo's details: they save by themselves and can be undone; people, albums and stories can be added.
export default async function (t) {
  const page = await t.open();
  const pill = () => page.eval(`document.querySelector(".lb .save-pill:not([hidden]) .sp-text")?.textContent || null`);
  await t.step(page, "save and undo", async () => {
    await page.go("#/?photo=5");
    await page.until(`document.querySelector(".info input[data-key=place]")`);
    t.ok("nothing to save at first", (await pill()) === null, await pill());
    await page.click(".info input[data-key=place]");
    await page.type("X");
    t.ok("typing starts the countdown", (await pill()) === "Saving automatically", await pill());
    await page.click(".save-pill .sp-now");
    await page.until(`document.querySelector(".save-pill .sp-text").textContent === "Saved"`);
    const place = (await page.api("/api/photos/5")).place;
    t.ok("Save now saves it", place.endsWith("X"), place);
    await page.click(".save-pill .sp-undo");
    await page.until(`document.querySelector(".save-pill .sp-text").textContent === "Undone"`);
    t.ok("Undo puts it back", (await page.api("/api/photos/5")).place === "Lake House");
  });
  await t.step(page, "add a person", async () => {
    await page.go("#/?photo=2");
    await page.click(".info [data-field=people] input");
    await page.type("clara");
    await page.key("Enter");
    t.ok("a person is added by typing part of the name", (await page.texts(".info [data-field=people] .chip")).some((c) => c.includes("Clara Test")));
    await page.click(".save-pill .sp-now");
    await page.until(`document.querySelector(".save-pill .sp-text").textContent === "Saved"`);
    t.ok("and saved", JSON.stringify((await page.api("/api/photos/2")).people).includes("5"));
  });
  await t.step(page, "place", async () => {
    await page.go("#/?photo=6");
    await page.click(".info input[data-key=place]");
    await page.type("lak");
    await page.key("ArrowDown");
    await page.key("Enter");
    const v = await page.eval(`document.querySelector(".info input[data-key=place]").value`);
    t.ok("Place offers places already used", v === "Lake House", v);
  });
  await t.step(page, "story", async () => {
    await page.go("#/?photo=3");
    await page.click("=+ Add to story");
    await page.until(`document.querySelector("dialog[open] .story-pick button")`);
    await page.click("dialog[open] .story-pick button");
    await page.until(`return (await (await fetch("/api/photos/3")).json()).stories.length === 1`);
    t.ok("a photo is added to a story", true);
  });
}
