// "No one to name": the answer to "who" for a photo with nobody to name. Under a photo where no face was found, the button
// under Who (which marks the faces "Not a face"), and the way back to those photos from People.
export const sql = `UPDATE photos SET faces_scanned = datetime('now'), faces_scan_o = 1 WHERE id IN (6, 7);`;

export default async function (t) {
  const phone = await t.open({ phone: true });
  await t.step(phone, "under a photo with no faces", async () => {
    const ask = () => phone.text(".lb-suggest"), facts = () => phone.text(".lb-facts");
    await phone.go("#/?photo=6");
    await phone.until(`document.querySelector(".lb-suggest")`);
    t.ok("it asks there", (await ask()).includes("No faces found"), await ask());
    await t.shot(phone, "asking");
    await phone.click(".lb-suggest button");
    t.ok("one tap answers", (await facts()).includes("No one to name"), await facts());
    await phone.click("=Undo", { within: ".lb-suggest" });
    t.ok("and can be taken back", (await ask()).includes("No faces found") && !(await facts()).includes("No one"), await ask());
    await phone.click(".lb-suggest button");
    await phone.go("#/?photo=7"); // leaving the photo saves at once
    await phone.until(`(await fetch("/api/photos/6").then((r) => r.json())).people[0]?.id === -1`);
    await phone.go("#/?photo=6");
    await phone.until(`document.querySelector(".lb-facts")?.textContent.includes("No one to name")`);
    t.ok("saved, and not asked again", !(await phone.eval(`!!document.querySelector(".lb-suggest")`)));
  });

  const page = await t.open();
  const chips = () => page.eval(`[...document.querySelectorAll('.lb [data-field="people"] .chip')].map((c) => c.firstChild.textContent).join()`);
  const photo = (id) => page.api(`/api/photos/${id}`);
  const says = (words) => page.until(`document.querySelector(".lb .save-pill:not([hidden]) .sp-text")?.textContent === ${JSON.stringify(words)}`).then(() => true, () => false);
  await t.step(page, "the button under Who", async () => {
    await page.api("/api/photos/1/edit", { people: { value: [] } });
    await page.go("#/?photo=1");
    await page.until(`document.querySelector(".lb .no-one")`);
    const under = await page.text(".lb .no-one");
    t.ok("says what it will mark", under.includes("Also marks the 2 faces below “Not a face”."), under);
    await t.shot(page, "button");
    await page.click(".lb .no-one button");
    t.ok("the pill says what happened", await says("Not a face · no one left to name"), await page.text(".lb .sp-text"));
    await page.until(`document.querySelector('.lb [data-field="people"] .chip')`);
    t.ok("Who says so, and the faces are gone", (await chips()) === "No one to name" && !(await photo(1)).faces.length, await chips());
    t.ok("with no pin to place", !(await page.eval(`!!document.querySelector(".lb .chip-pin")`)));
    await page.click(".save-pill .sp-undo");
    await page.until(`document.querySelector(".lb .no-one")`);
    t.ok("Undo brings the faces and the button back", (await photo(1)).faces.length === 2 && !(await chips()), await chips());
    await page.click(".lb .no-one button");
    await says("Not a face · no one left to name");
    await page.go("#/?photo=8");
    await page.until(`(await fetch("/api/photos/1").then((r) => r.json())).people[0]?.id === -1`);
    t.ok("saved", true);
    await page.go("#/?photo=7"); // scanned, no faces
    await page.until(`document.querySelector(".lb .no-one")`);
    const bare = await page.text(".lb .no-one");
    t.ok("with no faces, just the button", bare === "No one to name", bare);
  });
  await t.step(page, "a name takes its place", async () => {
    await page.go("#/?photo=6");
    await page.until(`document.querySelector('.lb [data-field="people"] .chip')`);
    await page.click('.lb [data-field="people"] input');
    await page.type("Gus Exa");
    await page.key("Enter");
    t.ok("adding someone drops it at once", (await chips()) === "Gus Example", await chips());
  });
  await t.step(page, "on the People page", async () => {
    await page.go("#/people");
    await page.until(`document.querySelector(".no-one-tile")`);
    const tile = await page.text(".no-one-tile");
    t.ok("last, with how many, and no About or Edit", tile === "No one to name1 photo" && (await page.eval(`document.querySelector(".people-grid").lastElementChild.classList.contains("no-one-tile")`)), tile);
    await t.shot(page, "people");
    await page.click(".no-one-tile a");
    await page.until(`document.querySelectorAll(".tile").length === 1`);
    const bar = await page.eval(`document.querySelector("main").textContent`);
    t.ok("it shows those photos, with nobody to add to them", (await page.hash()) === "#/?person=-1" && bar.includes("No one to name") && !bar.includes("+ Add person"));
  });
}
