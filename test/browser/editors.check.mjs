// The story and biography editors: they save by themselves, Back shows what was typed, and nothing typed is lost.
const WORDS = "textarea.story-text";
const KINDS = [
  { name: "story", edit: "#/story/1/edit", page: "#/story/1", read: async (p) => (await p.api("/api/stories/1")).story, write: "/api/stories/1" },
  { name: "biography", edit: "#/people/1/about/edit", page: "#/people/1/about", read: async (p) => (await p.api("/api/people/1/about")).bio, write: "/api/people/1/bio" },
];

export default async function (t) {
  await Promise.all([...KINDS.map((k) => editor(t, k)), newStory(t)]);
}

const pill = (page) => page.eval(`document.querySelector(".story-editor .save-pill:not([hidden]) .sp-text")?.textContent || ""`);

async function editor(t, k) {
  const page = await t.open(), ok = (what, passed, note) => t.ok(`${k.name}: ${what}`, passed, note);
  const step = (what, fn) => t.step(page, `${k.name}: ${what}`, fn);
  const saved = async (words) => (await k.read(page)).body.includes(words);
  const shown = (words) => page.until(`document.querySelector("#view .story-page")?.textContent.includes(${JSON.stringify(words)})`).then(() => true, () => false);
  const write = async (words) => { await page.go(k.edit); await page.click(WORDS); await page.type(words); };
  await step("Back", async () => {
    await write("Alpha words. ");
    ok("typing starts the countdown", (await pill(page)) === "Saving automatically", await pill(page));
    await page.click("a.back");
    ok("Back shows the new text, saved", (await shown("Alpha words.")) && (await saved("Alpha words.")));
    await write("Beta words. ");
    await page.eval("history.back()");
    ok("so does the browser's Back", await shown("Beta words."));
    await write("Gamma words. ");
    await page.click(`nav.side [data-nav="people"]`);
    ok("leaving by the top bar saves", await saved("Gamma words."));
  });
  await step("Undo", async () => {
    await write("Delta words. ");
    await page.click("=Save now");
    await page.until(`document.querySelector(".story-editor .save-pill.saved")`);
    await page.click(".save-pill .sp-undo");
    await page.until(`!document.querySelector("${WORDS}").value.includes("Delta")`);
    ok("Undo takes it back", !(await saved("Delta words.")));
  });
  await step("two people at once", async () => {
    await write("Mine here. ");
    await page.api(k.write, { body: "Theirs.", ver: (await k.read(page)).ver });
    await page.click("=Save now");
    await page.until(`!document.querySelector(".story-conflict").hidden`);
    ok("someone else's save isn't written over", !(await saved("Mine here.")));
    await page.click("=Done");
    ok("Done waits until it is sorted out", (await page.hash()) === k.edit, await page.hash());
    await page.click("=Keep mine (replace theirs)");
    await page.until(`document.querySelector(".story-conflict").hidden`);
    ok("Keep mine replaces it", await saved("Mine here."));
    await page.click("=Done");
    ok("then Done goes to the page", (await page.hash()) === k.page && (await shown("Mine here.")), await page.hash());
  });
  await step("offline", async () => {
    await write("Epsilon words. ");
    await page.breakRequests("/api/", { method: "POST" });
    await page.click("a.back");
    ok("Back stays when it can't save, with the words", (await page.hash()) === k.edit && (await page.eval(`document.querySelector("${WORDS}").value.includes("Epsilon")`)));
    await page.mend();
    await page.click("=Done");
    await page.until(`location.hash === ${JSON.stringify(k.page)}`);
    ok("and saves once it can", await saved("Epsilon words."));
  });
}

async function newStory(t) {
  const page = await t.open();
  await t.step(page, "new story", async () => {
    const headline = `input[aria-label="Headline"]`, says = () => page.eval(`document.querySelector(".story-editor .field-error")?.textContent || ""`);
    const red = () => page.eval(`const probe = document.createElement("i"); probe.style.color = "var(--danger-line)"; document.body.append(probe); const want = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(document.querySelector('${headline}')).borderTopColor === want`);
    await page.go("#/story/new");
    t.ok("a new, empty story isn't scolded", (await says()) === "" && !(await red()));
    await page.click(WORDS);
    await page.type("No headline yet");
    t.ok("with words and no headline, the pill says it isn't saved", /headline/.test(await pill(page)), await pill(page));
    t.ok("and the headline box is red and says what to do", (await says()) === "Add a headline and it saves by itself." && (await red()), await says());
    t.ok("without taking the cursor away", await page.eval(`document.activeElement === document.querySelector("${WORDS}")`));
    await page.click("=Done");
    t.ok("Done doesn't drop it, and goes to the box", (await page.hash()) === "#/story/new" && (await page.eval(`document.activeElement === document.querySelector('${headline}')`)), await page.hash());
    t.ok("saying it once, and not in a toast", (await page.count(".story-editor .field-error")) === 1 && !(await page.eval(`document.querySelector("#toast")?.classList.contains("show")`)));
    await page.type("Brand new");
    t.ok("a headline takes the red away", (await says()) === "" && !(await red()), await says());
    await page.clear(headline);
    await new Promise((r) => setTimeout(r, 50));
    t.ok("and it comes back if the headline goes", (await says()) !== "");
    await page.type("Brand new");
    await page.click("=Save now");
    await page.until(`/^#\\/story\\/\\d+\\/edit$/.test(location.hash)`);
    const attach = async () => { await page.click("=Attach a file"); await page.until(`document.querySelector("dialog[open] .file-dialog")`); const says = await page.text("dialog[open] .file-dialog"); await page.click("=Cancel", { within: "dialog[open]" }); return says.includes("Everyone signed in can see files"); };
    t.ok("attaching a file to a draft says the file isn't private", await attach());
    await page.click("=Publish for the family");
    await page.until(`document.querySelector("#toast")?.textContent === "Published for the family"`);
    t.ok("it is saved at its own address and published", true);
    t.ok("and to a published story doesn't", !(await attach()));
  });
  await t.step(page, "nothing written", async () => {
    await page.go("#/stories");
    await page.go("#/story/new");
    await page.click("=Done");
    t.ok("Done on an empty new story just leaves", (await page.hash()) === "#/stories", await page.hash());
  });
  await t.step(page, "thrown away", async () => {
    await page.go("#/albums");
    await page.go("#/story/new");
    await page.click(`input[aria-label="Headline"]`);
    await page.type("Thrown away");
    await page.click("a.back");
    t.ok("Back asks before dropping a story with only a headline", (await page.dialog()) === "Discard this story?", await page.dialog());
    await page.click("=Discard");
    t.ok("Discard leaves and saves nothing", (await page.hash()) === "#/stories" && !(await page.api("/api/stories")).stories.some((s) => s.title === "Thrown away"));
  });
}
