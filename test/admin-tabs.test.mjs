// Admin's tab names and where old ones went (public/js/lib/admin-tabs.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { adminRoute, adminHref, ADMIN_TABS, TOOL_SECTIONS } from "../public/js/lib/admin-tabs.js";
import { waitingHref, withTotal } from "../public/js/lib/waiting.js";

test("old Duplicates and Trash tabs open Library tools with that section", () => {
  assert.deepEqual(adminRoute("dupes"), { tab: "tools", open: "dupes" });
  assert.deepEqual(adminRoute("trash"), { tab: "tools", open: "trash" });
  assert.equal(adminHref("trash"), "#/admin/tools?open=trash");
  assert.equal(adminHref("dupes"), "#/admin/tools?open=dupes");
});
test("current tabs stay as they are; settings is just settings", () => {
  for (const [k] of ADMIN_TABS) if (k !== "me") assert.equal(adminRoute(k).tab, k);
  assert.equal(adminHref("settings"), "#/admin/settings");
  assert.equal(adminHref("me"), "#/more");
  assert.equal(adminRoute("settings").open, null);
});
test("?open= picks a section of Library tools only, and only a known one", () => {
  for (const k of TOOL_SECTIONS) assert.deepEqual(adminRoute("tools", k), { tab: "tools", open: k });
  assert.equal(adminRoute("tools", "nope").open, null);
  assert.equal(adminRoute("devices", "trash").open, null);
  assert.equal(adminHref("tools"), "#/admin/tools");
});
test("unknown names give the first tab", () => {
  assert.deepEqual(adminRoute("whatever"), { tab: "devices", open: null });
});
test("the Admin button's flagged-photos link lands in Library tools' Trash", () => {
  assert.equal(waitingHref(withTotal({ flagged: 2 })), "#/admin/tools?open=trash");
  assert.equal(waitingHref(withTotal({ access: 1 })), "#/admin/access");
  assert.equal(waitingHref(withTotal({ links: 1 })), "#/admin/alerts");
});
