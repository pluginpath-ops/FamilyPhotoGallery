// scripts/seed-test-names.mjs: the plan of who gets which test names is stable and idempotent, never places a case twice,
// leaves people who already have names alone, and the script refuses any site but the allow-listed one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cleanBirth, cleanOthers } from "../public/js/lib/pnames.js";
import { plan, CASES, SEED_NAME } from "../scripts/seed-test-names.mjs";

const people = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, name: i === 4 ? "Dick Myers" : i === 5 ? "Sue Smith" : i === 6 ? "Liz Jones" : i === 8 || i === 9 ? `Kate P${i}` : `Person ${i + 1}`, n: 30 - i }));
people.push({ id: 99, name: "No Photos", n: 0 });

/** What the site holds after the plan's rows are applied (the way /api/people/names reports it). */
const apply = (names, rows) => { const out = { ...names }; for (const r of rows) if (r.state === "set") out[r.id] = { birth_name: r.values.birth_name, others: r.values.other_names }; return out; };

test("every case is placed once, on people with photos, and the three named examples get their own values", () => {
  const { rows, skipped } = plan(people, {});
  assert.equal(rows.length, CASES.length);
  assert.deepEqual(skipped, []);
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, "nobody twice");
  assert.ok(!rows.some((r) => r.id === 99), "people without photos are not used");
  const by = (id) => rows.find((r) => r.case === id);
  assert.equal(by("nickname").name, "Dick Myers");
  assert.equal(by("nickname").values.birth_name, "Richard Preston Myers");
  assert.deepEqual(by("maiden").values, { birth_name: "Susan B. Palmer", other_names: [{ n: "Johnson", k: "married" }] });
  assert.equal(by("full+married").values.birth_name, "Elizabeth F. Jones");
  assert.equal(by("same-as-display").values.birth_name, by("same-as-display").name);
  assert.equal(by("similar-1").name.split(" ")[0], by("similar-2").name.split(" ")[0], "similar display names when the site has them");
  assert.deepEqual(new Set(by("mixed").values.other_names.map((o) => o.k)), new Set(["married", "nickname", "spelled", "legal"]));
  assert.deepEqual(by("shared-married-1").values.other_names, by("shared-married-2").values.other_names);
  assert.notEqual(by("shared-married-1").values.birth_name, by("shared-married-2").values.birth_name);
});

test("running again changes nothing, even if photo counts moved; people with their own names are left alone", () => {
  const first = plan(people, {});
  const names = apply({}, first.rows);
  const again = plan(people.map((p) => ({ ...p, n: p.n + (p.id % 3) })), names);
  assert.ok(again.rows.every((r) => r.state === "already"), JSON.stringify(again.rows.filter((r) => r.state !== "already")));
  assert.deepEqual(again.rows.map((r) => [r.case, r.id]), first.rows.map((r) => [r.case, r.id]));
  // someone who already has a full name that is not ours is never picked
  const own = { 1: { birth_name: "Somebody Real", others: [] } };
  assert.ok(!plan(people, own).rows.some((r) => r.id === 1));
});

test("too few people with photos: the rest are reported, not invented", () => {
  const { rows, skipped } = plan(people.slice(0, 5), {});
  assert.equal(rows.length, 5);
  assert.equal(skipped.length, CASES.length - 5);
});

test("the script refuses a site that is not the allow-listed one, before any sign-in", () => {
  const run = (...a) => spawnSync(process.execPath, ["scripts/seed-test-names.mjs", ...a], { encoding: "utf8", env: { ...process.env, SEED_PASSWORD: "x" } });
  const bad = run("--url", "https://real.example.com", "--allow-url", "https://test.example.com");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Refusing to run/);
  const none = run("--url", "https://test.example.com");
  assert.equal(none.status, 1);
  assert.match(none.stderr, /allow-listed/);
  assert.ok(!(bad.stdout + bad.stderr).includes("SEED_PASSWORD=x"));
  assert.match(SEED_NAME, /seed/i);
});

test("every value the script sets survives the server's cleaning unchanged (or re-running would never settle)", () => {
  for (const c of CASES) for (const d of ["Dick Myers", "Pat A"]) {
    const v = c.make(d);
    assert.equal(cleanBirth(v.birth_name), v.birth_name, c.id);
    assert.deepEqual(cleanOthers(v.other_names), v.other_names, c.id);
  }
});
