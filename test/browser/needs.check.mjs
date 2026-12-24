// Needs info narrowed by what is missing: All, Who, When, Where, Caption, each with its count; the address says which; the
// photos stay within it, and the detail it is about is ready (the panel on a wide screen, a marked prompt on a phone). Each
// choice explains itself once, in one short question.
export const sql = `UPDATE photos SET faces_scanned = datetime('now'), faces_scan_o = 1 WHERE id IN (6, 7, 8);`;

export default async function (t) {
  const page = await t.open();
  const tab = (p, needs) => p.click(`.needs-tabs a[href*="needs=${needs}"]`);
  const tabs = (p) => p.texts(".needs-tabs a");
  const current = (p) => p.text('.needs-tabs a[aria-current="page"]');
  const becomes = (p, js) => p.until(js).then(() => true, () => false);
  const tiles = (p, n) => becomes(p, `document.querySelectorAll(".tile").length === ${n}`);
  const counted = (p, words) => becomes(p, `[...document.querySelectorAll(".needs-tabs a")].map((a) => a.textContent).join() === ${JSON.stringify(words)}`);
  const hint = (p) => p.eval(`return document.querySelector(".needs-callout > div")?.textContent || ""`);
  const seen = (p, sel) => p.eval(`return [...document.querySelectorAll(${JSON.stringify(sel)})].filter((e) => e.getClientRects().length).map((e) => e.textContent.trim()).join(" | ")`);

  await t.step(page, "the choices", async () => {
    await page.go("#/?needs=1");
    t.ok("each says how many", await counted(page, "All 5,Who 5,When 4,Where 5,Caption 11"), (await tabs(page)).join());
    t.ok("All is the list as it was", (await tiles(page, 5)) && (await current(page)) === "All 5" && !(await seen(page, ".chips-bar .fchip")), await seen(page, ".chips-bar .fchip"));
    t.ok("the first time, one short question", (await hint(page)) === "Can you help? These photos are missing a date or people.", await hint(page));
    await t.shot(page, "desktop-all");
    await tab(page, "date");
    t.ok("one tap narrows, and the address says so", (await tiles(page, 4)) && (await page.hash()) === "#/?needs=date" && (await current(page)) === "When 4", `${await page.hash()} ${await current(page)}`);
    t.ok("each choice has its own", (await hint(page)) === "Can you help? When were these taken?", await hint(page));
    await page.eval("void history.back()");
    t.ok("Back goes back", (await tiles(page, 5)) && (await becomes(page, `location.hash === "#/?needs=1"`)) && (await current(page)) === "All 5", await page.hash());
    t.ok("the second time, it is gone", !(await page.count(".needs-callout")), await hint(page));
    await tab(page, "caption");
    t.ok("Caption counts every photo without one", (await tiles(page, 11)) && (await hint(page)) === "Can you help? What’s happening in these?", await hint(page));
    await page.eval(`const s = document.querySelector(".tool-select"); s.value = "date"; s.dispatchEvent(new Event("change", { bubbles: true })); return 1;`);
    t.ok("it stays while you are on that list", (await becomes(page, `document.querySelector(".tools .sort-short")?.textContent === "Oldest"`)) && (await tiles(page, 11)) && (await hint(page)) === "Can you help? What’s happening in these?", await hint(page));
    await page.eval(`const s = document.querySelector(".tool-select"); s.value = "random"; s.dispatchEvent(new Event("change", { bubbles: true })); return 1;`);
    await t.shot(page, "desktop-caption");
    await tab(page, "place");
    await tiles(page, 5);
    await tab(page, "people");
    t.ok("checking them together belongs to Who", (await becomes(page, `document.querySelector(".no-face-line:not([hidden])")`)) && (await page.text(".no-face-line")) === "3 have no faces found. Check them together", await page.text(".needs-callout"));
    await page.click("=Check them together");
    t.ok("the check screen keeps to its one job", (await tiles(page, 3)) && !(await page.count(".needs-tabs")), await page.hash());
    await page.eval("void history.back()");
    t.ok("Back returns to Who", (await tiles(page, 5)) && (await current(page)) === "Who 5", await page.hash());
    t.ok("with the faces still offered, without the box", (await becomes(page, `document.querySelector(".no-face-line:not([hidden])")`)) && !(await page.count(".needs-callout")) && (await seen(page, ".no-face-line")) === "3 have no faces found. Check them together", await seen(page, ".no-face-line"));
    await t.shot(page, "desktop-who-again");
  });

  await t.step(page, "through the photos of one choice", async () => {
    await page.api("/api/photos/9/questions", { fields: ["place"] }); // it has a place; someone asks where all the same
    await page.go("#/?needs=place");
    await page.comeBack();
    t.ok("a question puts a photo there too", (await tiles(page, 6)) && (await counted(page, "All 6,Who 5,When 4,Where 6,Caption 11")), (await tabs(page)).join());
    // The order is shuffled: start at whichever is first on the screen, so "next" passes all of them.
    const first = await page.eval(`return [...document.querySelectorAll(".tile")].map((e) => [e.getBoundingClientRect(), e.dataset.id]).sort(([a], [b]) => a.top - b.top || a.left - b.left)[0][1]`);
    await page.click(`.tile[data-id="${first}"]`);
    t.ok("the panel is at Where", await becomes(page, `document.querySelector('.lb.info-open [data-q="place"].flash')`), await page.hash());
    await t.shot(page, "desktop-viewer");
    const at = () => page.eval(`return Number(new URLSearchParams(location.hash.split("?")[1]).get("photo"))`);
    const met = [await at()];
    for (let i = 0; i < 5; i++) { await page.click(".lb-stepper .lb-step-btn:last-child"); met.push(await at()); }
    t.ok("next stays within the list", [...met].sort((a, b) => a - b).join() === "6,7,8,9,11,12" && (await page.text(".lb-step-count")) === "6 of 6", `${met.join()} ${await page.text(".lb-step-count")}`);
    await page.go("#/?needs=place&photo=7");
    await page.until(`document.querySelector('.lb .info input[data-key="place"]')`);
    await page.click('.lb .info input[data-key="place"]');
    await page.type("Grandma's house");
    await page.click(".save-pill .sp-now");
    await page.until(`document.querySelector(".save-pill .sp-text").textContent === "Saved"`);
    await page.click(".lb-close");
    t.ok("answered, it leaves the list and the count follows", (await tiles(page, 5)) && (await counted(page, "All 6,Who 5,When 4,Where 5,Caption 11")), `${(await tabs(page)).join()} / place ${(await page.api("/api/photos/7")).place} / ${await page.hash()} ${await page.count(".tile")}`);
  });

  await t.step(page, "details kept hidden", async () => {
    await page.go("#/?needs=date&photo=8");
    await page.until(`document.querySelector(".lb.info-open")`);
    await page.click(".lb-info .lb-edit"); // "Hide details"
    await page.click(".lb-stepper .lb-step-btn:last-child:not(:disabled), .lb-stepper .lb-step-btn:first-child:not(:disabled)");
    await page.until(`document.querySelector(".lb .lb-facts button.want")`);
    t.ok("they stay hidden on the next photo, with the prompt marked", !(await page.count(".lb.info-open")) && (await page.text(".lb .lb-facts button")) === "+ When?", `${await page.count(".lb.info-open")} ${await page.text(".lb .lb-facts")}`);
    await page.click("=Edit details"); // back as it was, for what follows
    await page.click(".lb-close");
  });

  await t.step(page, "the questions on their own", async () => {
    await page.go("#/?asked=open");
    t.ok("the choices are there, with none chosen", (await tiles(page, 1)) && (await page.count(".needs-tabs a")) === 5 && !(await page.count(".needs-tabs a[aria-current]")), await page.hash());
    await tab(page, "people");
    t.ok("a choice leaves the questions view", (await page.hash()) === "#/?needs=people" && (await current(page)) === "Who 5", await page.hash());
  });

  await t.step(page, "nothing left of one kind", async () => {
    for (const id of [6, 7, 8, 12]) await page.api(`/api/photos/${id}/edit`, { date_text: { value: "1960" } });
    await page.eval(`void localStorage.removeItem("needs-hints")`); // as for someone new
    await page.go("#/?needs=date");
    await page.comeBack();
    t.ok("it says so, and asks for nothing", (await becomes(page, `document.querySelector(".grid-wrap").textContent.includes("Every photo has a date.")`)) && !(await seen(page, ".needs-callout")) && (await current(page)) === "When 0", `${await current(page)} / ${await page.text(".grid-wrap")}`);
  });

  await t.step(page, "on a phone", async () => {
    const phone = await t.open({ phone: true });
    await phone.go("#/?needs=caption");
    await phone.until(`document.querySelector(".needs-tabs .needs-n").textContent`);
    const fit = await phone.eval(`const n = document.querySelector(".needs-tabs"), r = [...n.querySelectorAll("a")].map((a) => a.getBoundingClientRect()); return { over: n.scrollWidth > n.clientWidth, right: Math.round(Math.max(...r.map((x) => x.right))), screen: innerWidth, rows: new Set(r.map((x) => Math.round(x.top))).size, low: Math.round(Math.min(...r.map((x) => x.height))) }`);
    t.ok("all five fit across, big enough to tap", !fit.over && fit.right <= fit.screen && fit.rows === 1 && fit.low >= 40, JSON.stringify(fit));
    await t.shot(phone, "phone-caption");
    const first = () => phone.eval(`const b = document.querySelector(".lb .lb-facts button"); return b ? b.textContent + (b.classList.contains("want") ? " (marked)" : "") : ""`);
    await phone.click('.tile[data-id="6"]');
    await phone.until(`document.querySelector(".lb .lb-facts button")`);
    t.ok("the photo stays in view, with the caption asked for first", (await first()) === "+ Caption? (marked)" && !(await phone.count(".lb.info-open")), await first());
    await t.shot(phone, "phone-viewer");
    await phone.click(".lb-facts button.want");
    t.ok("one tap opens the editor on it", await becomes(phone, `document.querySelector(".lb.info-open") && document.activeElement?.dataset.key === "caption"`), await phone.eval(`return document.activeElement?.tagName`));
  });
}
