// One look for the chosen one of several, switches for what saves at once, and text boxes that all look the same. On a computer and a phone.
export default async function (t) {
  await Promise.all([false, true].map(async (phone) => looks(t, await t.open({ phone }), phone ? "phone" : "computer")).concat(boxes(t), leaderboard(t), alerts(t)));
}

const key = (target) => `${target}.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));`; // for shapes in a drawing, which have no middle to click

async function looks(t, page, on) {
  const step = (what, fn) => t.step(page, `${on}: ${what}`, fn);
  const pill = async (what, selector) => {
    const seen = await page.eval(`const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return "missing"; const c = getComputedStyle(e), b = getComputedStyle(document.body); return c.backgroundColor === b.backgroundColor && c.color === b.color ? "" : c.backgroundColor + " " + c.color;`);
    t.ok(`${on}: ${what} shows the chosen one as a white pill`, !seen, seen);
  };
  const on1 = '[aria-checked="true"]';
  await step("tabs", async () => {
    await page.go("#/albums");
    await pill("Library", '.library-tabs [aria-current="page"]');
    await page.go("#/people");
    await pill("People", '.people-views [aria-current="page"]');
  });
  await step("map", async () => {
    await page.go("#/people/map");
    await page.click(".select-toggle");
    for (const i of [0, 1]) { await page.eval(key(`document.querySelectorAll(".family-svg [data-pid]")[${i}]`)); await page.idle(); }
    await page.until(`document.querySelector(".select-panel .seg")`);
    await pill("Photos with", `.select-panel .seg ${on1}`);
    await page.eval(`document.querySelector('.select-panel .seg ${on1}').focus()`);
    await page.key("ArrowRight");
    t.ok(`${on}: the arrow keys move it and the cursor`, await page.eval(`document.activeElement.textContent === "All together" && document.activeElement.getAttribute("aria-checked") === "true"`));
  });
  await step("friends group", async () => {
    await page.api("/api/family/circle", { circle: { name: `The ${on}s` }, members: [{ person: 5 }], ties: [{ person: 1 }] });
    await page.go("#/people/family?focus=1");
    await page.until(`document.querySelector(".circle-box")`);
    await page.eval(key(`document.querySelector(".circle-box")`));
    await page.click("=Edit connection…");
    await page.click("=Their household");
    await pill("a group's ties", `dialog[open] .seg ${on1}`);
  });
  if (on === "computer") return;
  // The rest is changed and put back, so only one of the two does it.
  await step("story switch", async () => {
    await page.go("#/story/1");
    await page.click(".viewers-toggle .switch");
    await page.until(`document.querySelector("#toast")?.textContent === "Now shown on view-only links"`);
    t.ok("a switch saves at once", (await page.api("/api/stories/1")).story.viewers);
    await page.breakRequests("/api/stories", { method: "POST" });
    await page.click(".viewers-toggle .switch-word.is-off");
    t.ok("and goes back when it can't", (await page.eval(`document.querySelector(".viewers-toggle .switch").getAttribute("aria-checked")`)) === "true");
    await page.mend();
  });
  await step("upload switch", async () => {
    await page.go("#/upload");
    await page.eval(`document.querySelector(".upload-formats").open = true`);
    await page.click(".upload-formats .switch");
    t.ok("Only JPEG is remembered", (await page.eval(`localStorage.getItem("upload-jpeg-only")`)) === "1");
  });
  await step("printing", async () => {
    await page.go("#/album/1/print");
    const chosen = () => page.text(`[role="radiogroup"] ${on1}`), before = await chosen();
    await page.eval(`document.querySelector('[role="radiogroup"] ${on1}').focus()`);
    await page.key("ArrowRight");
    t.ok("the print page's choices take the arrow keys", before && (await chosen()) !== before, `${before} → ${await chosen()}`);
  });
}

async function boxes(t) {
  const page = await t.open();
  const look = (selector) => page.eval(`const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return "missing"; const c = getComputedStyle(e); return [Math.round(e.getBoundingClientRect().height), c.borderTopWidth, c.borderTopStyle, c.borderRadius].join(" ");`);
  await t.step(page, "text boxes", async () => {
    await page.go("#/albums");
    await page.click("=+ New album");
    const plain = await look("dialog[open] input");
    await page.closeDialogs();
    await page.go("#/admin/devices");
    await page.click(".dev-more > button");
    await page.click("=Points…");
    t.ok("the points box looks like any other", (await look("dialog[open] input[type=number]")) === plain, `${await look("dialog[open] input[type=number]")}, not ${plain}`);
    await page.closeDialogs();
    await page.go("#/upload");
    await page.eval(`document.querySelector(".share-card").open = true`);
    await page.click("=Make a Share code");
    t.ok("and the share code's name box", (await look("dialog[open] input")) === plain, await look("dialog[open] input"));
  });
}

async function leaderboard(t) {
  const page = await t.open();
  await t.step(page, "leaderboard", async () => {
    const chosen = async () => (await page.eval(`[...document.querySelectorAll("dialog[open] .seg button")].map((b) => b.getAttribute("aria-checked"))`)).join();
    await page.go("#/people");
    await page.click("=Leaderboard");
    await page.click("=All time");
    t.ok("All time redraws the board", (await chosen()) === "false,true" && (await page.text("dialog[open] .leaders")).includes("all time"), await chosen());
    await page.key("ArrowLeft");
    t.ok("the arrow keys move it", (await chosen()) === "true,false", await chosen());
    await page.breakRequests("leaderboard");
    await page.click("=All time");
    t.ok("it goes back when the board can't load", (await chosen()) === "true,false", await chosen());
  });
}

async function alerts(t) {
  const page = await t.open({ phone: true });
  const of = (name) => `[...document.querySelectorAll(".switch-row")].find((x) => x.querySelector(".set-name").textContent === ${JSON.stringify(name)}).querySelector(".switch")`;
  await t.step(page, "alerts", async () => {
    // Someone with a confirmed address, which a pretend mail service can't give: the two answers are made up here.
    await page.eval(`const real = window.fetch, say = (o, status = 200) => Promise.resolve(new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } })); window.__sent = []; window.fetch = (u, o) => { u = String(u); if (u.endsWith("/api/alerts")) return say({ available: true, email: { state: "confirmed", hint: "t***@example.com" }, prefs: { email_on: 0, a_photos: 0, is_admin: true, me: null, debounce_days: 7, follows: [] } }); if (u.endsWith("/api/alerts/prefs")) { window.__sent.push(o.body); return window.__no ? say({ error: "No luck" }, 500) : say({ ok: true }); } return real(u, o); };`);
    await page.go("#/alerts");
    await page.until(`document.querySelector(".switch-row")`);
    t.ok("the other alerts wait for Email", await page.eval(`!${of("Email")}.disabled && ${of("New photos")}.disabled`));
    await page.eval(`${of("Email")}.click()`);
    await page.until(`!${of("New photos")}.disabled`);
    await page.eval(`${of("New photos")}.click()`);
    await page.until(`/a_photos":true/.test(window.__sent.join())`);
    t.ok("each switch saves at once", /email_on":true/.test(await page.eval("window.__sent.join()")));
    await page.eval(`window.__no = true; ${of("New photos")}.click();`);
    await page.until(`document.querySelector("#toast")?.textContent === "No luck"`);
    t.ok("and goes back when it can't", (await page.eval(`${of("New photos")}.getAttribute("aria-checked")`)) === "true");
  });
}
