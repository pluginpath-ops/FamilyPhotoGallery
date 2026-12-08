import { test } from "node:test";
import assert from "node:assert/strict";
import { assertAllowedUrl, checkPng, checkSiteInfo, checkManifest, checkServiceWorker, checkPhotoList, checkUploadBatches, checkShareCodes, summaryMarkdown } from "../scripts/smoke-lib.mjs";

test("allow-list: only the exact origin passes", () => {
  assert.equal(assertAllowedUrl("https://t.example.com/", "https://t.example.com"), "https://t.example.com");
  assert.equal(assertAllowedUrl("https://t.example.com/x?y=1", "https://t.example.com/other"), "https://t.example.com");
  for (const bad of ["https://other.example.com", "https://t.example.com.evil.net", "https://t.example.com:8443", "http://t.example.com", "https://user:pw@t.example.com", "not a url", ""]) {
    assert.throws(() => assertAllowedUrl(bad, "https://t.example.com"), undefined, bad);
  }
});
test("allow-list: an empty or bad allow-list refuses everything", () => {
  assert.throws(() => assertAllowedUrl("https://t.example.com", ""), /refusing/i);
  assert.throws(() => assertAllowedUrl("https://t.example.com", undefined), /refusing/i);
  assert.throws(() => assertAllowedUrl("https://t.example.com", "nonsense"));
});
test("allow-list: http only for localhost", () => {
  assert.equal(assertAllowedUrl("http://localhost:8787", "http://localhost:8787"), "http://localhost:8787");
  assert.throws(() => assertAllowedUrl("http://t.example.com", "http://t.example.com"));
});

const png = (w, h) => { const b = new Uint8Array(33); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); const dv = new DataView(b.buffer); dv.setUint32(16, w); dv.setUint32(20, h); return b; };
test("PNG check", () => {
  assert.equal(checkPng(png(192, 192), 192), null);
  assert.match(checkPng(png(180, 180), 192), /180x180/);
  assert.equal(checkPng(new TextEncoder().encode("<html>not a png at all, sorry...</html>")), "not a PNG");
  assert.equal(checkPng(new Uint8Array(3)), "not a PNG");
});
test("site info, manifest, service worker", () => {
  assert.equal(checkSiteInfo({ title: "A" }, "A"), null);
  assert.match(checkSiteInfo({ title: "A" }, "B"), /expected/);
  assert.equal(checkSiteInfo({ title: "A" }), null);
  assert.ok(checkSiteInfo({}, "A"));
  assert.equal(checkManifest({ name: "n", start_url: "/", icons: [{}] }), null);
  assert.ok(checkManifest({ name: "n" }));
  assert.equal(checkServiceWorker("text/javascript; charset=utf-8", "self.x=1"), null);
  assert.ok(checkServiceWorker("text/html", "x"));
  assert.ok(checkServiceWorker("application/javascript", "  "));
});
test("photo list, batches, codes", () => {
  assert.equal(checkPhotoList({ photos: [[7, "x"]] }), null);
  assert.match(checkPhotoList({ photos: [] }), /empty/);
  assert.equal(checkPhotoList({ photos: [] }, { nonEmpty: false }), null);
  assert.ok(checkPhotoList({ photos: [["a"]] }));
  assert.ok(checkPhotoList(null));
  assert.equal(checkUploadBatches({ batches: {} }), null);
  assert.ok(checkUploadBatches({}));
  assert.equal(checkShareCodes({ codes: [] }), null);
  assert.ok(checkShareCodes({ codes: 1 }));
});
test("summary lists failures and escapes pipes", () => {
  const md = summaryMarkdown({ url: "https://t.example.com", commit: "abc1234", results: [{ name: "a", ok: true }, { name: "b|c", ok: false, detail: "x|y\nz" }] });
  assert.match(md, /1 failed/);
  assert.match(md, /abc1234/);
  assert.match(md, /b\|c.*x\\\|y z/);
});
