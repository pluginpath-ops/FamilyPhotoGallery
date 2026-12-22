// "Not a face": on a photo, for a whole group, and bringing one back.
export default async function (t) {
  const page = await t.open();
  const buttons = () => page.texts("dialog[open] .dlg-actions button");
  await t.step(page, "one face", async () => {
    await page.go("#/?photo=1");
    await page.click(".face-chip");
    t.ok("one face can be marked", (await buttons()).includes("Not a face"), (await buttons()).join());
    await page.click("=Not a face");
    await page.until(`document.querySelector(".lb .save-pill:not([hidden]) .sp-text")?.textContent === "Marked “Not a face”"`);
    await page.click("=See dismissed detections");
    t.ok("there is a list of them", (await page.dialog()) === "Dismissed detections", await page.dialog());
    await page.click("dialog[open] .face-pick");
    await page.until(`/^Brought back 1 face/.test(document.querySelector("#toast")?.textContent)`);
    t.ok("tapping one brings it back", true);
  });
  await t.step(page, "everyone is in Who", async () => {
    const chips = () => page.eval(`[...document.querySelectorAll('.lb [data-field="people"] .chip')].map((c) => c.firstChild.textContent)`);
    const photo = () => page.api("/api/photos/2"), has = async (name) => ({ chip: (await chips()).includes(name), face: (await photo()).faces.some((f) => f.name === name) });
    const takeOff = async () => { await page.click(`.lb button[aria-label="Remove Clara Test"]`); await page.until(`document.querySelector(".lb .sp-text")?.textContent === "Took Clara Test off"`); };
    const undo = async () => { await page.click(".lb .sp-undo"); await page.until(`[...document.querySelectorAll(".lb .face-chip")].some((f) => f.textContent === "Clara Test")`); };
    const saved = async (on) => { await page.go("#/"); await page.until(`(await fetch("/api/photos/2").then((r) => r.json())).people.some((p) => p.name === "Clara Test") === ${on}`); await page.go("#/?photo=2"); await page.until(`document.querySelector(".lb .face-chip")`); }; // closing the photo saves at once
    await page.go("#/?photo=2");
    await page.click(".face-chip");
    await page.type("Clara Test");
    await page.key("Enter");
    await saved(true);
    t.ok("someone whose face is named has a chip too", (await has("Clara Test")).chip, (await chips()).join());
    await takeOff();
    let now = await has("Clara Test");
    t.ok("the ✕ on it takes the name off the face as well", !now.chip && !now.face, JSON.stringify(now));
    await undo();
    now = await has("Clara Test");
    t.ok("and Undo puts both back", now.chip && now.face, JSON.stringify(now));
    await takeOff();
    await saved(false);
    await page.api("/api/faces/name", { faces: [(await photo()).faces[0].id], person: (await page.api("/api/people")).find((p) => p.name === "Clara Test").id, defer: true }); // named, but not on the photo: how older photos can be
    await page.send("Page.reload");
    await page.until(`document.querySelector('.lb [data-field="people"] .chip')`, 10000);
    now = await has("Clara Test");
    t.ok("someone only their face says is there is listed", now.chip && !(await photo()).people.some((p) => p.name === "Clara Test"), JSON.stringify(now));
    t.ok("under the photo too", (await page.text(".lb-facts")).includes("Clara Test"), await page.text(".lb-facts"));
    await takeOff();
    t.ok("and can be taken off", !(await has("Clara Test")).chip);
  });
  await t.step(page, "a group of faces", async () => {
    await page.go("#/people");
    await page.click(".group-card");
    t.ok("several are “Not faces”", (await buttons()).includes("Not faces"), (await buttons()).join());
    await page.click("dialog[open] .face-pick");
    t.ok("and one of them “Not a face”", (await buttons()).includes("Not a face"), (await buttons()).join());
  });
}
