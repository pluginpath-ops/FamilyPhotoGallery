// Admin's pages, their groups, and where old and new addresses go (public/js/lib/admin-tabs.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { adminRoute, adminHref, ADMIN_GROUPS, ADMIN_PAGES, TOOL_VIEWS, TOOL_ROWS } from "../public/js/lib/admin-tabs.js";
import { waitingHref, withTotal } from "../public/js/lib/waiting.js";

test("four groups; My settings is no longer an Admin page", () => {
  assert.deepEqual(ADMIN_GROUPS.map(([g]) => g), ["People", "Photos", "Family tree", "Site"]);
  assert.deepEqual(ADMIN_PAGES, ["devices", "access", "requests", "edits", "tools", "family", "settings", "sharing", "alerts", "appearance"]);
  assert.ok(!ADMIN_PAGES.includes("me"));
});
test("#/admin is the home (the list on a phone)", () => {
  assert.deepEqual(adminRoute(""), { page: null, tool: null, row: null, redirect: null });
  assert.equal(adminHref(""), "#/admin");
});
test("every page has its own address", () => {
  for (const p of ADMIN_PAGES) {
    assert.deepEqual(adminRoute(p), { page: p, tool: null, row: null, redirect: null });
    assert.equal(adminHref(p), `#/admin/${p}`);
  }
});
test("old tab and section addresses go to the new pages", () => {
  assert.equal(adminRoute("settings", "sharing").redirect, "#/admin/sharing");
  assert.equal(adminRoute("settings", "alerts").redirect, "#/admin/alerts");
  assert.equal(adminRoute("tools", "dupes").redirect, "#/admin/tools/dupes");
  assert.equal(adminRoute("tools", "trash").redirect, "#/admin/tools/trash");
  assert.equal(adminRoute("tools", "copies").redirect, "#/admin/tools/copies");
  assert.equal(adminRoute("dupes").redirect, "#/admin/tools/dupes");
  assert.equal(adminRoute("trash").redirect, "#/admin/tools/trash");
  assert.equal(adminRoute("me").redirect, "#/more");
  assert.equal(adminHref("me"), "#/more");
  assert.equal(adminHref("settings", "sharing"), "#/admin/sharing");
  assert.equal(adminHref("tools", "trash"), "#/admin/tools/trash");
});
test("tools without a view of their own stay on the list, scrolled to their row", () => {
  for (const k of TOOL_ROWS.filter((k) => !TOOL_VIEWS.includes(k))) {
    assert.deepEqual(adminRoute("tools", k), { page: "tools", tool: null, row: k, redirect: null });
    assert.equal(adminHref("tools", k), `#/admin/tools?open=${k}`);
  }
  assert.equal(adminRoute("tools", "nope").row, null);
});
test("tool views", () => {
  for (const t of TOOL_VIEWS) {
    assert.deepEqual(adminRoute(`tools/${t}`), { page: "tools", tool: t, row: null, redirect: null });
    assert.equal(adminHref(`tools/${t}`), `#/admin/tools/${t}`);
  }
  assert.equal(adminRoute("tools/nope").redirect, "#/admin/tools");
  assert.equal(adminRoute("devices/trash").redirect, "#/admin/devices");
});
test("unknown names go to the Admin home; ?open= on another page is ignored", () => {
  for (const k of ["whatever", "faces", "export"]) assert.equal(adminRoute(k).redirect, "#/admin");
  assert.deepEqual(adminRoute("devices", "alerts"), { page: "devices", tool: null, row: null, redirect: null });
  assert.deepEqual(adminRoute("settings", "trash"), { page: "settings", tool: null, row: null, redirect: null });
  assert.equal(adminRoute("settings", "access").row, "access"); // General's Access requests card
  assert.equal(adminHref("settings", "access"), "#/admin/settings?open=access");
});
test("the Admin button lands on the right page (the server still names Site settings and Library tools)", () => {
  assert.equal(waitingHref(withTotal({ flagged: 2 })), "#/admin/tools/trash");
  assert.equal(waitingHref(withTotal({ links: 1 })), "#/admin/alerts");
  assert.equal(waitingHref(withTotal({ access: 1 })), "#/admin/access");
  assert.equal(waitingHref(withTotal({ untrusted: 1 })), "#/admin/devices");
  assert.equal(waitingHref(withTotal({})), "#/admin");
});
