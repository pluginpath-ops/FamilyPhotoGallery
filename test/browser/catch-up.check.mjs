// A filtered list after photos change: only those photos are asked about, the page stays where it was, and nothing goes missing.
export default async function check({ open, ok, step }) {
  const [editor, page, whole] = await Promise.all([open(), open({ as: "family", phone: true }), open()]);
  const lists = (p) => p.eval(`performance.getEntriesByType("resource").map((e) => e.name).filter((n) => n.includes("/api/photos?")).map((n) => n.split("?")[1])`);
  const forget = (p) => p.eval("void performance.clearResourceTimings()");
  const count = async (p) => parseInt((await p.text(".tools .count")).replace(/\D/g, ""), 10);
  const wait = (p, ms) => p.eval(`new Promise((r) => setTimeout(r, ${ms}))`);
  const all = (await editor.api("/api/photos?sort=added")).photos.map((r) => r[0]), tagged = all.slice(0, 8);
  for (const id of tagged) await editor.api(`/api/photos/${id}/edit`, { tags: { add: ["catch"] } });

  await step(page, "someone else changes photos in a list", async () => {
    await page.go("#/?tag=catch&sort=upload");
    await page.until(`document.querySelectorAll(".tile").length > 0`);
    await wait(page, 1800); // the look after opening
    ok("the list is asked for without its order", (await lists(page)).some((q) => q === "tag=catch"), (await lists(page)).join(" "));
    await page.eval("void window.scrollTo(0, 150)");
    const n = await count(page), seen = await page.eval(`(() => { const t = [...document.querySelectorAll(".tile")].find((t) => t.getBoundingClientRect().top >= 120); return t.dataset.id; })()`);
    const top = () => page.eval(`Math.round(document.querySelector('.tile[data-id="${seen}"]')?.closest(".row").getBoundingClientRect().top ?? -9999)`), at = await top();
    await editor.api(`/api/photos/${tagged[0]}/edit`, { tags: { remove: ["catch"] } });
    await editor.api(`/api/photos/${all[8]}/edit`, { tags: { add: ["catch"] } });
    await editor.api(`/api/photos/${all[9]}/edit`, { tags: { add: ["catch"] } });
    await forget(page);
    await page.comeBack();
    await page.until(`document.querySelector(".tools .count").textContent.replace(/\\D/g, "") === "${n + 1}"`);
    const asked = await lists(page);
    ok("only the changed photos are asked about", asked.length === 1 && /ids=/.test(asked[0]), asked.join(" "));
    ok("two came and one went", (await count(page)) === n + 1);
    ok("the photos being looked at stay where they are, with two more above", Math.abs((await top()) - at) < 5, `${at} then ${await top()}`);
  });
  await step(page, "two changes at once", async () => {
    await page.eval(`window.__f = window.fetch; window.fetch = (u, o) => (String(u).includes("ids=") ? new Promise((r) => setTimeout(r, 1500)) : Promise.resolve()).then(() => window.__f(u, o));`);
    const n = await count(page);
    await editor.api(`/api/photos/${tagged[1]}/edit`, { tags: { remove: ["catch"] } });
    await page.comeBack();
    await wait(page, 500);
    await editor.api(`/api/photos/${tagged[2]}/edit`, { tags: { remove: ["catch"] } });
    await page.comeBack(); // while the first answer is on its way
    await wait(page, 4000);
    ok("both photos leave", (await count(page)) === n - 2, `${n} then ${await count(page)}`);
    await page.eval("void (window.fetch = window.__f)");
  });
  await step(page, "another order", async () => {
    await page.go("#/?tag=catch&sort=added"); // (as of the changes above)
    await page.until(`document.querySelector(".tile")`);
    await forget(page);
    await page.go("#/?tag=catch&sort=date");
    await page.until(`document.querySelector(".tile")`);
    const e = await page.eval(`performance.getEntriesByType("resource").filter((e) => e.name.includes("/api/photos?")).map((e) => [e.name.split("?")[1], e.encodedBodySize, e.transferSize])`);
    ok("the photos aren't sent again", e.length === 1 && e[0][0] === "tag=catch" && e[0][2] < 400, JSON.stringify(e));
  });
  await step(whole, "a photo changed while another page was open", async () => {
    await whole.go("#/");
    await whole.until(`document.querySelector(".tile")`);
    await wait(whole, 1800);
    const n = await count(whole);
    await whole.go("#/manage");
    await editor.api(`/api/photos/${all[10]}/edit`, { deleted: { value: true } });
    await whole.api(`/api/photos/${all[11]}/edit`, { caption: { value: "Changed here" } });
    await whole.eval(`void window.dispatchEvent(new CustomEvent("changed-here"))`); // the look after a change of its own
    await wait(whole, 2500);
    await whole.go("#/");
    await whole.until(`document.querySelector(".tile")`);
    ok("coming back soon after, the gallery knows", (await count(whole)) === n - 1, `${n} then ${await count(whole)}`);
  });
}
