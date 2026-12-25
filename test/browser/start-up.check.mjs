// Coming back after someone else's changes: one request brings who you are and the lists, a second the changed photos. The lists
// aren't asked for again straight after.
export default async function check({ open, ok, step }) {
  const [editor, page] = await Promise.all([open(), open({ as: "family", phone: true })]);
  const asked = async () => (await page.eval(`performance.getEntriesByType("resource").map((e) => new URL(e.name).pathname).filter((p) => p.startsWith("/api/") && !p.startsWith("/api/v/"))`));
  await step(page, "a reload after someone else's change", async () => {
    await page.go("#/");
    await page.until(`document.querySelector(".tile")`);
    await page.eval(`new Promise((r) => setTimeout(r, 2500))`); // the photo list is kept for next time a moment after it is drawn
    const id = await page.eval(`Number(document.querySelector(".tile").dataset.id)`);
    const name = `Start ${id}`;
    await editor.api(`/api/photos/${id}/edit`, { people: { add: [{ name }] }, tags: { add: ["start-up"] } });
    await page.eval("void location.reload()");
    await page.until(`document.querySelector(".tile")`);
    await page.idle();
    await page.until(`performance.getEntriesByType("resource").some((e) => e.name.includes("/api/changes"))`);
    await page.idle();
    await page.eval(`new Promise((r) => setTimeout(r, 800))`); // what would follow it
    await page.idle();
    const paths = await asked(), again = ["/api/facets", "/api/collections", "/api/people", "/api/people/names"].filter((p) => paths.includes(p));
    ok("the changed photo is asked for, not the whole list", paths.includes("/api/changes") && !paths.includes("/api/photos"), paths.join(" "));
    ok("the lists that came at the start aren't asked for again", again.length === 0, again.join(" "));
    const kept = await page.eval(`(() => { const l = JSON.parse(localStorage.getItem("photos.lists.v1")).lists; return { n: l.people.data.find((p) => p.name === ${JSON.stringify(name)})?.n, tag: l.facets.data.tags.find((t) => t.v === "start-up")?.n }; })()`);
    ok("and they have the change", kept.n === 1 && kept.tag === 1, JSON.stringify(kept));
  });
}
