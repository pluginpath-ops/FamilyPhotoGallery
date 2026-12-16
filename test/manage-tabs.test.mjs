// Manage: who sees it, its addresses, and where the old More addresses go (public/js/lib/manage-tabs.js, public/js/more-page.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { manageRoute, manageHref, movedFromMore, canManage, canFix, MANAGE_VIEWS, MANAGE_ROWS } from "../public/js/lib/manage-tabs.js";

test("Manage is for anyone who can upload, and admins; not members or view-only visitors", () => {
  assert.equal(canManage({ can_upload: 1 }), true);
  assert.equal(canManage({ is_admin: 1 }), true);
  assert.equal(canManage({ is_admin: 1, can_upload: 1 }), true);
  assert.equal(canManage({ status: "trusted" }), false); // a family member
  assert.equal(canManage({ can_upload: 0, is_admin: 0 }), false);
  assert.equal(canManage({ viewer: 1, can_upload: 1 }), false); // a view-only visitor never writes
  assert.equal(canManage(null), false);
});
test("#/manage is the list; the tools with a page have their own address", () => {
  assert.deepEqual(manageRoute(""), { view: null, row: null, redirect: null });
  assert.equal(manageHref(""), "#/manage");
  assert.deepEqual(MANAGE_VIEWS, ["dupes", "requests", "copies", "deleted", "edits", "files"]);
  for (const v of MANAGE_VIEWS) {
    assert.deepEqual(manageRoute(v), { view: v, row: null, redirect: null });
    assert.equal(manageHref(v), `#/manage/${v}`);
  }
});
test("?open= scrolls the list to a row; unknown rows and other pages ignore it", () => {
  for (const k of MANAGE_ROWS) { assert.deepEqual(manageRoute("", k), { view: null, row: k, redirect: null }); assert.equal(manageHref("", k), `#/manage?open=${k}`); }
  assert.equal(manageRoute("", "nope").row, null);
  assert.equal(manageRoute("dupes", "faces").row, null);
});
test("unknown names go to the Manage list", () => {
  for (const n of ["whatever", "faces", "dupes/x", "trash"]) assert.equal(manageRoute(n).redirect, "#/manage", n);
});
test("the old More tabs Duplicates and Requests live on Manage", () => {
  assert.equal(movedFromMore("dupes"), "#/manage/dupes");
  assert.equal(movedFromMore("requests"), "#/manage/requests");
  assert.equal(movedFromMore("manage"), "#/manage");
  for (const t of ["you", "alerts", "devices", "share", "admin", undefined]) assert.equal(movedFromMore(t), null);
});

test("canFix: who may change or replace photos that are already there (the server's requireTrustedUploader)", () => {
  assert.equal(canFix({ is_admin: 1 }), true);
  assert.equal(canFix({ can_upload: 1, status: "trusted" }), true);
  assert.equal(canFix({ can_upload: 1, status: "untrusted" }), false); // edits are provisional, so nothing that takes effect at once
  assert.equal(canFix({ can_upload: 0, status: "trusted" }), false); // a family member
  assert.equal(canFix({ viewer: 1, can_upload: 1, status: "trusted" }), false);
  assert.equal(canFix(null), false);
});
