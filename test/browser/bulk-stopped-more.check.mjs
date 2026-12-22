// The same message with tags going on too, with nothing to fill in, and after "Use file dates…".
import { D, KEEP, TAIL, helpers } from "./bulk.mjs";

export const sql = `UPDATE photos SET scanned_at = '1998-07-04T10:00:00' WHERE id IN (1, 2, 3);`;

export default async function (t) {
  const { page, fill, apply, closed, step, stopAfter } = await helpers(t, [1, 2, 3]);
  await step("with tags too", async () => {
    await fill("1984", "Alaska");
    await page.click(`${D} .chips input[placeholder="Add tags to all"]`);
    await page.type("snow");
    await page.key("Enter");
    await apply();
    await page.click("=Compare each conflict");
    await stopAfter("counts them on every photo", [KEEP], `Stopped. Of 3 values: 1 kept as it was, 2 still to answer. Blank fields and tags saved on 3 photos.${TAIL}`);
  });
  await step("nothing to fill", async () => {
    await page.click(`${D} button[value="false"]`);
    await closed();
    await page.click('.tile[data-id="3"]');
    await page.click(".sel-acts button");
    await fill("1984");
    await apply();
    await page.click("=Compare each conflict");
    await stopAfter("says only what was answered", [KEEP], `Stopped. Of 2 values: 1 kept as it was, 1 still to answer.${TAIL}`);
  });
  await step("file dates", async () => {
    await page.click("=Use file dates…");
    await page.click("=Set When");
    await page.click("=Compare each conflict");
    await stopAfter("counts the same way", [KEEP], `Stopped. Of 2 values: 1 kept as it was, 1 still to answer. Blank dates saved on 1 photo.${TAIL}`);
  });
}
