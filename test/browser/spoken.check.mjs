// What a screen reader is given (Chrome's own list of it; VoiceOver itself has to be tried by hand): every control has a name, and
// the things only the eye would notice are said too.
const PAGES = ["#/", "#/?photo=1", "#/?needs=1", "#/people", "#/people/family?focus=1", "#/people/1/about/edit", "#/albums", "#/stories", "#/story/1", "#/story/1/edit", "#/upload", "#/more/you", "#/alerts", "#/devices",
  "#/manage", "#/manage/edits", "#/manage/deleted", "#/admin/trash", "#/admin/devices", "#/admin/access", "#/admin/edits", "#/admin/settings", "#/admin/sharing", "#/admin/alerts", "#/admin/appearance"];
const CONTROLS = new Set(["button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "spinbutton", "listbox", "slider", "menuitem", "tab", "dialog"]);

export default async function (t) {
  await Promise.all([false, true].map(async (phone) => {
    const page = await t.open({ phone });
    await page.api(`/api/photos/${phone ? 11 : 12}/edit`, { deleted: { value: true } }); // something in the trash and in My edits
    const on = phone ? "phone" : "computer";
    const unnamed = async () => (await page.spoken()).filter((n) => CONTROLS.has(n.role) && !n.name).map((n) => n.role);
    for (const at of PAGES) await t.step(page, `${at} on a ${on}`, async () => {
      await page.go(at);
      const bad = await unnamed();
      t.ok(`every control has a name: ${at} on a ${on}`, !bad.length, bad.join());
    });
    if (phone) return;
    await t.step(page, "Select", async () => {
      await page.go("#/");
      await page.click("=Select");
      await page.click('.tile[data-id="3"]');
      const pressed = (await page.spoken()).filter((n) => /^Photo \d+$/.test(n.name) && String(n.pressed) === "true").map((n) => n.name);
      t.ok("a selected photo is said to be", pressed.join() === "Photo 3", pressed.join());
    });
    await t.step(page, "dialogs", async () => {
      await page.go("#/albums");
      await page.click("=+ New album");
      await page.click("=Create");
      const all = await page.spoken(), box = all.find((n) => n.role === "textbox" && String(n.invalid) === "true");
      t.ok("a box with a mistake says so, and the message is read out", !!box && all.some((n) => n.role === "alert"), JSON.stringify(box));
    });
  }));
}
