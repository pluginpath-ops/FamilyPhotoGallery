// Every page opens, says something, and fits the screen, on a computer and on a phone.
const PAGES = ["#/", "#/?photo=1", "#/?needs=1", "#/?person=1", "#/?album=1", "#/?q=beach", "#/people", "#/people/map", "#/people/family?focus=1", "#/people/1/about", "#/people/1/about/edit",
  "#/albums", "#/album/1/print", "#/stories", "#/story/1", "#/story/1/edit", "#/story/1/print", "#/story/new", "#/upload", "#/about", "#/devices", "#/alerts", "#/more", "#/more/you", "#/more/share",
  "#/manage", "#/manage/dupes", "#/manage/requests", "#/manage/edits", "#/manage/files",
  "#/admin", "#/admin/devices", "#/admin/access", "#/admin/edits", "#/admin/trash", "#/admin/files", "#/admin/family", "#/admin/settings", "#/admin/alerts", "#/admin/shares", "#/admin/sync"];

export default async function (t) {
  await Promise.all([false, true].map(async (phone) => {
    const page = await t.open({ phone }), on = phone ? "phone" : "computer";
    for (const at of PAGES) await t.step(page, `${at} on a ${on}`, async () => {
      const before = page.errors.length;
      await page.go(at);
      const says = await page.eval(`(document.querySelector(".lb") || document.querySelector("#view")).textContent.trim()`), out = await page.sticksOut();
      const named = at !== "#/about" && says.includes("Sam Keeper"); // the test site's ADMIN_NAME: only About says who runs the site
      const wrong = page.errors[before] || (named ? "it names the admin" : "") || (!says ? "it is empty" : /^Not found/.test(says) ? "not found" : await page.text("#view .error") || out.join(", "));
      t.ok(`${at} on a ${on}`, !wrong, wrong);
      await t.shot(page, `${on} ${at}`);
    });
  }));
}
