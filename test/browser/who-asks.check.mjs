// "Which person are you?" without a confirmed email: the person asks, and the admin sees who says they are who, with a picture and something to judge by.
export default async function (t) {
  const [admin, member, phone] = await Promise.all([t.open(), t.open({ as: "family" }), t.open({ phone: true })]);
  await t.step(member, "asking", async () => {
    await member.go("#/more/you");
    await member.click(".me-card .combobox");
    await member.type("Bob Example");
    await member.key("Enter");
    t.ok("they are told what admins will see", (await member.text(".me-card")).includes("your internet provider"));
    await member.click("=Ask an admin to confirm");
    await member.until(`document.querySelector(".me-card .waiting")`);
    t.ok("and then that it is waiting", (await member.text(".me-card .waiting")) === "Waiting for an admin to say you are Bob Example.", await member.text(".me-card .waiting"));
  });
  await t.step(admin, "the admin's row", async () => {
    await admin.api("/api/faces/name", { faces: [(await admin.api("/api/photos/1")).faces[0].id], person: (await admin.api("/api/people")).find((p) => p.name === "Bob Example").id }); // so there is a picture of them
    await admin.go("#/admin/access");
    const line = await admin.text(".ask-line"), big = await admin.eval(`parseFloat(getComputedStyle(document.querySelector(".ask-line")).fontSize)`);
    t.ok("says who says they are who, in large type", line === "“Family tester” says they are Bob Example" && big >= 20, `${line} (${big} px)`);
    t.ok("beside that person's picture", await admin.eval(`const i = document.querySelector(".ask-who .avatar img"); return !!i && i.getBoundingClientRect().width >= 64`));
    const facts = await admin.text(".ask-facts");
    t.ok("with what helps to judge it", ["near Springfield, Oregon, US", "on Example Cable", "Here since", "trusted", "0 edits"].every((x) => facts.includes(x)), facts);
    await phone.go("#/admin/access");
    const out = await phone.eval(`return [...document.querySelectorAll(".ask-who *")].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.right > 376; }).length`);
    t.ok("it fits on a phone", out === 0 && !(await phone.sticksOut()).length, out);
    await t.shot(admin, "computer"); await t.shot(phone, "phone");
    await admin.click("=Yes, this is Bob Example");
    t.ok("Yes links them", (await member.api("/api/me")).person_id === (await admin.api("/api/people")).find((p) => p.name === "Bob Example").id);
    t.ok("and the row goes", (await admin.count(".ask-who")) === 0);
  });
}
