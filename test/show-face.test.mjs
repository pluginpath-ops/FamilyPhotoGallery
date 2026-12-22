// "Show my face on my circle": asked once, answered only by the person, shared by joined devices, and forgotten when the link changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { requireDevice, sign } from "../src/auth.js";
import { setFace, myPerson, decideLink, linkDevicePerson } from "../src/alertme.js";
import { putMe, moveAlertPerson } from "../src/alertprefs.js";
import { whoAmI } from "../src/boot.js";
import * as sync from "../src/sync.js";
import { circlePicture, askFace } from "../public/js/lib/marks.js";

const post = (b) => new Request("https://x/", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json" } });
async function setup() {
  const env = { DB: testDb(), FAMILY_PASSWORD: "f", ADMIN_PASSWORD: "a", SESSION_SECRET: "s".repeat(32) }, raw = env.DB.raw;
  for (const id of ["phone", "laptop", "ben"]) raw.prepare("INSERT INTO devices (id, name, status, can_upload) VALUES (?, ?, 'trusted', 1)").run(id, id);
  raw.prepare("INSERT INTO devices (id, name, status, is_admin) VALUES ('adm', 'adm', 'trusted', 1)").run();
  const [anna, bea] = ["Anna", "Bea"].map((n) => raw.prepare("INSERT INTO people (name) VALUES (?) RETURNING id").get(n).id);
  const dev = async (id) => requireDevice(new Request("https://x/", { headers: { cookie: `ph=${await sign(env, { d: id, t: 1 })}` } }), env);
  const face = async (id) => (await whoAmI(env, await dev(id))).show_face;
  const answer = async (id, on) => (await setFace(post({ on }), env, await dev(id))).json();
  return { env, raw, anna, bea, dev, face, answer };
}

test("nobody's face is shown before they say so, and only a linked person can answer", async () => {
  const { env, raw, anna, dev, face, answer } = await setup();
  await assert.rejects(answer("phone", true), (e) => e.status === 409);
  await linkDevicePerson(env, "phone", anna);
  assert.equal(await face("phone"), null, "linked by an admin: still a question");
  for (const on of [1, "yes", null, undefined]) await assert.rejects(answer("phone", on), (e) => e.status === 400);
  await assert.rejects(setFace(post({ on: true }), env, { viewer: true }), (e) => e.status === 403);
  assert.equal((await answer("phone", true)).show_face, 1);
  assert.equal(await face("phone"), 1);
  assert.equal((await answer("phone", false)).show_face, 0);
  assert.equal(await face("phone"), 0, "no is an answer: not asked again");
  assert.equal((await (await myPerson(env, await dev("phone"))).json()).show_face, 0);
  assert.equal(await face("ben"), null, "someone else's circle is not affected");
  raw.prepare("UPDATE people SET hidden = 1 WHERE id = ?").run(anna);
  assert.equal(await face("phone"), null);
  await assert.rejects(answer("phone", true), (e) => e.status === 409);
});

test("joined devices share the answer", async () => {
  const { env, anna, dev, face, answer } = await setup();
  await linkDevicePerson(env, "phone", anna);
  const { code } = await (await sync.startPairing(post({}), env, await dev("phone"))).json();
  await sync.joinWithCode(post({ code }), env, await dev("laptop"));
  await answer("laptop", true);
  assert.equal(await face("phone"), 1);
});

test("every way of changing or clearing the link asks again; the same person linked again does not", async () => {
  const { env, raw, anna, bea, dev, face, answer } = await setup();
  const yes = async () => { await linkDevicePerson(env, "phone", anna); await answer("phone", true); };
  await yes();
  await linkDevicePerson(env, "phone", anna);
  assert.equal(await face("phone"), 1, "same person: kept");
  await linkDevicePerson(env, "phone", bea);
  assert.equal(await face("phone"), null, "an admin linked someone else");
  await yes();
  await linkDevicePerson(env, "phone", null);
  await linkDevicePerson(env, "phone", anna);
  assert.equal(await face("phone"), null, "an admin cleared it");
  await yes();
  await putMe(post({ person_id: null }), env, await dev("phone"));
  assert.deepEqual({ ...raw.prepare("SELECT me_person_id, show_face, a_me_tagged, a_about_me FROM alert_prefs").get() }, { me_person_id: null, show_face: null, a_me_tagged: 0, a_about_me: 0 }, "\"This isn't me\"");
  await yes();
  const syncId = raw.prepare("SELECT sync_id FROM alert_prefs").get().sync_id;
  raw.prepare("INSERT INTO alert_email (sync_id, email_enc, email_hash) VALUES (?, 'x', 'h')").run(syncId);
  await putMe(post({ person_id: bea }), env, await dev("phone"));
  assert.equal(await face("phone"), null, "they chose someone else");
  await yes();
  const req = raw.prepare("INSERT INTO alert_me_requests (sync_id, person_id) VALUES (?, ?) RETURNING id").get(syncId, bea).id;
  await decideLink(post({ action: "approve" }), env, await dev("adm"), req);
  assert.equal(await face("phone"), null, "an admin said yes to someone else");
});

test("a merge keeps the answer: it is still the same person", async () => {
  const { env, anna, bea, dev, face, answer } = await setup();
  await linkDevicePerson(env, "phone", anna);
  await answer("phone", true);
  await moveAlertPerson(env, anna, bea);
  assert.equal((await whoAmI(env, await dev("phone"))).person_id, bea);
  assert.equal(await face("phone"), 1);
});

test("in the circle: a face only with a link, a picture and a yes; the question only while it is open", () => {
  const p = { id: 7, name: "Anna", cover: "t/1.jpg" }, me = { name: "Anna", person_id: 7, show_face: null };
  const initial = { kind: "initial", text: "A" };
  assert.deepEqual(circlePicture(me, p), initial);
  assert.deepEqual(circlePicture({ ...me, show_face: 0 }, p), initial);
  assert.deepEqual(circlePicture({ ...me, show_face: 1 }, p), { kind: "face", key: "t/1.jpg" });
  assert.deepEqual(circlePicture({ ...me, show_face: 1 }, { ...p, cover: null }), initial);
  assert.deepEqual(circlePicture({ ...me, show_face: 1 }, { ...p, id: 8 }), initial);
  assert.deepEqual(circlePicture({ ...me, show_face: 1 }), initial);
  assert.equal(askFace(me, p), true);
  assert.equal(askFace({ ...me, show_face: undefined }, p), true);
  for (const f of [0, 1]) assert.equal(askFace({ ...me, show_face: f }, p), false);
  assert.equal(askFace(me, { ...p, cover: null }), false);
  assert.equal(askFace(me, null), false);
});
