// What the two checks of editing many photos at once share (bulk-edit.check.mjs, bulk-dates.check.mjs).
export const D = "dialog[open]";
export const ASK = "Replace what’s already there?";
export const USE = "=Use new", KEEP = "=Keep existing", SAME = `${D} label.opt-check`, TAIL = " Photos still to answer stay selected.";

/** A browser, and the steps for three photos of `ids`: two that say something and one that is blank. */
export async function helpers(t, ids) {
  const page = await t.open();
  const [a, b, c] = ids;
  const field = async (name) => Promise.all(ids.map(async (id) => (await page.api(`/api/photos/${id}`))[name] ?? "-")).then((v) => v.join("|"));
  /** The first two photos say something, the third is blank. */
  const reset = async () => {
    for (const [id, date_text, place] of [[a, "1970", "Rome"], [b, "1971", null], [c, null, null]])
      await page.api("/api/edit", { ids: [id], changes: { date_text: { value: date_text }, place: { value: place }, caption: { value: null }, people: { value: [] } } });
    await page.go("#/albums");
    await page.go("#/");
    await page.click("=Select");
    for (const id of ids) await page.click(`.tile[data-id="${id}"]`);
    await page.click(".sel-acts button");
  };
  const fill = async (date, place) => {
    if (date) { await page.click(`${D} input[placeholder^="Leave empty to keep each"]`); await page.type(date); }
    if (place) { await page.click(`${D} input[placeholder="Leave empty to keep"]`); await page.type(place); await page.key("Tab"); }
  };
  const apply = () => page.click("=Apply", { within: D });
  const closed = () => page.until(`!document.querySelector("dialog[open]")`);
  const done = async () => { await closed(); await page.until(`/^(Updated|Set the When|Nothing)/.test(document.querySelector("#toast")?.textContent)`); await page.idle(); };
  const step = (what, fn) => t.step(page, what, async () => {
    await page.eval(`void (document.querySelector("#toast") && (document.querySelector("#toast").textContent = ""))`);
    await reset();
    await fn();
  });
  /** Give these answers one by one, press Stop, and check what it says. */
  const stopAfter = async (what, clicks, expected) => {
    for (const c of clicks) await page.click(c, c === USE ? { within: D } : {});
    await page.click("=Stop", { within: D });
    await closed();
    await page.until(`/^Stopped/.test(document.querySelector("#toast")?.textContent)`);
    await page.idle();
    const said = await page.eval(`document.querySelector("#toast").textContent`);
    t.ok(what, said === expected, said);
    t.ok(`${what}: nothing sticks out`, !(await page.sticksOut()).length, (await page.sticksOut()).join());
  };
  return { page, field, fill, apply, closed, done, step, stopAfter };
}
