// Editing many photos at once, where some already say something else: it asks first, and each of the four answers does what it says.
import { D, ASK, helpers } from "./bulk.mjs";

export default async function (t) {
  const { page, field, fill, apply, closed, done, step } = await helpers(t, [1, 2, 3]);

  await step("Cancel all", async () => {
    await fill("1984", "Alaska");
    await page.click(`${D} .chips input[placeholder="Add people to all"]`);
    await page.type("Zed Newcomer");
    await page.key("Enter");
    await apply();
    t.ok("it asks first", (await page.dialog()) === ASK, await page.dialog());
    const said = await page.text(`${D} .bulk`);
    t.ok("says which fields and how many", said.includes("2 of these 3 photos") && said.includes("When: 2 photos") && said.includes("Where: 1 photo"), said);
    t.ok("nothing sticks out", !(await page.sticksOut()).length, (await page.sticksOut()).join());
    await page.key("Enter");
    t.ok("Enter answers nothing", (await page.dialog()) === ASK && (await field("date_text")) === "1970|1971|-", await field("date_text"));
    await page.click("=Cancel all");
    await closed();
    t.ok("Cancel all changes nothing", (await field("date_text")) === "1970|1971|-" && (await field("place")) === "Rome|-|-", `${await field("date_text")} ${await field("place")}`);
    const list = await page.api("/api/people"), names = (list.people || list).map((p) => p.name);
    t.ok("and the new person isn't made", !names.includes("Zed Newcomer"), names.join());
  });
  await step("Only fill blanks", async () => {
    await fill("1984", "Alaska");
    await page.click(`${D} .chips input[placeholder="Add tags to all"]`);
    await page.type("snow");
    await page.key("Enter");
    await apply();
    await page.click("=Only fill blanks");
    await done();
    t.ok("blanks are filled, the rest stays", (await field("date_text")) === "1970|1971|1984" && (await field("place")) === "Rome|Alaska|Alaska", `${await field("date_text")} ${await field("place")}`);
    const tags = (await page.api("/api/photos/1")).tags;
    t.ok("and the tag goes on them all", tags.includes("snow"), tags.join());
  });
  await step("Replace all", async () => {
    await fill("1984", "Alaska");
    await apply();
    await page.click("=Replace all");
    await done();
    t.ok("everything is replaced", (await field("date_text")) === "1984|1984|1984" && (await field("place")) === "Alaska|Alaska|Alaska", `${await field("date_text")} ${await field("place")}`);
  });
  await step("One by one", async () => {
    await fill("1984", "Alaska");
    await apply();
    await page.click("=Compare each conflict");
    t.ok("the first conflict", (await page.dialog()) === "When: 1 of 3", await page.dialog());
    t.ok("with its picture and both values", (await page.count(`${D} img.conflict-photo`)) === 1 && (await page.texts(`${D} dd`)).join() === "1970,1984", (await page.texts(`${D} dd`)).join());
    const words = [...(await page.texts(`${D} dt`)), ...(await page.texts(`${D} .dlg-actions button`))].join();
    t.ok("in these words", words === "Existing,New,Use new,Keep existing,Stop", words);
    t.ok("nothing sticks out", !(await page.sticksOut()).length, (await page.sticksOut()).join());
    await page.key("Enter");
    t.ok("Enter answers nothing", (await page.dialog()) === "When: 1 of 3", await page.dialog());
    await page.click("=Keep existing");
    await page.click("=Use new", { within: D });
    t.ok("then the other field", (await page.dialog()) === "Where: 3 of 3", await page.dialog());
    t.ok("each answer is saved as it is given, blanks at once", (await field("date_text")) === "1970|1984|1984" && (await field("place")) === "Rome|Alaska|Alaska", `${await field("date_text")} ${await field("place")}`);
    await page.click("=Keep existing");
    await done();
    t.ok("each answer is followed", (await field("date_text")) === "1970|1984|1984" && (await field("place")) === "Rome|Alaska|Alaska", `${await field("date_text")} ${await field("place")}`);
  });
  await step("the same for the rest", async () => {
    await fill("1984", "Alaska");
    await apply();
    await page.click("=Compare each conflict");
    await page.click(`${D} label.opt-check`);
    await page.click("=Use new", { within: D });
    t.ok("it covers that field only", (await page.dialog()) === "Where: 3 of 3", await page.dialog());
    await page.click("=Keep existing");
    await done();
    t.ok("both Whens are replaced", (await field("date_text")) === "1984|1984|1984" && (await field("place")) === "Rome|Alaska|Alaska", `${await field("date_text")} ${await field("place")}`);
  });
  await step("no conflicts", async () => {
    await page.click(`${D} textarea`);
    await page.type("Winter");
    await apply();
    await done();
    t.ok("applies without asking", (await field("caption")) === "Winter|Winter|Winter", await field("caption"));
  });
}
