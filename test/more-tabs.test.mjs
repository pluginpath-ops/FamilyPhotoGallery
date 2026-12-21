// The page behind the circle (Profile, or Admin): the one list of pages, and which of them a browser has (public/js/lib/more-tabs.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { moreGroups, morePages, moreRoute, pageLabel, LEADS, MORE_TABS } from "../public/js/lib/more-tabs.js";
import { ADMIN_PAGES } from "../public/js/lib/admin-tabs.js";
import { movedFromMore } from "../public/js/lib/manage-tabs.js";

const admin = { is_admin: 1, can_upload: 1 }, uploader = { can_upload: 1 }, member = { status: "trusted" }, viewer = { viewer: 1 };
const names = (me) => moreGroups(me).map(([g]) => g);
const labels = (me) => moreGroups(me).flatMap(([, items]) => items.map(([, l]) => l));

test("everyone has Profile & Theme, Alerts, My devices and Share links, first", () => {
  for (const me of [admin, uploader, member]) {
    assert.equal(moreGroups(me)[0][0], "Your settings");
    assert.deepEqual(moreGroups(me)[0][1].map(([, l]) => l), ["Profile & Theme", "Alerts", "My devices", "Share links", "About"]);
  }
});
test("Manage is there for uploaders and admins, not for members or view-only visitors", () => {
  assert.ok(labels(admin).includes("Manage"));
  assert.ok(labels(uploader).includes("Manage"));
  assert.ok(!labels(member).includes("Manage"));
  assert.ok(!labels(viewer).includes("Manage"));
});
test("a contributor sees none of the admin's pages; an admin sees all of them", () => {
  for (const me of [uploader, member]) for (const p of ADMIN_PAGES) assert.ok(!morePages(me).includes(p), `${p} for a non-admin`);
  for (const p of ADMIN_PAGES) assert.ok(morePages(admin).includes(p), `${p} for the admin`);
  assert.deepEqual(names(admin), ["Your settings", "People", "Library", "Family tree", "Site"]);
  assert.deepEqual(names(uploader), ["Your settings", "Library", "Admin"]); // Library holds only Manage
  assert.deepEqual(names(member), ["Your settings", "Admin"]);
});
test("Manage leads the Library group; the moved tools are not separate pages any more", () => {
  const photos = moreGroups(admin).find(([g]) => g === "Library")[1].map(([k]) => k);
  assert.deepEqual(photos, ["manage", "edits", "trash", "files", "tools"]);
  assert.deepEqual(moreGroups(uploader).find(([g]) => g === "Library")[1].map(([k]) => k), ["manage"]);
  for (const gone of ["Duplicates", "Requests", "Copy requests"]) assert.ok(!labels(admin).includes(gone));
});
test("only a browser that isn't an admin is offered Admin sign-in", () => {
  assert.ok(labels(uploader).includes("Admin sign-in"));
  assert.ok(labels(member).includes("Admin sign-in"));
  assert.ok(!labels(admin).includes("Admin sign-in"));
});
test("page keys are unique, every page has a lead and an address", () => {
  for (const me of [admin, uploader, member]) {
    const keys = morePages(me);
    assert.equal(new Set(keys).size, keys.length);
    for (const [, items] of moreGroups(me)) for (const [k, , , href] of items) { assert.ok(LEADS[k], `lead for ${k}`); assert.match(href, /^#\//); }
  }
  assert.equal(pageLabel(admin, "devices"), "Browsers & devices");
  assert.equal(pageLabel(admin, "devices-me"), "My devices");
});
test("addresses: the list, the personal pages, old tabs", () => {
  assert.deepEqual(moreRoute("", member), { page: null, home: true, redirect: null });
  for (const [tab, page] of Object.entries(MORE_TABS)) if (tab !== "admin") assert.deepEqual(moreRoute(tab, member), { page, home: false, redirect: null });
  assert.deepEqual(moreRoute("admin", member), { page: "elevate", home: false, redirect: null });
  assert.equal(moreRoute("admin", admin).redirect, "#/more"); // an admin has nothing to sign in to
  assert.equal(moreRoute("whatever", member).redirect, "#/more");
  assert.equal(moreRoute("dupes", uploader, movedFromMore("dupes")).redirect, "#/manage/dupes");
  assert.equal(moreRoute("requests", admin, movedFromMore("requests")).redirect, "#/manage/requests");
});
