// Full names at birth and other names: found right after a plain load, asked for only when needed, and only by trusted browsers.
export default async function (t) {
  const page = await t.open();
  const box = "header .search input", list = "header .suggest li";
  /** Load the page again, counting from the start what it asks /api/people/names (`slow`: ms that answer takes). */
  const reload = async (p, hash = "#/", slow = 0) => {
    const { identifier } = await p.send("Page.addScriptToEvaluateOnNewDocument", { source: `{ const real = window.fetch; window.__fresh = true; window.__names = 0; window.fetch = async (u, o) => { if (String(u).includes("/api/people/names")) { window.__names++; await new Promise((r) => setTimeout(r, ${slow})); } return real(u, o); }; }` });
    await p.eval(`void (window.__fresh = false, history.replaceState(null, "", ${JSON.stringify(hash)}))`);
    await p.send("Page.reload");
    await p.until(`window.__fresh && document.querySelector("header .search input")`, 15000);
    await p.idle();
    await p.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  };
  const asked = (p) => p.eval("window.__names");
  const bob = async () => (await page.api("/api/people/names"))[3];

  await t.step(page, "search", async () => {
    await page.api("/api/people/3", { birth_name: "Robert Quillfeather", other_names: [{ n: "Zebedee", k: "nickname" }] });
    await reload(page); // the first load after the change brings this browser up to date
    await reload(page);
    t.ok("a plain load doesn't ask for the names", (await asked(page)) === 0, await asked(page));
    await page.click(box);
    await page.type("quillf");
    t.ok("the search box finds a name at birth", (await page.texts(list)).some((x) => x.includes("Bob Example")), (await page.texts(list)).join());
    await page.clear(box);
    await page.type("zebed");
    t.ok("and another name", (await page.texts(list)).some((x) => x.includes("Bob Example")), (await page.texts(list)).join());
    t.ok("asking once", (await asked(page)) === 1, await asked(page));
    t.ok("the names aren't kept in this browser", !(await page.eval(`JSON.stringify({ ...localStorage })`)).includes("Quillfeather"));
  });
  await t.step(page, "slow answer", async () => {
    await reload(page, "#/", 1500);
    await page.click(box);
    await page.send("Input.insertText", { text: "quillf" });
    await page.until(`[...document.querySelectorAll(${JSON.stringify(list)})].some((l) => l.textContent.includes("Bob Example"))`);
    t.ok("the list fills in when the names arrive after the typing", true);
  });
  await t.step(page, "search results", async () => {
    await reload(page, "#/?q=quillfeather");
    await page.until(`document.querySelector(".search-matches")?.textContent.includes("Bob Example")`);
    t.ok("a search in the address finds them too", true);
  });
  await t.step(page, "picker", async () => {
    await reload(page, "#/", 1500);
    await page.click("=Filters");
    await page.click("=People", { within: "dialog[open]" });
    await page.send("Input.insertText", { text: "quillf" });
    await page.until(`[...document.querySelectorAll(".suggest-float:not([hidden]) li")].some((l) => l.textContent.includes("Bob Example"))`);
    t.ok("a people picker finds a name at birth", true);
  });
  await t.step(page, "edit person", async () => {
    await reload(page, "#/?person=3");
    await page.click("=Edit person");
    await page.until(`document.querySelector("dialog[open]")`);
    const shown = await page.eval(`return [...document.querySelectorAll("dialog[open] input")].map((i) => i.value)`);
    t.ok("Edit person shows the names", shown.includes("Robert Quillfeather") && shown.includes("Zebedee"), shown.join());
    await page.click("=Save");
    await page.until(`!document.querySelector("dialog[open]")`);
    const now = await bob();
    t.ok("and saving keeps them", now?.birth_name === "Robert Quillfeather" && now.others.map((o) => `${o.n} ${o.k}`).join() === "Zebedee nickname", JSON.stringify(now));
  });
  await t.step(page, "edit person, after someone else's change", async () => {
    const other = await t.open({ as: "family" });
    await reload(page, "#/?person=3");
    await page.click(box); // the names are here now, and get old
    await page.until("window.__names > 0");
    await page.idle();
    await other.api("/api/people/3", { birth_name: "Robert Newquill" });
    await page.click("=Edit person");
    await page.until(`document.querySelector("dialog[open]")`);
    t.ok("it shows the name as it is now", (await page.eval(`return [...document.querySelectorAll("dialog[open] input")].map((i) => i.value)`)).includes("Robert Newquill"));
    await other.api("/api/people/3", { birth_name: "Robert Laterquill", other_names: [{ n: "Zebedee", k: "nickname" }, { n: "Bobkin", k: "married" }] }); // while the dialog is open
    await page.eval(`void (() => { const sex = [...document.querySelectorAll("dialog[open] select")].find((x) => [...x.options].some((o) => o.value === "F")); sex.value = "M"; sex.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await page.click("=Save");
    await page.until(`!document.querySelector("dialog[open]")`);
    const now = await bob(), life = await page.api("/api/people/3/life");
    t.ok("and saving something else leaves the names alone", now?.birth_name === "Robert Laterquill" && now.others.length === 2 && life.sex === "M", JSON.stringify([now, life.sex]));
    await page.api("/api/people/3", { birth_name: "Robert Quillfeather", other_names: [{ n: "Zebedee", k: "nickname" }] });
  });
  await t.step(page, "edit person, clearing a name on purpose", async () => {
    await reload(page, "#/?person=3");
    await page.click("=Edit person");
    await page.until(`document.querySelector("dialog[open]")`);
    await page.eval(`void ([...document.querySelectorAll("dialog[open] input")].find((i) => i.value === "Robert Quillfeather").value = "")`);
    await page.click("=Save");
    await page.until(`!document.querySelector("dialog[open]")`);
    const now = await bob();
    t.ok("still works, and only that one goes", !now?.birth_name && now?.others[0]?.n === "Zebedee", JSON.stringify(now));
  });
  await t.step(page, "edit person, details unreachable", async () => {
    await page.api("/api/people/3", { born: "1890", died: "1960", sex: "M", in_tree: false });
    const life = async () => { const l = await page.api("/api/people/3/life"); return [l.born, l.died, l.sex, l.in_tree].join(); };
    const was = await life();
    await reload(page, "#/?person=3");
    await page.breakRequests("/api/people/3/life", { message: "Try again" });
    await page.click("=Edit person");
    await page.until(`document.querySelector("#toast")?.textContent || document.querySelector("dialog[open]")`);
    const opened = await page.dialog();
    if (opened) { await page.click("=Save"); await page.until(`!document.querySelector("dialog[open]")`); }
    await page.mend();
    t.ok("without their dates and sex it doesn't open either", !opened, opened);
    t.ok("and nothing is lost", (await life()) === was && was.startsWith("1890,1960,M"), `${was} then ${await life()}`);
    await page.click("=Edit person");
    await page.until(`document.querySelector("dialog[open]")`);
    t.ok("once they load, it opens with them", (await page.eval(`return [...document.querySelectorAll("dialog[open] input")].map((i) => i.value)`)).includes("1890"));
    await page.closeDialogs();
  });
}
