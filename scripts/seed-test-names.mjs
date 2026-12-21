#!/usr/bin/env node
// Give about 14 existing people on a TEST site made-up full names and other names, so the names features can be tried by hand
// (issue #112): Edit person, the About page, the People cards, picker and search hints, accent-insensitive search, merge.
//
//   SEED_PASSWORD=<admin password> node scripts/seed-test-names.mjs --url https://test.example.com --allow-url https://test.example.com [--dry-run]
//   SEED_PASSWORD=...              node scripts/seed-test-names.mjs --url ... --allow-url ... --undo [--dry-run]
//   (or: npm run seed:names -- --url ... --allow-url ...)
//
//   --url        the site to change.
//   --allow-url  the ONE site this script may touch (env SEED_ALLOWED_URL). If --url's origin differs it refuses to start
//                (the same guard as scripts/smoke-test.mjs).
//   --dry-run    print who would get what, change nothing.
//   --undo       take back what this script set: it reverts, one by one through the edit log, every person edit (full name at
//                birth, other names) made by the device this script names itself ("Names seed script (test)"), and nothing else.
//   --forget-login  delete this script's saved sign-in for --url and stop.
//   Password: the site's ADMIN password, in the environment variable SEED_PASSWORD only; it is never printed. The sign-in is saved
//   and reused on later runs (scripts/script-login.mjs), so SEED_PASSWORD is needed only when it has to sign in again.
//
// Safe by design: it uses only the routes Edit person uses (POST /api/people/:id with birth_name and other_names), so every change is
// an edit-log row you can revert from Admin → Edit log (they show "by Names seed script (test)"). It never creates, renames or
// deletes a person, and never touches family links, birth dates or photos. Re-running changes nothing: a person who already holds
// a case's values is recognised, and people who already have a full name or other names are left alone.
import { pathToFileURL } from "node:url";
import { assertAllowedUrl } from "./smoke-lib.mjs";
import { scriptLogin, forgetLoginAndSay } from "./script-login.mjs";
import { SCRIPT_DEVICE_NAMES } from "../src/script-devices.js";

export const SEED_NAME = SCRIPT_DEVICE_NAMES.seedNames;

const last = (display) => String(display).trim().split(/\s+/).at(-1) || "Smith";
const K = (n, k) => ({ n, k });

/**
 * The cases, in order. Each: what it tests, display names it likes best (used when the site has them), and the values it sets for
 * a person given their display name. The people are the site's own; only the full and other names are made up.
 */
export const CASES = [
  { id: "nickname", why: "a nickname-style display name with a full name", prefer: ["Dick Myers"], make: (d) => ({ birth_name: `Richard Preston ${last(d)}`, other_names: [] }) },
  { id: "maiden", why: "a different birth surname and one married name", prefer: ["Sue Smith"], make: () => ({ birth_name: "Susan B. Palmer", other_names: [K("Johnson", "married")] }) },
  { id: "full+married", why: "full name plus one married first name", prefer: ["Liz Jones"], make: (d) => ({ birth_name: `Elizabeth F. ${last(d)}`, other_names: [K("Frank", "married")] }) },
  { id: "mixed", why: "several other names of mixed kinds", make: () => ({ birth_name: "Margaret Anne Harlow", other_names: [K("Okafor", "married"), K("Peggy", "nickname"), K("Margret", "spelled"), K("Maggie Rose Harlow", "legal")] }) },
  { id: "accent", why: "an accent, for accent-insensitive search", make: () => ({ birth_name: "José Luis Ramírez", other_names: [K("Joe", "nickname")] }) },
  { id: "apostrophe", why: "an apostrophe and an accented spelling", make: () => ({ birth_name: "Seamus Patrick O'Brien", other_names: [K("Séamus", "spelled")] }) },
  { id: "shared-married-1", why: "shares a married surname with the next one", make: () => ({ birth_name: "Carol Ann Dunmore", other_names: [K("Whitfield", "married")] }) },
  { id: "shared-married-2", why: "shares a married surname with the one before", make: () => ({ birth_name: "Diane Marie Keller", other_names: [K("Whitfield", "married")] }) },
  { id: "same-as-display", why: "full name equals the display name, so \"Born\" is not shown", make: (d) => ({ birth_name: d, other_names: [] }) },
  { id: "very-long", why: "a very long full name, to see wrapping at 312 px", make: () => ({ birth_name: "Alexandrina Wilhelmina Bartholomew Featherstonehaugh-Montgomery-Wellesley Ravenscroft", other_names: [K("Alex", "nickname")] }) },
  { id: "similar-1", why: "similar display name to the next one, different full name", similar: true, make: () => ({ birth_name: "Katherine Louise Doyle", other_names: [] }) },
  { id: "similar-2", why: "similar display name to the one before, different full name", similar: true, make: () => ({ birth_name: "Katharine Marie Doyle-Lund", other_names: [K("Kitty", "nickname")] }) },
  { id: "married-only", why: "a married name only, no full name", make: () => ({ birth_name: null, other_names: [K("Delacroix", "married")] }) },
  { id: "nickname-only", why: "a nickname only, no full name", make: () => ({ birth_name: null, other_names: [K("Buddy", "nickname")] }) },
];

const norm = (o) => JSON.stringify((o || []).map((x) => [x.n, x.k]));
const holds = (cur, v) => (cur?.birth_name || null) === (v.birth_name || null) && norm(cur?.others) === norm(v.other_names);
const empty = (cur) => !cur?.birth_name && !(cur?.others || []).length;
const firstWord = (d) => String(d).trim().split(/\s+/)[0].toLowerCase();

/**
 * Who gets what. people: [{ id, name, n }] (n = photos); names: { [id]: { birth_name, others } }.
 * Returns [{ case, why, id, name, values, state: "set" | "already" }] and the cases it could not place.
 */
export function plan(people, names) {
  const out = [], used = new Set();
  const free = people.filter((p) => p.n > 0).sort((a, b) => b.n - a.n || a.id - b.id);
  const take = (c, p) => { used.add(p.id); out.push({ case: c.id, why: c.why, id: p.id, name: p.name, values: c.make(p.name), state: holds(names[p.id], c.make(p.name)) ? "already" : "set" }); };
  const pending = [];
  // 1. People who already hold a case's values (an earlier run) keep it, for any display name.
  for (const c of CASES) {
    const had = people.find((p) => !used.has(p.id) && holds(names[p.id], c.make(p.name)) && !empty(names[p.id]));
    if (had) take(c, had); else pending.push(c);
  }
  const open = () => free.filter((p) => !used.has(p.id) && empty(names[p.id]));
  // 2. The cases that want particular people, when the site has them.
  for (const c of pending.filter((x) => x.prefer)) {
    const p = open().find((q) => c.prefer.includes(q.name));
    if (p) { take(c, p); pending.splice(pending.indexOf(c), 1); }
  }
  // 3. Two people with similar display names (same first word), if there are two; else any two.
  const sim = pending.filter((c) => c.similar);
  if (sim.length === 2) {
    const o = open();
    const pair = o.flatMap((a, i) => o.slice(i + 1).map((b) => [a, b])).find(([a, b]) => firstWord(a.name) === firstWord(b.name)) || o.slice(0, 2);
    if (pair.length === 2) { sim.forEach((c, i) => { take(c, pair[i]); pending.splice(pending.indexOf(c), 1); }); }
  }
  // 4. Everything else: the next people with photos, most photographed first.
  const skipped = [];
  for (const c of pending) { const p = open()[0]; if (p) take(c, p); else skipped.push(c.id); }
  return { rows: out.sort((a, b) => CASES.findIndex((c) => c.id === a.case) - CASES.findIndex((c) => c.id === b.case)), skipped };
}

// ---------- the site (only when run directly) ----------
async function main() {
  const args = process.argv.slice(2);
  const opt = (n, env) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : env ? process.env[env] : undefined; };
  const die = (m) => { console.error(m); process.exit(1); };
  if (args.includes("--forget-login")) {
    if (!/^https?:\/\//.test(opt("url") || "")) die("--forget-login needs --url <site>.");
    return forgetLoginAndSay(opt("url"), SEED_NAME);
  }
  let origin;
  try { origin = assertAllowedUrl(opt("url"), opt("allow-url", "SEED_ALLOWED_URL")); } catch (e) { die(e.message.replace("SMOKE_ALLOWED_URL", "SEED_ALLOWED_URL")); }
  const dry = args.includes("--dry-run"), undo = args.includes("--undo");
  const password = () => process.env.SEED_PASSWORD || die("Set SEED_PASSWORD (the test site's ADMIN password) in the environment.");

  let cookie = "";
  async function api(path, { method = "GET", body } = {}) {
    const res = await fetch(origin + path, {
      method, redirect: "manual", signal: AbortSignal.timeout(30000),
      headers: { "x-requested-with": "photos", ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie?.() || [];
    if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
    if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${(await res.text()).slice(0, 160)}`); // the request body (and so the password) is never part of this
    return res.json();
  }
  let me;
  try { ({ cookie, me } = await scriptLogin({ url: origin, name: SEED_NAME, admin: true, password })); } catch (e) { die(e.status ? `Sign-in refused (HTTP ${e.status}). Is SEED_PASSWORD the admin password?` : e.message); }
  if (!me?.is_admin) die("Signed in, but not as admin: SEED_PASSWORD must be the admin password.");
  // Named SEED_NAME, so every edit is labelled and --undo can find exactly these (scriptLogin names it on sign-in; this covers a rename since).
  if (!dry && me.name !== SEED_NAME) await api("/api/me", { method: "POST", body: { name: SEED_NAME } });

  if (undo) {
    const mine = [];
    for (let before = ""; ;) {
      const page = await api(`/api/admin/edits${before ? `?before=${before}` : ""}`);
      if (!page.length) break;
      for (const e of page) if (e.entity === "person" && ["birth_name", "other_names"].includes(e.field) && e.author_name === SEED_NAME && e.status !== "reverted") mine.push(e);
      before = page.at(-1).id;
      if (page.length < 100) break;
    }
    console.log(`${dry ? "Would revert" : "Reverting"} ${mine.length} edit${mine.length === 1 ? "" : "s"} made by "${SEED_NAME}":`);
    for (const e of mine) {
      console.log(`  edit ${e.id}: ${e.person_name || `person ${e.entity_id}`}, ${e.field}`);
      if (!dry) await api(`/api/admin/edits/${e.id}/revert`, { method: "POST" });
    }
    return;
  }

  const list = await api("/api/people?fresh=1"); // fresh: the list is cached for hours
  const names = await api("/api/people/names");
  const { rows, skipped } = plan(list.people || list, names);
  console.log(`${dry ? "Dry run: would set" : "Setting"} names on ${rows.length} people at ${origin}:`);
  for (const r of rows) {
    const v = r.values;
    console.log(`  ${r.state === "already" ? "ok  " : dry ? "SET " : "set "} ${r.name} (#${r.id}) [${r.case}] full: ${v.birth_name ?? "-"}; other: ${v.other_names.map((o) => `${o.n} (${o.k})`).join(", ") || "-"}`);
    if (r.state === "set" && !dry) await api(`/api/people/${r.id}`, { method: "POST", body: { birth_name: v.birth_name ?? "", other_names: v.other_names } });
  }
  if (skipped.length) console.log(`Not placed (not enough people with photos and no names yet): ${skipped.join(", ")}`);
  console.log(rows.every((r) => r.state === "already") ? "Nothing to change." : dry ? "Nothing was changed." : "Done. Revert any of it in Admin → Edit log, or run again with --undo.");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e.message); process.exit(1); });
