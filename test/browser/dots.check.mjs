// The dots on the navigation: a question, an answer and a new photo each show up when someone comes back to the page (no reload), and go once seen.
import { join } from "node:path";
export default async function (t) {
  const [asker, other, phone] = await Promise.all([t.open(), t.open({ as: "family" }), t.open({ as: "family", phone: true })]);
  const dot = (page, nav) => page.eval(`document.querySelector("nav.${page.width < 600 ? "bottom" : "side"} [data-nav=${nav}]")?.classList.contains("has-dot")`);
  const said = (page) => page.eval(`document.querySelector("nav.side [data-nav=needs]").getAttribute("aria-label")`);
  const { code } = await other.api("/api/sync/pair/start", {});
  t.ok("the phone joins the computer", !(await phone.api("/api/sync/pair/join", { code })).error); // the same person's from here on
  await phone.send("Page.reload");
  await phone.until(`document.querySelector("nav.bottom")`, 10000);

  await t.step(other, "a question", async () => {
    t.ok("no dot before anyone asks", !(await dot(other, "needs")) && (await said(other)) === "Needs info", await said(other));
    await asker.go("#/?photo=9");
    await asker.eval(`document.querySelector(".ask-btn").click()`);
    await asker.click("dialog[open] button.primary");
    await asker.until(`document.querySelector(".lb .sp-text")?.textContent === "Asked for help"`);
    await other.comeBack();
    t.ok("coming back shows a dot on Needs info", await dot(other, "needs"));
    t.ok("and says why", (await said(other)) === "Needs info, 1 new question", await said(other));
    t.ok("with the chip", (await other.texts(".chips-bar a")).includes("1 question"), (await other.texts(".chips-bar a")).join());
    await phone.comeBack();
    t.ok("on their phone too", await dot(phone, "needs"));
    await asker.comeBack();
    t.ok("but not for the one who asked", !(await dot(asker, "needs")));
    await other.click('nav.side [data-nav="needs"]');
    await other.until(`document.querySelector(".tile")`);
    const first = await other.eval(`[document.querySelector(".sec-head h2").textContent, document.querySelector(".tile").dataset.id].join()`);
    t.ok("a tap opens it with the question at the top", first === "Questions,9", first);
    t.ok("and the dot is gone", !(await dot(other, "needs")));
    await phone.comeBack();
    t.ok("on the phone as well", !(await dot(phone, "needs")));
    await other.send("Page.reload");
    await other.until(`document.querySelector("nav.side")`, 10000);
    await other.idle();
    t.ok("and stays gone", !(await dot(other, "needs")));
  });
  await t.step(asker, "an answer", async () => {
    const { questions } = await other.api("/api/photos/9");
    const change = { date: { date_text: { value: "1990" } }, people: { people: { add: [1] } }, place: { place: { value: "Here" } }, caption: { caption: { value: "New" } }, tags: { tags: { add: ["new"] } } };
    await other.api("/api/photos/9/edit", change[questions[0].field]);
    await asker.go("#/");
    await asker.comeBack();
    t.ok("the asker gets a dot for the answer", (await dot(asker, "needs")) && (await said(asker)) === "Needs info, 1 answer to your questions", await said(asker));
  });
  await t.step(other, "a new photo", async () => {
    await other.go("#/people");
    await asker.go("#/upload");
    await asker.choose("#view input[type=file]", [join(t.fixtures, "base.jpg")]);
    await asker.until(`/1 uploaded/.test(document.querySelector(".up-summary")?.textContent)`, 40000);
    await other.comeBack();
    t.ok("coming back shows a dot on Photos, from another page too", await dot(other, "photos"));
  });
  await t.step(other, "not too often", async () => {
    const asked = await other.eval(`window.__fetch ||= window.fetch; let n = 0; window.fetch = (u, o) => { if (String(u).includes("/api/rev")) n++; return window.__fetch(u, o); };
      for (let i = 0; i < 5; i++) window.dispatchEvent(new Event("focus")); await new Promise((r) => setTimeout(r, 400)); window.fetch = window.__fetch; return n;`);
    t.ok("switching back and forth doesn't ask each time", asked === 0, asked);
  });
}
