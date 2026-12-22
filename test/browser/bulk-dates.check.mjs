// The step after "Use file dates…" asks the same question before it replaces a When.
import { D, ASK, helpers } from "./bulk.mjs";

export const sql = `UPDATE photos SET scanned_at = '1998-07-04T10:00:00' WHERE id IN (4, 5, 6);`;

export default async function (t) {
  const { page, field, done, step } = await helpers(t, [4, 5, 6]);
  await step("Use file dates", async () => {
    await page.click("=Use file dates…");
    await page.click("=Set When");
    t.ok("asks the same way", (await page.dialog()) === ASK, await page.dialog());
    await page.click("=Only fill blanks");
    await done();
    t.ok("fills only the blank one", (await field("date_text")) === "1970|1971|4 Jul 1998", await field("date_text"));
  });
  await step("Use file dates, one by one", async () => {
    await page.click("=Use file dates…");
    await page.click("=Set When");
    await page.click("=Compare each conflict");
    await page.click("=Use new", { within: D });
    await page.click("=Keep existing");
    await done();
    t.ok("replaces the ones chosen", (await field("date_text")) === "4 Jul 1998|1971|4 Jul 1998", await field("date_text"));
  });
}
