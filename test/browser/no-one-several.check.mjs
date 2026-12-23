// "No one to name" for several photos at once: checking together the ones with no faces found (Needs info), and the
// selection's button, which says first if it will mark faces "Not a face".
export const sql = `UPDATE photos SET faces_scanned = datetime('now'), faces_scan_o = 1 WHERE id IN (6, 7, 8);`;

export default async function (t) {
  const page = await t.open();
  const people = async (id) => (await page.api(`/api/photos/${id}`)).people.map((p) => p.name).join();
  const pill = () => page.text(".over-page .sp-text");
  const tiles = (n) => page.until(`document.querySelectorAll(".tile").length === ${n}`).then(() => true, () => false);
  const undo = async () => { await page.click(".over-page .sp-undo"); await page.until(`document.querySelector(".over-page .sp-text")?.textContent === "Undone"`); };
  // What can be seen and pressed: the buttons of the selection bar, every "Select all", and the check screen's one button.
  const seen = (p, sel) => p.eval(`return [...document.querySelectorAll(${JSON.stringify(sel)})].filter((e) => e.getClientRects().length).map((e) => e.textContent).join()`);
  const bar = () => seen(page, ".selbar button");
  const mark = () => seen(page, ".check-bar button");
  const tick = async (...ids) => { for (const id of ids) await page.click(`.tile[data-id="${id}"]`); };
  await t.step(page, "check them together", async () => {
    await page.go("#/?needs=people");
    await page.until(`document.querySelector(".no-face-line:not([hidden])")`);
    const line = await page.text(".no-face-line");
    t.ok("Needs info says how many", line === "3 have no faces found. Check them together", line);
    await page.click("=Check them together");
    t.ok("just those", await tiles(3), await page.hash());
    await page.until(`document.querySelector(".sel-top")`);
    const count = () => page.text(".sel-top strong");
    t.ok("selecting, with nothing ticked and no button yet", (await count()) === "0 selected" && !(await mark()), `${await count()} / ${await mark()}`);
    const words = await page.text(".needs-callout");
    t.ok("the text says both steps", words.includes("Tick the ones with nobody to name, then press Mark.") && !words.includes("Leaderboard"), words);
    t.ok("nothing else to do there, and one Select all", (await bar()) === ",Select all" && (await seen(page, ".sec-head button, .sel-all")) === "Select all", `${await bar()} / ${await seen(page, ".sec-head button, .sel-all")}`);
    await tick(6, 7);
    t.ok("the button says what it will do", (await mark()) === "Mark 2 as “No one to name”", await mark());
    await t.shot(page, "together");
    await tick(6, 7);
    t.ok("unticking stays on the job", (await count()) === "0 selected" && !(await mark()), `${await count()} / ${await mark()}`);
    await tick(6, 7);
    await page.click(".check-bar button");
    t.ok("no faces, so no question", !(await page.dialog()));
    await page.until(`document.querySelector(".over-page .sp-text")?.textContent.startsWith("2 photos")`);
    t.ok("marked, with Undo", (await pill()) === "2 photos: no one to name" && (await people(6)) === "No one to name" && (await people(8)) === "", `${await pill()}: ${await people(6)}`);
    t.ok("they leave the list, ready for the next ones", (await tiles(1)) && (await count()) === "0 selected", await count());
    await undo();
    t.ok("Undo brings them back", (await people(6)) === "" && (await people(7)) === "" && (await tiles(3)), await people(6));
    await page.click(".sel-all");
    await page.click(".check-bar button");
    t.ok("with none left, it says so", await page.until(`document.querySelector(".grid .empty, .grid-wrap")?.textContent.includes("None left to check.")`).then(() => true, () => false) && (await seen(page, ".needs-callout, .check-bar button, .selbar button")) === "", await page.text(".grid-wrap"));
    await t.shot(page, "none-left");
    await undo();
    t.ok("Undo brings the job back", (await tiles(3)) && (await page.until(`document.querySelector(".sel-top strong")?.getClientRects().length`).then(() => true, () => false)), await page.text(".grid-wrap"));
    // The count on Needs info follows what is marked from there.
    await page.go("#/?needs=people");
    await page.until(`document.querySelector(".no-face-line:not([hidden])")`);
    await page.click("=Select"); await tick(8); await page.click("=No one");
    t.ok("the count follows", await page.until(`document.querySelector(".no-face-line")?.textContent.startsWith("2 have")`).then(() => true, () => false), await page.text(".needs-callout"));
    await undo();
  });
  await t.step(page, "faces and names among them", async () => {
    await page.api("/api/photos/1/edit", { people: { value: [] } });
    await page.go("#/");
    await page.until(`document.querySelectorAll(".tile").length === 12`);
    await page.click("=Select");
    for (const id of [1, 6, 9]) await page.click(`.tile[data-id="${id}"]`);
    await page.click("=No one");
    await page.until(`document.querySelector("dialog[open]")`);
    const words = await page.text("dialog[open]");
    t.ok("asks first, and says who is left", (await page.dialog()) === "Mark 2 photos “No one to name”?" && words.includes("1 of them has faces found") && words.includes("1 other is left as it is") && words.includes("Skip those 1"), words);
    await t.shot(page, "asks");
    await page.click("=Mark 2");
    await page.until(`document.querySelector(".over-page .sp-text")?.textContent.startsWith("2 photos")`);
    const faces = async () => (await page.api("/api/photos/1")).faces.length;
    t.ok("faces marked, names left", (await pill()) === "2 photos: no one to name · 1 left as it was" && (await people(1)) === "No one to name" && !(await faces()) && (await people(9)).includes("Clara"), `${await pill()}: ${await people(1)} / ${await people(9)}`);
    await undo();
    t.ok("Undo brings the faces back too", (await people(1)) === "" && (await people(6)) === "" && (await faces()) === 2, `${await people(1)} ${await faces()}`);
  });
  await t.step(page, "on a phone", async () => {
    const phone = await t.open({ phone: true });
    const look = async (hash) => {
      await phone.go(hash);
      await phone.until(`document.querySelectorAll(".tile").length`);
      if (!(await phone.eval(`return !!document.querySelector(".sel-acts")?.getClientRects().length`))) await phone.click("=Select");
      await phone.click('.tile[data-id="7"]');
      const bar = await phone.eval(`const a = document.querySelector(".sel-acts"); return a.scrollWidth <= a.clientWidth && [...a.querySelectorAll("button")].filter((b) => b.getClientRects().length).map((b) => b.textContent).join()`);
      await phone.click(".sel-more-btn");
      const more = await phone.texts("dialog[open] .more-row");
      await phone.key("Escape");
      return { bar, more };
    };
    const needs = await look("#/?needs=1");
    t.ok("Needs info keeps Download, with No one under More", needs.bar === "Edit,Album,Star,Download,More" && needs.more.includes("No one to name") && !needs.more.includes("Download"), `${needs.bar} / ${needs.more}`);
    await phone.go("#/?needs=people&with=noface");
    await phone.until(`document.querySelector(".sel-top strong")?.getClientRects().length`);
    await phone.click('.tile[data-id="7"]');
    const at = await phone.eval(`const b = document.querySelector(".check-bar button").getBoundingClientRect(); return { below: innerHeight - b.bottom, wide: b.width, screen: innerWidth, high: b.height }`);
    t.ok("on the check screen the one button is at the bottom, under the thumb", at.below >= 0 && at.below <= 40 && at.wide >= at.screen - 40 && at.high >= 40 && !(await seen(phone, ".sel-acts button")), JSON.stringify(at));
    await t.shot(phone, "phone");
  });
}
