// The family view, and adding a link in the family editor.
export default async function (t) {
  const page = await t.open();
  const links = async () => (await page.api("/api/family")).links.length;
  await t.step(page, "view", async () => {
    await page.go("#/people/family?focus=1");
    await page.until(`document.querySelector(".family-svg")`);
    const says = await page.text("#view");
    t.ok("shows the partner and the children", ["Bob Example", "Gus Example", "Hana Example"].every((n) => says.includes(n)));
  });
  await t.step(page, "add a friend", async () => {
    const before = await links();
    await page.go("#/people/family?focus=1");
    await page.click("=Edit family…");
    await page.click(`dialog[open] input[aria-label="Add a friend"]`);
    await page.type("denn");
    await page.key("Enter");
    t.ok("someone is found by part of the name", (await page.text("dialog[open] .family-edit")).includes("Dennis Test"));
    await page.click("=Save");
    await page.until(`!document.querySelector("dialog[open]")`);
    t.ok("Save adds the link", (await links()) === before + 1, `${before} before, ${await links()} after`);
    await page.go("#/admin/edits");
    await page.click("=Undo this save");
    await page.until(`return (await (await fetch("/api/family")).json()).links.length === ${before}`);
    t.ok("and the edit log can undo it", true);
  });
}
