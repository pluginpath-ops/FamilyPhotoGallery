// Albums, and what can be done with the photos selected in one, on a phone; and what the Edit log says about them.
export default async function (t) {
  const [page, member] = await Promise.all([t.open({ phone: true }), t.open({ as: "family" })]);
  const albums = async () => (await page.api("/api/collections")).albums.map((a) => a.name);
  await t.step(page, "new album", async () => {
    await page.go("#/albums");
    await page.click("=+ New album");
    t.ok("New album fits", !(await page.sticksOut()).length, (await page.sticksOut()).join(", "));
    await page.type("Made by a check");
    await page.click("dialog[open] button.primary");
    await page.until(`!document.querySelector("dialog[open]")`);
    t.ok("a new album is made", (await albums()).includes("Made by a check"));
  });
  await t.step(page, "edit album", async () => {
    await page.go("#/albums");
    await page.size(320, 700, true);
    await page.click(".album-card button.link");
    t.ok("the album editor fits the narrowest phone", !(await page.sticksOut()).length, (await page.sticksOut()).join(", "));
    await page.size(375, 812, true);
  });
  await t.step(page, "selected photos", async () => {
    await page.go("#/?album=1");
    await page.click("=Select");
    await page.click(".tile");
    await page.click(".sel-more-btn");
    const rows = await page.texts("dialog[open] .more-row");
    t.ok("More offers what a phone has no room for", rows.join("|") === "No one to name|Add to story|Mark as not needed|Rotate|Faces|Remove from album|Move to another album|Print / PDF|Delete", rows.join("|"));
    await page.click("=Remove from album");
    await page.until(`/^Took 1 photo out of/.test(document.querySelector(".over-page .sp-text")?.textContent)`);
    t.ok("a photo is taken out of the album", (await page.api("/api/collections")).albums.find((a) => a.id === 1).n === 3 || (await page.api("/api/photos?album=1")).photos.length === 3);
  });
  await t.step(member, "asking to delete one", async () => {
    const me = (await member.api("/api/me")).id, act = (action) => page.api(`/api/admin/devices/${me}`, { action });
    await act("untrust");
    await member.go("#/albums");
    await member.click("=+ New album");
    await member.type("Asked about");
    await member.click("dialog[open] button.primary");
    await member.until(`document.querySelector(".album-card")?.textContent.includes("Asked about")`);
    await member.click(".album-card button.link");
    await member.click("=Delete album");
    await member.click("dialog[open] button.danger");
    t.ok("an untrusted browser only asks", await member.until(`document.querySelector("#toast")?.textContent === "Marked for deletion: an admin decides"`) && (await albums()).includes("Asked about"));
    await page.go("#/admin/edits");
    const lines = () => page.texts(".edit-log li > div");
    const has = async (words) => (await lines()).some((l) => l.includes(words));
    t.ok("the Edit log says who asked for what", (await has("asked to delete the album “Asked about”")) && (await has("made the album “Asked about”")) && (await has("took this photo out of the album “Summer 1984”")), (await lines()).slice(0, 4).join("|"));
    await page.click(".edit-log li.provisional button");
    await page.until(`!document.querySelector(".edit-log li.provisional")?.textContent.includes("asked to delete")`);
    t.ok("accepting it deletes the album", !(await albums()).includes("Asked about") && (await has("deleted the album “Asked about”")), (await lines()).slice(0, 4).join("|"));
    await act("trust");
  });
}
