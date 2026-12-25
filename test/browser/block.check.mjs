// Blocking a browser on Admin -> Browsers & devices: what the dialog says, the person's other browser, and what the blocked one sees.
export const sql = `INSERT INTO devices (id, name, status, ua, approved_at) VALUES ('0ddba11', 'Joe', 'trusted', 'Mozilla/5.0 (Windows) Firefox/140', 'x'), ('0ddba12', 'Joe', 'trusted', 'Mozilla/5.0 (iPhone) Safari/604', 'x');
  INSERT INTO device_syncs (id, name) VALUES ('joe', 'Joe');
  INSERT INTO device_sync_members (device_id, sync_id, via) VALUES ('0ddba11', 'joe', 'first'), ('0ddba12', 'joe', 'code');`;

export default async function (t) {
  const joe = await t.open({ device: "0ddba11" }), admin = await t.open();
  await t.step(admin, "blocking", async () => {
    const row = "tr:has(td.who strong a[href$='0ddba11'])";
    const ask = async () => { await admin.click(`${row} .dev-more > button`); await admin.click("=Block…"); await admin.until(`document.querySelector("dialog[open]")`); };
    await admin.go("#/admin/devices");
    await ask();
    const says = await admin.text("dialog[open]");
    t.ok("the dialog offers their other browser, and says what a block can't do", says.includes("Also block their other browser") && says.includes("can still sign in on another browser"), says.slice(0, 200));
    await admin.click("=change the family password", { within: "dialog[open]" });
    await admin.until(`!document.querySelector("dialog[open]") && location.hash === "#/admin/settings"`);
    t.ok("and leads to changing the password, blocking nobody", (await admin.api("/api/admin/devices")).devices.every((d) => d.status !== "blocked"));
    await admin.go("#/admin/devices");
    await ask();
    await admin.click("=Block", { within: "dialog[open]" });
    await admin.until(`document.querySelectorAll("tr.blocked").length === 2`);
    t.ok("both are blocked", true);
  });
  await t.step(joe, "the blocked browser", async () => {
    await joe.eval(`location.reload()`).catch(() => {});
    await joe.until(`document.querySelector(".login h1")?.textContent === "Blocked"`);
    t.ok("says it is blocked", true);
    const again = await joe.eval(`const out = await fetch("/api/logout", { method: "POST", headers: { "x-requested-with": "photos" } });
      return (await fetch("/api/login", { method: "POST", headers: { "x-requested-with": "photos", "content-type": "application/json" }, body: JSON.stringify({ password: ${JSON.stringify(t.secrets.FAMILY_PASSWORD)} }) })).status`);
    t.ok("and signing out and in again doesn't help", again === 403, again);
  });
}
