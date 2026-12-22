// Select: the ticks on the photos, the number in the bar and what its buttons act on (Delete is one of them) always agree.
export default async function (t) {
  const page = await t.open();
  const state = () => page.eval(`({ bar: document.querySelector(".selbar strong")?.textContent, ticked: [...document.querySelectorAll(".tile.selected")].map((x) => Number(x.dataset.id)).sort((a, b) => a - b),
    said: document.querySelectorAll('.tile[aria-pressed="true"]').length, all: document.querySelector(".sel-all")?.textContent, off: document.querySelector(".sel-acts button.danger")?.disabled })`);
  const is = async (what, n) => {
    const s = await state();
    t.ok(what, s.bar === `${n} selected` && s.ticked.length === n && s.said === n && s.off === !n, JSON.stringify(s));
    return s;
  };
  const tile = (id) => `.tile[data-id="${id}"]`;
  await t.step(page, "Select all and Clear all", async () => {
    await page.click("=Select");
    await is("nothing is selected at first", 0);
    await page.click(".sel-all");
    const all = await is("Select all ticks every photo", 12);
    t.ok("and becomes Clear all", all.all === "Clear all", all.all);
    await page.click(".sel-all");
    const none = await is("Clear all takes every tick off", 0);
    t.ok("and becomes Select all again", none.all === "Select all", none.all);
    await page.click(tile(3));
    const one = await is("then a tap selects one photo", 1);
    t.ok("the one that was tapped", one.ticked[0] === 3, one.ticked);
    await page.click(tile(4));
    await is("and another", 2);
    await page.click(tile(3));
    await is("a second tap takes it off", 1);
  });
  await t.step(page, "a selected photo goes away", async () => {
    await page.api("/api/edit", { ids: [4], changes: { deleted: { value: true } } }); // somewhere else
    await page.click(tile(5));
    await page.eval(`void window.dispatchEvent(new Event("changed-here"))`);
    await page.until(`!document.querySelector('${tile(4)}')`);
    const left = await is("it leaves the selection too", 1);
    t.ok("and the other stays", left.ticked[0] === 5, left.ticked);
  });
}
