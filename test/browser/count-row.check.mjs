// The row above the photos (count, Filters, order, Shuffle, Select): one line, and the order's name is never cut short, on
// narrow phones as on a computer, with any order and a big library.
const SORTS = ["random", "date", "date_desc", "upload", "added", "place", "place_desc", "people"];
const PHONES = [320, 360, 390];

export default async function (t) {
  // What is wrong with the row as it stands: an empty list when nothing is. `count` stands in for a big library's number.
  const faults = (page, count) => page.eval(`
    const row = document.querySelector(".tools"), sel = row.querySelector(".tool-select"), out = [];
    const num = row.querySelector(".count").firstElementChild || row.querySelector(".count");
    num.textContent = num === row.querySelector(".count") ? ${JSON.stringify(`${count} photos`)} : ${JSON.stringify(count)};
    const items = [...row.children].filter((e) => e.getClientRects().length && e.getBoundingClientRect().width), rect = (e) => e.getBoundingClientRect();
    items.forEach((e, i) => { if (i && rect(e).left < rect(items[i - 1]).right - 0.5) out.push("overlap at " + (e.textContent || e.title).slice(0, 20)); });
    if (items.some((e) => Math.abs((rect(e).top + rect(e).bottom) - (rect(items[0]).top + rect(items[0]).bottom)) > 8)) out.push("not one line");
    if (rect(items.at(-1)).right > rect(row).right + 0.5) out.push("sticks out by " + Math.round(rect(items.at(-1)).right - rect(row).right));
    const short = row.querySelector(".sort-short");
    if (short && short.getClientRects().length) {
      const cs = getComputedStyle(short), text = document.createRange();
      text.selectNodeContents(short); // in fractions of a pixel: scrollWidth and clientWidth round apart
      const need = text.getBoundingClientRect().width, have = rect(short).width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if (need > have + 0.5 || rect(short).right > rect(sel.closest("label")).right + 0.5) out.push("order cut short: " + short.textContent + " (" + Math.round(need - have) + " px)");
    } else {
      const cs = getComputedStyle(sel), ctx = document.createElement("canvas").getContext("2d");
      ctx.font = cs.fontWeight + " " + cs.fontSize + " " + cs.fontFamily;
      const need = ctx.measureText(sel.selectedOptions[0].text).width, have = sel.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if (need > have + 0.5) out.push("order cut short: " + sel.selectedOptions[0].text + " (" + Math.round(need - have) + " px)");
    }
    const count = row.querySelector(".count"), word = rect(num === count ? count : num);
    if (word.right > rect(count).right + 0.5 || (num === count && count.scrollWidth > count.clientWidth)) out.push("count cut short");
    return out;`);
  const walk = async (page, name, count, views) => {
    const bad = [];
    for (const view of views) for (const sort of SORTS) {
      await page.go(`#/?${view}${view ? "&" : ""}sort=${sort}`);
      await page.until(`document.querySelector(".tools .tool-select")?.value === "${sort}" && document.querySelector(".tile")`);
      await page.eval(`return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`); // the order's width is set a frame later
      const found = await faults(page, count);
      if (found.length) bad.push(`${view || "all"} ${sort}: ${found.join(", ")}`);
    }
    t.ok(name, !bad.length, `${bad.length} of ${views.length * SORTS.length}: ${bad.slice(0, 4).join(" | ")}`);
  };

  for (const width of PHONES) {
    const phone = await t.open({ phone: true, width, height: 740 });
    await t.step(phone, `${width} px`, async () => {
      await walk(phone, `${width} px: every order fits on one line, with 123,456 photos`, "123,456", ["", "needs=1"]);
      await phone.go("#/?needs=1&sort=random"); // the row at its fullest, with "shuffle again"
      await faults(phone, "12,345");
      await t.shot(phone, `${width}`);
    });
  }
  const page = await t.open();
  await t.step(page, "computer", async () => {
    await walk(page, "computer: every order is written out in full", "123,456", [""]);
    t.ok("with its full name", (await page.eval(`const s = document.querySelector(".tools .sort-short"); return !s || !s.getClientRects().length`)), await page.text(".tools"));
  });
  const small = await t.open({ phone: true, width: 360, height: 740 });
  await t.step(small, "the order still changes", async () => {
    await small.go("#/?sort=date");
    await small.until(`document.querySelector(".tile")`);
    const at = await small.eval(`const r = document.querySelector(".tools .sort-tool").getBoundingClientRect(); const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { tag: e.tagName, high: r.height, wide: r.width }`);
    t.ok("a tap on its name opens the menu, which has the full names", at.tag === "SELECT" && at.high >= 40 && (await small.eval(`return document.querySelector(".tool-select option:checked").text`)) === "Date: Oldest to Newest", JSON.stringify(at));
    await small.eval(`const s = document.querySelector(".tool-select"); s.value = "people"; s.dispatchEvent(new Event("change", { bubbles: true })); return 1;`);
    t.ok("and the name follows", await small.until(`document.querySelector(".tools .sort-short")?.textContent === "Most people"`).then(() => true, () => false), await small.text(".tools"));
    t.ok("Filters is a button still, by name", (await small.spoken()).some((n) => n.role === "button" && n.name === "Filters"), "");
  });
}
