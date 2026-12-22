// The family editor: someone new is made by Save, not before, and Undo takes them back. On a computer and a phone.
const D = "dialog[open]", box = (label) => `${D} input[aria-label="${label}"]`;

export default async function (t) {
  // One after the other: both make and undo the same people.
  for (const phone of [false, true]) await editor(t, await t.open({ phone }), phone ? "phone" : "computer");
  await treeImport(t, await t.open());
}

async function editor(t, page, on) {
  const people = async () => (await page.api("/api/people")).map((p) => p.name);
  const kinds = async () => (await page.api("/api/family")).links.map((l) => l[1]);
  const text = () => page.text(`${D} .family-edit`);
  const open = async () => { await page.go("#/people"); await page.click(".person-links button.link"); await page.click("=Edit family…"); };
  const step = (what, fn) => t.step(page, `${on}: ${what}`, fn), ok = (what, passed, note) => t.ok(`${on}: ${what}`, passed, note);
  await step("cancel", async () => {
    await open();
    await page.click(box("Add a child"));
    await page.type("Zoe Test");
    ok("offers a new person in the usual words", (await page.suggestions()).join() === "Add “Zoe Test” as a new person", (await page.suggestions()).join());
    ok("nothing sticks out", !(await page.sticksOut()).length, (await page.sticksOut()).join());
    await page.key("Enter");
    ok("shown in the editor but not made yet", (await text()).includes("Zoe Test") && !(await people()).includes("Zoe Test"));
    await page.click("=Cancel");
    await page.click("=Discard");
    ok("Cancel leaves nobody behind", !(await people()).includes("Zoe Test"));
  });
  await step("half-typed", async () => {
    await open();
    await page.click(box("Add a friend"));
    await page.type("Clar");
    await page.click(`${D} h2`);
    await page.click("=Save");
    ok("Save waits for a half-typed name", /“Clar” isn't added yet/.test(await page.text(`${D} .field-error`)), await page.text(`${D} .field-error`));
  });
  await step("save and undo", async () => {
    const before = await kinds();
    await open();
    await page.click(box("Add a child"));
    await page.type("Zoe Test");
    await page.key("Enter");
    await page.click(`${D} .fe-row a[title*="Zoe Test"]`);
    ok("a new person's own family opens before Save", (await page.dialog()) === "Zoe Test's family", await page.dialog());
    await page.click(box("Add a partner or spouse"));
    await page.type("Yan New");
    await page.key("Enter");
    await page.click("=Save");
    await page.until(`!document.querySelector("dialog[open]")`);
    const all = await people(), added = (await kinds()).length - before.length;
    ok("both are made once, with their links", all.filter((n) => n === "Zoe Test").length === 1 && all.includes("Yan New") && added === 3, `${added} links, not two parents and a partner`);
    await page.go("#/admin/edits");
    await page.click("=Undo this save");
    await page.until(`return !(await (await fetch("/api/people")).json()).some((p) => ["Zoe Test", "Yan New"].includes(p.name))`);
    ok("Undo this save takes them back", (await kinds()).length === before.length);
  });
}

async function treeImport(t, page) {
  await t.step(page, "import", async () => {
    await page.go("#/admin/family");
    await page.choose(".admin-body input[type=file]", [`${t.fixtures}/family.ged`]);
    await page.until(`document.querySelector(".import-table select")`);
    await page.eval(`const s = document.querySelector(".import-table select"); s.value = "other"; s.dispatchEvent(new Event("change", { bubbles: true }));`);
    await page.until(`document.querySelector("dialog[open]")`);
    t.ok("the tree import asks who someone is", (await page.dialog()) === "Same as who?", await page.dialog());
    const started = await page.eval(`document.querySelector("dialog[open] input").value`);
    t.ok("starting from the first name in the file, with the people it could be listed", !!started && (await page.suggestions()).length > 0, started);
    await page.type("bobby"); // typing another name replaces it
    t.ok("typing looks for someone else", (await page.suggestions()).join() === "Bobby Sample", (await page.suggestions()).join());
    await page.key("Enter");
    await page.click("=Choose");
    t.ok("and links them", await page.until(`[...document.querySelectorAll(".import-table select")].some((s) => s.selectedOptions[0].textContent.startsWith("Same as Bobby Sample"))`));
  });
}
