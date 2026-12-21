// The raw archive bucket is READ ONLY for the Worker (README, "Archiving RAW files"): only src/rawbucket.js may name the RAW_BUCKET
// binding, it may call nothing on it but get and head, and what it hands out has only those two.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { rawBucket, isRawArchiveKey } from "../src/rawbucket.js";

const SRC = new URL("../src/", import.meta.url);
const files = readdirSync(SRC, { recursive: true }).filter((f) => f.endsWith(".js"));
const code = (f) => readFileSync(new URL(f, SRC), "utf8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

test("no code under src/ but rawbucket.js names RAW_BUCKET", () => {
  assert.ok(files.length > 10);
  const users = files.filter((f) => /RAW_BUCKET/.test(code(f)));
  assert.deepEqual(users, ["rawbucket.js"]);
});

test("rawbucket.js calls only get and head on the binding, and never hands it out", () => {
  const src = code("rawbucket.js");
  const uses = [...src.matchAll(/RAW_BUCKET(\??\.)?\s*([A-Za-z_$]*)/g)].map((m) => (m[1] ? m[2] : "(bare)"));
  assert.ok(uses.length >= 3, uses.join());
  // The bare use is the "is it bound?" check: `if (!env.RAW_BUCKET)`.
  const bare = [...src.matchAll(/env\.RAW_BUCKET(?![.?\w])/g)].map((m) => src.slice(m.index - 5, m.index + 15));
  assert.deepEqual(bare, ["if (!env.RAW_BUCKET)"]);
  assert.deepEqual(uses.filter((u) => u !== "(bare)" && u !== "get" && u !== "head"), [], `other calls: ${uses}`);
  // Nothing anywhere in src/ calls a writing method through the wrapper either.
  // ...nor reaches the binding by its name (env[RAW_BINDING]) around the wrapper.
  for (const f of files) assert.doesNotMatch(code(f), /\[\s*RAW_BINDING\s*\]/, f);
  for (const f of files) assert.doesNotMatch(code(f), /rawBucket\([^)]*\)\s*(\?\.|\.)\s*(put|delete|createMultipartUpload|resumeMultipartUpload|list)\b/, f);
});

test("the wrapper has only get and head, and reaches nothing else on the binding", async () => {
  assert.equal(rawBucket({}), null);
  const calls = [];
  const binding = new Proxy({}, { get: (_, k) => (...a) => { calls.push(k); if (k !== "get" && k !== "head") throw new Error(`${String(k)} called`); return { size: 1, a }; } });
  const b = rawBucket({ RAW_BUCKET: binding });
  assert.deepEqual(Object.keys(b).sort(), ["get", "head"]);
  assert.ok(Object.isFrozen(b));
  await b.get("raw/x.cr2", { range: { offset: 0, length: 2 } });
  await b.head("raw/x.cr2");
  assert.deepEqual(calls, ["get", "head"]);
});

test("archive keys: raw/<sha256>.<raw extension> only", () => {
  const sha = "a".repeat(64);
  assert.equal(isRawArchiveKey(`raw/${sha}.cr2`), true);
  assert.equal(isRawArchiveKey(`raw/${sha}.dng`), true);
  for (const bad of [`raw/${sha}.pdf`, `raw/${sha}.CR2`, `a/${sha}.cr2`, `raw/${sha.slice(1)}.cr2`, `raw/../${sha}.cr2`, "", null]) assert.equal(isRawArchiveKey(bad), false, String(bad));
});
