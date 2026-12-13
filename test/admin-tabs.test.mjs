// Admin's tab names and the sections folded inside them (public/js/lib/admin-tabs.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { adminRoute, adminHref, ADMIN_TABS, TAB_SECTIONS } from "../public/js/lib/admin-tabs.js";
import { waitingHref, withTotal } from "../public/js/lib/waiting.js";

test("the tabs: Sharing, Alerts, Duplicates and Trash are no longer tabs", () => {
  assert.deepEqual(ADMIN_TABS.map(([k]) => k), ["devices", "access", "edits", "requests", "family", "settings", "tools", "me"]);
});
test("removed tab names are just unknown: they open the first tab", () => {
  for (const k of ["dupes", "trash", "alerts", "sharing", "whatever"]) assert.deepEqual(adminRoute(k), { tab: "devices", open: null });
});
test("?open= picks a folding section of its own tab only", () => {
  for (const [tab, list] of Object.entries(TAB_SECTIONS)) for (const k of list) assert.deepEqual(adminRoute(tab, k), { tab, open: k });
  assert.equal(adminRoute("settings", "trash").open, null);
  assert.equal(adminRoute("tools", "nope").open, null);
  assert.equal(adminRoute("devices", "alerts").open, null);
});
test("addresses", () => {
  assert.equal(adminHref("settings"), "#/admin/settings");
  assert.equal(adminHref("tools", "trash"), "#/admin/tools?open=trash");
  assert.equal(adminHref("settings", "sharing"), "#/admin/settings?open=sharing");
  assert.equal(adminHref("me"), "#/more");
});
test("the Admin button lands in the right section", () => {
  assert.equal(waitingHref(withTotal({ flagged: 2 })), "#/admin/tools?open=trash");
  assert.equal(waitingHref(withTotal({ links: 1 })), "#/admin/settings?open=alerts");
  assert.equal(waitingHref(withTotal({ access: 1 })), "#/admin/access");
  assert.equal(waitingHref(withTotal({ untrusted: 1 })), "#/admin/devices");
});
