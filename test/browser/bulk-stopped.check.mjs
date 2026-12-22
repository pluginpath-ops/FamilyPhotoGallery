// What "Compare each conflict" says when stopped, after each mix of answers: changed, kept and still to answer add up to the
// number of questions ("3 of 3"), and it never says nothing was saved once a question was answered.
import { D, USE, KEEP, SAME, TAIL, helpers } from "./bulk.mjs";

export default async function (t) {
  const ALSO = " Blank fields saved on 2 photos.";
  const { page, fill, apply, step, stopAfter } = await helpers(t, [1, 2, 3]);
  // Three questions: When on two photos, Where on one. Blank: the third photo's both, the second's Where.
  const cases = [
    ["none answered", [], "3 still to answer."],
    ["kept one", [KEEP], "1 kept as it was, 2 still to answer."],
    ["changed one", [USE], "1 changed, 2 still to answer."],
    ["kept two, at 3 of 3", [KEEP, KEEP], "2 kept as they were, 1 still to answer."],
    ["one of each, at 3 of 3", [KEEP, USE], "1 changed, 1 kept as it was, 1 still to answer."],
    ["changed two", [USE, USE], "2 changed, 1 still to answer."],
    ["the same for the rest", [SAME, USE], "2 changed, 1 still to answer."],
    ["kept for the rest", [SAME, KEEP], "2 kept as they were, 1 still to answer."],
  ];
  for (const [what, clicks, parts] of cases) await step(what, async () => {
    await fill("1984", "Alaska");
    await apply();
    await page.click("=Compare each conflict");
    await stopAfter("says so", clicks, `Stopped. Of 3 values: ${parts}${ALSO}${TAIL}`);
  });
}
