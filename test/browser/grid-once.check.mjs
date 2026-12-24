// The gallery draws its photos once: a tile that is thrown away and made again fetches or decodes its picture again, which a slow
// phone shows as a flicker. Until the list is here it says nothing about there being no photos. A change of width still lays them out again.
const WATCH = `void (window.__tiles = 0, new MutationObserver((list) => {
  for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1) window.__tiles += n.matches(".tile") ? 1 : n.querySelectorAll(".tile").length;
}).observe(document.querySelector("#view"), { childList: true, subtree: true }));`;

export default async function check({ open, ok, step }) {
  const page = await open({ phone: true });
  await step(page, "opening the gallery", async () => {
    await page.go("#/people");
    await page.eval(WATCH);
    await page.go("#/?sort=date");
    await page.until(`document.querySelector(".tile")`);
    await page.eval(`new Promise((r) => setTimeout(r, 400))`);
    const shown = await page.count(".tile"), made = await page.eval("window.__tiles");
    ok("the photos are drawn once", shown > 0 && made === shown, `${made} tiles made for ${shown} shown`);
  });
  await step(page, "a slow list", async () => {
    await page.eval(`window.__f = window.fetch; window.fetch = (u, o) => String(u).startsWith("/api/photos?") ? new Promise((r) => setTimeout(r, 700)).then(() => window.__f(u, o)) : window.__f(u, o);`);
    await page.eval(`void (location.hash = "#/?with=people&sort=date")`);
    await page.eval(`new Promise((r) => setTimeout(r, 350))`);
    const early = await page.text("#view .empty"), tiles = await page.count(".tile");
    ok("it doesn't say there are no photos while they are on their way", tiles === 0 && early === "", early || `${tiles} tiles already`);
    await page.until(`document.querySelector(".tile")`);
    await page.eval("void (window.fetch = window.__f)");
  });
  await step(page, "turning the phone", async () => {
    const heights = `[...document.querySelectorAll(".row")].slice(0, 3).map((r) => r.offsetHeight).join()`, before = await page.eval(heights);
    await page.size(812, 375, true);
    await page.until(`document.querySelector(".row") && ${heights} !== ${JSON.stringify(before)}`);
    ok("the photos are laid out again for the new width", true);
  });
}
