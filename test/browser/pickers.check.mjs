// Choosing people and tags: the same box everywhere, and a half-typed name is neither added nor lost.
const D = "dialog[open]", WHO = ".info [data-field=people]";

export default async function (t) {
  await Promise.all([choosing(t), halfTyped(t)]);
}

const chips = (page, root = D) => page.texts(`${root} .chip`);
const inBox = (page, root) => page.eval(`document.activeElement.matches(${JSON.stringify(`${root} .chips input`)})`);
const groupSize = async (page) => (await page.api("/api/collections")).groups[0].members.length;

async function choosing(t) {
  const page = await t.open();
  await t.step(page, "group", async () => {
    await page.go("#/people");
    await page.click(".gchip button.link");
    const before = (await chips(page)).join();
    await page.click("=Who's in it");
    t.ok("tapping the label keeps everyone and goes to the box", (await chips(page)).join() === before && (await inBox(page, D)));
    await page.type("den");
    t.ok("offers who isn't in it yet, and no new person", (await page.suggestions()).join() === "Dennis Test", (await page.suggestions()).join());
    await page.key("Enter");
    t.ok("Enter adds, and the cursor stays", (await chips(page)).at(-1) === "Dennis Test" && (await inBox(page, D)));
    await page.key("Backspace");
    t.ok("Backspace takes the last one off", (await chips(page)).join() === before);
    await page.click(`${D} .chip button`);
    await page.click("=Save");
    await page.until(`!document.querySelector("dialog[open]")`);
    t.ok("the ✕ takes one off, and it is saved", (await groupSize(page)) === 2, await groupSize(page));
  });
  await t.step(page, "filters", async () => {
    const match = () => page.eval(`[...document.querySelectorAll("dialog[open] .lbl")].some((l) => l.textContent === "Match" && l.offsetParent)`);
    await page.go("#/");
    await page.click("=Filters");
    await page.click("=People", { within: D });
    await page.type("bob ex");
    await page.key("Enter");
    const one = await match();
    await page.type("ann ex");
    await page.key("Enter");
    t.ok("Match shows only with two people", !one && (await match()));
    await page.click("=Show photos");
    t.ok("both people are in the address", /person=3&person=1/.test(await page.hash()), await page.hash());
  });
  await t.step(page, "several photos", async () => {
    await page.go("#/");
    await page.click("=Select");
    await page.click(".tile");
    await page.click(".selbar button:not(.icon-btn):not(.sel-all)");
    await page.click("=Add people");
    await page.type("Nora New");
    t.ok("offers a new person last", (await page.suggestions()).at(-1) === "Add “Nora New” as a new person", (await page.suggestions()).join());
    await page.key("Enter");
    await page.click("=Add tags");
    await page.type("picnic");
    await page.key("Enter");
    await page.click("=Apply");
    await page.until(`return (await (await fetch("/api/people")).json()).some((x) => x.name === "Nora New" && x.n === 1)`);
    t.ok("Apply saves the new person", true);
  });
  await t.step(page, "story", async () => {
    await page.go("#/story/1/edit");
    await page.click("=People in this story");
    t.ok("a story's label goes to its box", await inBox(page, ".story-editor"));
    await page.type("bob ex");
    await page.key("Enter");
    t.ok("and it adds people the same way", (await chips(page, ".story-editor")).includes("Bob Example"));
  });
}

async function halfTyped(t) {
  const page = await t.open();
  const typed = (root = WHO) => page.eval(`document.querySelector(${JSON.stringify(`${root} .chips input`)}).value`);
  const note = (root = WHO) => page.eval(`const n = document.querySelector(${JSON.stringify(`${root} .chip-note`)}); return n && !n.hidden ? n.textContent : null`);
  const elsewhere = () => page.click(".info input[data-key=place]");
  await t.step(page, "tags", async () => {
    const TAGS = ".info .field:has(> .chip-input):not([data-field])";
    await page.go("#/?photo=8");
    await page.click(`${TAGS} .chips input`);
    await page.type("bea");
    await elsewhere();
    t.ok("a tag is taken as typed, not as the first suggestion", (await chips(page, TAGS)).join() === "bea", (await chips(page, TAGS)).join());
  });
  await t.step(page, "photo", async () => {
    await page.go("#/?photo=7");
    await page.click(`${WHO} input`);
    await page.type("Zed");
    await elsewhere();
    t.ok("leaving a half-typed name adds nobody, and says so", !(await chips(page, WHO)).length && (await typed()) === "Zed" && !!(await note()), await note());
    t.ok("and makes nobody", !(await page.api("/api/people")).some((p) => p.name === "Zed"));
    await page.type("Somewhere");
    await page.click(".save-pill .sp-now");
    await page.until(`document.querySelector(".save-pill .sp-text").textContent === "Saved"`);
    t.ok("it survives a save", (await typed()) === "Zed");
    await page.click(`${WHO} input`);
    await page.key("Enter");
    t.ok("Enter adds it", (await chips(page, WHO)).join() === "Zed" && (await typed()) === "");
    await page.click(`${WHO} input`);
    await page.type("bob example");
    await elsewhere();
    t.ok("a whole name is taken on leaving", (await chips(page, WHO)).includes("Bob Example") && !(await note()));
    await page.click(`${WHO} input`);
    await page.type("Half");
    await page.click(".lb-edit");
    await page.until(`/“Half” isn't added yet/.test(document.querySelector("#toast")?.textContent)`);
    t.ok("closing the details says what isn't added", true);
  });
  await t.step(page, "group", async () => {
    await page.go("#/people");
    await page.click(".gchip button.link");
    await page.click(`${D} .chips input`);
    await page.type("denn");
    await page.click("=Save");
    t.ok("Save waits for a half-typed name", /“denn” isn't added yet/.test(await page.text(`${D} .field-error`)), await page.text(`${D} .field-error`));
    await page.click(`${D} .chips input`);
    await page.key("Enter");
    t.ok("choosing clears the message", !(await page.count(`${D} .field-error`)));
    await page.click("=Save");
    await page.until(`!document.querySelector("dialog[open]")`);
    t.ok("then it saves", (await groupSize(page)) >= 3);
    await page.click(".gchip button.link");
    await page.click(`${D} .chips input`);
    await page.type("denn"); // in the group already, so no list opens over the buttons
    await page.click("=Cancel");
    t.ok("Cancel doesn't wait", !(await page.dialog()), await page.dialog());
  });
}
