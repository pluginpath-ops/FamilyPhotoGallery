// "Compare each conflict" saves each answer as it is given: stopping part-way keeps them, and a save that fails can be tried again.
import { D, helpers } from "./bulk.mjs";

export default async function (t) {
  const { page, field, fill, apply, closed, step } = await helpers(t, [1, 2, 3]);
  const both = async () => `${await field("date_text")} ${await field("place")}`;
  const toast = () => page.eval(`document.querySelector("#toast")?.textContent`);
  const ticked = () => page.eval(`[...document.querySelectorAll(".tile.selected")].map((x) => Number(x.dataset.id)).sort().join()`);
  const logged = async () => (await Promise.all([1, 2, 3].map(async (id) => (await page.api(`/api/photos/${id}/history`)).history.length))).reduce((a, b) => a + b, 0);
  const oneByOne = async () => {
    await fill("1984", "Alaska");
    await apply();
    await page.click("=Compare each conflict");
  };
  const stop = async () => {
    await page.click("=Stop", { within: D });
    await closed();
    await page.until(`/^Stopped/.test(document.querySelector("#toast")?.textContent)`);
    await page.idle();
  };

  await step("Stop part-way", async () => {
    await oneByOne();
    await page.click("=Use new", { within: D });
    t.ok("on to the next", (await page.dialog()) === "When: 2 of 3", await page.dialog());
    await stop();
    t.ok("what was answered and what didn't conflict stays", (await both()) === "1984|1971|1984 Rome|Alaska|Alaska", await both());
    t.ok("says how far it got", (await toast()) === "Stopped. Of 3 values: 1 changed, 2 still to answer. Blank fields saved on 2 photos. Photos still to answer stay selected.", await toast());
    t.ok("the unanswered ones stay selected", (await ticked()) === "1,2", await ticked());
  });
  await step("Escape", async () => {
    await oneByOne();
    await page.click("=Keep existing");
    await page.key("Escape");
    await closed();
    await page.idle();
    t.ok("leaves the same way", (await both()) === "1970|1971|1984 Rome|Alaska|Alaska" && (await ticked()) === "1,2", `${await both()}; ${await ticked()}`);
  });
  await step("connection lost part-way", async () => {
    await oneByOne();
    await page.click("=Use new", { within: D });
    const before = await logged();
    await page.offline();
    await page.click("=Use new", { within: D });
    await page.until(`document.querySelector("dialog[open] .error:not([hidden])")`);
    t.ok("says so and keeps the question", (await page.dialog()) === "When: 2 of 3" && (await page.text(`${D} .error`)).startsWith("Can’t reach the site."), `${await page.dialog()}: ${await page.text(`${D} .error`)}`);
    t.ok("nothing sticks out", !(await page.sticksOut()).length, (await page.sticksOut()).join());
    await page.offline(false);
    await page.click("=Use new", { within: D });
    await page.until(`document.querySelector("dialog[open] h2")?.textContent === "Where: 3 of 3"`);
    t.ok("trying again saves it, once", (await field("date_text")) === "1984|1984|1984" && (await logged()) === before + 1, `${await field("date_text")}, ${(await logged()) - before}`);
    await stop();
  });
  await step("saved, but the answer lost", async () => {
    await oneByOne();
    const before = await logged();
    await page.eval(`void (window.__real = window.fetch, window.fetch = async (u, o) => { const r = await window.__real(u, o); if (String(u) === "/api/edit") { window.fetch = window.__real; throw new TypeError("lost"); } return r; })`);
    await page.click("=Use new", { within: D });
    await page.until(`document.querySelector("dialog[open] .error:not([hidden])")`);
    t.ok("Keep is no longer offered", !(await page.eval(`document.querySelector('dialog[open] button[value="keep"]').offsetParent`)));
    await page.click("=Use new", { within: D });
    await page.until(`document.querySelector("dialog[open] h2")?.textContent === "When: 2 of 3"`);
    t.ok("trying again doesn't log it twice", (await logged()) === before + 1, `${(await logged()) - before}`);
    await stop();
  });
  await step("connection lost before the first question", async () => {
    await fill("1984", "Alaska");
    await apply();
    await page.breakRequests("/api/edit", { method: "POST" });
    await page.click("=Compare each conflict");
    // (the question about conflicts is asked first: only saving is broken)
    await page.until(`document.querySelector("dialog[open] h2")?.textContent === "Not saved yet"`);
    t.ok("says so, nothing saved", (await both()) === "1970|1971|- Rome|-|-", await both());
    await page.click("=Try again");
    t.ok("still there while it can't", (await page.dialog()) === "Not saved yet", await page.dialog());
    await page.mend();
    await page.click("=Try again");
    await page.until(`document.querySelector("dialog[open] h2")?.textContent === "When: 1 of 3"`);
    t.ok("then saves and asks", (await both()) === "1970|1971|1984 Rome|Alaska|Alaska", await both());
    await stop();
  });
}
