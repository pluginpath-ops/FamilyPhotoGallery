// Dialogs: Enter presses the main button, what's missing is said under the box, and only those with nothing to fill in close on a tap outside.
const D = "dialog[open]";

export default async function (t) {
  await Promise.all([keys(t), closing(t), missing(t)]);
}

async function keys(t) {
  const page = await t.open();
  const albums = async () => (await page.api("/api/collections")).albums.map((a) => a.name);
  await t.step(page, "albums with Enter", async () => {
    await page.go("#/albums");
    await page.click("=+ New album");
    await page.key("Enter");
    t.ok("Enter without a name keeps the dialog open", (await page.dialog()) === "New album");
    await page.type("Enter Test");
    await page.key("Enter");
    await page.until(`!document.querySelector("dialog[open]")`);
    t.ok("Enter makes the album", (await albums()).includes("Enter Test"));
    await page.click(".album-card button.link");
    await page.type("Renamed by Enter");
    await page.key("Enter");
    await page.until(`!document.querySelector("dialog[open]")`);
    t.ok("Enter saves an album instead of asking to delete it", (await albums()).includes("Renamed by Enter"));
  });
  await t.step(page, "person with Enter", async () => {
    await page.go("#/people");
    await page.click(".person-links button.link");
    await page.until(`document.querySelector("dialog[open] input[type=text]")`);
    await page.eval(`document.querySelector("dialog[open] input[type=text]").focus()`);
    await page.key("Enter");
    await page.until(`!document.querySelector("dialog[open]")`);
    t.ok("Enter in Edit person saves", (await page.toast()) === "Saved", await page.toast());
  });
  await t.step(page, "filters with Enter", async () => {
    await page.go("#/");
    await page.click("=Filters");
    await page.click(`${D} input[placeholder^="e.g. June"]`);
    await page.type("1978");
    await page.key("Enter");
    t.ok("Enter in Filters shows the photos", (await page.hash()).includes("when=1978"), await page.hash());
  });
  await t.step(page, "share with Enter", async () => {
    await page.go("#/");
    await page.click("button.you");
    await page.click("=Share links");
    await page.click(`${D} input[placeholder^="Who is it for"]`);
    await page.type("Aunt");
    await page.key("Enter");
    await page.until(`document.querySelector("dialog[open] .share-new input")`);
    t.ok("Enter makes the link and leaves it on screen", (await page.dialog()) === "Share the photos");
    const last = await page.eval(`const b = document.querySelector("dialog[open] .dlg-actions button:last-child"); return b.textContent + (b.classList.contains("primary") ? " blue" : " grey")`);
    t.ok("a dialog with nothing left to save has a grey Close", last === "Close grey", last);
  });
}

async function closing(t) {
  const page = await t.open();
  const outside = (what, stays, open) => t.step(page, what, async () => {
    await open();
    await page.until(`document.querySelector("dialog[open]")`);
    await new Promise((r) => setTimeout(r, 550)); // a double tap on what opened it must not close it, so the first half second doesn't count
    await page.tapOutside();
    t.ok(`${what}: a tap outside ${stays ? "leaves it open" : "closes it"}`, !!(await page.dialog()) === stays);
  });
  await outside("circle menu", false, () => page.click("button.you"));
  await outside("About", false, async () => { await page.click("button.you"); await page.click("=About"); });
  await outside("Sign out?", false, async () => { await page.click("button.you"); await page.click("=Sign out"); });
  t.ok("and nobody was signed out", (await page.count("button.you")) > 0);
  await outside("album", true, async () => { await page.go("#/albums"); await page.click(".album-card button.link"); });
  await outside("group", true, async () => { await page.go("#/people"); await page.click(".gchip button.link"); });
  await outside("Leaderboard", false, () => page.click("=Leaderboard"));
  await outside("Who is this?", true, async () => { await page.go("#/?photo=1"); await page.click(".face-chip"); });
  await t.step(page, "double tap", async () => {
    await page.go("#/people");
    await page.eval(`document.querySelector("button.you").click()`);
    await page.tapOutside();
    t.ok("the second tap of a double tap doesn't close it", (await page.dialog()) !== null);
  });
  await t.step(page, "Sign out", async () => {
    await page.click("button.you");
    await page.click("=Sign out");
    t.ok("Sign out is confirmed in red", await page.eval(`document.querySelector('dialog[open] button[value="true"]').classList.contains("danger")`));
  });
  await t.step(page, "guide", async () => {
    await page.click("button.you");
    await page.click("=About", { within: D });
    await page.click("=Read the full guide & What's new →");
    t.ok("About's link opens the guide", (await page.hash()) === "#/about", await page.hash());
  });
}

async function missing(t) {
  const page = await t.open({ phone: true });
  const says = () => page.eval(`document.querySelector("dialog[open] .field-error")?.textContent || null`);
  const red = () => page.eval(`const e = document.querySelector("dialog[open] [aria-invalid=true]"); if (!e) return false; const probe = document.createElement("i"); probe.style.color = "var(--danger-line)"; document.body.append(probe); const want = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(e.closest(".chips") || e).borderTopColor === want`);
  await t.step(page, "album without a name", async () => {
    await page.go("#/albums");
    await page.click("=+ New album");
    await page.click("=Create");
    t.ok("says it under a red box", (await says()) === "Type a name for the new album" && (await red()), await says());
    t.ok("and not in a toast", !(await page.eval(`document.querySelector("#toast")?.classList.contains("show")`)));
    t.ok("with the cursor in the box, tied to the message", await page.eval(`document.activeElement === document.querySelector("dialog[open] input") && document.activeElement.getAttribute("aria-describedby") === document.querySelector(".field-error").id`));
    await page.click("=Create");
    t.ok("asked twice, said once", (await page.count(`${D} .field-error`)) === 1);
    await page.type("X");
    t.ok("typing clears it", (await says()) === null && !(await red()));
  });
  await t.step(page, "group without a name or people", async () => {
    await page.go("#/people");
    await page.click(".gchip button.link");
    await page.eval(`void (document.querySelector("dialog[open] input[type=text]").value = "")`);
    await page.click("=Save");
    t.ok("a group needs a name", (await says()) === "Give the group a name", await says());
    await page.type("Cousins");
    for (let i = 0; i < 3; i++) await page.click(`${D} .chip button`);
    await page.click("=Save");
    t.ok("and people", (await says()) === "Add at least one person" && (await red()), await says());
  });
  await t.step(page, "nothing ticked", async () => {
    await page.go("#/?photo=9");
    await page.eval(`document.querySelector(".ask-btn").click()`);
    await page.until(`document.querySelector("dialog[open] .q-pick")`);
    await page.eval(`document.querySelectorAll("dialog[open] input[type=checkbox]").forEach((c) => (c.checked = false))`);
    await page.click(`${D} button.primary`);
    t.ok("Ask for help says what to tick", (await says()) === "Tick what you'd like to ask about", await says());
    await page.click(`${D} .q-pick`);
    t.ok("a tick clears it", (await says()) === null);
  });
}
