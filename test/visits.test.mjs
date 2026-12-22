// When the page tells the server about a real visit (public/js/lib/visits.js) and the admin waiting sum (public/js/lib/waiting.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldPing, newsPath, recheckIn, RETURN_GAP_MS } from "../public/js/lib/visits.js";
import { withTotal, waitingHref } from "../public/js/lib/waiting.js";

const base = { visible: true, viewer: false, path: "/alerts", now: 1_000_000, last: 0 };

test("a visible tab on Alerts or the gallery counts as a visit", () => {
  for (const path of ["/", "/alerts", "/people", "/people/map", "/albums", "/admin/access", "/admin/settings"]) assert.equal(shouldPing({ ...base, path }), true, path);
});

test("an idle background tab never clears anything", () => {
  assert.equal(shouldPing({ ...base, visible: false }), false);
  assert.equal(shouldPing({ ...base, visible: false, path: "/" }), false);
});

test("passing through Upload, My devices or More clears nothing; viewers have no browser to record", () => {
  for (const path of ["/upload", "/devices", "/more/you", "/about"]) assert.equal(shouldPing({ ...base, path }), false, path);
  assert.equal(shouldPing({ ...base, viewer: true }), false);
  assert.equal(newsPath("/"), true);
});

test("at most one ask every 5 minutes", () => {
  assert.equal(shouldPing({ ...base, last: base.now - 60_000 }), false);
  assert.equal(shouldPing({ ...base, last: base.now - 300_000 }), true);
});

test("coming back asks at once, or when 15 seconds have gone by since the last time", () => {
  assert.equal(recheckIn(100_000, 100_000 - RETURN_GAP_MS), 0);
  assert.equal(recheckIn(100_000, 20_000), 0);
  assert.equal(recheckIn(100_000, 95_000), 10_000);
});

test("the page's waiting sum includes link requests and points at Access requests", () => {
  const w = withTotal({ links: 2, review: 0, flagged: 1 });
  assert.deepEqual(w, { access: 0, untrusted: 0, links: 2, review: 0, flagged: 1, total: 3, tab: "access" });
  assert.equal(waitingHref(w), "#/admin/access");
  assert.equal(withTotal({ access: 1, links: 2 }).tab, "access");
  assert.equal(withTotal({ flagged: 1 }).tab, "tools");
});
