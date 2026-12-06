import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { convertSource, discardSource, uploadBlob } from "../src/photos.js";
import { HttpError } from "../src/util.js";
import { stripJpeg, isJpeg } from "../public/js/lib/jpeg.js";
import { stripPhoto } from "../public/js/lib/formats.js";
import { cameraJpeg } from "./helpers.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const device = { id: 1, is_admin: true, can_upload: true };
const heic = stripPhoto(new Uint8Array(readFileSync(new URL("./fixtures/camera.heic", import.meta.url)))).bytes;
const fileFor = (bytes) => new Uint8Array(bytes);

/** An R2 bucket in memory, a D1 that knows which keys photos use, and an Images binding that "converts" to a fixed JPEG. */
function env({ images = true, used = [] } = {}) {
  const store = new Map();
  const seen = [];
  return {
    store, seen,
    BUCKET: {
      head: async (k) => (store.has(k) ? { size: store.get(k).length } : null),
      get: async (k, o) => {
        const b = store.get(k);
        if (!b) return null;
        const part = o?.range ? b.subarray(o.range.offset ?? 0, o.range.length ? (o.range.offset ?? 0) + o.range.length : undefined) : b;
        return { size: b.length, body: part, arrayBuffer: async () => part.buffer.slice(part.byteOffset, part.byteOffset + part.length) };
      },
      put: async (k, v, o) => {
        const b = v instanceof Uint8Array ? v : new Uint8Array(await new Response(v).arrayBuffer());
        if (o?.sha256 && sha(b) !== o.sha256) throw new Error("checksum mismatch");
        store.set(k, b);
      },
      delete: async (k) => { for (const x of [k].flat()) store.delete(x); },
    },
    DB: { prepare: () => ({ bind: (key) => ({ first: async () => (used.includes(key) ? { 1: 1 } : null) }) }) },
    IMAGES: images ? {
      input: () => ({
        transform: (t) => ({
          output: async (o) => {
            seen.push({ ...t, ...o });
            // Pretend to convert: a camera JPEG for the big size, the same again (it's what a test needs) for the small one.
            return { response: () => new Response(cameraJpeg()) };
          },
        }),
      }),
    } : undefined,
  };
}
const post = (b) => new Request("https://x/api/upload/convert", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", "x-requested-with": "photos" } });

test("convert: the HEIC becomes a stripped full-size JPEG, stored under its own hash", async () => {
  const e = env();
  e.store.set(`s/${sha(heic)}.heic`, heic);
  const res = await convertSource(post({ source_sha256: sha(heic) }), e, device);
  const info = await res.json();
  assert.match(info.orig_sha, /^[0-9a-f]{64}$/);
  const stored = e.store.get(`o/${info.orig_sha}.jpg`);
  assert.ok(isJpeg(stored));
  assert.equal(sha(stored), info.orig_sha, "keyed by what's in it");
  assert.deepEqual(stripJpeg(stored).removed, [], "no metadata or JFIF header left");
  assert.equal(info.width, stripJpeg(stored).width);
  assert.equal(e.seen.length, 1);
  assert.equal(e.seen[0].width, 12000, "full size, never enlarged");
  assert.equal(e.seen[0].fit, "scale-down");
  assert.equal(e.seen[0].format, "image/jpeg");
});

test("convert with display: also sends back the 2048 px JPEG and says what the full-size one is", async () => {
  const e = env();
  e.store.set(`s/${sha(heic)}.heic`, heic);
  const res = await convertSource(post({ source_sha256: sha(heic), display: true }), e, device);
  assert.equal(res.headers.get("content-type"), "image/jpeg");
  assert.ok(isJpeg(new Uint8Array(await res.arrayBuffer())));
  assert.ok(e.store.has(`o/${res.headers.get("x-orig-sha")}.jpg`));
  assert.ok(+res.headers.get("x-width") > 0 && +res.headers.get("x-height") > 0);
  assert.deepEqual(e.seen.map((t) => t.width), [12000, 2048]);
});

test("convert: without the Images binding, or without the upload, it says what's wrong", async () => {
  const e = env({ images: false });
  e.store.set(`s/${sha(heic)}.heic`, heic);
  await assert.rejects(convertSource(post({ source_sha256: sha(heic) }), e, device), (x) => x instanceof HttpError && x.status === 501 && /images/.test(x.message));
  await assert.rejects(convertSource(post({ source_sha256: sha(heic) }), env(), device), (x) => x.status === 400);
  await assert.rejects(convertSource(post({ source_sha256: "nope" }), env(), device), (x) => x.status === 400);
  await assert.rejects(convertSource(post({ source_sha256: sha(heic) }), env(), { id: 2 }), (x) => x.status === 403);
});

test("discard removes the HEIC and its JPEG, unless a photo uses them", async () => {
  const e = env();
  e.store.set(`s/${sha(heic)}.heic`, heic);
  const info = await (await convertSource(post({ source_sha256: sha(heic) }), e, device)).json();
  await discardSource(post({ source_sha256: sha(heic), orig_sha: info.orig_sha }), e, device);
  assert.equal(e.store.size, 0);
  const kept = env({ used: [`s/${sha(heic)}.heic`] });
  kept.store.set(`s/${sha(heic)}.heic`, heic);
  await discardSource(post({ source_sha256: sha(heic) }), kept, device);
  assert.equal(kept.store.size, 1);
});

test("upload: a HEIC with its metadata still in is refused and removed; a blanked one is kept", async () => {
  const raw = new Uint8Array(readFileSync(new URL("./fixtures/camera.heic", import.meta.url)));
  const put = (bytes, kind, query = "") => uploadBlob(new Request(`https://x/api/upload/${kind}/${sha(bytes)}${query}`, { method: "PUT", body: bytes, headers: { "content-length": String(bytes.length) } }), e2, device, kind, sha(bytes));
  const e2 = env();
  await assert.rejects(put(raw, "s"), (x) => x.status === 422 && /Metadata left/.test(x.message));
  assert.equal(e2.store.size, 0);
  await put(heic, "s");
  assert.ok(e2.store.has(`s/${sha(heic)}.heic`));
  // Native formats go in as the photo's own file, with the right extension, and are checked the same way.
  const png = new Uint8Array(readFileSync(new URL("./fixtures/formats/camera.png", import.meta.url)));
  await assert.rejects(put(png, "o", "?ext=png"), (x) => x.status === 422);
  const clean = stripPhoto(png).bytes;
  await put(clean, "o", "?ext=png");
  assert.ok(e2.store.has(`o/${sha(clean)}.png`));
  await assert.rejects(put(clean, "o", "?ext=tif"), (x) => x.status === 400);
  await assert.rejects(put(clean, "o", "?ext=gif"), (x) => x.status === 422, "the file must be the format its name says");
});
