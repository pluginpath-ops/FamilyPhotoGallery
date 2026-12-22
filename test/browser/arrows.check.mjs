// The search box at the top takes the arrow keys, and says to a screen reader which row is marked.
const BOX = "header .search input", LIST = "header .suggest";

export default async function (t) {
  const page = await t.open();
  const marked = () => page.eval(`document.querySelector("${LIST} li.active")?.textContent || null`);
  const search = async (words) => { await page.go("#/people"); await page.go("#/"); await page.click(BOX); await page.clear(BOX); await page.type(words); };
  await t.step(page, "pick a person", async () => {
    await search("ann ex");
    await page.key("ArrowDown");
    t.ok("down marks the first row", (await marked()) === "PersonAnn Example", await marked());
    t.ok("and a screen reader is told", await page.eval(`const i = document.querySelector("${BOX}"); return i.getAttribute("aria-activedescendant") === document.querySelector("${LIST} li.active").id && i.getAttribute("aria-expanded") === "true"`));
    await page.key("ArrowUp");
    t.ok("up goes back to the text", (await marked()) === null, await marked());
    await page.key("ArrowDown");
    await page.key("Enter");
    t.ok("Enter takes the marked row", /person=1$/.test(await page.hash()), await page.hash());
  });
  await t.step(page, "words", async () => {
    await search("lake");
    await page.key("Enter");
    t.ok("Enter with nothing marked searches the words", (await page.hash()).endsWith("q=lake"), await page.hash());
  });
  await t.step(page, "last row", async () => {
    await search("lake");
    await page.until(`[...document.querySelectorAll("${LIST} li")].some((l) => l.textContent === "StoryThe lake")`);
    await page.key("ArrowUp");
    t.ok("up from the text marks the last row", (await marked()) === "StoryThe lake", await marked());
    await page.key("Enter");
    t.ok("and Enter opens the story", (await page.hash()) === "#/story/1", await page.hash());
  });
  await t.step(page, "Escape", async () => {
    await search("ann");
    await page.key("Escape");
    t.ok("Escape closes the list", await page.eval(`document.querySelector("${LIST}").hidden && document.querySelector("${BOX}").getAttribute("aria-expanded") === "false"`));
  });
}
