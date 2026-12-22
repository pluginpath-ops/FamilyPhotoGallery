// The search box at the top, and the lists that are searched as you type.
export default async function (t) {
  const page = await t.open();
  const box = "header .search input", list = "header .suggest";
  await t.step(page, "top search", async () => {
    await page.click(box);
    await page.type("bob ex");
    await page.click(`${list} li`);
    t.ok("choosing a person shows their photos", /person=3$/.test(await page.hash()), await page.hash());
    await page.go("#/?q=beach");
    t.ok("words search the photos", (await page.count(".tile")) === 5, await page.count(".tile"));
    await page.go("#/?q=example");
    await page.until(`document.querySelector(".search-matches:not([hidden])")`);
    const order = await page.eval(`return [".search-matches", ".tools .count", ".jump-bar", ".tile"].map((s) => Math.round(document.querySelector(s).getBoundingClientRect().top))`);
    t.ok("stories, albums and people come first, then the count, the decades and the photos", order.every((y, i) => !i || y > order[i - 1]), order.join());
  });
  await t.step(page, "albums", async () => {
    await page.go("#/albums");
    const names = async () => (await page.texts(".album-card strong")).join();
    const all = await names();
    t.ok("Albums has a search of its own, in place of the one at the top", (await page.eval(`!document.querySelector("header .search").getClientRects().length && !!document.querySelector(".story-search input").getClientRects().length`)));
    await page.click(".story-search input");
    await page.type("lake");
    t.ok("typing finds an album", (await names()) === "Lake Trip", await names());
    await page.type("zzz");
    t.ok("says when nothing matches", (await page.text(".album-grid")) === "No albums match.", await page.text(".album-grid"));
    await page.clear(".story-search input");
    t.ok("and shows them all again when it is empty", (await names()) === all, await names());
  });
  await t.step(page, "stories", async () => {
    await page.go("#/stories");
    await page.click(".story-search input");
    await page.eval(`void (window.__fetch = window.fetch, window.__asked = 0, window.fetch = (u, o) => { if (String(u).includes("/api/stories")) window.__asked++; return window.__fetch(u, o); })`);
    for (const letter of "lake") await page.send("Input.insertText", { text: letter });
    await page.until("window.__asked > 0");
    await page.idle();
    t.ok("a word asks the server once, not once a letter", (await page.eval("window.__asked")) === 1, await page.eval("window.__asked"));
    t.ok("finds the story", (await page.text(".story-list")).includes("The lake"));
    await page.type("zzz");
    await page.until(`document.querySelector(".story-list").textContent === "No stories match."`);
    t.ok("says when nothing matches", true);
  });
  await t.step(page, "photo picker", async () => {
    await page.go("#/story/1/edit");
    await page.click("=+ Photos");
    await page.until(`document.querySelectorAll("dialog[open] .pick-photo").length >= 11`);
    await page.click("dialog[open] input[type=search]");
    await page.type("beach");
    await page.until(`document.querySelectorAll("dialog[open] .pick-photo").length === 5`);
    t.ok("choosing photos for a story can be searched", true);
  });
  await t.step(page, "files", async () => {
    await page.eval(`const b = new TextEncoder().encode("hello"), sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join(""); return (await fetch("/api/files/" + sha + "?ext=txt&name=Letter.txt", { method: "PUT", headers: { "x-requested-with": "photos" }, body: b })).status`);
    await page.go("#/admin/files");
    await page.until(`document.querySelector(".file-list")?.textContent.includes("Letter")`);
    await page.click(".story-search input");
    await page.type("zzz");
    await page.until(`document.querySelector(".file-list").textContent === "No files here."`);
    t.ok("Files lists a file and can be searched", true);
  });
}
