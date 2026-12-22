// The family map and view on a phone: the panel about someone never covers the Fit button.
export default async function (t) {
  const phone = await t.open({ phone: true });
  const free = () => phone.eval(`const b = document.querySelector(".family-zoom .fit-btn"), r = b.getBoundingClientRect(), stage = document.querySelector(".family-stage").getBoundingClientRect();
    const at = [[r.left + 3, r.top + 3], [r.right - 3, r.top + 3], [r.left + 3, r.bottom - 3], [r.right - 3, r.bottom - 3]];
    return at.every(([x, y]) => b.contains(document.elementFromPoint(x, y))) && r.top > stage.top && r.width >= 40 && r.height >= 40 ? "" : [Math.round(r.top), Math.round(r.bottom), Math.round(document.querySelector(".family-side").getBoundingClientRect().top)].join()`);
  const clear = async (what) => { await new Promise((r) => setTimeout(r, 350)); const why = await free(); t.ok(what, !why, why); };
  await t.step(phone, "map", async () => {
    await phone.go("#/people/map");
    await phone.until(`document.querySelector(".family-svg .card, .family-svg circle, .family-svg image")`);
    await clear("Fit can be seen and tapped on the map");
    await t.shot(phone, "map");
  });
  await t.step(phone, "family view", async () => {
    await phone.go("#/people/family?focus=1");
    await phone.until(`document.querySelector(".family-side .person-head")`);
    await clear("and in the family view");
    await t.shot(phone, "family");
    await phone.eval(`void (document.querySelector(".family-side .side-name").append(Object.assign(document.createElement("p"), { textContent: "A second and a third line, as some people have" })))`);
    await phone.size(376, 812, true);
    await clear("also over a taller panel");
    await phone.size(375, 812, true);
  });
  await t.step(phone, "select", async () => {
    await phone.click(".select-toggle");
    await clear("and while picking people");
    await phone.click(".family-svg .card");
    await clear("with someone picked");
    await t.shot(phone, "picked");
  });
  await t.step(phone, "on its side", async () => {
    await phone.size(812, 375, true);
    await phone.go("#/people"); await phone.go("#/people/family?focus=1");
    await phone.until(`document.querySelector(".family-side .select-head")`);
    await clear("with the phone on its side, still picking");
    await phone.click(".select-toggle");
    await phone.until(`document.querySelector(".family-side .person-head")`);
    await clear("and done picking");
    await t.shot(phone, "side");
  });
}
