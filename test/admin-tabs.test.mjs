// Admin's pages, their groups, and where old and new addresses go (public/js/lib/admin-tabs.js). The tools that moved to
// Manage (public/js/lib/manage-tabs.js) are checked here from the Admin side and in manage-tabs.test.mjs from the other.
import { test } from "node:test";
import assert from "node:assert/strict";
import { adminRoute, adminHref, nonAdminRoute, ADMIN_GROUPS, ADMIN_PAGES, TOOL_ROWS } from "../public/js/lib/admin-tabs.js";
import { waitingHref, withTotal } from "../public/js/lib/waiting.js";

test("four groups; My settings and the contributor tools are no longer Admin pages", () => {
  assert.deepEqual(ADMIN_GROUPS.map(([g]) => g), ["People", "Library", "Family tree", "Site"]);
  assert.deepEqual(ADMIN_PAGES, ["devices", "access", "edits", "trash", "files", "tools", "family", "settings", "sharing", "alerts", "appearance"]);
  assert.ok(!ADMIN_PAGES.includes("me"));
  assert.ok(!ADMIN_PAGES.includes("requests")); // Copy requests moved to Manage
  assert.deepEqual(ADMIN_GROUPS.find(([g]) => g === "Library")[1].map(([k]) => k), ["edits", "trash", "files", "tools"]);
});
test("Library tools lists only the search index", () => {
  assert.deepEqual(TOOL_ROWS, ["search"]);
});
test("#/admin on its own is More (the list and the sidebar live there)", () => {
  assert.deepEqual(adminRoute(""), { page: null, row: null, redirect: "#/more" });
  assert.equal(adminHref(""), "#/more");
});
test("every page has its own address", () => {
  for (const p of ADMIN_PAGES) {
    assert.deepEqual(adminRoute(p), { page: p, row: null, redirect: null });
    assert.equal(adminHref(p), `#/admin/${p}`);
  }
});
test("old tab and section addresses go to the new pages", () => {
  assert.equal(adminRoute("settings", "sharing").redirect, "#/admin/sharing");
  assert.equal(adminRoute("settings", "alerts").redirect, "#/admin/alerts");
  assert.equal(adminRoute("me").redirect, "#/more");
  assert.equal(adminHref("me"), "#/more");
  assert.equal(adminHref("settings", "sharing"), "#/admin/sharing");
});
test("Trash is its own page; its old Library tools addresses still work", () => {
  assert.equal(adminRoute("tools/trash").redirect, "#/admin/trash");
  assert.equal(adminRoute("tools", "trash").redirect, "#/admin/trash"); // ?open=trash (alert emails)
  assert.equal(adminHref("tools", "trash"), "#/admin/trash");
  assert.deepEqual(adminRoute("trash"), { page: "trash", row: null, redirect: null });
});
test("tools that moved to Manage redirect there, from every old address", () => {
  const to = (name, open) => adminRoute(name, open).redirect;
  assert.equal(to("requests"), "#/manage/requests");
  assert.equal(to("tools/dupes"), "#/manage/dupes");
  assert.equal(to("dupes"), "#/manage/dupes");
  assert.equal(to("tools", "dupes"), "#/manage/dupes");
  assert.equal(to("tools/copies"), "#/manage/copies");
  assert.equal(to("tools", "copies"), "#/manage/copies");
  assert.equal(to("tools", "faces"), "#/manage?open=faces");
  assert.equal(to("tools", "export"), "#/manage?open=export");
  assert.equal(adminHref("requests"), "#/manage/requests");
  assert.equal(adminHref("tools", "export"), "#/manage?open=export");
});
test("the search index stays on Library tools, scrolled to its row", () => {
  assert.deepEqual(adminRoute("tools", "search"), { page: "tools", row: "search", redirect: null });
  assert.equal(adminHref("tools", "search"), "#/admin/tools?open=search");
  assert.equal(adminRoute("tools", "nope").row, null);
  assert.equal(adminRoute("tools/nope").redirect, "#/admin/tools");
  assert.equal(adminRoute("devices/trash").redirect, "#/admin/devices");
});
test("unknown names go to More; ?open= on another page is ignored", () => {
  for (const k of ["whatever", "faces", "export"]) assert.equal(adminRoute(k).redirect, "#/more");
  assert.deepEqual(adminRoute("devices", "alerts"), { page: "devices", row: null, redirect: null });
  assert.deepEqual(adminRoute("settings", "trash"), { page: "settings", row: null, redirect: null });
  assert.equal(adminRoute("settings", "access").row, "access"); // General's Access requests card
  assert.equal(adminHref("settings", "access"), "#/admin/settings?open=access");
});
test("a browser that isn't an admin goes to the Manage page that holds the tool, else More", () => {
  const uploader = { can_upload: 1 }, member = {}, viewer = { viewer: 1, can_upload: 1 };
  assert.equal(nonAdminRoute("requests", null, uploader), "#/manage/requests");
  assert.equal(nonAdminRoute("tools/dupes", null, uploader), "#/manage/dupes");
  assert.equal(nonAdminRoute("dupes", null, uploader), "#/manage/dupes");
  assert.equal(nonAdminRoute("tools/copies", null, uploader), "#/manage/copies");
  assert.equal(nonAdminRoute("tools", "faces", uploader), "#/manage?open=faces");
  assert.equal(nonAdminRoute("tools", "export", uploader), "#/manage?open=export");
  for (const [name, open] of [["devices"], ["trash"], ["tools/trash"], ["tools", "search"], ["settings"], [""], ["whatever"]]) assert.equal(nonAdminRoute(name, open, uploader), "#/more", name);
  assert.equal(nonAdminRoute("requests", null, member), "#/more"); // can't use Manage
  assert.equal(nonAdminRoute("requests", null, viewer), "#/more");
  assert.equal(nonAdminRoute("requests", null, null), "#/more");
});
test("the More button lands on the right page (the server still names Site settings and Library tools)", () => {
  assert.equal(waitingHref(withTotal({ flagged: 2 })), "#/admin/trash");
  assert.equal(waitingHref(withTotal({ links: 1 })), "#/admin/access", "people asking to be linked are answered on Access requests");
  assert.equal(waitingHref(withTotal({ access: 1 })), "#/admin/access");
  assert.equal(waitingHref(withTotal({ untrusted: 1 })), "#/admin/devices");
  assert.equal(waitingHref(withTotal({})), "#/more");
});
